/** @packageDocumentation EBML element parsing and writing utilities for Matroska files. */
import { ByteVector, StringType } from "../../byteVector.js";
import { IOStream } from "../../toolkit/ioStream.js";
import { Position } from "../../toolkit/types.js";

/**
 * EBML Element IDs used in Matroska files.
 */
export enum EbmlId {
  EBMLHeader = 0x1A45DFA3,
  DocType = 0x4282,
  DocTypeVersion = 0x4287,
  VoidElement = 0xEC,
  Segment = 0x18538067,
  SeekHead = 0x114D9B74,
  Seek = 0x4DBB,
  SeekID = 0x53AB,
  SeekPosition = 0x53AC,
  Info = 0x1549A966,
  TimestampScale = 0x2AD7B1,
  Duration = 0x4489,
  Title = 0x7BA9,
  Tracks = 0x1654AE6B,
  TrackEntry = 0xAE,
  TrackType = 0x83,
  CodecID = 0x86,
  Audio = 0xE1,
  SamplingFrequency = 0xB5,
  Channels = 0x9F,
  BitDepth = 0x6264,
  Tags = 0x1254C367,
  Tag = 0x7373,
  Targets = 0x63C0,
  TargetTypeValue = 0x68CA,
  TagTrackUID = 0x63C5,
  TagEditionUID = 0x63C9,
  TagChapterUID = 0x63C4,
  TagAttachmentUID = 0x63C6,
  SimpleTag = 0x67C8,
  TagName = 0x45A3,
  TagString = 0x4487,
  TagLanguage = 0x447A,
  TagBinary = 0x4485,
  TagLanguageDefault = 0x4484,
  Attachments = 0x1941A469,
  AttachedFile = 0x61A7,
  AttachedFileDescription = 0x467E,
  AttachedFileName = 0x466E,
  AttachedFileMediaType = 0x4660,
  AttachedFileData = 0x465C,
  AttachedFileUID = 0x46AE,
  Cluster = 0x1F43B675,
  Cues = 0x1C53BB6B,
  Chapters = 0x1043A770,
  EditionEntry = 0x45B9,
  EditionUID = 0x45BC,
  EditionFlagDefault = 0x45DB,
  EditionFlagOrdered = 0x45DD,
  ChapterAtom = 0xB6,
  ChapterUID = 0x73C4,
  ChapterTimeStart = 0x91,
  ChapterTimeEnd = 0x92,
  ChapterFlagHidden = 0x98,
  ChapterDisplay = 0x80,
  ChapString = 0x85,
  ChapLanguage = 0x437C,
};

/**
 * Returns the byte length of an EBML element ID.
 */
export function idSize(id: number): number {
  if (id <= 0xFF) return 1;
  if (id <= 0xFFFF) return 2;
  if (id <= 0xFFFFFF) return 3;
  return 4;
}

/**
 * Determine the VINT size length from the first byte.
 * The number of leading zeros in the first byte indicates extra bytes.
 * maxSizeLength limits how many bytes are allowed (4 for IDs, 8 for sizes).
 */
export function vintSizeLength(firstByte: number, maxSizeLength: number): number {
  if (!firstByte) return 0;
  let mask = 0x80;
  let numBytes = 1;
  while (!(mask & firstByte)) {
    numBytes++;
    mask >>= 1;
  }
  if (numBytes > maxSizeLength) return 0;
  return numBytes;
}

/**
 * Read an element ID from a stream. Returns [id, bytesRead] or [0, 0] on failure.
 */
export async function readElementId(stream: IOStream): Promise<[number, number]> {
  const firstByteVec = await stream.readBlock(1);
  if (firstByteVec.length !== 1) return [0, 0];

  const firstByte = firstByteVec.get(0);
  const numBytes = vintSizeLength(firstByte, 4);
  if (!numBytes) return [0, 0];

  if (numBytes === 1) {
    return [firstByte, 1];
  }

  const rest = await stream.readBlock(numBytes - 1);
  if (rest.length !== numBytes - 1) return [0, 0];

  // Build the ID as a big-endian unsigned integer
  let id = firstByte;
  for (let i = 0; i < rest.length; i++) {
    id = id * 256 + rest.get(i);
  }
  return [id, numBytes];
}

/**
 * Read a VINT (variable-length integer) from a stream.
 * Returns [sizeLength, value, unknownSize] or [0, 0, false] on failure.
 * The VINT marker bit is masked off to get the actual data value.
 */
export async function readVint(stream: IOStream): Promise<[number, number, boolean]> {
  const firstByteVec = await stream.readBlock(1);
  if (firstByteVec.length !== 1) return [0, 0, false];

  const firstByte = firstByteVec.get(0);
  const numBytes = vintSizeLength(firstByte, 8);
  if (!numBytes) return [0, 0, false];

  // Mask off the VINT marker bit
  const mask = (1 << (8 - numBytes)) - 1;
  let value = firstByte & mask;
  let unknownSize = value === mask;

  if (numBytes > 1) {
    const rest = await stream.readBlock(numBytes - 1);
    if (rest.length !== numBytes - 1) return [0, 0, false];
    for (let i = 0; i < rest.length; i++) {
      const byte = rest.get(i);
      value = value * 256 + byte;
      unknownSize = unknownSize && byte === 0xff;
    }
  }

  return [numBytes, value, unknownSize];
}

