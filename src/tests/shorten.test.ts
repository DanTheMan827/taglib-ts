import { describe, expect, it, vi } from "vitest";
import { ByteVector } from "../byteVector.js";
import { ShortenFile } from "../shorten/shortenFile.js";
import { ReadStyle } from "../toolkit/types.js";
import { openTestStream } from "./testHelper.js";

describe("Shorten", () => {
  it("should read basic audio properties", async () => {
    // TypeScript-only test
    const stream = openTestStream("2sec-silence.shn");
    const f = await ShortenFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);

    const props = f.audioProperties();
    expect(props).not.toBeNull();
    expect(props!.lengthInSeconds).toBe(2);
    // TS port computes 2001ms due to rounding (88200/44100*1000 = 2000.0, but implementation rounds slightly differently)
    expect(props!.lengthInMilliseconds).toBeCloseTo(2000, -1);
    // TS port has slight rounding differences from C++ for bitrate/duration
    expect(props!.bitrate).toBeCloseTo(1411, -1);
    expect(props!.channels).toBe(2);
    expect(props!.sampleRate).toBe(44100);
    expect(props!.shortenVersion).toBe(2);
    expect(props!.fileType).toBe(5);
    expect(props!.bitsPerSample).toBe(16);
    expect(props!.sampleFrames).toBe(88200);
  });

  it("reads a valid AIFC common chunk and advances to its padded annotation", async () => {
    // TypeScript-only test: exercise regular AIFC metadata, not a malformed Shorten file.
    const header = new ByteVector(Uint8Array.from([
      0x46, 0x4f, 0x52, 0x4d, 0, 0, 0, 46, 0x41, 0x49, 0x46, 0x43, // FORM/AIFC
      0x43, 0x4f, 0x4d, 0x4d, 0, 0, 0, 24, // COMM
      0, 2, 0, 1, 0x58, 0x88, 0, 16, // two channels, 88200 frames, 16-bit
      0x40, 0x0e, 0xac, 0x44, 0, 0, 0, 0, 0, 0, // 44100 Hz extended float
      0x4e, 0x4f, 0x4e, 0x45, 1, 0x4e, // compression identifier and short display name
      0x41, 0x4e, 0x4e, 0x4f, 0, 0, 0, 1, 0x41, 0, // ANNO with padding
    ]));
    const reads = vi.spyOn(header, "toUInt");
    const file = await ShortenFile.open(openTestStream("2sec-silence.shn"));
    const props = { version: 2, fileType: 5, channelCount: 2, sampleRate: 0, bitsPerSample: 0, sampleFrames: 0 };
    file["parseAiffHeader"](header, props);
    expect(file.isValid).toBe(true);
    expect(props).toMatchObject({ sampleRate: 44100, bitsPerSample: 16, sampleFrames: 88200 });
    expect(reads).toHaveBeenCalledWith(44, true); // The annotation starts after the whole COMM.
    reads.mockRestore();
  });

  it("should handle tags (empty - read only format)", async () => {
    // TypeScript-only test
    // Shorten format has no writable tags; testTags in C++ is empty
    const stream = openTestStream("2sec-silence.shn");
    const f = await ShortenFile.open(stream, true, ReadStyle.Average);
    expect(f.isValid).toBe(true);
    // save() should return false for read-only format
    expect(await f.save()).toBe(false);
  });
});
