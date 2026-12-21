import { createHash } from "node:crypto";
import { ByteVector } from "../byteVector.js";
import { fitsMp4AtomBounds, Mp4Atom, Mp4Atoms } from "../mp4/mp4Atoms.js";
import { renderAtom, updateParentSizes } from "../mp4/mp4AtomHelpers.js";
import { describe, expect, it, vi } from "vitest";
import { Mp4CoverArtFormat, Mp4Item } from "../mp4/mp4Tag.js";
import { NeroChapters } from "../mp4/mp4NeroChapters.js";
import { Mp4File } from "../mp4/mp4File.js";
import { Mp4Codec } from "../mp4/mp4Properties.js";
import type { Mp4Chapter } from "../mp4/mp4Chapter.js";
import { Mp4ChapterHolder, chaptersEqual } from "../mp4/mp4Chapter.js";
import type { IOStream } from "../toolkit/ioStream.js";
import { ByteVectorStream } from "../toolkit/byteVectorStream.js";
import { ReadStyle } from "../toolkit/types.js";
import { PropertyMap } from "../toolkit/propertyMap.js";
import { openTestStream, readTestData } from "./testHelper.js";

/** Casts `null` to `IOStream` for use in mock holders that never touch the stream. */
const NULL_STREAM = null as unknown as IOStream;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function openMp4File(
  filename: string,
  readProperties = true,
  readStyle = ReadStyle.Average,
): Promise<Mp4File> {
  const stream = openTestStream(filename);
  return await Mp4File.open(stream, readProperties, readStyle);
}

/** Opens a mutable in-memory copy of a test file. */
function openMutableMp4Stream(filename: string): ByteVectorStream {
  return new ByteVectorStream(readTestData(filename));
}

async function openMutableMp4File(filename: string): Promise<{ file: Mp4File; stream: ByteVectorStream }> {
  const stream = openMutableMp4Stream(filename);
  const file = await Mp4File.open(stream);
  return { file, stream };
}

/** Expand a regular movie header to version 1 without changing its other fields. */
function withMvhdVersion1(data: ByteVector, moovOffset: number, mvhdOffset: number): ByteVector {
  const mvhd = data.mid(mvhdOffset, 108);
  const result = data.mid(0, moovOffset);
  const time = ByteVector.fromLongLong(0xe744e200n);
  result.append(ByteVector.fromUInt(data.toUInt(moovOffset) + 12));
  result.append(data.mid(moovOffset + 4, mvhdOffset - moovOffset - 4));
  result.append(ByteVector.fromUInt(120));
  result.append(ByteVector.fromString("mvhd\x01\x00\x00\x00"));
  result.append(time);
  result.append(time);
  result.append(mvhd.mid(20, 4));
  result.append(ByteVector.fromLongLong(BigInt(mvhd.toUInt(24))));
  result.append(mvhd.mid(28));
  result.append(data.mid(mvhdOffset + 108));
  return result;
}

