/** @packageDocumentation Abstract base class for RIFF/FORM container formats (WAV, AIFF). Handles chunk parsing and manipulation. */

import { ByteVector, StringType } from "../byteVector.js";
import { File } from "../file.js";
import type { offset_t } from "../toolkit/types.js";
import type { IOStream } from "../toolkit/ioStream.js";

/**
 * Returns `true` if every byte in the four-character chunk name is a printable
 * ASCII character (>= 0x20), matching C++ `RIFF::File::isValidChunkName()`.
 */
function isValidChunkName(name: string): boolean {
  for (let i = 0; i < name.length; i++) {
    if (name.charCodeAt(i) < 0x20) return false;
  }
  return name.length === 4;
}

/**
 * Metadata about a single RIFF/FORM chunk stored during parsing.
 */
interface ChunkInfo {
  /** Four-character chunk identifier (e.g. `"fmt "`, `"data"`, `"ID3 "`). */
  name: string;
  /** Byte offset of the chunk data within the file (past the 8-byte chunk header). */
  offset: offset_t;
  /** Byte size of the chunk data as recorded in the chunk header. */
  size: number;
  /** Number of pad bytes appended after the data to align to an even boundary (0 or 1). */
  padding: number;
}

/**
 * Abstract base for RIFF container formats (WAV uses little-endian "RIFF",
 * AIFF uses big-endian "FORM").
 *
 * File layout:
 *   fileId(4) + fileSize(4) + format(4) + chunks…
 * Each chunk:
 *   chunkId(4) + chunkSize(4) + data (padded to even byte boundary)
 */
export abstract class RiffFile extends File {
  /** Whether multi-byte integers in this container are big-endian (`true` for AIFF/FORM, `false` for WAV/RIFF). */
  protected _bigEndian: boolean;
  /** Ordered list of chunks found during header parsing. */
  private _chunks: ChunkInfo[] = [];
  /** Format identifier read from bytes 8–11 of the file header (e.g. `"WAVE"`, `"AIFF"`). */
  private _format: string = "";
  /** RF64/BW64 uses a sentinel at offset 4 and stores real sizes in ds64. */
  private _longForm = false;
  /** Offset of the first byte of the ds64 payload. */
  private _ds64Offset = 0;

  /**
   * Protected constructor — subclasses call this to set up the stream and endianness.
   * @param stream - The underlying I/O stream for the container file.
   * @param bigEndian - `true` for big-endian (AIFF/FORM), `false` for little-endian (WAV/RIFF).
   */
  protected constructor(stream: IOStream, bigEndian: boolean) {
    super(stream);
    this._bigEndian = bigEndian;
  }

  // ---------------------------------------------------------------------------
  // Chunk access
  // ---------------------------------------------------------------------------

  /**
   * Total number of top-level chunks found in the file.
   * @returns The chunk count.
   */
  get chunkCount(): number {
    return this._chunks.length;
  }

  /**
   * Returns the four-character identifier of the chunk at the given index.
   * @param index - Zero-based chunk index.
   * @returns The chunk name (e.g. `"fmt "`, `"data"`).
   */
  chunkName(index: number): string {
    return this._chunks[index].name;
  }

  /**
   * Returns the byte offset of the chunk data (past the 8-byte header) at the given index.
   * @param index - Zero-based chunk index.
   * @returns Byte offset within the file.
   */
  chunkOffset(index: number): offset_t {
    return this._chunks[index].offset;
  }

  /**
   * Returns the data size (in bytes) of the chunk at the given index.
   * @param index - Zero-based chunk index.
   * @returns Chunk data size in bytes.
   */
  chunkDataSize(index: number): number {
    return this._chunks[index].size;
  }

  /**
   * Reads and returns the raw data bytes of the chunk at the given index.
   * @param index - Zero-based chunk index.
   * @returns A promise resolving to the chunk's data as a {@link ByteVector}.
   */
  async chunkData(index: number): Promise<ByteVector> {
    await this.seek(this._chunks[index].offset);
    return await this.readBlock(this._chunks[index].size);
  }

  /**
   * Returns the number of pad bytes (0 or 1) appended to the chunk at the given index.
   * @param index - Zero-based chunk index.
   * @returns Padding byte count.
   */
  chunkPadding(index: number): number {
    return this._chunks[index].padding;
  }

  /** The format identifier from the file header (e.g. `"WAVE"`, `"AIFF"`, `"AIFC"`). */
  get riffFormat(): string {
    return this._format;
  }

  // ---------------------------------------------------------------------------
  // Chunk manipulation
  // ---------------------------------------------------------------------------

  /**
   * Set (or add) a chunk with the given four-character name.
   * If `overwrite` is `true` (default) and a chunk with the same name already
   * exists, its data is replaced in-place; otherwise a new chunk is appended.
   * @param name - Four-character chunk identifier.
   * @param data - Raw data bytes to store in the chunk.
   * @param overwrite - When `true`, replace an existing chunk with the same name.
   */
  async setChunkData(name: string, data: ByteVector, overwrite: boolean = true): Promise<void> {
    if (this.readOnly) return;

    const index = overwrite ? this._chunks.findIndex(chunk => chunk.name === name) : -1;
    if (index !== -1) {
      await this.replaceChunkAt(index, data);
      return;
    }

    // Append new chunk at end of file
    const padding = data.length % 2 !== 0 ? 1 : 0;
    const header = ByteVector.fromString(
      name.padEnd(4, " ").substring(0, 4),
      StringType.Latin1,
    );
    header.append(ByteVector.fromUInt(data.length, this._bigEndian));
    header.append(data);
    if (padding) header.append(0);

    const endOffset = await this.fileLength();
    await this.seek(endOffset);
    await this.writeBlock(header);

    this._chunks.push({
      name,
      offset: endOffset + 8,
      size: data.length,
      padding,
    });

    await this.updateFileSize();
  }

