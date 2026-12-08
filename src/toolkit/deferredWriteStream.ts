/** @packageDocumentation Piece-table stream for batching metadata edits before one physical rewrite. */
import { ByteVector } from "../byteVector.js";
import { IOStream } from "./ioStream.js";
import { Position } from "./types.js";

/** Limit each underlying I/O request while moving original ranges. */
const BLOCK = 1024 * 1024;

/** A run of original bytes, newly supplied bytes, or an explicitly zero-filled gap. */
type Piece =
  | { type: "source"; source: number; length: number }
  | { type: "data"; data: Uint8Array; length: number }
  | { type: "zero"; length: number };

/** An original-byte range that needs to move in place at commit time. */
type Move = { source: number; destination: number; length: number };

/**
 * Records writes and supports reading the updated layout without touching the original.
 * Commit moves original ranges at most once and then writes the changed bytes.
 * Do not mutate or concurrently use the underlying stream while edits are pending.
 */
export class DeferredWriteStream extends IOStream {
  /** Editable pieces in logical order. */
  private pieces: Piece[] = [];
  /** Logical offset corresponding to each piece. */
  private starts: number[] = [];
  /** Cached logical length. */
  private total = 0;
  /** Current logical I/O position. */
  private position = 0;
  /** Native length is fetched lazily because IOStream is asynchronous. */
  private initialized = false;
  /** Whether the underlying stream still needs to be updated. */
  private changed = false;

  /** Wrap a source stream without taking ownership of it. */
  constructor(private readonly backing: IOStream) { super(); }

  name(): string { return this.backing.name(); }
  isOpen(): boolean { return this.backing.isOpen(); }
  readOnly(): boolean { return this.backing.readOnly(); }

  /** Whether any edits remain uncommitted. */
  hasChanges(): boolean { return this.changed; }

  /** Number of original bytes that would move during commit. */
  bytesToMove(): number {
    return this.pieces.reduce((sum, piece, i) =>
      sum + (piece.type === "source" && this.starts[i] !== piece.source ? piece.length : 0), 0);
  }

  async seek(offset: number, origin: Position = Position.Beginning): Promise<void> {
    const base = origin === Position.End ? await this.length() : origin === Position.Current ? this.position : 0;
    if (Number.isSafeInteger(base + offset)) this.position = Math.max(0, base + offset);
  }
  async tell(): Promise<number> { return this.position; }
  async clear(): Promise<void> {
    await this.backing.clear();
    this.position = 0;
  }
  async length(): Promise<number> {
    await this.initialize();
    return this.total;
  }

  async readBlock(length: number): Promise<ByteVector> {
    await this.initialize();
    const bytes = await this.readAt(this.position, length);
    this.position += bytes.length;
    return bytes;
  }

  async writeBlock(data: ByteVector): Promise<void> {
    if (data.length > 0) await this.insert(data, this.position, data.length);
  }

  async insert(data: ByteVector, start: number, replace = 0): Promise<void> {
    await this.initialize();
    if (!this.validRange(start, replace) || !Number.isSafeInteger(start + data.length)) return;
    const parts: Piece[] = [];
    if (start > this.total) parts.push({ type: "zero", length: start - this.total });
    if (data.length > 0) parts.push({ type: "data", data: new Uint8Array(data.data), length: data.length });
    this.replace(Math.min(start, this.total), replace, parts);
    this.position = start + data.length;
  }

  async removeBlock(start: number, length: number): Promise<void> {
    await this.initialize();
    if (!this.validRange(start, length) || start >= this.total || length === 0) return;
    this.replace(start, length, []);
    this.position = this.total;
  }

  async truncate(length: number): Promise<void> {
    await this.initialize();
    if (!this.validRange(length, 0)) return;
    if (length < this.total) this.replace(length, this.total - length, []);
    else if (length > this.total) this.replace(this.total, 0, [{ type: "zero", length: length - this.total }]);
    this.position = Math.min(this.position, length);
  }

  /** Copy the edited content to another writable stream without committing it. */
  async writeTo(destination: IOStream): Promise<boolean> {
    await this.initialize();
    if (destination === this.backing || destination === this || !destination.isOpen() || destination.readOnly()) {
      return false;
    }
    await destination.seek(0);
    for (let offset = 0; offset < this.total; offset += BLOCK) {
      const count = Math.min(BLOCK, this.total - offset);
      const data = await this.readAt(offset, count);
      if (data.length !== count) return false;
      await destination.writeBlock(data);
    }
    if (await destination.length() > this.total) await destination.truncate(this.total);
    return true;
  }