/** Expand the movie and (optionally) its user-data header without moving media. */
function noTagsWith64BitMoov(removeUdta: boolean): ByteVector {
  const data = ByteVector.fromByteArray(readTestData("no-tags.m4a"));
  expect(data.length).toBe(2898);
  expect(data.mid(1497, 8).data).toEqual(Uint8Array.from([0, 0, 5, 8, 109, 111, 111, 118]));
  expect(data.mid(2777, 8).data).toEqual(Uint8Array.from([0, 0, 0, 8, 117, 100, 116, 97]));
  const result = data.mid(0, 1497);
  result.append(ByteVector.fromUInt(1));
  result.append(ByteVector.fromString("moov"));
  result.append(ByteVector.fromLongLong(BigInt(16 + 2777 - 1505 + (removeUdta ? 0 : 16))));
  result.append(data.mid(1505, 2777 - 1505));
  if (!removeUdta) {
    result.append(ByteVector.fromUInt(1));
    result.append(ByteVector.fromString("udta"));
    result.append(ByteVector.fromLongLong(16n));
  }
  result.append(data.mid(2785));
  return result;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("MP4", () => {
  it("test64BitAtom", async () => {
    // C++: test_mp4.cpp – TestMP4::test64BitAtom
    const { file, stream } = await openMutableMp4File("64bit.mp4");
    expect(file.tag()!.item("cpil")!.toBool()).toBe(true);
    expect((await Mp4Atoms.create(stream)).atoms[0].length).toBe(85);
    file.tag()!.setItem("pgap", Mp4Item.fromBool(true));
    expect(await file.save()).toBe(true);
    expect(createHash("sha256").update(stream.data().data).digest("hex"))
      .toBe("d83f33f9497abe60a8a9a180489c9b3b8c86084c5c34a447a9bf06b10d73cc3a");
    const reopened = await Mp4File.open(stream);
    expect(reopened.tag()!.item("cpil")!.toBool()).toBe(true);
    expect(reopened.tag()!.item("pgap")!.toBool()).toBe(true);
    expect((await Mp4Atoms.create(stream)).atoms[0].length).toBe(85 + 25 + 974);
  });

  it("testChildAtomExceedingParent", async () => {
    // C++: test_mp4.cpp – TestMP4::testChildAtomExceedingParent
    const { file, stream } = await openMutableMp4File("64bit.mp4");
    file.tag()!.title = "OldTitle";
    expect(await file.save()).toBe(true);
    const reopened = await Mp4File.open(stream);
    expect(reopened.isValid).toBe(true);
    expect(reopened.tag()!.title).toBe("OldTitle");

    expect(fitsMp4AtomBounds(16, 8, 16)).toBe(true);
    expect(fitsMp4AtomBounds(17, 8, 16)).toBe(false);
    // A bounded parser cannot even read a header when its scope has ended.
    const end = await stream.length();
    await stream.seek(end);
    const spy = vi.spyOn(stream, "readBlock");
    const noChild = await Mp4Atom.parse(stream, 1, { count: 0 }, end);
    expect(noChild.length).toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });

  it("ends a zero-sized final child at its own parent", async () => {
    // TypeScript-only test
    const leaf = ByteVector.fromUInt(0);
    leaf.append(ByteVector.fromString("free"));
    leaf.append(ByteVector.fromString("padding"));
    const input = renderAtom("moov", leaf);
    input.append(renderAtom("free", ByteVector.fromString("separate box")));
    const atoms = await Mp4Atoms.create(new ByteVectorStream(input));
    expect(atoms.atoms).toHaveLength(2);
    expect(atoms.find("moov", "free")!.length).toBe(15);
    expect(atoms.atoms[1].offset).toBe(23);
  });

  it("can grow and shrink a Nero chapter before saving again", async () => {
    // TypeScript-only test
    const stream = new ByteVectorStream(noTagsWith64BitMoov(true));
    const writer = new NeroChapters();
    for (const title of ["One", "A chapter title with a larger byte count", "End"]) {
      writer.setChapters([{ startTime: 0, title }]);
      expect(await writer.write(stream)).toBe(true);
      const reopened = await Mp4File.open(stream);
      expect(reopened.isValid).toBe(true);
      expect(await reopened.neroChapters()).toEqual([{ startTime: 0, title }]);
    }
    expect(createHash("sha256").update(stream.data().data).digest("hex"))
      .toBe("865c98904fee567564e45774b3c870508b803bb41a61c796317aa2b1cb139db8");
  });

  it("testSaveNewWith64BitParents", async () => {
    // C++: test_mp4.cpp – TestMP4::testSaveNewWith64BitParents
    for (const removeUdta of [false, true]) {
      const stream = new ByteVectorStream(noTagsWith64BitMoov(removeUdta));
      const file = await Mp4File.open(stream);
      expect(file.isValid).toBe(true);
      expect(file.hasMP4Tag()).toBe(false);
      file.tag()!.title = "Title";
      expect(await file.save()).toBe(true);
      // Output hashes from native TagLib 08df116 with the same input and edits.
      expect(createHash("sha256").update(stream.data().data).digest("hex")).toBe(removeUdta
        ? "22b0b848e511f1d171d2949836c81dc1747c8e5f9a8cf132d087e1ce6144c64d"
        : "0b6f67dd3356e92f3005dd8870e886cfb52958c6aaf321bb5ab40c05e9d9adaf");
      const reopened = await Mp4File.open(stream);
      expect(reopened.isValid).toBe(true);
      expect(reopened.tag()!.title).toBe("Title");
      expect(reopened.audioProperties()!.lengthInMilliseconds).toBe(3708);
      const atoms = await Mp4Atoms.create(stream);
      expect(atoms.find("moov", "udta", "meta", "ilst")).not.toBeNull();
      expect(atoms.find("moov")!.offset).toBe(1497);
      expect(atoms.find("moov")!.length).toBe(await stream.length() - 1497 - 113);
    }
  });

  it("testChapterListWriteWith64BitParents", async () => {
    // C++: test_mp4.cpp – TestMP4::testChapterListWriteWith64BitParents
    for (const removeUdta of [false, true]) {
      const stream = new ByteVectorStream(noTagsWith64BitMoov(removeUdta));
      const file = await Mp4File.open(stream);
      expect(file.isValid).toBe(true);
      file.setNeroChapters([{ title: "Introduction", startTime: 0 }, { title: "Conclusion", startTime: 60000 }]);
      expect(await file.save()).toBe(true);
      // Output hashes from native TagLib 08df116 with the same input and edits.
      expect(createHash("sha256").update(stream.data().data).digest("hex")).toBe(removeUdta
        ? "fd155758374376fb95f7f2970d237deb96dc7300143091b3fc184498f8f91e5a"
        : "ef6b27b68305c37e0b9fa8fa3a8f3b78be528452b26e3e3ebf69e9b50031423e");
      const reopened = await Mp4File.open(stream);
      expect(reopened.isValid).toBe(true);
      expect(reopened.audioProperties()!.lengthInMilliseconds).toBe(3708);
      const chapters = await reopened.neroChapters();
      expect(chapters).toHaveLength(2);
      expect(chapters[1].title).toBe("Conclusion");
    }
  });

  it("inserts Nero chapters directly after either extended parent header", async () => {
    // TypeScript-only test
    for (const removeUdta of [false, true]) {
      const stream = new ByteVectorStream(noTagsWith64BitMoov(removeUdta));
      const before = await Mp4Atoms.create(stream);
      const parent = removeUdta ? before.find("moov") : before.find("moov", "udta");
      expect(parent!.headerSize).toBe(16);
      expect(before.find("moov", "udta") === null).toBe(removeUdta);
      const writer = new NeroChapters();
      writer.setChapters([{ title: "Introduction", startTime: 0 }, { title: "Conclusion", startTime: 60000 }]);
      expect(await writer.write(stream)).toBe(true);
      // Output hashes from native TagLib 08df116 with the same input and edits.
      expect(createHash("sha256").update(stream.data().data).digest("hex")).toBe(removeUdta
        ? "faae48d36132b83f3201fd24a34cddf67215354a044cbc3787986248993a027b"
        : "86450f8528545ed0c3008f4afed80d1a0ac46d54cc9770eedfce18695a31f444");
      const after = await Mp4Atoms.create(stream);
      const added = removeUdta ? after.find("moov", "udta") : after.find("moov", "udta", "chpl");
      expect(added!.offset).toBe(parent!.offset + 16);
      const reopened = await Mp4File.open(stream);
      expect(reopened.isValid).toBe(true);
      expect(await reopened.neroChapters()).toEqual([
        { title: "Introduction", startTime: 0 }, { title: "Conclusion", startTime: 60000 },
      ]);
    }
  });

  it("testDurationMvhdVersion1", async () => {
    // C++: test_mp4.cpp – TestMP4::testDurationMvhdVersion1
    const ordinary = ByteVector.fromByteArray(readTestData("has-tags.m4a"));
    expect(ordinary.mid(1501, 4).toString()).toBe("mvhd");
    expect(ordinary.mid(1741, 4).toString()).toBe("mdhd");
    ordinary.data.fill(0, 1761, 1765);
    const ordinaryV1 = withMvhdVersion1(ordinary, 1489, 1497);
    const file = await Mp4File.open(new ByteVectorStream(ordinaryV1));
    expect(file.audioProperties()).not.toBeNull();
    expect(file.audioProperties()!.lengthInMilliseconds).toBe(3707);
    const fragmented = ByteVector.fromByteArray(readTestData("fmp4.m4a"));
    expect(fragmented.mid(36, 4).toString()).toBe("mvhd");
    const fragmentV1 = await Mp4File.open(new ByteVectorStream(withMvhdVersion1(fragmented, 24, 32)));
    expect(fragmentV1.audioProperties()).not.toBeNull();
    expect(fragmentV1.audioProperties()!.lengthInMilliseconds).toBe(5000);
  });

  it("keeps the high duration word from a long version 1 movie", async () => {
    // TypeScript-only test
    const ordinary = ByteVector.fromByteArray(readTestData("has-tags.m4a"));
    ordinary.data.fill(0, 1761, 1765);
    const long = withMvhdVersion1(ordinary, 1489, 1497);
    long.data.set(ByteVector.fromUInt(8000).data, 1497 + 28);
    long.data.set(ByteVector.fromLongLong((1n << 32n) + 8000n).data, 1497 + 32);
    const file = await Mp4File.open(new ByteVectorStream(long));
    expect(file.audioProperties()!.lengthInMilliseconds).toBe(536871912);
  });

  it("testFreeForm", async () => {
    // C++: test_mp4.cpp – TestMP4::testFreeForm
    const { file, stream } = await openMutableMp4File("has-tags.m4a");
    const tag = file.tag()!;
    expect(tag.item("----:com.apple.iTunes:iTunNORM")).toBeDefined();
    tag.setItem("----:org.kde.TagLib:Foo", Mp4Item.fromStringList(["Bar"]));
    const props = file.properties();
    props.insert("COMMENT:SAMPLE", ["Baz"]);
    expect(file.setProperties(props).size).toBe(0);
    expect(await file.save()).toBe(true);
    expect(createHash("sha256").update(stream.data().data).digest("hex"))
      .toBe("a86c1d9c2e45178f9cff554b908a9592c1a3e81727c14590701bd113661446e4");
    const reopened = await Mp4File.open(stream);
    expect(reopened.tag()!.item("----:org.kde.TagLib:Foo")?.toStringList()).toEqual(["Bar"]);
    expect(reopened.properties().get("COMMENT:SAMPLE")).toEqual(["Baz"]);
    expect(await reopened.save()).toBe(true);
  });

  it("testKeyedMetadata", async () => {
    // C++: test_mp4.cpp – TestMP4::testKeyedMetadata
    const file = await openMp4File("keyed.m4a");
    expect(file.isValid).toBe(true);
    expect(file.tag()!.title).toBe("Call 17");
    expect(file.tag()!.artist).toBe("Test caller");
    expect(file.tag()!.album).toBe("Support calls");
    expect(file.properties().get("ARTIST")).toEqual(["Test caller"]);
  });

  it("testKeyedMetadataSave", async () => {
    // C++: test_mp4.cpp – TestMP4::testKeyedMetadataSave
    const { file, stream } = await openMutableMp4File("keyed.m4a");
    expect(await file.save()).toBe(true);
    expect(stream.data().data).toEqual(Uint8Array.from(readTestData("keyed.m4a")));
    const tag = file.tag()!;
    tag.title = "Réunion";
    tag.artist = "Another caller";
    tag.album = "";
    expect(await file.save()).toBe(true);
    // Exact output from native TagLib 761c677 with the same fixture and edits.
    expect(createHash("sha256").update(stream.data().data).digest("hex"))
      .toBe("a66d39ef2b1914546921f3aa93c880169ea08991c4a3cbee470e5d2b73f2d19a");
    let reopened = (await Mp4File.open(stream)).tag()!;
    expect(reopened.title).toBe("Réunion");
    expect(reopened.artist).toBe("Another caller");
    expect(reopened.album).toBe("");
    tag.album = "Restored album";
    expect(await file.save()).toBe(true);
    // Exact output from native TagLib 761c677 with the same fixture and edits.
    expect(createHash("sha256").update(stream.data().data).digest("hex"))
      .toBe("0eacee1a3a80651b159cb35db0daf0c90bd35597d9954db490a98b4928f4eaaa");
    expect((await Mp4File.open(stream)).tag()!.album).toBe("Restored album");
    expect(Buffer.from(stream.data().data).includes("session_id")).toBe(true);
    expect(Buffer.from(stream.data().data).includes("case-17")).toBe(true);
    const saved = stream.data().data.slice();
    tag.track = 7;
    expect(await file.save()).toBe(true);
    expect(stream.data().data).toEqual(saved);
    tag.comment = "Recorded meeting";
    tag.genre = "Speech";
    tag.year = 2026;
    expect(await file.save()).toBe(true);
    // Exact output from native TagLib 761c677 with the same fixture and edits.
    expect(createHash("sha256").update(stream.data().data).digest("hex"))
      .toBe("f9ddc1d7e60249fbb33673205bba41cd5462e97405dad0656cc21ab3f29c921a");
    reopened = (await Mp4File.open(stream)).tag()!;
    expect(reopened.comment).toBe("Recorded meeting");
    expect(reopened.genre).toBe("Speech");
    expect(reopened.year).toBe(2026);
    expect(reopened.track).toBe(0);
    expect(Buffer.from(stream.data().data).includes("case-17")).toBe(true);
  });

  it("testKeyedMetadataAdd", async () => {
    // C++: test_mp4.cpp – TestMP4::testKeyedMetadataAdd
    const input = Buffer.from(readTestData("keyed.m4a"));
    const at = input.indexOf("mdtaalbum");
    expect(at).toBeGreaterThanOrEqual(0);
    input.write("mdtaother", at);
    const stream = new ByteVectorStream(input);
    const file = await Mp4File.open(stream);
    const tag = file.tag()!;
    expect(tag.album).toBe("");
    tag.album = "New album";
    expect(await file.save()).toBe(true);
    tag.title = "Another title";
    expect(await file.save()).toBe(true);
    // Exact output from native TagLib 761c677 with the same fixture and edits.
    expect(createHash("sha256").update(stream.data().data).digest("hex"))
      .toBe("9f2a87db16fd45f27a9f3f9a98cb1e81c05053a12b725ee462c911459f940864");
    const reopened = (await Mp4File.open(stream)).tag()!;
    expect(reopened.album).toBe("New album");
    expect(reopened.title).toBe("Another title");
    expect(Buffer.from(stream.data().data).includes("mdtaother")).toBe(true);
    expect(Buffer.from(stream.data().data).includes("Support calls")).toBe(true);
  });

  it("testFragmentedDuration", async () => {
    // C++: test_mp4.cpp – TestMP4::testFragmentedDuration
    const file = await openMp4File("fmp4.m4a");
    const props = file.audioProperties();
    expect(props).not.toBeNull();
    expect(props!.lengthInMilliseconds).toBe(5000);
    expect(props!.channels).toBe(2);
    expect(props!.sampleRate).toBe(48000);
  });

  it("round-trips a large Apple Music catalog ID as a signed 64-bit item", async () => {
    // C++: test_mp4.cpp – TestMP4::testMiscItems
    const { file, stream } = await openMutableMp4File("no-tags.m4a");
    file.tag()!.setItem("cnID", Mp4Item.fromLongLong(9876543210n));
    expect(await file.save()).toBe(true);
    expect(createHash("sha256").update(stream.data().data).digest("hex"))
      .toBe("303bbe63b5beef1eeef51ff028fe355b66ad6b7b0f341a2564e9468b03142455");
    const reopened = await Mp4File.open(stream);
    expect(reopened.tag()!.item("cnID")!.toLongLong()).toBe(9876543210n);
  });

  it("finds the movie after an opaque stem atom with a 64-bit size", async () => {
    // TypeScript-only test; native TagLib 834bf062 read the same values.
    const data = readTestData("no-tags.m4a");
    const movieOffset = 1497; // Existing media data precedes the movie.
    expect(new TextDecoder().decode(data.subarray(movieOffset + 4, movieOffset + 8))).toBe("moov");
    const stem = Uint8Array.from([0, 0, 0, 1, 0x73, 0x74, 0x65, 0x6d, 0, 0, 0, 0, 0, 0, 0, 16]);
    const withStem = new Uint8Array(data.length + stem.length);
    withStem.set(data.subarray(0, movieOffset));
    withStem.set(stem, movieOffset);
    withStem.set(data.subarray(movieOffset), movieOffset + stem.length);
    const file = await Mp4File.open(new ByteVectorStream(withStem));
    expect(file.isValid).toBe(true);
    const props = file.audioProperties();
    expect(props?.lengthInMilliseconds).toBe(3708);
    expect(props?.bitrate).toBe(3);
    expect(props?.sampleRate).toBe(44100);
    expect(props?.channels).toBe(2);
  });

  it.each([
    ["ac3.m4a", Mp4Codec.AC3, "ac-3", 1000, 48000, 16, 131],
    ["eac3.m4a", Mp4Codec.EAC3, "ec-3", 1000, 48000, 16, 128],
    ["flac.m4a", Mp4Codec.FLAC, "fLaC", 1000, 48000, 16, 108],
    ["flac96.m4a", Mp4Codec.FLAC, "fLaC", 1000, 96000, 24, 847],
    ["opus.m4a", Mp4Codec.Opus, "Opus", 1007, 48000, 16, 122],
  ] as const)("reads native codec properties for %s", async (fixture, codec, codecId, duration, sampleRate, bits, bitrate) => {
    // C++: test_mp4.cpp – TestMP4::testPropertiesAC3, testPropertiesEAC3, testPropertiesFLAC,
    // testPropertiesFLACHighResolution, and testPropertiesOpus.
    const file = await openMp4File(fixture);
    expect(file.isValid).toBe(true);
    expect(file.audioProperties()).toMatchObject({
      codec, codecId, lengthInMilliseconds: duration, channels: 2, sampleRate,
      bitsPerSample: bits, bitrate, isEncrypted: false,
    });
  });

  it("should read has-tags file", async () => {
    // C++: test_mp4.cpp – TestMP4::testHasTag
    const f = await openMp4File("has-tags.m4a");
    expect(f.isValid).toBe(true);
    const tag = f.tag();
    expect(tag).not.toBeNull();
  });

  it("should read audio properties", async () => {
    // C++: test_mp4.cpp – TestMP4::testPropertiesAAC
    const f = await openMp4File("has-tags.m4a");
    const props = f.audioProperties();
    expect(props).not.toBeNull();
    if (props) {
      expect(props.sampleRate).toBeGreaterThan(0);
      expect(props.channels).toBeGreaterThan(0);
      expect(props.lengthInMilliseconds).toBeGreaterThan(0);
    }
  });

  it("should read no-tags file", async () => {
    // C++: test_mp4.cpp – TestMP4::testHasTag
    const f = await openMp4File("no-tags.m4a");
    expect(f.isValid).toBe(true);
  });

  it("should read gnre (genre ID) file", async () => {
    // C++: test_mp4.cpp – TestMP4::testGnre
    const f = await openMp4File("gnre.m4a");
    expect(f.isValid).toBe(true);
    const tag = f.tag();
    if (tag) {
      // gnre atom stores genre as ID3v1 genre index
      expect(tag.genre).toBeDefined();
    }
  });

  it("should read empty ALAC file", async () => {
    // C++: test_mp4.cpp – TestMP4::testPropertiesALAC
    const f = await openMp4File("empty_alac.m4a");
    expect(f.isValid).toBe(true);
    const props = f.audioProperties();
    if (props) {
      expect(props.codec).toBeDefined();
    }
  });

  it.each([
    { unknown: false, format: Mp4CoverArtFormat.PNG, digest: "b69f758601ea681b335ffd4538939fb60fdbaa3b9b7df90cb9196fd5deb6c7a6" },
    { unknown: true, format: Mp4CoverArtFormat.Unknown, digest: "5a70dd70cfddb16dec3faabc073c2ff215edbb9c035a192670969cd6fbd0c2ea" },
  ])("retains artwork when its flags are wrong (unknown format: $unknown)", async ({ unknown, format, digest }) => {
    // TypeScript-only test; native a100d0b2 read the same two inputs.
    const data = new Uint8Array(readTestData("has-tags.m4a"));
    expect(new TextDecoder().decode(data.subarray(3064, 3068))).toBe("covr");
    expect(new TextDecoder().decode(data.subarray(3072, 3076))).toBe("data");
    new DataView(data.buffer).setUint32(3076, 1); // UTF-8 flag instead of image format.
    if (unknown) data.set(new TextEncoder().encode("not PNG!"), 3084);
    const file = await Mp4File.open(new ByteVectorStream(data));
    expect(file.isValid).toBe(true);
    const arts = file.tag()!.item("covr")!.toCoverArtList();
    expect(arts).toHaveLength(2);
    expect(arts[0].format).toBe(format);
    expect(arts[0].data.length).toBe(79);
    expect(createHash("sha256").update(arts[0].data.data).digest("hex")).toBe(digest);
  });

  it("should read covr-junk file", async () => {
    // C++: test_mp4.cpp – TestMP4::testCovrRead2
    const f = await openMp4File("covr-junk.m4a");
    expect(f.isValid).toBe(true);
  });

  it("should read ilst-is-last file", async () => {
    // C++: test_mp4.cpp – TestMP4::testSaveExisingWhenIlstIsLast
    const f = await openMp4File("ilst-is-last.m4a");
    expect(f.isValid).toBe(true);
  });

  it("should handle non-full-meta file", async () => {
    // C++: test_mp4.cpp – TestMP4::testNonFullMetaAtom
    const f = await openMp4File("non-full-meta.m4a");
    // Should not crash
    expect(f).toBeDefined();
  });

  it("should handle nonprintable atom type", async () => {
    // C++: test_mp4.cpp – TestMP4::testNonPrintableAtom
    const f = await openMp4File("nonprintable-atom-type.m4a");
    expect(f).toBeDefined();
  });

  it("should handle blank video file", async () => {
    // C++: test_mp4.cpp – TestMP4::testPropertiesM4V
    const f = await openMp4File("blank_video.m4v");
    expect(f).toBeDefined();
  });

  it("should handle zero-length-mdat", async () => {
    // C++: test_mp4.cpp – TestMP4::testWithZeroLengthAtom
    const f = await openMp4File("zero-length-mdat.m4a");
    expect(f).toBeDefined();
  });

  it("should handle infloop file", async () => {
    // C++: test_mp4.cpp – TestMP4::testFuzzedFile
    const f = await openMp4File("infloop.m4a");
    expect(f).toBeDefined();
  });

  it("should save and re-read tag", async () => {
    // C++: test_mp4.cpp – TestMP4::testRepeatedSave
    const data = readTestData("has-tags.m4a");
    const stream = new ByteVectorStream(data);
    const f = await Mp4File.open(stream, true, ReadStyle.Average);

    if (f.isValid) {
      const tag = f.tag();
      if (tag) {
        tag.title = "MP4 Test";
        tag.artist = "Test Artist";
        await f.save();
      }

      await stream.seek(0);
      const f2 = await Mp4File.open(stream, true, ReadStyle.Average);
      const tag2 = f2.tag();
      if (tag2) {
        expect(tag2.title).toBe("MP4 Test");
        expect(tag2.artist).toBe("Test Artist");
      }
    }
  });

  // -------------------------------------------------------------------------
  // Nero chapter tests
  // -------------------------------------------------------------------------

  it("testChapterListReadEmpty", async () => {
    // C++: test_mp4.cpp – TestMP4::testChapterListReadEmpty
    const { file } = await openMutableMp4File("no-tags.m4a");
    const chapters = await file.neroChapters();
    expect(chapters.length).toBe(0);
  });

  it("testChapterListWrite", async () => {
    // C++: test_mp4.cpp – TestMP4::testChapterListWrite
    const stream = openMutableMp4Stream("no-tags.m4a");

    // File should have no chapters initially
    {
      const f = await Mp4File.open(stream);
      const chapters = await f.neroChapters();
      expect(chapters.length).toBe(0);
    }

    // Write chapters
    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      f.setNeroChapters([
        { title: "Introduction", startTime: 0 },
        { title: "Main Content", startTime: 30000 },
        { title: "Conclusion", startTime: 60000 },
      ]);
      expect(await f.save()).toBe(true);
    }

    // Read back and verify
    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      const chapters = await f.neroChapters();
      expect(chapters.length).toBe(3);
      expect(chapters[0].startTime).toBe(0);
      expect(chapters[0].title).toBe("Introduction");
      expect(chapters[1].startTime).toBe(30000);
      expect(chapters[1].title).toBe("Main Content");
      expect(chapters[2].startTime).toBe(60000);
      expect(chapters[2].title).toBe("Conclusion");

      // Overwrite with different chapters
      f.setNeroChapters([{ title: "Part One", startTime: 0 }]);
      expect(await f.save()).toBe(true);
    }

    // Verify overwrite
    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      const chapters = await f.neroChapters();
      expect(chapters.length).toBe(1);
      expect(chapters[0].title).toBe("Part One");
    }
  });

  it("testChapterListRemove", async () => {
    // C++: test_mp4.cpp – TestMP4::testChapterListRemove
    const stream = openMutableMp4Stream("no-tags.m4a");

    // Write chapters
    {
      const f = await Mp4File.open(stream);
      f.setNeroChapters([{ title: "Chapter 1", startTime: 0 }]);
      expect(await f.save()).toBe(true);
    }

    // Verify written, then remove
    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      const chapters = await f.neroChapters();
      expect(chapters.length).toBe(1);
      f.setNeroChapters([]);
      expect(await f.save()).toBe(true);
    }

    // Verify removed
    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      const chapters = await f.neroChapters();
      expect(chapters.length).toBe(0);
      // Remove from file with no chapters should also succeed
      f.setNeroChapters([]);
      expect(await f.save()).toBe(true);
    }
  });

  it("testChapterListWithExistingTags", async () => {
    // C++: test_mp4.cpp – TestMP4::testChapterListWithExistingTags
    const stream = openMutableMp4Stream("has-tags.m4a");

    // Capture original artist
    let originalArtist = "";
    {
      const f = await Mp4File.open(stream);
      expect(f.isValid).toBe(true);
      originalArtist = f.tag()?.artist ?? "";
      expect(originalArtist.length).toBeGreaterThan(0);

      f.setNeroChapters([
        { title: "Intro", startTime: 0 },
        { title: "Verse", startTime: 10000 },
      ]);
      expect(await f.save()).toBe(true);
    }

    // Verify chapters written and existing tags preserved
    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      expect(f.isValid).toBe(true);
      const chapters = await f.neroChapters();
      expect(chapters.length).toBe(2);
      expect(chapters[0].title).toBe("Intro");
      expect(chapters[1].title).toBe("Verse");
      expect(f.tag()?.artist).toBe(originalArtist);

      f.setNeroChapters([]);
      expect(await f.save()).toBe(true);
    }

    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      expect(f.isValid).toBe(true);
      expect(f.tag()?.artist).toBe(originalArtist);
      expect((await f.neroChapters()).length).toBe(0);
    }
  });

  it("testChapterListUnicodeTitles", async () => {
    // C++: test_mp4.cpp – TestMP4::testChapterListUnicodeTitles
    const stream = openMutableMp4Stream("no-tags.m4a");
    const japanese = "日本語";
    const german = "Über";
    const russian = "Привет";

    {
      const f = await Mp4File.open(stream);
      f.setNeroChapters([
        { title: japanese, startTime: 0 },
        { title: german, startTime: 15000 },
        { title: russian, startTime: 30000 },
      ]);
      expect(await f.save()).toBe(true);
    }

    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      const chapters = await f.neroChapters();
      expect(chapters.length).toBe(3);
      expect(chapters[0].title).toBe(japanese);
      expect(chapters[1].title).toBe(german);
      expect(chapters[2].title).toBe(russian);
    }
  });

  // -------------------------------------------------------------------------
  // QuickTime chapter tests
  // -------------------------------------------------------------------------

  it("testQTChapterListReadEmpty", async () => {
    // C++: test_mp4.cpp – TestMP4::testQTChapterListReadEmpty
    const { file } = await openMutableMp4File("no-tags.m4a");
    const chapters = await file.qtChapters();
    expect(chapters.length).toBe(0);
  });

  it("testQTChapterListWrite", async () => {
    // C++: test_mp4.cpp – TestMP4::testQTChapterListWrite
    const stream = openMutableMp4Stream("no-tags.m4a");

    // File should have no QT chapters initially
    {
      const f = await Mp4File.open(stream);
      expect((await f.qtChapters()).length).toBe(0);
    }

    // Write chapters
    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      f.setQtChapters([
        { title: "Intro", startTime: 0 },
        { title: "Verse", startTime: 15000 },
        { title: "Outro", startTime: 30000 },
      ]);
      expect(await f.save()).toBe(true);
    }

    // Read back and verify
    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      const chapters = await f.qtChapters();
      expect(chapters.length).toBe(3);
      expect(chapters[0].startTime).toBe(0);
      expect(chapters[0].title).toBe("Intro");
      expect(chapters[1].startTime).toBe(15000);
      expect(chapters[1].title).toBe("Verse");
      expect(chapters[2].startTime).toBe(30000);
      expect(chapters[2].title).toBe("Outro");
    }
  });

  it("testQTChapterListRemove", async () => {
    // C++: test_mp4.cpp – TestMP4::testQTChapterListRemove
    const stream = openMutableMp4Stream("no-tags.m4a");

    // Write chapters first
    {
      const f = await Mp4File.open(stream);
      f.setQtChapters([
        { title: "Chapter 1", startTime: 0 },
        { title: "Chapter 2", startTime: 10000 },
      ]);
      expect(await f.save()).toBe(true);
    }

    // Verify written, then remove
    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      const chapters = await f.qtChapters();
      expect(chapters.length).toBe(2);
      f.setQtChapters([]);
      expect(await f.save()).toBe(true);
    }

    // Verify removed
    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      expect((await f.qtChapters()).length).toBe(0);
      // Remove from file with no chapters should also succeed
      f.setQtChapters([]);
      expect(await f.save()).toBe(true);
    }
  });

  it("testQTChapterListWithExistingTags", async () => {
    // C++: test_mp4.cpp – TestMP4::testQTChapterListWithExistingTags
    const stream = openMutableMp4Stream("has-tags.m4a");

    let originalArtist = "";
    {
      const f = await Mp4File.open(stream);
      expect(f.isValid).toBe(true);
      originalArtist = f.tag()?.artist ?? "";
      expect(originalArtist.length).toBeGreaterThan(0);

      f.setQtChapters([
        { title: "Intro", startTime: 0 },
        { title: "Verse", startTime: 10000 },
      ]);
      expect(await f.save()).toBe(true);
    }

    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      const chapters = await f.qtChapters();
      expect(chapters.length).toBe(2);
      expect(chapters[0].title).toBe("Intro");
      expect(chapters[1].title).toBe("Verse");
      expect(f.isValid).toBe(true);
      expect(f.tag()?.artist).toBe(originalArtist);

      f.setQtChapters([]);
      expect(await f.save()).toBe(true);
    }

    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      expect(f.isValid).toBe(true);
      expect(f.tag()?.artist).toBe(originalArtist);
      expect((await f.qtChapters()).length).toBe(0);
    }
  });

  it("testQTChapterListOverwrite", async () => {
    // C++: test_mp4.cpp – TestMP4::testQTChapterListOverwrite
    const stream = openMutableMp4Stream("no-tags.m4a");

    // Write initial chapters
    {
      const f = await Mp4File.open(stream);
      f.setQtChapters([
        { title: "Old1", startTime: 0 },
        { title: "Old2", startTime: 5000 },
      ]);
      expect(await f.save()).toBe(true);
    }

    // Verify initial
    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      expect((await f.qtChapters()).length).toBe(2);
    }

    // Overwrite with different chapters
    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      f.setQtChapters([
        { title: "New1", startTime: 0 },
        { title: "New2", startTime: 10000 },
        { title: "New3", startTime: 20000 },
      ]);
      expect(await f.save()).toBe(true);
    }

    // Verify overwrite
    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      const chapters = await f.qtChapters();
      expect(chapters.length).toBe(3);
      expect(chapters[0].title).toBe("New1");
      expect(chapters[1].title).toBe("New2");
      expect(chapters[2].title).toBe("New3");
    }
  });

  it("testQTChapterListTimestampPrecision", async () => {
    // C++: test_mp4.cpp – TestMP4::testQTChapterListTimestampPrecision
    const stream = openMutableMp4Stream("no-tags.m4a");

    {
      const f = await Mp4File.open(stream);
      f.setQtChapters([
        { title: "Start", startTime: 0 },
        { title: "Precise", startTime: 1500 },
      ]);
      expect(await f.save()).toBe(true);
    }

    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      const chapters = await f.qtChapters();
      expect(chapters.length).toBe(2);
      expect(chapters[0].startTime).toBe(0);
      expect(chapters[1].startTime).toBe(1500);
    }
  });

  it("testQTChapterListNonZeroFirstChapter", async () => {
    // C++: test_mp4.cpp – TestMP4::testQTChapterListNonZeroFirstChapter
    const stream = openMutableMp4Stream("no-tags.m4a");

    {
      const f = await Mp4File.open(stream);
      f.setQtChapters([
        { title: "One", startTime: 10000 },
        { title: "Two", startTime: 20000 },
        { title: "Three", startTime: 30000 },
      ]);
      expect(await f.save()).toBe(true);
    }

    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      const chapters = await f.qtChapters();
      // dummy chapter at time 0 should be stripped on read-back
      expect(chapters.length).toBe(3);
      expect(chapters[0].startTime).toBe(10000);
      expect(chapters[1].startTime).toBe(20000);
      expect(chapters[2].startTime).toBe(30000);
      expect(chapters[0].title).toBe("One");
      expect(chapters[1].title).toBe("Two");
      expect(chapters[2].title).toBe("Three");
    }
  });

  it("testQTChapterListNoOrphanedMdat", async () => {
    // C++: test_mp4.cpp – TestMP4::testQTChapterListNoOrphanedMdat
    const stream = openMutableMp4Stream("no-tags.m4a");
    const { Mp4Atoms } = await import("../mp4/mp4Atoms.js");

    const countMdat = async () => {
      await stream.seek(0);
      const atoms = await Mp4Atoms.create(stream);
      return atoms.atoms.filter(a => a.name === "mdat").length;
    };

    const baseCount = await countMdat();

    for (let cycle = 0; cycle < 3; cycle++) {
      {
        await stream.seek(0);
        const f = await Mp4File.open(stream);
        f.setQtChapters([
          { title: "Chapter 1", startTime: 0 },
          { title: "Chapter 2", startTime: 10000 },
        ]);
        expect(await f.save()).toBe(true);
      }
      {
        await stream.seek(0);
        const f = await Mp4File.open(stream);
        f.setQtChapters([]);
        expect(await f.save()).toBe(true);
      }
    }

    expect(await countMdat()).toBe(baseCount);
  });

  it.each([
    [false, "e0c1f7a42bfc6bcc669b80b2a2385fab7d046fef5214c99a039a223ca2e7cf97", "7e12f722d98eb3447f81954c21b2fed9e7449d0c83134ee711adc15deb398fa6"],
    [true, "ef4ae604c2a33002c1e5b754613d276fe6c4fccce280f0302789f84802ae1e43", "940a11f8ec27f44c6558df3a6a9c0a0b1ae7253ad039bb03bed2d88fc86b6a3b"],
  ] as const)("preserves a shared QuickTime tref on add and remove (before media: %s)", async (beforeMedia, added, removed) => {
    // C++: test_mp4.cpp – TestMP4::testQTChapterListSharedTref
    const stream = openMutableMp4Stream("no-tags.m4a");
    const moov = (await Mp4Atoms.create(stream)).find("moov")!;
    const trak = moov.find("trak")!;
    const where = beforeMedia ? trak.find("mdia")!.offset : trak.offset + trak.length;
    const timecode = renderAtom("tref", renderAtom("tmcd", ByteVector.fromUInt(3)));
    await stream.insert(timecode, where);
    await updateParentSizes(stream, [moov, trak], timecode.length);

    const refs = async (): Promise<string[][]> => {
      const track = (await Mp4Atoms.create(stream)).find("moov", "trak")!;
      const result = [];
      for (const tref of track.findAll("tref")) {
        const types = [];
        for (let offset = tref.offset + tref.headerSize; offset + 8 <= tref.offset + tref.length;) {
          await stream.seek(offset);
          const header = await stream.readBlock(8);
          const length = header.toUInt();
          expect(length).toBeGreaterThanOrEqual(8);
          types.push(new TextDecoder().decode(header.data.subarray(4)));
          offset += length;
        }
        result.push(types);
      }
      return result;
    };

    expect(await refs()).toEqual([["tmcd"]]);
    const file = await Mp4File.open(stream);
    const chapters = [{ title: "Chapter 1", startTime: 0 }, { title: "Chapter 2", startTime: 10000 }];
    file.setQtChapters(chapters);
    expect(await file.save()).toBe(true);
    expect(await refs()).toEqual([["tmcd", "chap"]]);
    expect(createHash("sha256").update(stream.data().data).digest("hex")).toBe(added);

    const reopened = await Mp4File.open(stream);
    expect(await reopened.qtChapters()).toEqual(chapters);
    reopened.setQtChapters([]);
    expect(await reopened.save()).toBe(true);
    expect(await refs()).toEqual([["tmcd"]]);
    expect(createHash("sha256").update(stream.data().data).digest("hex")).toBe(removed);
    expect(await (await Mp4File.open(stream)).qtChapters()).toEqual([]);
  });

  it("testQTChapterListSharedMdatPreservesAudio", async () => {
    // C++: test_mp4.cpp – TestMP4::testQTChapterListSharedMdatPreservesAudio
    const stream = openMutableMp4Stream("no-tags.m4a");
    const { Mp4Atoms } = await import("../mp4/mp4Atoms.js");
    const { ByteVector } = await import("../byteVector.js");

    // Find the first mdat atom
    await stream.seek(0);
    let audioMdatOffset = -1;
    let audioMdatLength = 0;
    {
      const atoms = await Mp4Atoms.create(stream);
      for (const atom of atoms.atoms) {
        if (atom.name === "mdat") {
          audioMdatOffset = atom.offset;
          audioMdatLength = atom.length;
          break;
        }
      }
    }
    expect(audioMdatOffset).toBeGreaterThanOrEqual(0);
    expect(audioMdatLength).toBeGreaterThan(16);

    // Capture the audio mdat bytes
    await stream.seek(audioMdatOffset);
    const originalAudioMdat = await stream.readBlock(audioMdatLength);

    // Add a chapter track
    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      f.setQtChapters([
        { title: "Chapter 1", startTime: 0 },
        { title: "Chapter 2", startTime: 1000 },
      ]);
      expect(await f.save()).toBe(true);
    }

    // Rewrite the chapter track's stco[0] to point inside the audio mdat
    // to simulate the shared-mdat case.
    {
      await stream.seek(0);
      const atoms = await Mp4Atoms.create(stream);
      const moov = atoms.find("moov");
      expect(moov).not.toBeNull();
      const traks = moov!.findAll("trak");
      expect(traks.length).toBeGreaterThanOrEqual(2);

      // Find the chapter trak (handler_type = "text")
      let chapterTrak = null;
      for (const t of traks) {
        const hdlr = t.find("mdia", "hdlr");
        if (!hdlr) continue;
        await stream.seek(hdlr.offset);
        const d = await stream.readBlock(hdlr.length);
        if (d.containsAt(ByteVector.fromString("text", 0), 16)) {
          chapterTrak = t;
          break;
        }
      }
      expect(chapterTrak).not.toBeNull();

      const stco = chapterTrak!.find("mdia", "minf", "stbl", "stco");
      expect(stco).not.toBeNull();
      // Overwrite stco[0] to point into the audio mdat data region
      await stream.seek(stco!.offset + 16);
      await stream.writeBlock(ByteVector.fromUInt(audioMdatOffset + 8));
    }

    // Trigger the chapter-removal path with the crafted stco[0]
    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      f.setQtChapters([]);
      expect(await f.save()).toBe(true);
    }

    // The audio mdat must survive byte-identical
    await stream.seek(0);
    let afterMdatOffset = -1;
    let afterMdatLength = 0;
    {
      const atoms = await Mp4Atoms.create(stream);
      for (const atom of atoms.atoms) {
        if (atom.name === "mdat") {
          afterMdatOffset = atom.offset;
          afterMdatLength = atom.length;
          break;
        }
      }
    }
    expect(afterMdatOffset).toBeGreaterThanOrEqual(0);
    expect(afterMdatLength).toBe(audioMdatLength);

    await stream.seek(afterMdatOffset);
    const afterBytes = await stream.readBlock(afterMdatLength);
    expect(afterBytes.length).toBe(originalAudioMdat.length);
    for (let i = 0; i < originalAudioMdat.length; i++) {
      expect(afterBytes.get(i)).toBe(originalAudioMdat.get(i));
    }
  });

  it("testQTChapterListUnicodeTitles", async () => {
    // C++: test_mp4.cpp – TestMP4::testQTChapterListUnicodeTitles
    const stream = openMutableMp4Stream("no-tags.m4a");
    const japanese = "日本語";
    const german = "Über";
    const russian = "Привет";

    {
      const f = await Mp4File.open(stream);
      f.setQtChapters([
        { title: japanese, startTime: 0 },
        { title: german, startTime: 15000 },
        { title: russian, startTime: 30000 },
      ]);
      expect(await f.save()).toBe(true);
    }

    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      const chapters = await f.qtChapters();
      expect(chapters.length).toBe(3);
      expect(chapters[0].title).toBe(japanese);
      expect(chapters[1].title).toBe(german);
      expect(chapters[2].title).toBe(russian);
    }
  });

  it("testQTChapterListEmptyTitleStripped", async () => {
    // C++: test_mp4.cpp – TestMP4::testQTChapterListEmptyTitleStripped
    const stream = openMutableMp4Stream("no-tags.m4a");

    {
      const f = await Mp4File.open(stream);
      f.setQtChapters([
        { title: "", startTime: 0 },
        { title: "Chapter 1", startTime: 5000 },
        { title: "Chapter 2", startTime: 10000 },
      ]);
      expect(await f.save()).toBe(true);
    }

    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      const chapters = await f.qtChapters();
      // The empty t=0 entry is stripped; only the two real chapters remain.
      expect(chapters.length).toBe(2);
      expect(chapters[0].startTime).toBe(5000);
      expect(chapters[0].title).toBe("Chapter 1");
      expect(chapters[1].startTime).toBe(10000);
      expect(chapters[1].title).toBe("Chapter 2");
    }
  });

  it("testQTChapterListSingleEmptyTitleNotStripped", async () => {
    // C++: test_mp4.cpp – TestMP4::testQTChapterListSingleEmptyTitleNotStripped
    const stream = openMutableMp4Stream("no-tags.m4a");

    {
      const f = await Mp4File.open(stream);
      f.setQtChapters([{ title: "", startTime: 0 }]);
      expect(await f.save()).toBe(true);
    }

    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      const chapters = await f.qtChapters();
      expect(chapters.length).toBe(1);
      expect(chapters[0].startTime).toBe(0);
      expect(chapters[0].title).toBe("");
    }
  });

  it("testNeroAndQTChaptersAreIndependent", async () => {
    // C++: test_mp4.cpp – TestMP4::testNeroAndQTChaptersAreIndependent
    const stream = openMutableMp4Stream("no-tags.m4a");

    // Write both formats in a single save
    {
      const f = await Mp4File.open(stream);
      f.setNeroChapters([
        { title: "Nero 1", startTime: 0 },
        { title: "Nero 2", startTime: 10000 },
      ]);
      f.setQtChapters([
        { title: "QT 1", startTime: 0 },
        { title: "QT 2", startTime: 20000 },
      ]);
      expect(await f.save()).toBe(true);
    }

    // Verify both are present and distinct
    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      const nero = await f.neroChapters();
      const qt = await f.qtChapters();

      expect(nero.length).toBe(2);
      expect(nero[0].title).toBe("Nero 1");
      expect(nero[1].title).toBe("Nero 2");

      expect(qt.length).toBe(2);
      expect(qt[0].title).toBe("QT 1");
      expect(qt[1].title).toBe("QT 2");

      // Remove only the QT track
      f.setQtChapters([]);
      expect(await f.save()).toBe(true);
    }

    // QT removed; Nero chapters must be fully intact
    {
      await stream.seek(0);
      const f = await Mp4File.open(stream);
      expect((await f.qtChapters()).length).toBe(0);

      const nero = await f.neroChapters();
      expect(nero.length).toBe(2);
      expect(nero[0].title).toBe("Nero 1");
      expect(nero[1].title).toBe("Nero 2");
    }
  });

  it("testNeroChaptersAloneWhenNoQT", async () => {
    // C++: test_mp4.cpp – TestMP4::testNeroChaptersAloneWhenNoQT
    // Nero only -- QT track must remain absent
    {
      const stream = openMutableMp4Stream("no-tags.m4a");

      {
        const f = await Mp4File.open(stream);
        f.setNeroChapters([{ title: "Nero Only", startTime: 0 }]);
        expect(await f.save()).toBe(true);
      }

      {
        await stream.seek(0);
        const f = await Mp4File.open(stream);
        expect((await f.neroChapters()).length).toBe(1);
        expect((await f.qtChapters()).length).toBe(0);
      }
    }

    // QT only -- Nero chpl atom must remain absent
    {
      const stream = openMutableMp4Stream("no-tags.m4a");

      {
        const f = await Mp4File.open(stream);
        f.setQtChapters([{ title: "QT Only", startTime: 0 }]);
        expect(await f.save()).toBe(true);
      }

      {
        await stream.seek(0);
        const f = await Mp4File.open(stream);
        expect((await f.qtChapters()).length).toBe(1);
        expect((await f.neroChapters()).length).toBe(0);
      }
    }
  });

  it("testLazyReadingAndWritingChapters", async () => {
    // C++: test_mp4.cpp – TestMP4::testLazyReadingAndWritingChapters
    // Port of the lazy-read / dirty-write pattern test using vitest spies.
    const mockChapters: Mp4Chapter[] = [{ title: "Mock", startTime: 123 }];

    // Create a mock holder subclass with spy methods
    class MockHolder extends Mp4ChapterHolder {
      readCount = 0;
      writeCount = 0;

      override async getChapters(_stream: IOStream): Promise<Mp4Chapter[]> {
        if (!this._loaded) {
          await this.read(_stream);
          this._loaded = true;
          this._modified = false;
        }
        return this._chapters;
      }

      override async read(_stream: IOStream): Promise<boolean> {
        this.readCount++;
        this._chapters = [...mockChapters];
        return true;
      }

      override async write(_stream: IOStream): Promise<boolean> {
        this.writeCount++;
        return true;
      }
    }

    // No reads or writes if chapters are not used (saveIfModified called without prior access)
    {
      const holder = new MockHolder();
      await holder.saveIfModified(NULL_STREAM);
      expect(holder.readCount).toBe(0);
      expect(holder.writeCount).toBe(0);
    }

    // Do not read if already read, do not write if not modified
    {
      const holder = new MockHolder();
      const chapters = await holder.getChapters(NULL_STREAM);
      expect(chaptersEqual(chapters, mockChapters)).toBe(true);
      expect(holder.readCount).toBe(1);
      await holder.getChapters(NULL_STREAM); // second access must not re-read
      expect(holder.readCount).toBe(1);
      await holder.saveIfModified(NULL_STREAM); // not modified – no write
      expect(holder.writeCount).toBe(0);
    }

    // setChapters with same value after read → no write
    {
      const holder = new MockHolder();
      await holder.getChapters(NULL_STREAM);
      expect(holder.readCount).toBe(1);
      holder.setChapters(mockChapters); // same chapters
      await holder.saveIfModified(NULL_STREAM);
      expect(holder.writeCount).toBe(0);
    }

    // Set without read → always write
    {
      const holder = new MockHolder();
      holder.setChapters([]);
      await holder.saveIfModified(NULL_STREAM);
      expect(holder.readCount).toBe(0);
      expect(holder.writeCount).toBe(1);
    }

    // Write if modified
    {
      const holder = new MockHolder();
      expect(chaptersEqual(await holder.getChapters(NULL_STREAM), mockChapters)).toBe(true);
      expect(holder.readCount).toBe(1);

      const chapters1: Mp4Chapter[] = [{ title: "Chapter 1", startTime: 0 }];
      holder.setChapters(chapters1);
      expect(chaptersEqual(await holder.getChapters(NULL_STREAM), chapters1)).toBe(true);
      await holder.saveIfModified(NULL_STREAM);
      expect(chaptersEqual(await holder.getChapters(NULL_STREAM), chapters1)).toBe(true);
      expect(holder.writeCount).toBe(1);

      // Setting same chapters again = no write
      holder.setChapters(chapters1);
      await holder.saveIfModified(NULL_STREAM);
      expect(holder.writeCount).toBe(1);

      const chapters2: Mp4Chapter[] = [
        { title: "Chapter 1", startTime: 0 },
        { title: "Chapter 2", startTime: 2 },
      ];
      holder.setChapters(chapters2);
      expect(chaptersEqual(await holder.getChapters(NULL_STREAM), chapters2)).toBe(true);
      await holder.saveIfModified(NULL_STREAM);
      expect(holder.writeCount).toBe(2);

      const chapters2b: Mp4Chapter[] = [
        { title: "Chapter 1", startTime: 0 },
        { title: "Chapter 2", startTime: 2 },
      ];
      holder.setChapters(chapters2b);
      await holder.saveIfModified(NULL_STREAM);
      expect(holder.writeCount).toBe(2); // still 2 – no change

      holder.setChapters([]);
      expect((await holder.getChapters(NULL_STREAM)).length).toBe(0);
      await holder.saveIfModified(NULL_STREAM);
      expect(holder.writeCount).toBe(3);
    }
  });
});

