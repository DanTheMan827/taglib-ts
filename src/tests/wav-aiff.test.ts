import { AiffNativeTag } from "../riff/aiff/aiffNativeTag.js";
import { AiffFile } from "../riff/aiff/aiffFile.js";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { FileRef } from "../fileRef.js";
import { PropertyMap } from "../toolkit/propertyMap.js";
import { WavFile } from "../riff/wav/wavFile.js";
import { ByteVector, StringType } from "../byteVector.js";
import { ByteVectorStream } from "../toolkit/byteVectorStream.js";
import { ReadStyle } from "../toolkit/types.js";
import { openTestStream, readTestDataBV } from "./testHelper.js";

describe("WAV", () => {
  it.each([["RF64", true], ["BW64", true], ["XX64", false]] as const)(
    "recognizes the %s WAVE signature by content",
    async (magic, supported) => {
      // C++: test_wav.cpp – TestWAV::testRF64IsSupported
      const data = readTestDataBV("rf64.wav");
      data.data.set(new TextEncoder().encode(magic));
      const ref = await FileRef.fromByteArray(data.data, "sample.unknown");
      expect(ref.file() instanceof WavFile).toBe(supported);
      expect(ref.isValid).toBe(supported);
    },
  );

  it("uses the RF64 audio size from ds64, excluding a following chunk", async () => {
    // C++: test_wav.cpp – TestWAV::testRF64Properties
    const data = readTestDataBV("rf64.wav");
    data.append(ByteVector.fromString("junk", StringType.Latin1));
    data.append(ByteVector.fromUInt(1000, false));
    data.append(new ByteVector(new Uint8Array(1000)));
    const file = await WavFile.open(new ByteVectorStream(data));
    expect(file.isValid).toBe(true);
    expect(file.audioProperties()).toMatchObject({ lengthInMilliseconds: 50, sampleRate: 48000, channels: 2 });
  });

  it("reports the full audio extent for an RF64 stream above 4 GiB", async () => {
    // TypeScript-only test; the same header and sparse length were read by native 3ace0483.
    const audioSize = 5 * 1024 ** 3;
    const header = readTestDataBV("rf64.wav").mid(0, 80);
    const sizes = new DataView(header.data.buffer, header.data.byteOffset, header.data.byteLength);
    sizes.setBigUint64(20, BigInt(audioSize + 72), true);
    sizes.setBigUint64(28, BigInt(audioSize), true);
    sizes.setBigUint64(36, BigInt(audioSize / 4), true);
    class SparseWave extends ByteVectorStream {
      override async length(): Promise<number> { return audioSize + 80; }
    }

    const file = await WavFile.open(new SparseWave(header));
    const dataIndex = Array.from({ length: file.chunkCount }, (_, i) => i).find(i => file.chunkName(i) === "data");
    expect(dataIndex).toBeDefined();
    expect(file.chunkDataSize(dataIndex!)).toBe(0xffffffff);
    expect(file.chunkDataSize64(dataIndex!)).toBe(audioSize);
    expect(file.audioProperties()).toMatchObject({ lengthInMilliseconds: 27962027, bitrate: 1536 });
  });

  it.each([
    [false, "670f6a39f44e842dcedeb776c52d170199a512b71227c3dcb32ba4de8c309ac6"],
    [true, "5678bac8065008b1d4246b05cdee3381f879aa6e11db9687f042ad1039f8bbf7"],
  ] as const)("writes RF64 metadata with the correct sentinel (repair: %s)", async (repair, nativeDigest) => {
    // C++: test_wav.cpp – TestWAV::testRF64Save and testRF64SaveRepairsClobberedSize
    const data = readTestDataBV("rf64.wav");
    if (repair) data.data.set(ByteVector.fromUInt(5230, false).data, 4);
    const stream = new ByteVectorStream(data);
    const file = await WavFile.open(stream);
    expect(file.isValid).toBe(true);
    if (repair) {
      file.infoTag.title = "Title";
    } else {
      const props = new PropertyMap();
      props.replace("TITLE", ["Title"]);
      props.replace("ARTIST", ["Artist"]);
      expect(file.setProperties(props).size).toBe(0);
    }
    expect(await file.save()).toBe(true);
    const written = stream.data();
    expect(written.length).toBeGreaterThan(data.length);
    expect(written.toUInt(4, false)).toBe(0xffffffff);
    expect(written.toULongLong(20, false)).toBe(BigInt(written.length - 8));
    expect(written.toULongLong(28, false)).toBe(9600n);
    expect(createHash("sha256").update(written.data).digest("hex")).toBe(nativeDigest);

    const reopened = await WavFile.open(stream);
    expect(reopened.isValid).toBe(true);
    expect(reopened.tag().title).toBe("Title");
    if (!repair) expect(reopened.tag().artist).toBe("Artist");
    expect(reopened.audioProperties()?.lengthInMilliseconds).toBe(50);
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
    expect(await f.fileLength()).toBe(15914);
    expect(createHash("sha256").update(stream.data().data).digest("hex"))
      .toBe("c8b7524e7c57794e1fcff4cdbea2dd7f47b9b28c14285798266ccf91ff36f1ca");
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


describe("WAV display chunks", () => {
  it("preserves existing positions and rewrites the ordered raw list only when asked", async () => {
    // C++: TestWAV's DISP cases in test_wav.cpp (upstream 36c73e88).
    const stream = new ByteVectorStream(readTestDataBV("empty.wav"));
    let file = await WavFile.open(stream);
    expect(file.hasDISPData).toBe(false);
    const text = new ByteVector(Uint8Array.of(1, 0, 0, 0, 65, 0));
    const second = new ByteVector(Uint8Array.of(13, 0, 0, 0, 66, 0, 0, 0));
    await file.setChunkData("DISP", text, false);
    await file.setChunkData("JUNK", ByteVector.fromString("marker"), false);
    await file.setChunkData("DISP", second, false);
    file = await WavFile.open(stream);
    const before = stream.data().data.slice();
    expect(file.hasDISPData).toBe(true);
    expect(file.dispData.map(v => v.data)).toEqual([text.data, second.data]);
    expect(await file.save()).toBe(true);
    expect(stream.data().data).toEqual(before);

    file.dispData = [new ByteVector(), text, second];
    expect(await file.save()).toBe(true);
    file = await WavFile.open(stream);
    expect(file.dispData.map(v => v.data)).toEqual([new Uint8Array(), text.data, second.data]);
    const chunks = Array.from({ length: file.chunkCount }, (_, i) => file.chunkName(i));
    expect(chunks.slice(-4)).toEqual(["DISP", "JUNK", "DISP", "DISP"]);
    file.dispData = [second];
    expect(await file.save()).toBe(true);
    file = await WavFile.open(stream);
    expect(file.dispData[0].data).toEqual(second.data);
    expect(file.dispData).toHaveLength(1);
    file.dispData = [];
    expect(await file.save()).toBe(true);
    expect((await WavFile.open(stream)).hasDISPData).toBe(false);
  });
});

it("retains trailing APE metadata outside the RIFF chunks when appending WAV tags", async () => {
  // C++: TestWAV::testTrailingAPETagIsNotAChunk (upstream 96c78933).
  const { ApeTag } = await import("../ape/apeTag.js");
  const ape = new ApeTag();
  ape.title = "APE Title";
  const trailing = ape.render();
  const data = readTestDataBV("empty.wav");
  data.append(trailing);
  const stream = new ByteVectorStream(data);
  const wav = await WavFile.open(stream);
  wav.id3v2Tag!.title = "ID3v2 Title";
  wav.infoTag.title = "INFO Title";
  expect(await wav.save()).toBe(true);
  const result = stream.data();
  expect(result.mid(result.length - trailing.length).equals(trailing)).toBe(true);
  expect(result.toUInt(4,false)).toBe(result.length - trailing.length - 8);
  const read = await WavFile.open(stream);
  expect(read.id3v2Tag!.title).toBe("ID3v2 Title");
  expect(read.infoTag.title).toBe("INFO Title");
});

it("repairs an overstated final WAV audio size before appending tags", async () => {
  // C++: TestWAV::testSaveAfterOversizedDataChunk (upstream 96c78933).
  const data = readTestDataBV("empty.wav");
  const actualSize = data.toUInt(40,false);
  data.data.set(ByteVector.fromUInt(actualSize + 100,false).data,40);
  const stream = new ByteVectorStream(data);
  const wav = await WavFile.open(stream);
  const length = wav.audioProperties()!.lengthInMilliseconds;
  wav.id3v2Tag!.title = "ID3v2 Title";
  wav.infoTag.title = "INFO Title";
  expect(await wav.save()).toBe(true);
  const reopened = await WavFile.open(stream);
  expect(reopened.id3v2Tag!.title).toBe("ID3v2 Title");
  expect(reopened.infoTag.title).toBe("INFO Title");
  expect(reopened.audioProperties()!.lengthInMilliseconds).toBe(length);
  expect(stream.data().toUInt(40,false)).toBe(actualSize);
});

describe("Native AIFF text", () => {
  it("reads the first native chunks and keeps the ID3v2 and native tag APIs separate", async () => {
    // C++: TestAIFF::testNativeFields (upstream ba4eba9d).
    const stream = new ByteVectorStream(readTestDataBV("empty.aiff"));
    const initial = await AiffFile.open(stream);
    await initial.setChunkData("NAME",new ByteVector(Uint8Array.of(67,97,102,0x8e)),false);
    await initial.setChunkData("NAME",ByteVector.fromString("duplicate"),false);
    await initial.setChunkData("AUTH",ByteVector.fromString("Author"),false);
    await initial.setChunkData("(c) ",ByteVector.fromString("Copyright"),false);
    await initial.setChunkData("ANNO",ByteVector.fromString("Annotation"),false);
    const file = await AiffFile.open(stream);
    expect(file.hasNativeTag).toBe(true);
    expect(file.nativeTag.title).toBe("Café");
    expect(file.nativeTag.artist).toBe("Author");
    expect(file.nativeTag.comment).toBe("Annotation");
    expect(file.nativeTag.properties().get("COPYRIGHT")).toEqual(["Copyright"]);
    expect(file.tag()?.title).toBe("");
  });

  it("writes Mac Roman and allows an explicit UTF-8 code page", async () => {
    // C++: TestAIFF::testSaveNativeFields, testNativeMacRomanWrite, testNativeCodePageOverride.
    const stream = new ByteVectorStream(readTestDataBV("empty.aiff"));
    const file = await AiffFile.open(stream);
    file.nativeTag.title = "Café";
    file.nativeTag.artist = "Author";
    file.nativeTag.comment = "Remark";
    file.nativeTag.setFieldText("(c) ","Rights");
    expect(await file.save()).toBe(true);
    const reopened = await AiffFile.open(stream);
    const indices = Array.from({ length:reopened.chunkCount },(_,i)=>i);
    const name = indices.find(i=>reopened.chunkName(i)==="NAME")!;
    expect((await reopened.chunkData(name)).data).toEqual(Uint8Array.of(67,97,102,0x8e));
    expect(reopened.nativeTag.title).toBe("Café");
    expect(reopened.nativeTag.properties().get("COPYRIGHT")).toEqual(["Rights"]);
    reopened.nativeTag.removeField("NAME");
    reopened.nativeTag.removeField("AUTH");
    reopened.nativeTag.removeField("ANNO");
    reopened.nativeTag.removeField("(c) ");
    expect(await reopened.save()).toBe(true);
    expect((await AiffFile.open(stream)).hasNativeTag).toBe(false);
    const previous = AiffNativeTag.assumedCodePage();
    try {
      AiffNativeTag.setAssumedCodePage(65001);
      AiffNativeTag.setAssumedCodePage(65534);
      expect(AiffNativeTag.assumedCodePage()).toBe(65001);
      const converted = await AiffFile.open(stream);
      converted.nativeTag.title = "日本語";
      expect(await converted.save()).toBe(true);
      expect((await AiffFile.open(stream)).nativeTag.title).toBe("日本語");
    } finally {
      AiffNativeTag.setAssumedCodePage(previous);
    }
  });
});