/** An EBML element header parsed from a stream. */
export interface EbmlElement {
  id: number;
  dataSize: number;
  /** Total header size (id bytes + size bytes). */
  headSize: number;
  /** Offset where the element header starts in the stream. */
  offset: number;
}

/**
 * Read the next EBML element header from the stream.
 * Returns null if the header or its payload extends beyond the enclosing range.
 * @param stream - Stream positioned at the element ID.
 * @param maxOffset - Exclusive boundary; defaults to the end of the stream.
 */
export async function readElement(stream: IOStream, maxOffset?: number): Promise<EbmlElement | null> {
  const endOffset = maxOffset ?? await stream.length();
  const offset = await stream.tell();
  if (offset >= endOffset) return null;
  const [id, idLen] = await readElementId(stream);
  if (!id) return null;

  const [sizeLen, rawSize, unknownSize] = await readVint(stream);
  const remaining = endOffset - (offset + idLen + sizeLen);
  const dataSize = unknownSize ? remaining : rawSize;
  if (!sizeLen || remaining < 0 || !Number.isSafeInteger(dataSize) || dataSize > remaining) {
    return null;
  }

  return {
    id,
    dataSize,
    headSize: idLen + sizeLen,
    offset,
  };
}

/**
 * Skip an element's data in the stream.
 */
export async function skipElement(stream: IOStream, element: EbmlElement): Promise<void> {
  await stream.seek(element.offset + element.headSize + element.dataSize, Position.Beginning);
}

/**
 * Find a specific element by ID within a range. Skips unmatched elements.
 */
export async function findElement(
  stream: IOStream, targetId: number, maxOffset: number, maxScanOffset: number = maxOffset,
): Promise<EbmlElement | null> {
  while ((await stream.tell()) < maxScanOffset) {
    const element = await readElement(stream, maxOffset);
    if (!element) return null;
    if (element.id === targetId) return element;
    await skipElement(stream, element);
  }
  return null;
}

/** Maximum element count per master and across each parsed segment. */
const MAX_EBML_ELEMENTS_PER_LEVEL = 50_000;
const MAX_EBML_ELEMENT_COUNT = 1_000_000;

/**
 * Shared descendant count for parsing EBML master trees in one segment.
 * @internal
 */
export interface EbmlReadBudget {
  /** Number of child headers traversed, including descendants. */
  count: number;
  /** File-length-scaled upper bound, calculated on first use. */
  limit?: number;
  /** Whether a declaration exceeded the shared budget. */
  exhausted?: boolean;
}

/**
 * Read the children of an EBML master. A broken child header invalidates this master,
 * not its siblings. In that case, return null and leave the stream at the master's end.
 * @param stream - Source file stream.
 * @param parentDataOffset - Start of the master's payload.
 * @param parentDataSize - Size of the master's payload.
 * @param budget - Shared count for all levels of the master tree.
 */
export async function readChildElements(
  stream: IOStream, parentDataOffset: number, parentDataSize: number,
  budget: EbmlReadBudget = { count: 0 },
): Promise<EbmlElement[] | null> {
  const endOffset = parentDataOffset + parentDataSize;
  if (budget.limit === undefined) {
    const length = await stream.length();
    if (length < 0) return null;
    budget.limit = Math.min(MAX_EBML_ELEMENT_COUNT, Math.max(1024, Math.floor(length / 32)));
  }
  const children: EbmlElement[] = [];
  await stream.seek(parentDataOffset, Position.Beginning);
  while ((await stream.tell()) < endOffset) {
    const element = await readElement(stream, endOffset);
    if (element && budget.count >= budget.limit) budget.exhausted = true;
    if (!element || budget.exhausted || children.length >= MAX_EBML_ELEMENTS_PER_LEVEL) {
      await stream.seek(endOffset, Position.Beginning);
      return null;
    }
    ++budget.count;
    await skipElement(stream, element);
    if ((element.id === EbmlId.Duration || element.id === EbmlId.SamplingFrequency)
        && element.dataSize !== 0 && element.dataSize !== 4 && element.dataSize !== 8) {
      continue;
    }
    children.push(element);
  }
  return children;
}

/**
 * Read the raw data of an element from the stream.
 */
export async function readElementData(stream: IOStream, element: EbmlElement): Promise<ByteVector> {
  await stream.seek(element.offset + element.headSize, Position.Beginning);
  return await stream.readBlock(element.dataSize);
}

/**
 * Read an unsigned integer element value (1-8 bytes, big-endian).
 */
export async function readUintValue(stream: IOStream, element: EbmlElement): Promise<number> {
  const data = await readElementData(stream, element);
  if (data.length === 0) return 0;
  let value = 0;
  for (let i = 0; i < data.length; i++) {
    value = value * 256 + data.get(i);
  }
  return value;
}

/**
 * Read a float element value (4 or 8 bytes, big-endian IEEE 754).
 */