describe("MP4 rating property", () => {
  it("stores RATING in the rate atom and reads it after save", async () => {
    // C++: test_mp4.cpp property map rating assertions (upstream 9174df7b).
    const { file, stream } = await openMutableMp4File("no-tags.m4a");
    const map = new PropertyMap();
    map.replace("RATING", ["80"]);
    expect(file.setProperties(map).size).toBe(0);
    expect(file.tag()!.item("rate")?.toStringList()).toEqual(["80"]);
    expect(file.properties().get("RATING")).toEqual(["80"]);
    expect(await file.save()).toBe(true);
    await stream.seek(0);
    const reopened = await Mp4File.open(stream);
    expect(reopened.tag()!.item("rate")?.toStringList()).toEqual(["80"]);
    expect(reopened.properties().get("RATING")).toEqual(["80"]);
  });
});

describe("Lazy MP4 chapter atom reuse", () => {
  it("uses the opening tree until a save may have moved Nero chapters", async () => {
    // C++: TestMP4::testReadingChaptersAfterSave in test_mp4.cpp (upstream 96970251).
    const stream = openMutableMp4Stream("has-tags.m4a");
    const nero = [{ title: "Nero 1", startTime: 0 }, { title: "Nero 2", startTime: 10000 }];
    const qt = [{ title: "QT 1", startTime: 0 }, { title: "QT 2", startTime: 20000 }];
    const initial = await Mp4File.open(stream);
    initial.setNeroChapters(nero);
    expect(await initial.save()).toBe(true);

    const readOnly = await Mp4File.open(stream);
    const parse = vi.spyOn(Mp4Atoms, "create");
    try {
      expect(await readOnly.neroChapters()).toEqual(nero);
      await readOnly.qtChapters();
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }

    const modified = await Mp4File.open(stream);
    modified.setQtChapters(qt);
    expect(await modified.save()).toBe(true);
    expect(await modified.neroChapters()).toEqual(nero);
    expect(await modified.qtChapters()).toEqual(qt);
  });
});

