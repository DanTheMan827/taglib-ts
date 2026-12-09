/** @packageDocumentation Normalize enumeration values read from metadata fields. */

import { StringType } from "../byteVector.js";

/**
 * Decode a TagLib String::Type byte, defaulting to Latin1 when unrecognized.
 * @param value - Encoding byte from a text field.
 * @returns The encoding to use when reading and rendering the field.
 * @internal
 */
export function textEncodingFromByte(value: number): StringType {
  return value >= StringType.Latin1 && value <= StringType.UTF16LE
    ? value as StringType
    : StringType.Latin1;
}

/**
 * Normalize a picture category shared by ASF, FLAC, and ID3v2.
 * @param value - The file's unsigned picture type code.
 * @returns A defined picture category code, or Other (0).
 * @internal
 */
export function pictureTypeFromUInt(value: number): number {
  return value >= 0 && value <= 0x14 ? value : 0;
}

/**
 * Decode the timestamp format shared by ID3v2 ETCO and SYLT frames.
 * @param value - Timestamp format byte from the frame.
 * @returns The format code, or Unknown (0).
 * @internal
 */
export function timestampFormatFromByte(value: number): number {
  return value <= 2 ? value : 0;
}
