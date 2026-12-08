/** @packageDocumentation A piece-table stream for batching metadata edits. */
import { ByteVector } from "../byteVector.js";
import { IOStream } from "./ioStream.js";
import { Position } from "./types.js";

/** A logical span backed by original data, edited bytes, or implicit zeroes. */
type Piece =
  | { kind: "original"; source: number; size: number }
  | { kind: "memory"; data: ByteVector; source: number; size: number }
  | { kind: "zero"; size: number };

/** Move original bytes in bounded blocks. */
const moveBlockSize = 1024 * 1024;

/**
 * Wrap an open stream and hold edits until committed.
 * The underlying stream must not be independently modified while edits are pending.
 * Only edited ranges are stored, whereas untouched data is read on demand.
 */
export class DeferredWriteStream extends IOStream {
  /** Logical ranges in file order. */
  private pieces: Piece[];
  /** Logical offsets corresponding to the piece table. */
  private starts: number[] = [];
  /** Total logical length. */
  private total: number;
  /** Independent logical cursor. */
  private position = 0;
  /** Whether there are pending edits. */
  private changed = false;

  private constructor(private readonly stream: IOStream, length: number) {
    super();
    this.total = length;
    this.pieces = length ? [{ kind: "original", source: 0, size: length }] : [];
    this.reindex();
  }

  /** Wrap a live stream after querying its current length. */
  static async open(stream: IOStream): Promise<DeferredWriteStream> {
    return new DeferredWriteStream(stream, await stream.length());
  }

  /** @inheritdoc */
  name(): string { return this.stream.name(); }

  /** @inheritdoc */
  readOnly(): boolean { return this.stream.readOnly(); }

  /** @inheritdoc */
  isOpen(): boolean { return this.stream.isOpen(); }

  /** @inheritdoc */
  async tell(): Promise<number> { return this.position; }

  /** @inheritdoc */
  async length(): Promise<number> { return this.total; }

  /** Move the overlay position without changing the underlying cursor. */
  async seek(offset: number, position: Position = Position.Beginning): Promise<void> {
    const base = position === Position.Current ? this.position : position === Position.End ? this.total : 0;
    this.position = Math.max(0, base + offset);
  }

  /** Clear the underlying stream's flags and reset the overlay position. */
  async clear(): Promise<void> {
    await this.stream.clear();
    this.position = 0;
  }

  /** @inheritdoc */
  async readBlock(length: number): Promise<ByteVector> {
    const result = await this.readAt(this.position, length);
    this.position += result.length;
    return result;
  }

  /** @inheritdoc */
  async writeBlock(data: ByteVector): Promise<void> {
    this.replace(this.position, data.length, data);
    this.position += data.length;
  }

  /** @inheritdoc */
  async insert(data: ByteVector, start: number = 0, replace: number = 0): Promise<void> {
    this.replace(start, replace, data);
    this.position = start + data.length;
  }

  /** @inheritdoc */
  async removeBlock(start: number = 0, length: number = 0): Promise<void> {
    this.replace(start, length);
    this.position = this.total;
  }

  /** @inheritdoc */
  async truncate(length: number): Promise<void> {
    if (length !== this.total) this.replace(length, Math.max(0, this.total - length));
    this.position = Math.min(this.position, this.total);
  }

  /** Returns whether edits have not been committed. */
  hasChanges(): boolean { return this.changed; }

  /** Count retained original bytes whose offsets change. */
  bytesToMove(): number {
    return this.pieces.reduce((total, piece, i) =>
      total + (piece.kind === "original" && piece.source !== this.starts[i] ? piece.size : 0), 0);
  }

  /** Copy the logical file to an independent destination without committing. */
  async writeTo(destination: IOStream): Promise<boolean> {
    if (destination === this.stream || destination === this || destination.readOnly() || !destination.isOpen()) return false;
    await destination.seek(0);
    for (let offset = 0; offset < this.total; offset += moveBlockSize) {
      const count = Math.min(moveBlockSize, this.total - offset);
      const bytes = await this.readAt(offset, count);
      if (bytes.length !== count) return false;
      await destination.writeBlock(bytes);
    }
    await destination.truncate(this.total);
    return true;
  }

