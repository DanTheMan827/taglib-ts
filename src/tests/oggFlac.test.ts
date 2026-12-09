/** @packageDocumentation OGG FLAC file format tests — ported from taglib/tests/test_oggflac.cpp */

import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { OggFlacFile } from "../ogg/flac/oggFlacFile.js";
import { OggFile } from "../ogg/oggFile.js";
import { ByteVector } from "../byteVector.js";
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
  it.each([0, 1, 65535])("reads metadata to its last-block marker with a declared count of %i", async count => {
    // TypeScript-only test; native Ogg::FLAC::File::scan follows metadata flags, not the mapping count.
    const stream = new ByteVectorStream(readTestData("empty_flac.oga"));
    const file = await OggFlacFile.open(stream);
    file.tag().title = "Metadata before the last block";
    expect(await file.save()).toBe(true);
    const identification = ByteVector.fromByteVector(await file.packet(0));
    identification.set(7, count >>> 8);
    identification.set(8, count & 0xff);
    file.setPacket(0, identification);
    expect(await OggFile.prototype.save.call(file)).toBe(true);
    const reread = await OggFlacFile.open(stream);
    expect(reread.isValid).toBe(true);
    expect(reread.tag().title).toBe("Metadata before the last block");
    expect(reread.tag().vendorId).toBe("reference libFLAC 1.2.1 20070917");
    expect(reread.audioProperties()?.lengthInMilliseconds).toBe(3705);
  });

  it("bounds continued metadata packets even when the mapping declares zero headers", async () => {
    // TypeScript-only test; native Ogg::FLAC::File::scan bounds every metadata packet at (1 << 24) + 17.
    const stream = new ByteVectorStream(readTestData("empty_flac.oga"));
    const file = await OggFlacFile.open(stream);
    const identification = ByteVector.fromByteVector(await file.packet(0));
    identification.set(7, 0);
    identification.set(8, 0);
    file.setPacket(0, identification);
    const metadata = ByteVector.fromSize((1 << 24) + 18, 0x78);
    metadata.set(0, 0x84);
    file.setPacket(1, metadata);
    expect(await OggFile.prototype.save.call(file)).toBe(true);
    const reread = await OggFlacFile.open(stream);
    expect(reread.isValid).toBe(false);
    expect((await reread.packet(1)).isEmpty).toBe(true);
  });

  it("ends the metadata size limit at the last-block marker even with an overstated count", async () => {
    // TypeScript-only test; native Ogg::FLAC::File::scan stops bounded reads at the last metadata block.
    const stream = new ByteVectorStream(readTestData("empty_flac.oga"));
    const file = await OggFlacFile.open(stream);
    const identification = ByteVector.fromByteVector(await file.packet(0));
    identification.set(7, 0xff);
    identification.set(8, 0xff);
    file.setPacket(0, identification);
    const audio = ByteVector.fromSize(128 * 1024);
    audio.set(0, 0xff);
    audio.set(1, 0xf8);
    file.setPacket(4, audio);
    expect(await OggFile.prototype.save.call(file)).toBe(true);

    const policy = OggFlacFile.prototype as unknown as {
      maxPacketAssemblySize(index: number, identification?: ByteVector, previousPacket?: ByteVector): number;
    };
    const original = policy.maxPacketAssemblySize;
    const limit = vi.spyOn(policy, "maxPacketAssemblySize").mockImplementation(function (this: typeof policy, ...args) {
      const maximum = original.apply(this, args);
      return Number.isFinite(maximum) ? Math.min(maximum, 70_000) : maximum;
    });
    try {
      const reread = await OggFlacFile.open(stream);
      expect(reread.isValid).toBe(true);
      expect((await reread.packet(4)).equals(audio)).toBe(true);
    } finally {
      limit.mockRestore();
    }
  });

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