export async function readFloatValue(stream: IOStream, element: EbmlElement): Promise<number> {
  const data = await readElementData(stream, element);
  if (data.length === 4) {
    return data.toFloat32BE(0);
  }
  if (data.length === 8) {
    return data.toFloat64BE(0);
  }
  return 0;
}

/**
 * Read a UTF-8 string element value.
 */
export async function readStringValue(stream: IOStream, element: EbmlElement): Promise<string> {
  const data = await readElementData(stream, element);
  if (data.length === 0) return "";
  // Trim trailing null bytes
  let len = data.length;
  while (len > 0 && data.get(len - 1) === 0) len--;
  return data.mid(0, len).toString(StringType.UTF8);
}

// ---------------------------------------------------------------------------
// EBML Writing Utilities
// ---------------------------------------------------------------------------

/**
 * Concatenate multiple ByteVectors into one.
 */
export function combineByteVectors(parts: ByteVector[]): ByteVector {
  let totalLength = 0;
  for (const part of parts) totalLength += part.length;
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    result.set(part.data, offset);
    offset += part.length;
  }
  return new ByteVector(result);
}

/**
 * Encode an EBML element ID as bytes (big-endian, already contains marker bits).
 */
export function encodeId(id: number): ByteVector {
  const size = idSize(id);
  const bytes = new Uint8Array(size);
  let v = id;
  for (let i = size - 1; i >= 0; i--) {
    bytes[i] = v & 0xFF;
    v >>>= 8;
  }
  return new ByteVector(bytes);
}

/**
 * Encode a known EBML element size. The all-ones value at each width is reserved.
 * @param value - Nonnegative size; use bigint for values beyond safe integer range.
 * @param minBytes - Minimum field width to preserve when updating an existing size.
 * @returns The EBML size field, including its width marker.
 */
export function encodeVint(value: number | bigint, minBytes: number = 0): ByteVector {
  if ((typeof value === "number" && !Number.isSafeInteger(value)) ||
    value < 0 || !Number.isInteger(minBytes) || minBytes < 0 || minBytes > 8) {
    throw new RangeError("Invalid EBML size or minimum field width");
  }

  let size = BigInt(value);
  let width = Math.max(1, minBytes);
  while (width <= 8 && size >= (1n << BigInt(7 * width)) - 1n) ++width;
  if (width > 8) throw new RangeError("EBML size exceeds the eight-byte range");

  const bytes = new Uint8Array(width);
  for (let i = width - 1; i >= 0; i--) {
    bytes[i] = Number(size & 0xffn);
    size >>= 8n;
  }
  bytes[0] |= 1 << (8 - width);
  return new ByteVector(bytes);
}

/**
 * Render an EBML element: id bytes + vint(size) + data bytes.
 */
export function renderEbmlElement(id: number, data: ByteVector): ByteVector {
  return combineByteVectors([
    encodeId(id),
    encodeVint(data.length),
    data,
  ]);
}

/**
 * Render a UTF-8 string EBML element.
 */
export function renderStringElement(id: number, value: string): ByteVector {
  const data = ByteVector.fromString(value, StringType.UTF8);
  return renderEbmlElement(id, data);
}

/**
 * Render an unsigned integer EBML element (big-endian, minimal byte count).
 */
export function renderUintElement(id: number, value: number | bigint): ByteVector {
  if (typeof value === "bigint") {
    const bytes: number[] = [];
    let remaining = value;
    do {
      bytes.push(Number(remaining & 0xffn));
      remaining >>= 8n;
    } while (remaining > 0n);
    return renderEbmlElement(id, new ByteVector(Uint8Array.from(bytes.reverse())));
  }
  if (value === 0) {
    return renderEbmlElement(id, new ByteVector(new Uint8Array([0])));
  }
  let numBytes = 1;
  let v = value;
  // Use Math.floor(v / 256) instead of v >>>= 8 to avoid 32-bit truncation
  // for values larger than 2^32 (e.g. Matroska chapter times in nanoseconds).
  while (v > 0xFF) { numBytes++; v = Math.floor(v / 256); }
  const bytes = new Uint8Array(numBytes);
  v = value;
  for (let i = numBytes - 1; i >= 0; i--) {
    bytes[i] = v % 256;
    v = Math.floor(v / 256);
  }
  return renderEbmlElement(id, new ByteVector(bytes));
}

/**
 * Render a Void EBML element of the given total byte size (including id+size header).
 * Minimum size is 2 bytes (1 byte id + 1 byte vint(0)).
 */
export function renderVoidElement(totalSize: number): ByteVector {
  // Choose a width that fits the payload while preserving the requested total size.
  if (totalSize < 2) return new ByteVector(new Uint8Array(totalSize));
  let width = 1;
  while (totalSize - 1 - width >= (1n << BigInt(7 * width)) - 1n) ++width;
  const dataSize = totalSize - 1 - width;
  const vint = encodeVint(dataSize, width);
  const header = combineByteVectors([encodeId(EbmlId.VoidElement), vint]);
  const padding = new ByteVector(new Uint8Array(dataSize));
  return combineByteVectors([header, padding]);
}