  /** Apply pending edits, moving each displaced original span only once. */
  async commit(): Promise<boolean> {
    if (!this.changed) return true;
    if (!this.isOpen() || this.readOnly()) return false;

    const runs: Array<{ source: number; destination: number; size: number }> = [];
    let originalEnd = 0;
    for (const [i, piece] of this.pieces.entries()) {
      if (piece.kind !== "original") continue;
      if (piece.source < originalEnd) return false;
      originalEnd = piece.source + piece.size;
      const destination = this.starts[i];
      const previous = runs[runs.length - 1];
      if (previous && destination - piece.source === previous.destination - previous.source &&
        this.pieces[i - 1]?.kind !== "original") {
        previous.size = originalEnd - previous.source;
      } else {
        runs.push({ source: piece.source, destination, size: piece.size });
      }
    }

    for (const run of runs) {
      if (run.destination < run.source && !await this.move(run.source, run.destination, run.size)) return false;
    }
    for (let i = runs.length - 1; i >= 0; --i) {
      const run = runs[i];
      if (run.destination > run.source && !await this.move(run.source, run.destination, run.size)) return false;
    }
    for (const [i, piece] of this.pieces.entries()) {
      if (piece.kind === "original") continue;
      await this.stream.seek(this.starts[i]);
      if (piece.kind === "memory") {
        await this.stream.writeBlock(piece.data.mid(piece.source, piece.size));
      } else {
        for (let offset = 0; offset < piece.size; offset += moveBlockSize) {
          await this.stream.writeBlock(ByteVector.fromSize(Math.min(moveBlockSize, piece.size - offset)));
        }
      }
    }
    if (await this.stream.length() !== this.total) await this.stream.truncate(this.total);
    this.pieces = this.total ? [{ kind: "original", source: 0, size: this.total }] : [];
    this.reindex();
    this.changed = false;
    return true;
  }

  /** Recompute logical offsets from the current piece table. */
  private reindex(): void {
    this.total = 0;
    this.starts = this.pieces.map(piece => {
      const start = this.total;
      this.total += piece.size;
      return start;
    });
  }

  /** Find the piece containing a logical byte offset, or the logical end. */
  private locate(offset: number): number {
    let lo = 0;
    let hi = this.starts.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (this.starts[mid] <= offset) lo = mid + 1;
      else hi = mid;
    }
    return offset >= this.total ? this.starts.length : Math.max(0, lo - 1);
  }

  /** Make the requested offset a piece boundary. */
  private split(offset: number): number {
    const i = this.locate(offset);
    const piece = this.pieces[i];
    if (!piece || this.starts[i] === offset) return i;
    const inner = offset - this.starts[i];
    const tail = piece.kind === "zero"
      ? { kind: "zero" as const, size: piece.size - inner }
      : { ...piece, source: piece.source + inner, size: piece.size - inner };
    piece.size = inner;
    this.pieces.splice(i + 1, 0, tail);
    this.reindex();
    return i + 1;
  }

  /** Replace a logical range and add implicit padding if writing beyond EOF. */
  private replace(start: number, length: number, data?: ByteVector): void {
    if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(length) || length < 0) {
      throw new RangeError("Invalid deferred stream range");
    }
    if (start > this.total) {
      this.pieces.push({ kind: "zero", size: start - this.total });
      this.reindex();
    }
    const end = start + Math.min(length, this.total - start);
    const first = this.split(start);
    const last = this.split(end);
    const inserted: Piece[] = data?.length
      ? [{ kind: "memory", source: 0, size: data.length, data: ByteVector.fromByteVector(data) }]
      : [];
    this.pieces.splice(first, last - first, ...inserted);
    for (let i = Math.max(first - 1, 0); i < this.pieces.length - 1;) {
      const a = this.pieces[i];
      const b = this.pieces[i + 1];
      if ((a.kind === "zero" && b.kind === "zero") ||
        (a.kind === "original" && b.kind === "original" && a.source + a.size === b.source)) {
        a.size += b.size;
        this.pieces.splice(i + 1, 1);
      } else {
        ++i;
        if (i > first + 1) break;
      }
    }
    this.reindex();
    this.changed = true;
  }

  /** Read logical bytes without changing the overlay cursor. */
  private async readAt(offset: number, length: number): Promise<ByteVector> {
    const count = Math.min(length, this.total - offset);
    if (count <= 0) return new ByteVector();
    const output = new Uint8Array(count);
    let written = 0;
    for (let i = this.locate(offset); i < this.pieces.length && written < count; ++i) {
      const piece = this.pieces[i];
      const inner = Math.max(0, offset - this.starts[i]);
      const size = Math.min(piece.size - inner, count - written);
      if (piece.kind === "original") {
        await this.stream.seek(piece.source + inner);
        const bytes = await this.stream.readBlock(size);
        output.set(bytes.data, written);
        if (bytes.length !== size) return new ByteVector(output.subarray(0, written + bytes.length), false);
      } else if (piece.kind === "memory") {
        output.set(piece.data.data.subarray(piece.source + inner, piece.source + inner + size), written);
      }
      written += size;
    }
    return new ByteVector(output, false);
  }

  /** Copy a run in an overlap-safe direction. */
  private async move(source: number, destination: number, length: number): Promise<boolean> {
    let remaining = length;
    const forward = destination < source;
    while (remaining > 0) {
      const size = Math.min(remaining, moveBlockSize);
      const at = forward ? length - remaining : remaining - size;
      await this.stream.seek(source + at);
      const bytes = await this.stream.readBlock(size);
      if (bytes.length !== size) return false;
      await this.stream.seek(destination + at);
      await this.stream.writeBlock(bytes);
      remaining -= size;
    }
    return true;
  }
}
