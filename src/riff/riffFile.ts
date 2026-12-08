/** @packageDocumentation Abstract base class for RIFF/FORM container formats (WAV, AIFF). Handles chunk parsing and manipulation. */

import { ByteVector, StringType } from "../byteVector.js";
import { File } from "../file.js";
import type { offset_t } from "../toolkit/types.js";
import type { IOStream } from "../toolkit/ioStream.js";

const MAX_RIFF_CHUNK_COUNT = 50_000;
const LONG_FORM_SIZE_SENTINEL = 0xffffffff;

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
  /** Audio extent was shortened to fit the physical file. */
  clamped?: boolean;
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
  protected _isLongForm = false;
  private _ds64Offset: number | null = null;
  private _dataSize64 = 0n;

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
    return Math.min(Math.max(0, this.chunkDataSize64(index)), LONG_FORM_SIZE_SENTINEL);
  }

  /** Returns a chunk's full data size in bytes, including RF64/BW64 audio larger than 4 GiB. */
  chunkDataSize64(index: number): number {
    return this._chunks[index]?.size ?? 0;
  }

  /**
   * Reads and returns the raw data bytes of the chunk at the given index.
   * @param index - Zero-based chunk index.
   * @returns A promise resolving to the chunk's data as a {@link ByteVector}.
   */
  async chunkData(index: number): Promise<ByteVector> {
    await this.seek(this._chunks[index].offset);
    return await this.readBlock(this.chunkDataSize(index));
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
    if (index >= 0) await this.setChunkDataAt(index, data);
    else await this.appendChunk(name, data);
  }

  /**
   * Replace a specific chunk without moving it relative to other chunks.
   * @param index - Index of the chunk to replace.
   * @param data - New chunk payload.
   */
  protected async setChunkDataAt(index: number, data: ByteVector): Promise<void> {
    const chunk = this._chunks[index];
    if (!chunk || this.readOnly) return;
    const padding = data.length % 2;
    const header = ByteVector.fromString(chunk.name.padEnd(4, " ").substring(0, 4), StringType.Latin1);
    header.append(ByteVector.fromUInt(data.length, this._bigEndian));
    header.append(data);
    if (padding) header.append(0);
    const oldSize = chunk.size + chunk.padding;
    await this.insert(header, chunk.offset - 8, 8 + oldSize);
    const delta = data.length + padding - oldSize;
    chunk.size = data.length;
    chunk.padding = padding;
    chunk.clamped = false;
    for (let i = index + 1; i < this._chunks.length; ++i) this._chunks[i].offset += delta;
    await this.updateFileSize();
  }

  /**
   * Append a new chunk even when another chunk has the same name.
   * @param name - Four-character chunk identifier.
   * @param data - Raw payload.
   */
  protected async appendChunk(name: string, data: ByteVector): Promise<void> {
    if (this.readOnly) return;
    // Append new chunk at end of file
    const padding = data.length % 2 !== 0 ? 1 : 0;
    const header = ByteVector.fromString(
      name.padEnd(4, " ").substring(0, 4),
      StringType.Latin1,
    );
    header.append(ByteVector.fromUInt(data.length, this._bigEndian));
    header.append(data);
    if (padding) header.append(0);

    const last = this._chunks[this._chunks.length - 1];
    if (!last) return;
    if (last.clamped && !this._isLongForm) {
      await this.seek(last.offset - 4);
      await this.writeBlock(ByteVector.fromUInt(last.size, this._bigEndian));
      last.clamped = false;
    }

    let endOffset = last.offset + last.size + last.padding;
    if (endOffset % 2 !== 0) {
      if (last.padding) {
        await this.removeBlock(--endOffset, 1);
        last.padding = 0;
      } else {
        await this.insert(ByteVector.fromSize(1, 0), endOffset++, 0);
        last.padding = 1;
      }
    }
    await this.insert(header, endOffset, 0);

    this._chunks.push({
      name,
      offset: endOffset + 8,
      size: data.length,
      padding,
    });

    await this.updateFileSize();
  }

  /**
   * Remove the first chunk matching `name` from both the file and the in-memory chunk list.
   * @param name - Four-character chunk identifier to remove.
   */
  async removeChunk(name: string): Promise<void> {
    if (this.readOnly) return;

    const index = this._chunks.findIndex(chunk => chunk.name === name);
    if (index >= 0) await this.removeChunkAt(index);
  }

  /**
   * Remove one chunk at a known index and shift all following offsets.
   * @param index - The zero-based index in the chunk list.
   */
  protected async removeChunkAt(index: number): Promise<void> {
    const chunk = this._chunks[index];
    if (!chunk || this.readOnly) return;
    const totalRemove = 8 + chunk.size + chunk.padding;
    await this.removeBlock(chunk.offset - 8, totalRemove);
    for (let j = index + 1; j < this._chunks.length; j++) {
      this._chunks[j].offset -= totalRemove;
    }
    this._chunks.splice(index, 1);
    await this.updateFileSize();
  }

  /**
   * Remove ALL chunks matching `name` from both the file and the in-memory chunk list.
   * Matches C++ `RIFF::File::removeChunk(const ByteVector &name)` which removes all occurrences.
   * @param name - Four-character chunk identifier to remove.
   */
  async removeAllChunks(name: string): Promise<void> {
    if (this.readOnly) return;

    // Iterate in reverse so that removing a chunk doesn't shift the indices of chunks still to process.
    for (let i = this._chunks.length - 1; i >= 0; i--) {
      if (this._chunks[i].name === name) {
        const totalRemove = 8 + this._chunks[i].size + this._chunks[i].padding;
        const chunkHeaderOffset = this._chunks[i].offset - 8;

        await this.removeBlock(chunkHeaderOffset, totalRemove);

        // Shift subsequent chunk offsets (those that were after this chunk in file)
        for (let j = i + 1; j < this._chunks.length; j++) {
          this._chunks[j].offset -= totalRemove;
        }

        this._chunks.splice(i, 1);
        await this.updateFileSize();
      }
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
    this._isLongForm = !this._bigEndian && (fileId === "RF64" || fileId === "BW64");
    if (fileId !== "RIFF" && fileId !== "FORM" && !this._isLongForm) {
      this._valid = false;
      return;
    }

    this._format = header.mid(8, 4).toString(StringType.Latin1);

    // Walk chunks
    let pos: offset_t = 12;
    const fileLen = await this.fileLength();
    if (!Number.isSafeInteger(fileLen) || fileLen < 0) {
      this._valid = false;
      return;
    }

    // Check remaining space without adding a header width to the file offset.
    while (pos >= 0 && pos <= fileLen && fileLen - pos >= 8) {
      if (this._chunks.length >= MAX_RIFF_CHUNK_COUNT) {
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
      const available = fileLen - pos - 8;
      const dataOffset = pos + 8;
      if (this._isLongForm && this._chunks.length === 0 && chunkName === "ds64" && declaredSize >= 28) {
        const ds64 = await this.readBlock(28);
        if (ds64.length === 28) {
          this._ds64Offset = dataOffset;
          this._dataSize64 = ds64.toULongLong(8, false);
        }
      }

      // Clamp the decoded payload to the available bytes, before converting a long size to Number.
      const usesLongSize = this._isLongForm && chunkName === "data"
        && declaredSize === LONG_FORM_SIZE_SENTINEL && this._dataSize64 > 0n;
      const clamped = !usesLongSize && declaredSize > available;
      if (clamped && chunkName !== (this._bigEndian ? "SSND" : "data")) break;
      const chunkSize = usesLongSize
        ? (this._dataSize64 > BigInt(available) ? available : Number(this._dataSize64))
        : Math.min(declaredSize, available);
      const end = dataOffset + chunkSize;
      let padding = 0;
      if (end % 2 !== 0 && end < fileLen) {
        await this.seek(end);
        const byte = await this.readBlock(1);
        if (byte.length === 1 && (byte.get(0) === 0 ||
          isValidChunkName((await this.readBlock(4)).toString(StringType.Latin1)))) padding = 1;
      }

      this._chunks.push({
        name: chunkName,
        offset: dataOffset,
        size: chunkSize,
        padding,
        clamped,
      });

      pos = dataOffset + chunkSize + padding;
    }
  }

  /**
   * Rewrites the 4-byte file-size field at byte offset 4 to reflect the current file length.
   */
  private async updateFileSize(): Promise<void> {
    if (this._isLongForm) {
      const first = this._chunks[0];
      const last = this._chunks[this._chunks.length - 1];
      if (!first || !last) return;
      const size = last.offset + last.size + last.padding - first.offset + 12;
      await this.seek(4);
      await this.writeBlock(ByteVector.fromUInt(LONG_FORM_SIZE_SENTINEL, false));
      if (this._ds64Offset !== null) {
        await this.seek(this._ds64Offset);
        await this.writeBlock(ByteVector.fromULongLong(BigInt(size), false));
      }
      return;
    }

    const last = this._chunks[this._chunks.length - 1];
    if (!last) return;
    const size = last.offset + last.size + last.padding - 8;
    await this.seek(4);
    await this.writeBlock(ByteVector.fromUInt(size, this._bigEndian));
  }
}
