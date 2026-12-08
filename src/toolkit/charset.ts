/** @packageDocumentation Portable code-page conversions for WAV INFO and ID3v1. */

import { ByteVector, StringType } from "../byteVector.js";
import { codePageTables } from "./charsetTables.js";

/** Microsoft code page numbers supported by TagLib. */
export enum CodePage {
  /** IBM EBCDIC US-Canada. */
  EBCDIC037 = 37,
  /** IBM437 OEM US. */
  OEM437 = 437,
  /** IBM EBCDIC International. */
  EBCDIC500 = 500,
  /** ASMO-708 Arabic. */
  OEM708 = 708,
  /** IBM737 OEM Greek. */
  OEM737 = 737,
  /** IBM775 OEM Baltic. */
  OEM775 = 775,
  /** IBM850 OEM Latin 1. */
  OEM850 = 850,
  /** IBM852 OEM Latin 2. */
  OEM852 = 852,
  /** IBM855 OEM Cyrillic. */
  OEM855 = 855,
  /** IBM857 OEM Turkish. */
  OEM857 = 857,
  /** IBM858 OEM Latin 1 with Euro. */
  OEM858 = 858,
  /** IBM860 OEM Portuguese. */
  OEM860 = 860,
  /** IBM861 OEM Icelandic. */
  OEM861 = 861,
  /** DOS-862 OEM Hebrew. */
  OEM862 = 862,
  /** IBM863 OEM French Canadian. */
  OEM863 = 863,
  /** IBM864 OEM Arabic. */
  OEM864 = 864,
  /** IBM865 OEM Nordic. */
  OEM865 = 865,
  /** IBM866 OEM Russian. */
  OEM866 = 866,
  /** IBM869 OEM Modern Greek. */
  OEM869 = 869,
  /** Thai (Windows-874). */
  Thai874 = 874,
  /** IBM1047 EBCDIC Latin 1/Open System. */
  EBCDIC1047 = 1047,
  /** IBM037 EBCDIC US-Canada with Euro. */
  EBCDIC1140 = 1140,
  /** IBM273 EBCDIC Germany with Euro. */
  EBCDIC1141 = 1141,
  /** IBM277 EBCDIC Denmark-Norway with Euro. */
  EBCDIC1142 = 1142,
  /** IBM278 EBCDIC Finland-Sweden with Euro. */
  EBCDIC1143 = 1143,
  /** IBM280 EBCDIC Italy with Euro. */
  EBCDIC1144 = 1144,
  /** IBM284 EBCDIC Latin America-Spain with Euro. */
  EBCDIC1145 = 1145,
  /** IBM285 EBCDIC UK with Euro. */
  EBCDIC1146 = 1146,
  /** IBM297 EBCDIC France with Euro. */
  EBCDIC1147 = 1147,
  /** IBM500 EBCDIC International with Euro. */
  EBCDIC1148 = 1148,
  /** IBM871 EBCDIC Icelandic with Euro. */
  EBCDIC1149 = 1149,
  /** Windows-1250 Central European. */
  Windows1250 = 1250,
  /** Windows-1251 Cyrillic. */
  Windows1251 = 1251,
  /** Windows-1252 Western European. */
  Windows1252 = 1252,
  /** Windows-1253 Greek. */
  Windows1253 = 1253,
  /** Windows-1254 Turkish. */
  Windows1254 = 1254,
  /** Windows-1255 Hebrew. */
  Windows1255 = 1255,
  /** Windows-1256 Arabic. */
  Windows1256 = 1256,
  /** Windows-1257 Baltic. */
  Windows1257 = 1257,
  /** Windows-1258 Vietnamese. */
  Windows1258 = 1258,
  /** Mac OS Roman, the default encoding of native AIFF text. */
  MacRoman = 10000,
  /** US-ASCII. */
  ASCII = 20127,
  /** IBM273 EBCDIC Germany. */
  EBCDIC273 = 20273,
  /** IBM277 EBCDIC Denmark-Norway. */
  EBCDIC277 = 20277,
  /** IBM278 EBCDIC Finland-Sweden. */
  EBCDIC278 = 20278,
  /** IBM280 EBCDIC Italy. */
  EBCDIC280 = 20280,
  /** IBM284 EBCDIC Latin America-Spain. */
  EBCDIC284 = 20284,
  /** IBM285 EBCDIC United Kingdom. */
  EBCDIC285 = 20285,
  /** IBM290 EBCDIC Japanese Katakana Extended. */
  EBCDIC290 = 20290,
  /** IBM297 EBCDIC France. */
  EBCDIC297 = 20297,
  /** IBM420 EBCDIC Arabic. */
  EBCDIC420 = 20420,
  /** IBM423 EBCDIC Greek. */
  EBCDIC423 = 20423,
  /** KOI8-R. */
  KOI8R = 20866,
  /** IBM871 EBCDIC Icelandic. */
  EBCDIC871 = 20871,
  /** IBM1025 EBCDIC Cyrillic Serbian-Bulgarian. */
  EBCDIC1025 = 21025,
  /** KOI8-U. */
  KOI8U = 21866,
  /** ISO 8859-1. */
  Latin1 = 28591,
  /** ISO 8859-2. */
  Latin2 = 28592,
  /** ISO 8859-3. */
  Latin3 = 28593,
  /** ISO 8859-4. */
  Latin4 = 28594,
  /** ISO 8859-5. */
  Latin5 = 28595,
  /** ISO 8859-6. */
  Latin6 = 28596,
  /** ISO 8859-7. */
  Latin7 = 28597,
  /** ISO 8859-8 Hebrew (logical). */
  Latin8 = 28598,
  /** ISO 8859-9. */
  Latin9 = 28599,
  /** ISO 8859-13. */
  Latin13 = 28603,
  /** ISO 8859-15. */
  Latin15 = 28605,
  /** UTF-8. */
  UTF8 = 65001,
}