  /** Replace the payload at an existing index without disturbing its order. */
  protected async replaceChunkAt(index: number, data: ByteVector): Promise<void> {
    const chunk = this._chunks[index];
    if (this.readOnly || !chunk) return;
    const oldSize = chunk.size + chunk.padding;
    const padding = data.length % 2;
    const header = ByteVector.fromString(chunk.name, StringType.Latin1);
    header.append(ByteVector.fromUInt(data.length, this._bigEndian));
    header.append(data);
    if (padding) header.append(0);
    await this.insert(header, chunk.offset - 8, 8 + oldSize);
    const delta = data.length + padding - oldSize;
    chunk.size = data.length;
    chunk.padding = padding;
    for (let i = index + 1; i < this._chunks.length; i++) this._chunks[i].offset += delta;
    await this.updateFileSize();
  }

  /** Remove the chunk at an existing index. */
  protected async removeChunkAt(index: number): Promise<void> {
    const chunk = this._chunks[index];
    if (this.readOnly || !chunk) return;
    const size = 8 + chunk.size + chunk.padding;
    await this.removeBlock(chunk.offset - 8, size);
    this._chunks.splice(index, 1);
    for (let i = index; i < this._chunks.length; i++) this._chunks[i].offset -= size;
    await this.updateFileSize();
  }

  /** Remove the first chunk with the specified name. */
  async removeChunk(name: string): Promise<void> {
    const index = this._chunks.findIndex(chunk => chunk.name === name);
    if (index !== -1) await this.removeChunkAt(index);
  }

  /** Remove all chunks with the specified name. */
  async removeAllChunks(name: string): Promise<void> {
    for (let i = this._chunks.length - 1; i >= 0; i--) {
      if (this._chunks[i].name === name) await this.removeChunkAt(i);
    }
  }

  // ---------------------------------------------------------------------------
  // Internal parsing
  // ---------------------------------------------------------------------------

  /**
   * Reads the RIFF/FORM file header and populates the internal chunk list.
   * Sets `_valid` to `false` if the file header is missing or unrecognised.
   */
  protected async parseHeader(): Promise<void> {
    await this.seek(0);
    const header = await this.readBlock(12);
    if (header.length < 12) {
      this._valid = false;
      return;
    }

    const fileId = header.mid(0, 4).toString(StringType.Latin1);
    this._longForm = !this._bigEndian && (fileId === "RF64" || fileId === "BW64");
    if (fileId !== "RIFF" && fileId !== "FORM" && !this._longForm) {
      this._valid = false;
      return;
    }

    this._format = header.mid(8, 4).toString(StringType.Latin1);

    // Walk chunks
    let pos: offset_t = 12;
    const fileLen = await this.fileLength();
    let dataSize64 = 0n;

    while (fileLen - pos >= 8) {
      if (this._chunks.length >= 50_000) {
        this._valid = false;
        return;
      }
      await this.seek(pos);
      const chunkHeader = await this.readBlock(8);
      if (chunkHeader.length < 8) break;

      const chunkName = chunkHeader.mid(0, 4).toString(StringType.Latin1);

      // Reject chunks whose 4-byte ID contains non-printable characters (< 0x20).
      if (!isValidChunkName(chunkName)) break;

      const declaredSize = chunkHeader.toUInt(4, this._bigEndian);
      const dataOffset = pos + 8;
      const available = fileLen - dataOffset;
      if (this._longForm && chunkName === "ds64" && this._chunks.length === 0 &&
        Math.min(declaredSize, available) >= 28) {
        const ds64 = await this.readBlock(28);
        if (ds64.length === 28) {
          this._ds64Offset = dataOffset;
          dataSize64 = ds64.toULongLong(8, false);
        }
      }

      let chunkSize = declaredSize;
      if (this._longForm && chunkName === "data" && declaredSize === 0xffffffff && dataSize64 > 0n) {
        chunkSize = dataSize64 > BigInt(available) ? available : Number(dataSize64);
      }
      // Clamp oversized chunks to the remaining file.
      chunkSize = Math.min(chunkSize, available);
      const padding = chunkSize % 2 !== 0 ? 1 : 0;

      this._chunks.push({
        name: chunkName,
        offset: dataOffset,
        size: chunkSize,
        padding,
      });

      pos = dataOffset + chunkSize + padding;
    }
  }

  /**
   * Rewrites the 4-byte file-size field at byte offset 4 to reflect the current file length.
   */
  private async updateFileSize(): Promise<void> {
    const size = (await this.fileLength()) - 8;
    await this.seek(4);
    await this.writeBlock(ByteVector.fromUInt(this._longForm ? 0xffffffff : size, this._bigEndian));
    if (this._longForm && this._ds64Offset > 0) {
      await this.seek(this._ds64Offset);
      await this.writeBlock(ByteVector.fromULongLong(BigInt(size), false));
    }
  }
}
