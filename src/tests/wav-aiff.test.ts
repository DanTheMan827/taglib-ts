import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ApeTag } from "../ape/apeTag.js";
import { decodeCharset, encodeCharset } from "../toolkit/charset.js";
import { RiffInfoTag } from "../riff/infoTag.js";
import { WavFile } from "../riff/wav/wavFile.js";
import { ByteVector, StringType } from "../byteVector.js";
import { ByteVectorStream } from "../toolkit/byteVectorStream.js";
import { ReadStyle } from "../toolkit/types.js";
import { openTestStream, readTestDataBV } from "./testHelper.js";

describe("WAV", () => {
  it("reports unmapped INFO fields by chunk ID and removes only those fields", () => {
    // C++: test_wav.cpp – TestWAV::testUnsupportedProperties
    const tag = new RiffInfoTag();
    tag.setFieldText("INAM", "Title");
    tag.setFieldText("ITRK", "3");
    const props = tag.properties();
    expect(props.unsupportedData()).toEqual(["ITRK"]);
    expect(props.get("TITLE")).toEqual(["Title"]);
    tag.removeUnsupportedProperties(props.unsupportedData());
    expect(tag.fieldText("ITRK")).toBe("");
    expect(tag.fieldText("INAM")).toBe("Title");
  });

  it("defaults undeclared INFO to Latin-1 and writes a UTF-8 CSET on save", async () => {
    // C++: test_wav.cpp – TestWAV::testInfoLatin1SaveAsUtf8
    const stream = new ByteVectorStream(readTestDataBV("empty.wav"));
    const file = await WavFile.open(stream);
    const info = ByteVector.fromString("INFOICMT", StringType.Latin1);
    info.append(ByteVector.fromUInt(5, false));
    info.append(new ByteVector(Uint8Array.of(0x43, 0x61, 0x66, 0xe9, 0, 0)));
    await file.setChunkData("LIST", info);
    const parsed = await WavFile.open(stream);
    expect(parsed.infoTag?.comment).toBe("Café");
    parsed.infoTag!.album = "Été";
    expect(await parsed.save()).toBe(true);
    const saved = await WavFile.open(stream);
    const cset = Array.from({ length: saved.chunkCount }, (_, i) => i).find(i => saved.chunkName(i) === "CSET")!;
    expect((await saved.chunkData(cset)).toUShort(0, false)).toBe(65001);
    expect(saved.infoTag?.album).toBe("Été");
    expect(saved.infoTag?.comment).toBe("Café");
  });

  it("uses Latin-1 when undeclared bytes contradict an assumed UTF-8 code page", () => {
    // C++: test_wav.cpp – TestWAV::testInfoAssumedUtf8FallsBackToLatin1
    const initial = RiffInfoTag.assumedCodePage;
    try {
      RiffInfoTag.assumedCodePage = 65001;
      const field = ByteVector.fromString("ICMT", StringType.Latin1);
      field.append(ByteVector.fromUInt(4, false));
      field.append(new ByteVector(Uint8Array.of(0x43, 0x61, 0x66, 0xe9)));
      expect(RiffInfoTag.readFrom(field).comment).toBe("Café");
    } finally {
      RiffInfoTag.assumedCodePage = initial;
    }
  });

  it("uses an assumed WAV INFO encoding only when CSET does not declare one", () => {
    // C++: testInfoAssumedCodePageDefaultIsLatin1, testInfoAssumedCodePageAcceptsUtf8,
    // testInfoAssumedCodePageWindows1252, testInfoAssumedCodePageOnlyWhenUndeclared,
    // testInfoAssumedCodePageRejectsUnsupported, testInfoUserHandlerBeatsCodePage,
    // testInfoCodePageReturnsWithoutUserHandler
    const oldPage = RiffInfoTag.assumedCodePage;
    const oldHandler = RiffInfoTag.stringHandler;
    const field = (text: ByteVector): ByteVector => {
      const raw = ByteVector.fromString("IART");
      raw.append(ByteVector.fromUInt(text.length, false));
      raw.append(text);
      return raw;
    };
    const utf8 = field(ByteVector.fromString("Café"));
    const legacy = field(new ByteVector(Uint8Array.of(0x41, 0x20, 0x80, 0x20, 0x42)));
    try {
      RiffInfoTag.assumedCodePage = 0;
      expect(RiffInfoTag.readFrom(utf8).artist).toBe("CafÃ©");
      RiffInfoTag.assumedCodePage = 65001;
      expect(RiffInfoTag.readFrom(utf8).artist).toBe("Café");
      expect(RiffInfoTag.readFrom(legacy, 1252).artist).toBe("A € B");
      expect(RiffInfoTag.readFrom(legacy, 65535).artist).toBe("A \u0080 B");
      RiffInfoTag.assumedCodePage = 1252;
      RiffInfoTag.assumedCodePage = 932;
      expect(RiffInfoTag.assumedCodePage).toBe(1252);
      expect(RiffInfoTag.readFrom(legacy).artist).toBe("A € B");
      RiffInfoTag.stringHandler = {
        parse: () => "from the handler",
        render: () => ByteVector.fromString("from the handler"),
      };
      const handled = RiffInfoTag.readFrom(legacy, 1252);
      expect(handled.artist).toBe("from the handler");
      expect(handled.render().toString()).toContain("from the handler");
      RiffInfoTag.stringHandler = undefined;
      expect(RiffInfoTag.readFrom(legacy, 1252).artist).toBe("A € B");
    } finally {
      RiffInfoTag.assumedCodePage = oldPage;
      RiffInfoTag.stringHandler = oldHandler;
    }
  });

  it("stops legacy text at NUL and round-trips UTF-8 without substitution", () => {
    // C++: TestWAV::testCharsetDecodeStopsAtNul, testCharsetEncodeIsUtf8Only
    expect(decodeCharset(new ByteVector(Uint8Array.of(0x41, 0, 0x42)), 1251)).toBe("A");
    expect(decodeCharset(new ByteVector(Uint8Array.of(0, 0x41)), 1251)).toBe("");
    expect(encodeCharset("你", 65001).data).toEqual(Uint8Array.of(0xe4, 0xbd, 0xa0));
    const text = "ЖҐאإก₧";
    expect(decodeCharset(encodeCharset(text, 65001), 65001)).toBe(text);
  });

  it("preserves updates to unrelated WAV chunks while growing and shrinking DISP", async () => {
    // C++: TestWAV::testDISPChunkGrow, testDISPChunkShrink, testDISPChunkUntouchedOnSave,
    // testDISPChunkWithOtherTags
    const stream = openTestStream("empty.wav");
    const text = (str: string): ByteVector => {
      const raw = ByteVector.fromUInt(1, false);
      raw.append(ByteVector.fromString(str + "\0"));
      return raw;
    };
    let file = await WavFile.open(stream);
    file.dispData = [text("Original")];
    expect(await file.save()).toBe(true);
    file = await WavFile.open(stream);
    file.bextData = ByteVector.fromString("bext data");
    file.dispData = [text("First"), text("Second"), text("Third")];
    expect(await file.save()).toBe(true);
    file = await WavFile.open(stream);
    expect(file.dispData.map(data => data.mid(4).toString())).toEqual(["First\0", "Second\0", "Third\0"]);
    file.id3v2Tag!.title = "ID3v2 Title";
    file.infoTag.title = "INFO Title";
    expect(await file.save()).toBe(true);
    file = await WavFile.open(stream);
    expect(file.dispData).toHaveLength(3);
    file.dispData = [text("Kept")];
    expect(await file.save()).toBe(true);
    file = await WavFile.open(stream);
    expect(file.dispData.map(data => data.mid(4).toString())).toEqual(["Kept\0"]);
    expect(file.bextData.toString()).toBe("bext data");
    expect(file.id3v2Tag?.title).toBe("ID3v2 Title");
    expect(file.infoTag.title).toBe("INFO Title");
    file.dispData = [];
    expect(await file.save()).toBe(true);
    file = await WavFile.open(stream);
    expect(file.hasDispData).toBe(false);
    expect(file.infoTag.title).toBe("INFO Title");
  });

  it("writes RF64 tags without overwriting the size sentinel", async () => {
    // C++: test_wav.cpp – TestWAV::testRF64Save
    const stream = new ByteVectorStream(readTestDataBV("rf64.wav"));
    const wav = await WavFile.open(stream);
    expect(wav.isValid).toBe(true);
    const dataSize = stream.data().toULongLong(28, false);
    wav.tag().title = "RF64 title";
    expect(await wav.save()).toBe(true);
    const output = stream.data();
    expect(output.toUInt(4, false)).toBe(0xffffffff);
    expect(output.toULongLong(20, false)).toBe(BigInt(output.length - 8));
    expect(output.toULongLong(28, false)).toBe(dataSize);
    expect((await WavFile.open(stream)).tag().title).toBe("RF64 title");
  });

  it("round-trips multiple DISP payloads and removes all of them", async () => {
    // C++: test_wav.cpp – TestWAV::testDISPChunk
    const original = readTestDataBV("empty.wav");
    const stream = new ByteVectorStream(original);
    const text = ByteVector.fromUInt(1, false);
    text.append(ByteVector.fromString("Title\0", StringType.Latin1));
    const dib = new ByteVector(Uint8Array.of(8, 0, 0, 0, 40, 0, 0, 0));
    const wav = await WavFile.open(stream);
    expect(wav.hasDispData).toBe(false);
    wav.dispData = [text, dib];
    expect(await wav.save()).toBe(true);
    const reopened = await WavFile.open(stream);
    expect(reopened.hasDispData).toBe(true);
    expect(reopened.dispData.map(data => data.toHex().toString()))
      .toEqual([text.toHex().toString(), dib.toHex().toString()]);
    reopened.dispData = [];
    expect(await reopened.save()).toBe(true);
    expect(stream.data().equals(original)).toBe(true);
  });

  it("keeps odd-sized DISP chunks aligned when adding BEXT", async () => {
    // C++: test_wav.cpp – TestWAV::testDISPChunkOddSize
    const stream = openTestStream("empty.wav");
    const odd = ByteVector.fromUInt(1, false);
    odd.append(ByteVector.fromString("odd"));
    let file = await WavFile.open(stream);
    file.dispData = [odd];
    expect(await file.save()).toBe(true);
    file = await WavFile.open(stream);
    file.bextData = ByteVector.fromString("bext data");
    expect(await file.save()).toBe(true);
    file = await WavFile.open(stream);
    expect(file.dispData.map(value => value.data)).toEqual([odd.data]);
    expect(file.bextData.toString()).toBe("bext data");
    expect(file.chunkName(2)).toBe("DISP");
    expect(file.chunkName(3)).toBe("bext");
    expect(file.chunkOffset(3) - file.chunkOffset(2)).toBe(16);
    expect(createHash("sha256").update(stream.data().data).digest("hex"))
      .toBe("e7a758f589a5fb3e63f4a1ac134cf56571f7fac15ac705adab9369911dcd9741");
  });

  it("repairs a clobbered RF64 sentinel without changing the audio size", async () => {
    // C++: test_wav.cpp – TestWAV::testRF64SaveRepairsClobberedSize
    const bytes = readTestDataBV("rf64.wav");
    bytes.data.set(ByteVector.fromUInt(5230, false).data, 4);
    const stream = new ByteVectorStream(bytes);
    const file = await WavFile.open(stream);
    expect(file.isValid).toBe(true);
    file.infoTag.title = "Title";
    expect(await file.save()).toBe(true);
    const written = stream.data();
    expect(written.toUInt(4, false)).toBe(0xffffffff);
    expect(written.toULongLong(20, false)).toBe(BigInt(written.length - 8));
    expect(written.toULongLong(28, false)).toBe(9600n);
    expect(createHash("sha256").update(written.data).digest("hex"))
      .toBe("5678bac8065008b1d4246b05cdee3381f879aa6e11db9687f042ad1039f8bbf7");
  });

  it("reads RF64 duration from ds64 rather than trailing chunks", async () => {
    // C++: test_wav.cpp – TestWAV::testRF64Properties
    const stream = openTestStream("rf64.wav");
    const source = await WavFile.open(stream);
    await source.setChunkData("junk", ByteVector.fromSize(1000));
    const properties = (await WavFile.open(stream)).audioProperties();
    expect(properties?.lengthInMilliseconds).toBe(50);
    expect(properties?.sampleRate).toBe(48000);
    expect(properties?.channels).toBe(2);
  });

  it.each([
    ["truncated", [0xe4], "A \u0080 B"],
    ["only the code page", [0xe4, 0x04], "A € B"],
    ["country and language fields", [0xe4, 0x04, 1, 0, 9, 0, 1, 0], "A € B"],
    ["unsupported", [0xff, 0xff], "A \u0080 B"],
  ] as const)("reads a CSET with %s and rewrites it as UTF-8", async (_name, cset, expected) => {
    // C++: TestWAV::testInfoTruncatedCsetIsFormatError, testInfoCodePageOnlyCset,
    // testInfoCsetWithLanguageFields, testInfoUnsupportedCsetKeepsFields
    const stream = openTestStream("empty.wav");
    const source = await WavFile.open(stream);
    const info = ByteVector.fromString("INFOIART");
    info.append(ByteVector.fromUInt(6, false));
    info.append(new ByteVector(Uint8Array.of(0x41, 0x20, 0x80, 0x20, 0x42, 0)));
    await source.setChunkData("LIST", info);
    await source.setChunkData("CSET", new ByteVector(Uint8Array.from(cset)));
    let file = await WavFile.open(stream);
    expect(file.infoTag.artist).toBe(expected);
    expect(await file.save()).toBe(true);
    file = await WavFile.open(stream);
    expect(file.infoTag.artist).toBe(expected);
    const csetIndex = Array.from({ length: file.chunkCount }, (_, index) => index)
      .filter(index => file.chunkName(index) === "CSET");
    expect(csetIndex).toHaveLength(1);
    expect((await file.chunkData(csetIndex[0])).data)
      .toEqual(Uint8Array.of(0xe9, 0xfd, 0, 0, 0, 0, 0, 0));
    file.infoTag.artist = "";
    expect(await file.save()).toBe(true);
    // C++: testInfoSaveWithoutFieldsWritesNoCset, testInfoStripRemovesCset
    const stripped = await WavFile.open(stream);
    expect(stripped.hasInfoTag).toBe(false);
    expect(Array.from({ length: stripped.chunkCount }, (_, index) => stripped.chunkName(index)))
      .not.toContain("CSET");
  });

  it("should test PCM properties", async () => {
    // TypeScript-only test
    const stream = openTestStream("empty.wav");
    const f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    const props = f.audioProperties();
    expect(props).not.toBeNull();
    expect(props?.lengthInSeconds).toBe(3);
    expect(props?.lengthInMilliseconds).toBe(3675);
    expect(props?.bitrate).toBe(32);
    expect(props?.channels).toBe(2);
    expect(props?.sampleRate).toBe(1000);
    expect(props?.bitsPerSample).toBe(16);
    expect(props?.sampleFrames).toBe(3675);
    expect(props?.format).toBe(1);
  });

  it("should test ALAW properties", async () => {
    // TypeScript-only test
    const stream = openTestStream("alaw.wav");
    const f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    const props = f.audioProperties();
    expect(props).not.toBeNull();
    expect(props?.lengthInSeconds).toBe(3);
    expect(props?.lengthInMilliseconds).toBe(3550);
    expect(props?.bitrate).toBe(128);
    expect(props?.channels).toBe(2);
    expect(props?.sampleRate).toBe(8000);
    expect(props?.bitsPerSample).toBe(8);
    expect(props?.sampleFrames).toBe(28400);
    expect(props?.format).toBe(6);
  });

  it("should test float64 properties", async () => {
    // TypeScript-only test
    const stream = openTestStream("float64.wav");
    const f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    const props = f.audioProperties();
    expect(props).not.toBeNull();
    expect(props?.lengthInSeconds).toBe(0);
    expect(props?.lengthInMilliseconds).toBe(97);
    expect(props?.bitrate).toBe(5645);
    expect(props?.channels).toBe(2);
    expect(props?.sampleRate).toBe(44100);
    expect(props?.bitsPerSample).toBe(64);
    expect(props?.sampleFrames).toBe(4281);
    expect(props?.format).toBe(3);
  });

  it("should test float properties without fact chunk", async () => {
    // TypeScript-only test
    // Remove the fact chunk by renaming it (change 'fact' to 'fakt')
    const wavData = readTestDataBV("float64.wav");
    expect(wavData.mid(36, 4).toString()).toBe("fact");
    wavData.set(38, 0x6b); // 'k'
    const stream = new ByteVectorStream(wavData);
    const f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    const props = f.audioProperties();
    expect(props).not.toBeNull();
    expect(props?.lengthInSeconds).toBe(0);
    expect(props?.lengthInMilliseconds).toBe(97);
    expect(props?.bitrate).toBe(5645);
    expect(props?.channels).toBe(2);
    expect(props?.sampleRate).toBe(44100);
    expect(props?.bitsPerSample).toBe(64);
    expect(props?.sampleFrames).toBe(4281);
    expect(props?.format).toBe(3);
  });

  it("should test WAVE_FORMAT_EXTENSIBLE properties", async () => {
    // TypeScript-only test
    const stream = openTestStream("uint8we.wav");
    const f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    const props = f.audioProperties();
    expect(props).not.toBeNull();
    expect(props?.lengthInSeconds).toBe(2);
    expect(props?.lengthInMilliseconds).toBe(2937);
    expect(props?.bitrate).toBe(128);
    expect(props?.channels).toBe(2);
    expect(props?.sampleRate).toBe(8000);
    expect(props?.bitsPerSample).toBe(8);
    expect(props?.sampleFrames).toBe(23493);
    expect(props?.format).toBe(1);
  });

  it("should test PCM with fact chunk properties", async () => {
    // TypeScript-only test
    const stream = openTestStream("pcm_with_fact_chunk.wav");
    const f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    const props = f.audioProperties();
    expect(props).not.toBeNull();
    expect(props?.lengthInSeconds).toBe(3);
    expect(props?.lengthInMilliseconds).toBe(3675);
    expect(props?.bitrate).toBe(32);
    expect(props?.channels).toBe(2);
    expect(props?.sampleRate).toBe(1000);
    expect(props?.bitsPerSample).toBe(16);
    expect(props?.sampleFrames).toBe(3675);
    expect(props?.format).toBe(1);
  });

  it("should handle zero-size data chunk", async () => {
    // TypeScript-only test
    const stream = openTestStream("zero-size-chunk.wav");
    const f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
  });

  it("should save and re-read ID3v2 tag", async () => {
    // TypeScript-only test
    const wavData = readTestDataBV("empty.wav");
    const stream = new ByteVectorStream(wavData);
    let f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    expect(f.hasId3v2Tag).toBe(false);

    f.id3v2Tag!.title = "Title";
    f.id3v2Tag!.artist = "Artist";
    await f.save();
    expect(f.hasId3v2Tag).toBe(true);

    await stream.seek(0);
    f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    expect(f.hasId3v2Tag).toBe(true);
    expect(f.id3v2Tag?.title).toBe("Title");
    expect(f.id3v2Tag?.artist).toBe("Artist");

    f.id3v2Tag!.title = "";
    f.id3v2Tag!.artist = "";
    await f.save();
    expect(f.hasId3v2Tag).toBe(false);

    await stream.seek(0);
    f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    expect(f.hasId3v2Tag).toBe(false);
    expect(f.id3v2Tag?.title).toBe("");
    expect(f.id3v2Tag?.artist).toBe("");
  });

  it("should save ID3v2 v3 tag", async () => {
    // TypeScript-only test
    const wavData = readTestDataBV("empty.wav");
    const stream = new ByteVectorStream(wavData);
    const xxx = "X".repeat(254);

    let f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.hasId3v2Tag).toBe(false);
    f.id3v2Tag!.title = xxx;
    f.id3v2Tag!.artist = "Artist A";
    await f.save(3);
    expect(f.hasId3v2Tag).toBe(true);

    await stream.seek(0);
    f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.id3v2Tag?.header?.majorVersion).toBe(3);
    expect(f.id3v2Tag?.artist).toBe("Artist A");
    expect(f.id3v2Tag?.title).toBe(xxx);
  });

  it("should save and re-read INFO tag", async () => {
    // TypeScript-only test
    const wavData = readTestDataBV("empty.wav");
    const stream = new ByteVectorStream(wavData);
    let f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    expect(f.hasInfoTag).toBe(false);

    f.infoTag!.title = "Title";
    f.infoTag!.artist = "Artist";
    await f.save();
    expect(f.hasInfoTag).toBe(true);

    await stream.seek(0);
    f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    expect(f.hasInfoTag).toBe(true);
    expect(f.infoTag?.title).toBe("Title");
    expect(f.infoTag?.artist).toBe("Artist");

    f.infoTag!.title = "";
    f.infoTag!.artist = "";
    await f.save();
    expect(f.hasInfoTag).toBe(false);

    await stream.seek(0);
    f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    expect(f.hasInfoTag).toBe(false);
    expect(f.infoTag?.title).toBe("");
    expect(f.infoTag?.artist).toBe("");
  });

  it("should handle duplicate tags", async () => {
    // TypeScript-only test
    const stream = openTestStream("duplicate_tags.wav");
    const f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);

    // duplicate_tags.wav has duplicate ID3v2/INFO tags.
    // title() returns "Title2" if can't skip the second tag.
    expect(f.hasId3v2Tag).toBe(true);
    expect(f.id3v2Tag?.title).toBe("Title1");

    expect(f.hasInfoTag).toBe(true);
    expect(f.infoTag?.title).toBe("Title1");

    await f.save();
    expect(await f.fileLength()).toBe(15914); // UTF-8 INFO now includes a 16-byte CSET chunk.
    expect(await f.find(ByteVector.fromString("Title2"))).toBe(-1);
  });

  it("should handle infloop (fuzzed) wav file", async () => {
    // TypeScript-only test
    const stream = openTestStream("infloop.wav");
    const f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    const props = f.audioProperties();
    expect(props?.channels).toBe(1);
    expect(props?.bitrate).toBe(88);
    expect(props?.bitsPerSample).toBe(8);
    expect(props?.sampleRate).toBe(11025);
    expect(f.hasInfoTag).toBe(false);
    expect(f.hasId3v2Tag).toBe(false);
  });

  it("should handle segfault wav", async () => {
    // TypeScript-only test
    const stream = openTestStream("segfault.wav");
    const f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
  });

  it("should handle invalid chunk wav file", async () => {
    // C++: test_wav.cpp – TestWAV::testInvalidChunk
    const stream = openTestStream("invalid-chunk.wav");
    let f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.audioProperties()?.lengthInSeconds ?? 0).toBe(0);
    expect(f.hasId3v2Tag).toBe(true);

    f.id3v2Tag!.title = "Title";
    await f.save();

    // After saving, the ID3 chunk is appended after the invalid chunk.
    // On re-read, parsing stops at the invalid chunk name, so the
    // newly-appended ID3 chunk is unreachable.
    await stream.seek(0);
    f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.hasId3v2Tag).toBe(false);
  });

  it.each(["trailing APE tag", "oversized data chunk"])("saves readable WAV tags with a %s", async fixture => {
    // C++: TestWAV::testTrailingAPETagIsNotAChunk, testSaveAfterOversizedDataChunk
    const original = readTestDataBV("empty.wav");
    const source = new ByteVector(original.data);
    const ape = new ApeTag();
    ape.title = "APE Title";
    const trailing = ape.render();
    if (fixture === "trailing APE tag") {
      source.append(trailing);
    } else {
      const size = source.toUInt(40, false);
      new DataView(source.data.buffer, source.data.byteOffset).setUint32(40, size + 100, true);
    }
    const stream = new ByteVectorStream(source);
    const file = await WavFile.open(stream);
    expect(file.isValid).toBe(true);
    file.id3v2Tag!.title = "ID3v2 Title";
    file.infoTag.title = "INFO Title";
    expect(await file.save()).toBe(true);

    // Whole-file digests from the native cases at f151d86 with the validator's UTF-8 ID3 setting.
    expect(createHash("sha256").update(stream.data().data).digest("hex"))
      .toBe(fixture === "trailing APE tag"
        ? "08b7aa5aec22a93b46b4bd5487ecce35f618d00ea09e450afff370f510fc533d"
        : "2f6077c09ccf68d503165020588a46d76618d92f5b3ae8c6be97ebce7a61a7c9");
    const decoded = await WavFile.open(stream);
    expect(decoded.id3v2Tag?.title).toBe("ID3v2 Title");
    expect(decoded.infoTag.title).toBe("INFO Title");
    expect(decoded.audioProperties()?.lengthInMilliseconds)
      .toBe((await WavFile.open(new ByteVectorStream(original))).audioProperties()?.lengthInMilliseconds);
    if (fixture === "trailing APE tag") {
      expect(stream.data().mid(stream.data().length - trailing.length).equals(trailing)).toBe(true);
    }
  });

  it("should read and write BEXT chunk", async () => {
    // C++: test_wav.cpp – TestWAV::testBEXTTag
    const origData = readTestDataBV("empty.wav");
    const stream = new ByteVectorStream(origData);

    let f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    expect(f.hasBextData).toBe(false);
    expect(f.bextData.isEmpty).toBe(true);

    f.bextData = ByteVector.fromString("test bext data", StringType.Latin1);
    await f.save();
    expect(f.hasBextData).toBe(true);

    await stream.seek(0);
    f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    expect(f.hasBextData).toBe(true);
    expect(f.bextData.equals(ByteVector.fromString("test bext data", StringType.Latin1))).toBe(true);

    f.bextData = ByteVector.fromSize(0);
    await f.save();
    expect(f.hasBextData).toBe(false);

    await stream.seek(0);
    f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    expect(f.hasBextData).toBe(false);
    expect(f.bextData.isEmpty).toBe(true);

    // File without BEXT should be byte-identical to original
    await stream.seek(0);
    const finalData = await stream.readBlock(await stream.length());
    expect(finalData.equals(origData)).toBe(true);
  });

  it("should preserve other tags when writing BEXT chunk", async () => {
    // C++: test_wav.cpp – TestWAV::testBEXTTagWithOtherTags
    const stream = new ByteVectorStream(readTestDataBV("empty.wav"));

    let f = await WavFile.open(stream, true, ReadStyle.Average);
    f.id3v2Tag!.title = "ID3v2 Title";
    f.infoTag.title = "INFO Title";
    f.bextData = ByteVector.fromString("bext payload", StringType.Latin1);
    await f.save();

    await stream.seek(0);
    f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.hasId3v2Tag).toBe(true);
    expect(f.hasInfoTag).toBe(true);
    expect(f.hasBextData).toBe(true);
    expect(f.id3v2Tag?.title).toBe("ID3v2 Title");
    expect(f.infoTag.title).toBe("INFO Title");
    expect(f.bextData.equals(ByteVector.fromString("bext payload", StringType.Latin1))).toBe(true);
  });

  it("should read and write iXML chunk", async () => {
    // C++: test_wav.cpp – TestWAV::testiXMLTag
    const origData = readTestDataBV("empty.wav");
    const stream = new ByteVectorStream(origData);

    let f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    expect(f.hasiXMLData).toBe(false);
    expect(f.iXMLData).toBe("");

    f.iXMLData = "<BWFXML><IXML_VERSION>1.0</IXML_VERSION></BWFXML>";
    await f.save();
    expect(f.hasiXMLData).toBe(true);

    await stream.seek(0);
    f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    expect(f.hasiXMLData).toBe(true);
    expect(f.iXMLData).toBe("<BWFXML><IXML_VERSION>1.0</IXML_VERSION></BWFXML>");

    f.iXMLData = "";
    await f.save();
    expect(f.hasiXMLData).toBe(false);

    await stream.seek(0);
    f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    expect(f.hasiXMLData).toBe(false);
    expect(f.iXMLData).toBe("");

    // File without iXML should be byte-identical to original
    await stream.seek(0);
    const finalData = await stream.readBlock(await stream.length());
    expect(finalData.equals(origData)).toBe(true);
  });

  it("should preserve other tags when writing iXML chunk", async () => {
    // C++: test_wav.cpp – TestWAV::testiXMLTagWithOtherTags
    const stream = new ByteVectorStream(readTestDataBV("empty.wav"));

    let f = await WavFile.open(stream, true, ReadStyle.Average);
    f.id3v2Tag!.title = "ID3v2 Title";
    f.iXMLData = "<BWFXML><SCENE>1</SCENE></BWFXML>";
    f.bextData = ByteVector.fromString("bext data", StringType.Latin1);
    await f.save();

    await stream.seek(0);
    f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.hasId3v2Tag).toBe(true);
    expect(f.hasiXMLData).toBe(true);
    expect(f.hasBextData).toBe(true);
    expect(f.id3v2Tag?.title).toBe("ID3v2 Title");
    expect(f.iXMLData).toBe("<BWFXML><SCENE>1</SCENE></BWFXML>");
    expect(f.bextData.equals(ByteVector.fromString("bext data", StringType.Latin1))).toBe(true);

    f.iXMLData = "";
    f.bextData = ByteVector.fromSize(0);
    f.strip();
    await f.save();

    await stream.seek(0);
    f = await WavFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    expect(f.hasId3v2Tag).toBe(false);
    expect(f.hasiXMLData).toBe(false);
    expect(f.iXMLData).toBe("");
    expect(f.hasBextData).toBe(false);
    expect(f.bextData.isEmpty).toBe(true);

    // File with all data removed should be byte-identical to original
    await stream.seek(0);
    const origData = readTestDataBV("empty.wav");
    const finalData = await stream.readBlock(await stream.length());
    expect(finalData.equals(origData)).toBe(true);
  });
});

