/** @packageDocumentation Port of the upstream DeferredWriteStream test cases. */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ByteVector } from "../byteVector.js";
import { Mp4File } from "../mp4/mp4File.js";
import { ByteVectorStream } from "../toolkit/byteVectorStream.js";
import { DeferredWriteStream } from "../toolkit/deferredWriteStream.js";
import type { IOStream } from "../toolkit/ioStream.js";
import { Position } from "../toolkit/types.js";
import { readTestData } from "./testHelper.js";

/** Reproducible patterned bytes, using the generator in the native test. */
function pattern(size: number, seed = 0x13579bdf): ByteVector {
  let state = seed;
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    data[i] = state >>> 24;
  }
  return new ByteVector(data);
}

/** Read a stream from start to finish. */
async function all(stream: IOStream): Promise<ByteVector> {
  await stream.seek(0);
  return await stream.readBlock(await stream.length());
}

/** Count actual underlying byte writes. */
class CountingStream extends ByteVectorStream {
  written = 0;
  override async writeBlock(data: ByteVector): Promise<void> {
    this.written += data.length;
    await super.writeBlock(data);
  }
}

describe("DeferredWriteStream", () => {
  it("replays randomized operations like an ordinary stream", async () => {
    // C++: test_deferredwritestream.cpp – TestDeferredWriteStream::testRandomEditsMatchByteVectorStream
    for (let seed = 0; seed < 200; seed++) {
      const backing = new ByteVectorStream(pattern(20000));
      const reference = new ByteVectorStream(pattern(20000));
      const deferred = new DeferredWriteStream(backing);
      let state = seed;
      const below = (max: number): number => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return max > 0 ? state % max : 0;
      };
      for (let operation = 0; operation < 24; operation++) {
        const size = await reference.length();
        const kind = (below(0x100000000) >>> 16) % 20;
        if (kind < 6) {
          const at = below(size + 16);
          const data = pattern(1 + below(300), below(0x100000000));
          await reference.seek(at);
          await deferred.seek(at);
          await reference.writeBlock(data);
          await deferred.writeBlock(data);
        } else if (kind < 12) {
          const at = below(size + 1);
          const replace = below(Math.min(size - at, 64) + 1);
          const data = pattern(below(2000), below(0x100000000));
          await reference.insert(data, at, replace);
          await deferred.insert(data, at, replace);
        } else if (kind < 17) {
          const at = below(size + 1);
          const count = below(Math.min(size - at, 2000) + 1);
          await reference.removeBlock(at, count);
          await deferred.removeBlock(at, count);
        } else if (kind < 18) {
          const at = Math.max(0, size - 64 + below(128));
          await reference.truncate(at);
          await deferred.truncate(at);
        } else {
          const at = below(size + 1);
          const count = below(500);
          await reference.seek(at);
          await deferred.seek(at);
          expect((await reference.readBlock(count)).equals(await deferred.readBlock(count))).toBe(true);
          expect(await reference.tell()).toBe(await deferred.tell());
        }
        expect(await deferred.length()).toBe(await reference.length());
        expect((await all(reference)).equals(await all(deferred))).toBe(true);
      }

      const copy = new ByteVectorStream(pattern(1));
      expect(await deferred.writeTo(copy)).toBe(true);
      expect(reference.data().equals(copy.data())).toBe(true);
      expect(await deferred.commit()).toBe(true);
      expect(reference.data().equals(backing.data())).toBe(true);
      expect(reference.data().equals(await all(deferred))).toBe(true);
    }
  });

  it("writes only the original bytes affected by the edits", async () => {
    // C++: test_deferredwritestream.cpp – TestDeferredWriteStream::testCommitWritesOnlyWhatMoved
    const backing = new CountingStream(pattern(1 << 20));
    const stream = new DeferredWriteStream(backing);
    await stream.insert(ByteVector.fromSize(16, 0x78), 100);
    await stream.removeBlock(4116, 16);
    expect(await stream.commit()).toBe(true);
    expect(backing.written).toBe(4016);
  });

  it("moves data past a growing tag only once", async () => {
    // C++: test_deferredwritestream.cpp – TestDeferredWriteStream::testGrowthMovesTheRestOnce
    const backing = new CountingStream(pattern(1 << 20));
    const stream = new DeferredWriteStream(backing);
    await stream.insert(ByteVector.fromSize(16, 0x78), 100);
    expect(await stream.commit()).toBe(true);
    expect(backing.written).toBe(16 + (1 << 20) - 100);
  });

  it("reports moved bytes separately from writes and appends", async () => {
    // C++: test_deferredwritestream.cpp – TestDeferredWriteStream::testBytesToMove
    const create = (): DeferredWriteStream => new DeferredWriteStream(new ByteVectorStream(pattern(1000)));
    const data = pattern(16);
    const overwrite = create();
    expect(overwrite.hasChanges()).toBe(false);
    await overwrite.seek(100);
    await overwrite.writeBlock(data);
    expect(overwrite.hasChanges()).toBe(true);
    expect(overwrite.bytesToMove()).toBe(0);
    const append = create();
    await append.seek(0, Position.End);
    await append.writeBlock(data);
    expect(append.bytesToMove()).toBe(0);
    const insert = create();
    await insert.insert(data, 100);
    expect(insert.bytesToMove()).toBe(900);
    const remove = create();
    await remove.removeBlock(100, 16);
    expect(remove.bytesToMove()).toBe(884);
  });

  it("refuses to commit to a read-only backing stream", async () => {
    // C++: test_deferredwritestream.cpp – TestDeferredWriteStream::testReadOnlyCommitRefused
    class ReadOnlyStream extends CountingStream {
      override readOnly(): boolean { return true; }
    }
    const backing = new ReadOnlyStream(pattern(1000));
    const stream = new DeferredWriteStream(backing);
    await stream.insert(pattern(16), 0);
    expect(await stream.commit()).toBe(false);
    expect(backing.written).toBe(0);
    expect(backing.data().equals(pattern(1000))).toBe(true);
  });

  it("saves MP4 metadata and chapters to the same bytes as immediate writes", async () => {
    // C++: test_deferredwritestream.cpp – TestDeferredWriteStream::testMP4SaveMatchesFileStream
    const original = new Uint8Array(readTestData("blank_video.m4v"));
    const immediate = new ByteVectorStream(original);
    const backing = new ByteVectorStream(original);
    const deferred = new DeferredWriteStream(backing);
    for (const stream of [immediate, deferred]) {
      const file = await Mp4File.open(stream);
      expect(file.isValid).toBe(true);
      file.tag()!.title = "A title long enough to grow the moov atom";
      const chapters = Array.from({ length: 3 }, (_, i) => ({ title: `Chapter ${i + 1}`, startTime: i * 100 }));
      file.setNeroChapters(chapters);
      file.setQtChapters(chapters);
      expect(await file.save()).toBe(true);
    }
    const mdat = Buffer.from(original).indexOf("mdat") - 4;
    expect(deferred.bytesToMove()).toBeGreaterThanOrEqual(original.length - mdat);
    expect(await deferred.commit()).toBe(true);
    expect(backing.data().equals(immediate.data())).toBe(true);
    // Whole-file digest from the matching native test at f151d86.
    expect(createHash("sha256").update(backing.data().data).digest("hex"))
      .toBe("e29f64bbc351dc799a00f6d65570325384e4448c742c9003d0348b0fefac7460");
  });
});
