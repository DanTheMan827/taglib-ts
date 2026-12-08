/** @packageDocumentation Tests for stream-level file searching. */
import { describe, expect, it } from "vitest";
import { ByteVector } from "../byteVector.js";
import { File } from "../file.js";
import { ByteVectorStream } from "../toolkit/byteVectorStream.js";

/** Metadata-independent file used to exercise the stream search helpers. */
class SearchFile extends File {
  tag(): null { return null; }
  audioProperties(): null { return null; }
  async save(): Promise<boolean> { return false; }
}

describe("file search", () => {
  it("finds patterns at every offset, including those straddling the read window", async () => {
    // C++: test_file.cpp – TestFile::testRFindAcrossBufferBoundary
    const stream = new ByteVectorStream(ByteVector.fromSize(3000, 0x78));
    const file = new SearchFile(stream);
    const magic = ByteVector.fromString("OggS");
    const filler = ByteVector.fromString("xxxx");
    for (let offset = 0; offset <= 2996; offset++) {
      await stream.seek(offset);
      await stream.writeBlock(magic);
      expect(await file.rfind(magic)).toBe(offset);
      expect(await file.rfind(magic, offset)).toBe(offset);
      await stream.seek(offset);
      await stream.writeBlock(filler);
    }
    for (const offset of [100, 1978]) {
      await stream.seek(offset);
      await stream.writeBlock(magic);
    }
    expect(await file.rfind(magic)).toBe(1978);
    expect(await file.rfind(magic, 1977)).toBe(100);
    const long = ByteVector.fromSize(1024, 0x79);
    await stream.seek(1976);
    await stream.writeBlock(long);
    expect(await file.rfind(long)).toBe(1976);
  });
});