describe("QuickTime placeholder chapter edits", () => {
  it.each([1000, 0])("covers the initial %i ms with the correct edit list", async startTime => {
    // C++: TestMP4::testQTChapterListNonZeroFirstChapterEditList (upstream bdfeb82c).
    const { file, stream } = await openMutableMp4File("no-tags.m4a");
    const chapters = [{ title: "One", startTime }, { title: "Two", startTime: 2000 }];
    file.setQtChapters(chapters);
    expect(await file.save()).toBe(true);
    const atoms = await Mp4Atoms.create(stream);
    const mvhd = atoms.find("moov", "mvhd")!;
    const bytes = stream.data();
    const movieScale = bytes.toUInt(mvhd.offset + 20);
    const movieDuration = bytes.toUInt(mvhd.offset + 24);
    const chapterTrack = atoms.find("moov")!.findAll("trak").find(track =>
      bytes.mid(track.find("mdia", "hdlr")!.offset + 16, 4).toString() === "text",
    )!;
    const mdhd = chapterTrack.find("mdia", "mdhd")!;
    const mediaScale = bytes.toUInt(mdhd.offset + 20);
    const edts = chapterTrack.find("edts")!;
    const entryCount = edts.offset + 20; // edts and elst headers, then version/flags
    expect(bytes.toUInt(edts.offset + 12)).toBe(0x656c7374); // elst
    expect(movieScale).toBeGreaterThan(0);
    expect(mediaScale).toBeGreaterThan(0);
    if (startTime) {
      expect(bytes.toUInt(entryCount)).toBe(2);
      expect(bytes.toUInt(entryCount + 4)).toBe(movieScale);
      expect(bytes.toInt(entryCount + 8)).toBe(-1);
      expect(bytes.toUInt(entryCount + 16)).toBe(movieDuration - movieScale);
      expect(bytes.toUInt(entryCount + 20)).toBe(mediaScale);
    } else {
      expect(bytes.toUInt(entryCount)).toBe(1);
      expect(bytes.toUInt(entryCount + 4)).toBe(movieDuration);
      expect(bytes.toInt(entryCount + 8)).toBe(0);
    }
    expect(await (await Mp4File.open(stream)).qtChapters()).toEqual(chapters);
  });
});
