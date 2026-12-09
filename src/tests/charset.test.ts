/** @packageDocumentation Native-compatible WAV INFO and ID3v1 code-page tests. */
import { describe, expect, it } from "vitest";
import { ByteVector, StringType } from "../byteVector.js";
import { ID3v1Tag } from "../mpeg/id3v1/id3v1Tag.js";
import { RiffInfoTag } from "../riff/infoTag.js";
import { WavFile, WavTagTypes } from "../riff/wav/wavFile.js";
import { ByteVectorStream } from "../toolkit/byteVectorStream.js";
import { CodePage, codePageForType, decode, encode, typeForCodePage } from "../toolkit/charset.js";
import { readTestDataBV } from "./testHelper.js";

/** Constructs a valid text-only RIFF INFO field with the specified bytes. */
function infoPayload(bytes: number[]): ByteVector {
  const result = ByteVector.fromString("INFOINAM", StringType.Latin1);
  result.append(ByteVector.fromUInt(bytes.length + 1, false));
  result.append(new ByteVector(Uint8Array.from([...bytes, 0])));
  if (bytes.length % 2 === 0) result.append(0);
  return result;
}

/** Add INFO, followed by optional CSET chunks, to a copy of a valid WAV. */
async function wavWithTitle(bytes: number[], declarations: number[][]): Promise<ByteVectorStream> {
  const stream = new ByteVectorStream(readTestDataBV("empty.wav"));
  const wav = await WavFile.open(stream);
  await wav.setChunkData("LIST", infoPayload(bytes), false);
  for (const declaration of declarations) {
    await wav.setChunkData("CSET", new ByteVector(Uint8Array.from(declaration)), false);
  }
  return stream;
}

describe("WAV INFO code pages", () => {
  it("defaults to Latin1 and writes UTF-8 followed by the CSET declaration", async () => {
    // C++: TestWAV::testInfoLatin1Default and testInfoLatin1SaveAsUtf8 in test_wav.cpp.
    const stream = await wavWithTitle([0x43, 0x61, 0x66, 0xe9], []);
    const wav = await WavFile.open(stream);
    expect(wav.infoTag.title).toBe("Café");
    expect(await wav.save()).toBe(true);
    const reopened = await WavFile.open(stream);
    expect(reopened.infoTag.title).toBe("Café");
    const i = Array.from({ length: reopened.chunkCount }, (_, n) => n).find(n => reopened.chunkName(n) === "CSET");
    expect(i).not.toBeUndefined();
    expect((await reopened.chunkData(i!)).data).toEqual(Uint8Array.of(0xe9, 0xfd, 0, 0, 0, 0, 0, 0));
    reopened.strip(WavTagTypes.Info);
    expect(await reopened.save()).toBe(true);
    const stripped = await WavFile.open(stream);
    expect(stripped.hasInfoTag).toBe(false);
    expect(Array.from({ length: stripped.chunkCount }, (_, n) => stripped.chunkName(n))).not.toContain("CSET");
  });

  it("uses the first valid CSET even when it follows INFO", async () => {
    // C++: TestWAV::testInfoCodePageOnlyCset and duplicate CSET cases in test_wav.cpp.
    const stream = await wavWithTitle([0x80], [[1], [0xe4, 4], [0xe9, 0xfd]]);
    const wav = await WavFile.open(stream);
    expect(wav.infoTag.title).toBe("€");
  });

  it("accepts an assumed page only when undeclared and honors explicit handlers", async () => {
    // C++: TestWAV assumed-page and custom-handler tests in test_wav.cpp.
    const first = RiffInfoTag.assumedCodePage();
    try {
      RiffInfoTag.setAssumedCodePage(CodePage.Windows1252);
      RiffInfoTag.setAssumedCodePage(65534);
      expect(RiffInfoTag.assumedCodePage()).toBe(CodePage.Windows1252);
      expect((await WavFile.open(await wavWithTitle([0x80], []))).infoTag.title).toBe("€");
      expect((await WavFile.open(await wavWithTitle([0x80], [[0, 0]]))).infoTag.title).toBe("€");
      expect((await WavFile.open(await wavWithTitle([0x80], [[0xfe, 0xff]]))).infoTag.title).toBe("\u0080");
      RiffInfoTag.setAssumedCodePage(CodePage.UTF8);
      expect((await WavFile.open(await wavWithTitle([0xc3, 0xa9], []))).infoTag.title).toBe("é");
      RiffInfoTag.setStringHandler({ parse: () => "override", render: text => encode(text, CodePage.UTF8) });
      expect((await WavFile.open(await wavWithTitle([0x80], [[0xe4, 4]]))).infoTag.title).toBe("override");
      RiffInfoTag.setStringHandler(null);
      expect((await WavFile.open(await wavWithTitle([0x80], [[0xe4, 4]]))).infoTag.title).toBe("€");
    } finally {
      RiffInfoTag.setAssumedCodePage(first);
      RiffInfoTag.setStringHandler(null);
    }
  });
});

