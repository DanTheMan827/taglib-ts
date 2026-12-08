/** @packageDocumentation Single-byte and UTF-8 text codecs for historical media tags. */
import { ByteVector, StringType } from "../byteVector.js";
import { charsetTables } from "./charsetTables.js";

/** The Windows code page assigned to UTF-8. */
export const UTF8_CODE_PAGE = 65001;
/** The Windows code page assigned to ISO 8859-1. */
export const LATIN1_CODE_PAGE = 28591;
/** The Windows code page assigned to Mac OS Roman. */
export const MAC_ROMAN_CODE_PAGE = 10000;

/** Optional user override for legacy metadata text decoding and encoding. */
export interface CharsetStringHandler {
  /** Decode a tag field from its raw bytes. */
  parse(data: ByteVector): string;
  /** Encode a tag field to raw bytes. */
  render(text: string): ByteVector;
}

/** Strict UTF-8 decoding matches native TagLib's conversion. */
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Check whether a code page has a decoder and encoder. */
export function supportsCodePage(codePage: number): boolean {
  return codePage === UTF8_CODE_PAGE || charsetTables.has(codePage);
}

/** Decode text up to its first NUL using its declared code page. */
export function decodeCharset(data: ByteVector, codePage: number): string {
  const nul = data.data.indexOf(0);
  const bytes = nul < 0 ? data : data.mid(0, nul);
  if (codePage === UTF8_CODE_PAGE) {
    try { return strictUtf8.decode(bytes.data); }
    catch { return ""; }
  }
  const table = charsetTables.get(codePage);
  if (!table) return "";
  return Array.from(bytes.data, byte => table[byte]).join("");
}

/** Encode text using the selected code page, substituting '?' when needed. */
export function encodeCharset(text: string, codePage: number): ByteVector {
  if (codePage === UTF8_CODE_PAGE) return ByteVector.fromString(text, StringType.UTF8);
  const table = charsetTables.get(codePage);
  if (!table) return new ByteVector();
  const bytes = new Uint8Array(text.length).fill(0x3f);
  for (let i = 0; i < text.length; i++) {
    const byte = table.indexOf(text[i]);
    if (byte >= 0) bytes[i] = byte;
  }
  return new ByteVector(bytes);
}
