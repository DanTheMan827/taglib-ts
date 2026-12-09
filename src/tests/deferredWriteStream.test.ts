/** @packageDocumentation Tests for editing, copying and committing a deferred byte stream. */
import { describe, expect, it } from "vitest";
import { ByteVector } from "../byteVector.js";
import { ByteVectorStream } from "../toolkit/byteVectorStream.js";
import { DeferredWriteStream } from "../toolkit/deferredWriteStream.js";
import { type IOStream } from "../toolkit/ioStream.js";
import { Position } from "../toolkit/types.js";
import { Mp4File } from "../mp4/mp4File.js";
import { readTestDataBV } from "./testHelper.js";

/** Deterministic nonconstant bytes, matching the native fixture helper. */
function pattern(length: number): Uint8Array {
  let state = 0x13579bdf;
  return Uint8Array.from({ length }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state >>> 24;
  });
}

/** Get the stream contents without changing the test's edit results. */
async function whole(stream: IOStream): Promise<Uint8Array> {
  await stream.seek(0);
  return (await stream.readBlock(await stream.length())).data;
}

class CountingStream extends ByteVectorStream {
  written = 0;
  override async writeBlock(data: ByteVector): Promise<void> {
    this.written += data.length;
    await super.writeBlock(data);
  }
}

describe("DeferredWriteStream", () => {
  it("preserves the logical cursor when clearing underlying stream flags", async () => {
    // TypeScript-only test; native DeferredWriteStream::clear preserves tell().
    const base = new ByteVectorStream(ByteVector.fromString("abcdef"));
    const stream = await DeferredWriteStream.open(base);
    await stream.seek(4);
    await stream.clear();
    expect(await stream.tell()).toBe(4);
    await stream.writeBlock(ByteVector.fromString("X"));
    expect(await stream.commit()).toBe(true);
    expect(base.data().toString()).toBe("abcdXf");
  });

  it.each([2, 6, 8])("preserves the logical cursor when truncating to %i bytes", async length => {
    // TypeScript-only test; native DeferredWriteStream::truncate preserves tell().
    const base = new ByteVectorStream(ByteVector.fromString("abcdef"));
    const stream = await DeferredWriteStream.open(base);
    await stream.seek(4);
    await stream.truncate(length);
    expect(await stream.tell()).toBe(4);
    expect(await stream.length()).toBe(length);
    await stream.writeBlock(ByteVector.fromString("X"));
    expect(await stream.commit()).toBe(true);
    const expected = length === 2 ? "ab\0\0X" : length === 6 ? "abcdXf" : "abcdXf\0\0";
    expect(base.data().toString()).toBe(expected);
  });

  it("matches immediate editing after deterministic mixes of edits", async () => {
    // C++: TestDeferredWriteStream::testRandomEditsMatchByteVectorStream (4accfdaf).
    for (let seed = 0; seed < 30; seed++) {
      let state = seed;
      const below = (n: number) => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return n > 0 ? state % n : 0;
      };
      const base = new ByteVectorStream(pattern(20000));
      const direct = new ByteVectorStream(pattern(20000));
      const deferred = await DeferredWriteStream.open(base);
      for (let i = 0; i < 24; ++i) {
        const length = await direct.length();
        const at = below(length + 1);
        const size = below(100);
        const data = new ByteVector(pattern(size));
        switch (i % 5) {
          case 0:
            await direct.seek(at); await deferred.seek(at);
            await direct.writeBlock(data); await deferred.writeBlock(data);
            break;
          case 1:
            await direct.insert(data, at, Math.min(7, length - at));
            await deferred.insert(data, at, Math.min(7, length - at));
            break;
          case 2:
            await direct.removeBlock(at, Math.min(size, length - at));
            await deferred.removeBlock(at, Math.min(size, length - at));
            break;
          case 3:
            await direct.truncate(length - 25 + size);
            await deferred.truncate(length - 25 + size);
            break;
          default:
            await direct.seek(at); await deferred.seek(at);
            expect((await deferred.readBlock(size)).data).toEqual((await direct.readBlock(size)).data);
        }
        expect(new ByteVector(await whole(deferred)).equals(direct.data())).toBe(true);
        expect(await deferred.length()).toBe(await direct.length());
      }
      const copy = new ByteVectorStream(pattern(10));
      expect(await deferred.writeTo(copy)).toBe(true);
      expect(copy.data().equals(direct.data())).toBe(true);
      expect(base.data().data).toEqual(pattern(20000));
      expect(await deferred.commit()).toBe(true);
      expect(base.data().equals(direct.data())).toBe(true);
      expect(deferred.hasChanges()).toBe(false);
    }
  });

  it.each([true, false])("writes only the changed and displaced spans (balanced: %s)", async balanced => {
    // C++: testCommitWritesOnlyWhatMoved and testGrowthMovesTheRestOnce.
    const base = new CountingStream(pattern(1 << 20));
    const stream = await DeferredWriteStream.open(base);
    await stream.insert(ByteVector.fromSize(16, 0x78), 100);
    if (balanced) await stream.removeBlock(4116, 16);
    expect(stream.bytesToMove()).toBe(balanced ? 4000 : (1 << 20) - 100);
    expect(base.written).toBe(0);
    expect(await stream.commit()).toBe(true);
    expect(base.written).toBe(balanced ? 4016 : (1 << 20) - 84);
  });

  it("does not report stable original spans as moved", async () => {
    // C++: TestDeferredWriteStream::testBytesToMove.
    const data = ByteVector.fromSize(16, 0x78);
    const stream = await DeferredWriteStream.open(new ByteVectorStream(pattern(1000)));
    expect(stream.hasChanges()).toBe(false);
    await stream.seek(100);
    await stream.writeBlock(data);
    expect(stream.hasChanges()).toBe(true);
    expect(stream.bytesToMove()).toBe(0);
    await stream.seek(0, Position.End);
    await stream.writeBlock(data);
    expect(stream.bytesToMove()).toBe(0);
  });

  it("refuses to commit changes to a read-only stream", async () => {
    // C++: TestDeferredWriteStream::testReadOnlyCommitRefused.
    class ReadOnly extends ByteVectorStream { override readOnly(): boolean { return true; } }
    const input = new ReadOnly(pattern(32));
    const stream = await DeferredWriteStream.open(input);
    await stream.insert(ByteVector.fromString("x"), 0);
    expect(await stream.commit()).toBe(false);
    expect(input.data().data).toEqual(pattern(32));
  });

  it("saves the same MP4 with or without deferred writing", async () => {
    // C++: TestDeferredWriteStream::testMP4SaveMatchesFileStream.
    const original = readTestDataBV("blank_video.m4v");
    const plain = new ByteVectorStream(original);
    const base = new ByteVectorStream(original);
    const deferred = await DeferredWriteStream.open(base);
    for (const stream of [plain, deferred]) {
      const file = await Mp4File.open(stream);
      expect(file.isValid).toBe(true);
      const chapters = [0, 100, 200].map((startTime, i) => ({ title: `Chapter ${i + 1}`, startTime }));
      file.tag()!.title = "A title long enough to grow the moov atom";
      file.setNeroChapters(chapters);
      file.setQtChapters(chapters);
      expect(await file.save()).toBe(true);
    }
    expect(base.data().equals(original)).toBe(true);
    expect(deferred.bytesToMove()).toBeGreaterThan(0);
    expect(await deferred.commit()).toBe(true);
    expect(base.data().equals(plain.data())).toBe(true);
  });
});