describe("ID3v1 code pages", () => {
  it("looks up, decodes, and renders a tag with an explicit or assumed code page", async () => {
    // C++: TestID3v1 assumed, constructor, unsupported, comment, and handler cases in test_id3v1.cpp.
    const raw = new ID3v1Tag(CodePage.Windows1252);
    raw.title = " € ";
    raw.comment = "Café €";
    raw.track = 2;
    const bytes = raw.render();
    expect(bytes.get(4)).toBe(0x80);
    const input = new ByteVectorStream(bytes);
    const first = ID3v1Tag.assumedCodePage();
    try {
      ID3v1Tag.setAssumedCodePage(0);
      expect((await ID3v1Tag.readFrom(input, 0)).title).toBe("\u0080");
      expect((await ID3v1Tag.readFrom(input, 0, CodePage.Windows1252)).title).toBe("€");
      ID3v1Tag.setAssumedCodePage(CodePage.Windows1252);
      ID3v1Tag.setAssumedCodePage(65534);
      const found = await ID3v1Tag.readFrom(input, 0, 65534);
      expect(found.title).toBe("€");
      expect(found.comment).toBe("Café €");
      expect(found.track).toBe(2);
      expect(found.render().get(3)).toBe(0x80);
      ID3v1Tag.setStringHandler({ parse: () => "override", render: text => encode(text, CodePage.UTF8) });
      expect((await ID3v1Tag.readFrom(input, 0, CodePage.Latin1)).title).toBe("override");
    } finally {
      ID3v1Tag.setAssumedCodePage(first);
      ID3v1Tag.setStringHandler(null);
    }
  });

  it("uses exact single-byte mappings including DOS and EBCDIC pages", () => {
    expect(typeForCodePage(0)).toBeUndefined();
    expect(typeForCodePage(437)).toBe(CodePage.OEM437);
    expect(codePageForType(CodePage.EBCDIC037)).toBe(37);
    expect(decode(new ByteVector(Uint8Array.of(0x82, 0)), CodePage.OEM437)).toBe("é");
    expect(encode("A", CodePage.EBCDIC037).data).toEqual(Uint8Array.of(0xc1));
    expect(encode("漢", CodePage.Windows1252).data).toEqual(Uint8Array.of(0x3f));
  });
});

it("substitutes question marks for text Latin1 cannot represent", () => {
  // C++: TestID3v1::testRenderLatin1Substitutes, test_id3v1.cpp (upstream 66a523d6).
  const expected = Uint8Array.of(65, 32, 63, 32, 66);
  expect(encode("A Я B", CodePage.Latin1).data).toEqual(expected);
  const fresh = new ID3v1Tag();
  fresh.artist = "A Я B";
  expect(fresh.render().mid(33, 5).data).toEqual(expected);
});

it("falls back per field only for assumed UTF-8", async () => {
  // C++: TestWAV::testInfoAssumedUtf8FallsBackToLatin1 (upstream 3bce7df0).
  const saved = RiffInfoTag.assumedCodePage();
  const title = [0xa9, 0x20, 0x32, 0x30, 0x31, 0x39, 0x20, 0x42, 0x4f, 0x4f, 0x4d];
  try {
    RiffInfoTag.setAssumedCodePage(CodePage.UTF8);
    expect((await WavFile.open(await wavWithTitle(title, []))).infoTag.title).toBe("© 2019 BOOM");
    expect((await WavFile.open(await wavWithTitle([0xc3, 0xa9], []))).infoTag.title).toBe("é");
    expect((await WavFile.open(await wavWithTitle(title, [[0xe9, 0xfd]]))).infoTag.title).toBe("");
  } finally {
    RiffInfoTag.setAssumedCodePage(saved);
  }
});
