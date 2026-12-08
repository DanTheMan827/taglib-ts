/** @packageDocumentation AIFF native text tags, kept separate from the embedded ID3v2 tag. */
import { ByteVector } from "../../byteVector.js";
import { Tag } from "../../tag.js";
import { decodeCharset, encodeCharset, MAC_ROMAN_CODE_PAGE, supportsCodePage } from "../../toolkit/charset.js";
import { PropertyMap } from "../../toolkit/propertyMap.js";

/** AIFF native text chunks with their corresponding standard property keys. */
const keys = new Map([
  ["(c) ", "COPYRIGHT"],
  ["ANNO", "COMMENT"],
  ["AUTH", "ARTIST"],
  ["NAME", "TITLE"],
]);

/** A tag backed by the historical NAME, AUTH, copyright and ANNO chunks. */
export class AiffNativeTag extends Tag {
  /** Configured interpretation for newly opened AIFF native tags. */
  private static codePage = 0;
  /** Resolved encoding, also used when writing the fields back. */
  private readonly codePage = AiffNativeTag.codePage || MAC_ROMAN_CODE_PAGE;
  /** Decoded chunk values. */
  private readonly fields = new Map<string, string>();

  /** Read the native tag from its raw chunk payloads. */
  constructor(fields: ReadonlyMap<string, ByteVector> = new Map()) {
    super();
    for (const [id, data] of fields) this.setFieldText(id, decodeCharset(data, this.codePage));
  }

  /** The assumed code page for new tags, or zero for the Mac Roman default. */
  static get assumedCodePage(): number { return AiffNativeTag.codePage; }
  static set assumedCodePage(codePage: number) {
    if (codePage === 0 || supportsCodePage(codePage)) AiffNativeTag.codePage = codePage;
  }

  /** Whether this is one of the four historical AIFF text chunk IDs. */
  static isNativeField(id: string): boolean { return keys.has(id); }
  /** Read a historical field by its chunk ID. */
  fieldText(id: string): string { return this.fields.get(id) ?? ""; }
  /** Set or remove a historical field by its chunk ID. */
  setFieldText(id: string, text: string): void {
    if (!keys.has(id)) return;
    if (text) this.fields.set(id, text);
    else this.fields.delete(id);
  }
  /** Remove a field by its chunk ID. */
  removeField(id: string): void { this.fields.delete(id); }

  get title(): string { return this.fieldText("NAME"); }
  set title(v: string) { this.setFieldText("NAME", v); }
  get artist(): string { return this.fieldText("AUTH"); }
  set artist(v: string) { this.setFieldText("AUTH", v); }
  get comment(): string { return this.fieldText("ANNO"); }
  set comment(v: string) { this.setFieldText("ANNO", v); }
  get album(): string { return ""; }
  set album(_v: string) { /* not represented */ }
  get genre(): string { return ""; }
  set genre(_v: string) { /* not represented */ }
  get year(): number { return 0; }
  set year(_v: number) { /* not represented */ }
  get track(): number { return 0; }
  set track(_v: number) { /* not represented */ }
  get isEmpty(): boolean { return this.fields.size === 0; }

  override properties(): PropertyMap {
    const props = new PropertyMap();
    for (const [id, key] of keys) {
      const value = this.fieldText(id);
      if (value) props.replace(key, [value]);
    }
    return props;
  }

  override setProperties(props: PropertyMap): PropertyMap {
    const unsupported = new PropertyMap();
    const keySet = new Set(keys.values());
    for (const [id, key] of keys) this.setFieldText(id, props.get(key)?.[0] ?? "");
    for (const [key, values] of props.entries()) {
      if (!keySet.has(key) || values.length === 0) unsupported.replace(key, values);
    }
    return unsupported;
  }

  override removeUnsupportedProperties(ids: string[]): void {
    for (const id of ids) this.removeField(id);
  }

  /** Render every field, using an empty payload to signal removal. */
  render(): Map<string, ByteVector> {
    return new Map([...keys.keys()].map(id => [id, encodeCharset(this.fieldText(id), this.codePage)]));
  }
}
