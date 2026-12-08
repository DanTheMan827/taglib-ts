import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { openTestStream, reuseTestStream } from "./testHelper.js";
import { AiffNativeTag } from "../riff/aiff/aiffNativeTag.js";
import { AiffFile } from "../riff/aiff/aiffFile";
import { ReadStyle } from "../toolkit/types";
import { ByteVector } from "../byteVector.js";
import { Id3v2Tag } from "../mpeg/id3v2/id3v2Tag.js";

describe("AIFF", () => {
  it("reads the historical text chunks separately from ID3v2", async () => {
    // C++: test_aiff.cpp – TestAIFF::testNativeFields
    const file = await AiffFile.open(openTestStream("alaw.aifc"));
    expect(file.hasNativeTag).toBe(true);
    expect(file.nativeTag.title).toBe("woodblock");
    expect(file.nativeTag.artist).toBe("Prosonus");
    expect(file.nativeTag.properties().get("COPYRIGHT")).toEqual(["Copyright 1991, Prosonus"]);
    expect(file.tag()?.title).toBe("");
  });

  it("writes native AIFF chunks byte for byte without inserting ID3v2", async () => {
    // C++: test_aiff.cpp – TestAIFF::testSaveNativeFields
    const stream = openTestStream("empty.aiff");
    let file = await AiffFile.open(stream);
    file.nativeTag.title = "TitleXXX";
    file.nativeTag.artist = "Artist XXX";
    file.nativeTag.setFieldText("(c) ", "Copyright XXX");
    file.nativeTag.comment = "Comment XXX";
    expect(await file.save()).toBe(true);
    expect(createHash("sha256").update(stream.data().data).digest("hex"))
      .toBe("6599434aeb88d3400b35a623c9a1719cf51485dfa0a73cdecc37d2b3adcffad9");
    file = await AiffFile.open(stream);
    expect(file.hasId3v2Tag).toBe(false);
    expect(file.nativeTag.properties().get("COPYRIGHT")).toEqual(["Copyright XXX"]);
    file.nativeTag.title = "";
    expect(await file.save()).toBe(true);
    file = await AiffFile.open(stream);
    expect(file.nativeTag.title).toBe("");
    expect(file.nativeTag.artist).toBe("Artist XXX");
  });

  it("writes Mac Roman and reads it back", async () => {
    // C++: test_aiff.cpp – TestAIFF::testNativeMacRomanWrite
    const stream = openTestStream("empty.aiff");
    const file = await AiffFile.open(stream);
    file.nativeTag.title = "Café";
    expect(await file.save()).toBe(true);
    const reopened = await AiffFile.open(stream);
    const name = Array.from({ length: reopened.chunkCount }, (_, i) => i)
      .find(i => reopened.chunkName(i) === "NAME")!;
    expect((await reopened.chunkData(name)).data).toEqual(Uint8Array.of(0x43, 0x61, 0x66, 0x8e));
    expect(reopened.nativeTag.title).toBe("Café");
  });

  it("allows an explicit native code page", async () => {
    // C++: test_aiff.cpp – TestAIFF::testNativeCodePageOverride
    const initial = AiffNativeTag.assumedCodePage;
    try {
      AiffNativeTag.assumedCodePage = 65001;
      const stream = openTestStream("empty.aiff");
      const file = await AiffFile.open(stream);
      file.nativeTag.title = "Café";
      expect(await file.save()).toBe(true);
      expect((await AiffFile.open(stream)).nativeTag.title).toBe("Café");
    } finally {
      AiffNativeTag.assumedCodePage = initial;
    }
  });

  it("should test aiff properties", async () => {
    // C++: test_aiff.cpp – TestAIFF::testAiffProperties
    const stream = openTestStream("empty.aiff");
    const f = await AiffFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    const props = f.audioProperties();
    expect(props).not.toBeNull();
    expect(props?.lengthInSeconds).toBe(0);
    expect(props?.lengthInMilliseconds).toBe(67);
    expect(props?.bitrate).toBe(706);
    expect(props?.sampleRate).toBe(44100);
    expect(props?.channels).toBe(1);
    expect(props?.bitsPerSample).toBe(16);
    expect(props?.sampleFrames).toBe(2941);
    expect(props?.isAifc).toBe(false);
  });

  it("should test aiffc properties", async () => {
    // C++: test_aiff.cpp – TestAIFF::testAiffCProperties
    const stream = openTestStream("alaw.aifc");
    const f = await AiffFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    const props = f.audioProperties();
    expect(props).not.toBeNull();
    expect(props?.lengthInSeconds).toBe(0);
    expect(props?.lengthInMilliseconds).toBe(37);
    expect(props?.bitrate).toBe(355);
    expect(props?.sampleRate).toBe(44100);
    expect(props?.channels).toBe(1);
    expect(props?.bitsPerSample).toBe(16);
    expect(props?.sampleFrames).toBe(1622);
    expect(props?.isAifc).toBe(true);
    expect(props?.compressionType).toBe("ALAW");
    expect(props?.compressionName).toBe("SGI CCITT G.711 A-law");
  });

  it("should test saving ID3v2 tag", async () => {
    // C++: test_aiff.cpp – TestAIFF::testSaveID3v2
    const stream = openTestStream("empty.aiff");
    await reuseTestStream(stream, async () => {
      const f = await AiffFile.open(stream, true, ReadStyle.Average);
      expect(f.isValid).toBe(true);
      expect(f.id3v2Tag?.isEmpty).toBe(true);
      f.tag()!.title = "TitleXXX";
      await f.save();
      expect(f.id3v2Tag?.isEmpty).toBe(false);
    });

    await reuseTestStream(stream, async () => {
      const f = await AiffFile.open(stream, true, ReadStyle.Average);
      expect(f.isValid).toBe(true);
      expect(f.id3v2Tag?.isEmpty).toBe(false);
      expect(f.tag()?.title).toBe("TitleXXX");
      f.tag()!.title = "";
      await f.save();
      expect(f.id3v2Tag?.isEmpty).toBe(true);
    });

    await reuseTestStream(stream, async () => {
      const f = await AiffFile.open(stream, true, ReadStyle.Average);
      expect(f.isValid).toBe(true);
      expect(f.id3v2Tag?.isEmpty).toBe(true);
    });
  });

  it("should test saving ID3v2 v3 tag", async () => {
    // C++: test_aiff.cpp – TestAIFF::testSaveID3v23
    const stream = openTestStream("empty.aiff");
    const xxx = "X".repeat(254);

    await reuseTestStream(stream, async () => {
      const f = await AiffFile.open(stream, true, ReadStyle.Average);
      expect(f.isValid).toBe(true);
      f.tag()!.title = xxx;
      f.tag()!.artist = "Artist A";
      await f.save(3);
    });

    await reuseTestStream(stream, async () => {
      const f = await AiffFile.open(stream, true, ReadStyle.Average);
      expect(f.isValid).toBe(true);
      expect(f.tag()).toBeInstanceOf(Id3v2Tag);
      const tag = f.tag() as Id3v2Tag;
      expect(tag.header.majorVersion).toBe(3);
      expect(tag.artist).toBe("Artist A");
      expect(tag.title).toBe(xxx);
    });
  });

  it("should handle duplicate ID3v2 tags", async () => {
    // C++: test_aiff.cpp – TestAIFF::testDuplicateID3v2
    const stream = openTestStream("duplicate_id3v2.aiff");

    // duplicate_id3v2.aiff has duplicate ID3v2 tag chunks.
    // title() returns "Title2" if can't skip the second tag.
    const f = await AiffFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    expect(f.tag()?.isEmpty).toBe(false);
    expect(f.tag()?.title).toBe("Title1");
    await f.save();

    expect(await f.fileLength()).toBe(7030);
    expect(await f.find(ByteVector.fromString("Title2"))).toBe(-1);
  });

  it("should handle segfault aif", async () => {
    // C++: test_aiff.cpp – TestAIFF::testFuzzedFile1
    const stream = openTestStream("segfault.aif");
    const f = await AiffFile.open(stream, true, ReadStyle.Average);
    expect(f).toBeDefined();
    expect(f.isValid).toBe(true);
  });

  it("should handle excessive alloc aif", async () => {
    // C++: test_aiff.cpp – TestAIFF::testFuzzedFile2
    const stream = openTestStream("excessive_alloc.aif");
    const f = await AiffFile.open(stream, true, ReadStyle.Average);
    expect(f).toBeDefined();
    expect(f.isValid).toBe(true);
  });

  it("should read noise aif file", async () => {
    // TypeScript-only test
    const stream = openTestStream("noise.aif");
    const f = await AiffFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
  });

  it("should read noise_odd aif file", async () => {
    // TypeScript-only test
    const stream = openTestStream("noise_odd.aif");
    const f = await AiffFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
  });

  it("should read duplicate_id3v2 aiff file", async () => {
    // TypeScript-only test
    const stream = openTestStream("duplicate_id3v2.aiff");
    const f = await AiffFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
  });
});
