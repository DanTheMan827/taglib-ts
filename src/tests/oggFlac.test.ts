/** @packageDocumentation OGG FLAC file format tests — ported from taglib/tests/test_oggflac.cpp */

import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { OggFlacFile } from "../ogg/flac/oggFlacFile.js";
import { ByteVectorStream } from "../toolkit/byteVectorStream.js";
import { ReadStyle } from "../toolkit/types.js";
import { openTestStream, readTestData } from "./testHelper.js";

/** Build a reproducible ASCII string of exactly `length` characters (matches C++ `longText`). */
function longText(length: number): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_";
  let t = "";
  for (let i = 0; i < length; i++) t += chars[i % chars.length];
  return t;
}

describe("OGG FLAC", () => {
  it("testFramingBit", async () => {
    // C++: test_oggflac.cpp – TestOggFLAC::testFramingBit
    const data = readTestData("empty_flac.oga");
    const stream = new ByteVectorStream(data);

    {
      const f = await OggFlacFile.open(stream, true, ReadStyle.Average);
      f.tag()!.artist = "The Artist";
      await f.save();
    }

    await stream.seek(0);
    {
      const f = await OggFlacFile.open(stream, true, ReadStyle.Average);
      expect(f.tag()!.artist).toBe("The Artist");

      expect(await f.fileLength()).toBe(9134);
    }
  });

  it("testFuzzedFile", async () => {
    // C++: test_oggflac.cpp – TestOggFLAC::testFuzzedFile
    const stream = openTestStream("segfault.oga");
    const f = await OggFlacFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(false);
  });

  it("uses the aggregate size limit across continued metadata pages", async () => {
    // TypeScript-only test, with an artificial smaller limit on otherwise valid metadata.
    const stream = new ByteVectorStream(readTestData("empty_flac.oga"));
    const text = longText(128 * 1024);
    const file = await OggFlacFile.open(stream);
    file.tag()!.title = text;
    expect(await file.save()).toBe(true);
    expect(createHash("sha256").update(stream.data().data).digest("hex"))
      .toBe("7ea3577ad9eb3db69986b6b114c12fd56442378807aa34baa68f90765b356138");
    expect((await OggFlacFile.open(stream)).tag()?.title).toBe(text);

    const policy = OggFlacFile.prototype as unknown as { maxPacketAssemblySize(index: number): number };
    const limit = vi.spyOn(policy, "maxPacketAssemblySize").mockImplementation(index => index === 1 ? 70_000 : Infinity);
    try {
      const bounded = await OggFlacFile.open(stream);
      expect(bounded.isValid).toBe(false);
      expect((await bounded.packet(1)).isEmpty).toBe(true);
    } finally {
      limit.mockRestore();
    }
  });

  it("testSplitPackets", async () => {
    // C++: test_oggflac.cpp – TestOggFLAC::testSplitPackets
    const text = longText(128 * 1024);

    // Phase 1: write large title
    const data = readTestData("empty_flac.oga");
    const stream = new ByteVectorStream(data);
    {
      const f = await OggFlacFile.open(stream, true, ReadStyle.Average);
      f.tag()!.title = text;
      await f.save();
    }

    await stream.seek(0);
    {
      const f = await OggFlacFile.open(stream, true, ReadStyle.Average);
      expect(f.isValid).toBe(true);
      expect(await f.fileLength()).toBe(141141);
      expect((await f.lastPageHeader())?.sequenceNumber).toBe(21);
      expect((await f.packet(0)).length).toBe(51);
      expect((await f.packet(1)).length).toBe(131126);
      expect((await f.packet(2)).length).toBe(22);
      expect((await f.packet(3)).length).toBe(8196);
      expect(f.tag()!.title).toBe(text);
      expect(f.audioProperties()?.lengthInMilliseconds).toBe(3705);

      // Phase 2: shrink back to small title
      f.tag()!.title = "ABCDE";
      await f.save();
    }

    await stream.seek(0);
    {
      const f = await OggFlacFile.open(stream, true, ReadStyle.Average);
      expect(f.isValid).toBe(true);
      expect(await f.fileLength()).toBe(9128);
      expect((await f.lastPageHeader())?.sequenceNumber).toBe(5);
      expect((await f.packet(0)).length).toBe(51);
      expect((await f.packet(1)).length).toBe(59);
      expect((await f.packet(2)).length).toBe(22);
      expect((await f.packet(3)).length).toBe(8196);
      expect(f.tag()!.title).toBe("ABCDE");
      expect(f.audioProperties()?.lengthInMilliseconds).toBe(3705);
    }
  });
});