/** Optional user override for decoding and encoding tag text. */
export interface MetadataStringHandler {
  /** Decode the bytes supplied by the tag format. */
  parse(data: ByteVector): string;
  /** Encode text for writing into the tag format. */
  render(value: string): ByteVector;
}

/** Cached unpacked byte-to-Unicode mappings, built on first use. */
const decodedTables = new Map<CodePage, Uint16Array>();

/**
 * Look up a supported encoding; zero is unspecified, not a codec.
 * @param codePage - Number stored in a file or supplied by the caller.
 * @returns The encoding, or undefined for an unrecognized code page.
 */
export function typeForCodePage(codePage: number): CodePage | undefined {
  return codePage === CodePage.UTF8 || codePage === CodePage.Latin1 || codePageTables.has(codePage)
    ? codePage as CodePage
    : undefined;
}

/**
 * Get the numeric identifier for a code-page encoding.
 * @param type - Encoding to identify.
 * @returns The Microsoft code page number.
 */
export function codePageForType(type: CodePage): number {
  return type;
}

/**
 * Unpack a mapping into native-endian indexable code units.
 * @param type - A single-byte encoding.
 * @returns Its lookup table, if supported.
 */
function getTable(type: CodePage): Uint16Array | undefined {
  let table = decodedTables.get(type);
  if (table) return table;
  const packed = codePageTables.get(type);
  if (!packed) return undefined;
  const bytes = ByteVector.fromBase64(ByteVector.fromString(packed, StringType.Latin1));
  table = new Uint16Array(256);
  for (let i = 0; i < table.length; ++i) table[i] = bytes.toUShort(i * 2, false);
  decodedTables.set(type, table);
  return table;
}

/**
 * Decode a field up to its first NUL byte.
 * @param data - The encoded field.
 * @param type - The field's code page.
 * @returns Decoded text.
 */
export function decode(data: ByteVector, type: CodePage): string {
  const end = data.data.indexOf(0);
  const bytes = end >= 0 ? data.mid(0, end) : data;
  if (type === CodePage.UTF8) return bytes.toString(StringType.UTF8);
  if (type === CodePage.Latin1) return bytes.toString(StringType.Latin1);
  const table = getTable(type);
  if (!table) return "";
  const parts: string[] = [];
  for (const byte of bytes.data) parts.push(String.fromCharCode(table[byte]));
  return parts.join("");
}

/**
 * Encode text, replacing unrepresentable characters in table-driven pages.
 * @param value - Unicode text.
 * @param type - The requested target code page.
 * @returns Encoded bytes, without a NUL terminator.
 */
export function encode(value: string, type: CodePage): ByteVector {
  if (type === CodePage.UTF8) return ByteVector.fromString(value, StringType.UTF8);
  if (type === CodePage.Latin1) {
    const bytes = new Uint8Array(value.length);
    for (let i = 0; i < value.length; ++i) {
      const code = value.charCodeAt(i);
      bytes[i] = code < 256 ? code : 0x3f;
    }
    return new ByteVector(bytes, false);
  }
  const table = getTable(type);
  if (!table) return new ByteVector();
  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; ++i) {
    const byte = table.indexOf(value.charCodeAt(i));
    bytes[i] = byte < 0 ? 0x3f : byte;
  }
  return new ByteVector(bytes, false);
}