  /** Apply pending edits in place, moving the minimum original ranges once. */
  async commit(): Promise<boolean> {
    if (!this.changed) return true;
    if (!this.isOpen() || this.readOnly()) return false;
    const moves: Move[] = [];
    let previousEnd = 0;
    for (const [index, piece] of this.pieces.entries()) {
      if (piece.type !== "source") continue;
      if (piece.source < previousEnd) return false;
      previousEnd = piece.source + piece.length;
      const destination = this.starts[index];
      const last = moves[moves.length - 1];
      if (last && destination - piece.source === last.destination - last.source &&
        this.pieces[index - 1]?.type !== "source") {
        last.length = previousEnd - last.source;
      } else {
        moves.push({ source: piece.source, destination, length: piece.length });
      }
    }
    const backingLength = await this.backing.length();
    if (previousEnd > backingLength) return false;

    for (const move of moves) {
      if (move.destination < move.source && !await this.move(move)) return false;
    }
    for (let index = moves.length - 1; index >= 0; index--) {
      const move = moves[index];
      if (move.destination > move.source && !await this.move(move)) return false;
    }
    for (const [index, piece] of this.pieces.entries()) {
      if (piece.type === "source") continue;
      await this.backing.seek(this.starts[index]);
      if (piece.type === "data") await this.backing.writeBlock(new ByteVector(piece.data, false));
      else {
        for (let remaining = piece.length; remaining > 0;) {
          const size = Math.min(BLOCK, remaining);
          await this.backing.writeBlock(ByteVector.fromSize(size));
          remaining -= size;
        }
      }
    }
    if (await this.backing.length() > this.total) await this.backing.truncate(this.total);
    this.reset(this.total);
    return true;
  }

  /** Initialize the original piece on first use. */
  private async initialize(): Promise<void> {
    if (!this.initialized) {
      this.reset(await this.backing.length());
      this.initialized = true;
    }
  }

  /** Reset the table to a clean snapshot of the current underlying length. */
  private reset(length: number): void {
    this.pieces = length > 0 ? [{ type: "source", source: 0, length }] : [];
    this.reindex();
    this.changed = false;
  }

  /** Validate ranges before changing the table. */
  private validRange(start: number, length: number): boolean {
    return Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(length) && length >= 0;
  }

  /** Recompute piece offsets and the current logical length. */
  private reindex(): void {
    let at = 0;
    this.starts = this.pieces.map(piece => {
      const start = at;
      at += piece.length;
      return start;
    });
    this.total = at;
  }

  /** Locate the piece containing a logical byte. */
  private find(offset: number): number {
    let lo = 0;
    let hi = this.starts.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (this.starts[mid] <= offset) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  /** Establish a piece boundary, returning its index. */
  private split(offset: number): number {
    if (offset === this.total) return this.pieces.length;
    const index = this.find(offset);
    const inner = offset - this.starts[index];
    if (inner === 0) return index;
    const piece = this.pieces[index];
    const left = { ...piece, length: inner };
    const right = { ...piece, length: piece.length - inner };
    if (left.type === "data") left.data = left.data.subarray(0, inner);
    if (right.type === "data") right.data = right.data.subarray(inner);
    if (right.type === "source") right.source += inner;
    this.pieces.splice(index, 1, left, right);
    this.reindex();
    return index + 1;
  }

  /** Replace a range and coalesce adjacent original or zero pieces. */
  private replace(start: number, length: number, pieces: Piece[]): void {
    const end = start + Math.min(this.total - start, length);
    if (start === end && pieces.length === 0) return;
    const firstIndex = this.split(start);
    const lastIndex = this.split(end);
    this.pieces.splice(firstIndex, lastIndex - firstIndex, ...pieces);
    const merged: Piece[] = [];
    for (const piece of this.pieces) {
      const last = merged[merged.length - 1];
      if (last?.type === "source" && piece.type === "source" && last.source + last.length === piece.source) {
        last.length += piece.length;
      } else if (last?.type === "zero" && piece.type === "zero") last.length += piece.length;
      else merged.push(piece);
    }
    this.pieces = merged;
    this.reindex();
    this.changed = true;
  }

  /** Read the combined view without changing the public pointer. */
  private async readAt(start: number, length: number): Promise<ByteVector> {
    if (!this.validRange(start, length) || length === 0 || start >= this.total) return new ByteVector();
    const size = Math.min(length, this.total - start);
    const result = new Uint8Array(size);
    let written = 0;
    let index = this.find(start);
    while (written < size) {
      const piece = this.pieces[index];
      const inner = start + written - this.starts[index];
      const step = Math.min(piece.length - inner, size - written);
      if (piece.type === "source") {
        await this.backing.seek(piece.source + inner);
        const data = await this.backing.readBlock(step);
        result.set(data.data, written);
        if (data.length < step) return new ByteVector(result.subarray(0, written + data.length), false);
      } else if (piece.type === "data") {
        result.set(piece.data.subarray(inner, inner + step), written);
      }
      written += step;
      index++;
    }
    return new ByteVector(result, false);
  }

  /** Shift an overlapping source range in its safe direction in block-sized reads. */
  private async move(run: Move): Promise<boolean> {
    const backwards = run.destination > run.source;
    for (let moved = 0; moved < run.length;) {
      const count = Math.min(BLOCK, run.length - moved);
      const at = backwards ? run.length - moved - count : moved;
      await this.backing.seek(run.source + at);
      const bytes = await this.backing.readBlock(count);
      if (bytes.length !== count) return false;
      await this.backing.seek(run.destination + at);
      await this.backing.writeBlock(bytes);
      moved += count;
    }
    return true;
  }
}
