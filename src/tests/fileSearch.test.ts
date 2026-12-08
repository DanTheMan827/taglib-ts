/** @packageDocumentation Cross-buffer file search regressions. */
import { expect, it } from "vitest";
import { ByteVector } from "../byteVector.js";
import { File } from "../file.js";
import { ByteVectorStream } from "../toolkit/byteVectorStream.js";

class SearchFile extends File {
  override tag() { return null; }
  override audioProperties() { return null; }
  override async save() { return false; }
}

it("finds the last match at each possible buffer alignment", async () => {
  // C++: TestFile::testRFindAcrossBufferBoundary (upstream f151d86c).
  const stream = new ByteVectorStream(ByteVector.fromSize(3000,120));
  const file = new SearchFile(stream);
  const marker = ByteVector.fromString("OggS");
  for (let pos = 0; pos <= 2996; ++pos) {
    await stream.seek(pos);
    await stream.writeBlock(marker);
    expect(await file.rfind(marker)).toBe(pos);
    expect(await file.rfind(marker,pos)).toBe(pos);
    await stream.seek(pos);
    await stream.writeBlock(ByteVector.fromString("xxxx"));
  }
  for (const pos of [100,1978]) {
    await stream.seek(pos);
    await stream.writeBlock(marker);
  }
  expect(await file.rfind(marker)).toBe(1978);
  expect(await file.rfind(marker,1977)).toBe(100);
  const larger = ByteVector.fromSize(1024,121);
  await stream.seek(1976);
  await stream.writeBlock(larger);
  expect(await file.rfind(larger)).toBe(1976);
});
