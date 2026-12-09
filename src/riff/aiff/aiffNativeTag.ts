/** @packageDocumentation Historic AIFF native text metadata. */
import { ByteVector } from "../../byteVector.js";
import { Tag } from "../../tag.js";
import { CodePage,decode,encode,typeForCodePage } from "../../toolkit/charset.js";
import { PropertyMap } from "../../toolkit/propertyMap.js";

/** Supported chunk IDs in native map order. */
const fieldKeys = new Map([["(c) ", "COPYRIGHT"], ["ANNO", "COMMENT"], ["AUTH", "ARTIST"], ["NAME", "TITLE"]]);

/** Distinct AIFF metadata stored in the four historic text chunks. */
export class AiffNativeTag extends Tag {
  private static codePageAssumed = 0;
  private readonly charset: CodePage;
  private readonly fields = new Map<string, string>();

  /** Resolve the assumed charset once, so existing tags retain their encoding. */
  constructor(fields: ReadonlyMap<string, ByteVector> = new Map()) {
    super();
    this.charset = typeForCodePage(AiffNativeTag.codePageAssumed || CodePage.MacRoman) ?? CodePage.Latin1;
    for (const [id,data] of fields) this.setFieldText(id, decode(data,this.charset));
  }

  /** Returns the configured assumed code page; zero denotes Mac Roman. */
  static assumedCodePage(): number { return this.codePageAssumed; }
  /** Change the assumed page for tags created after this call. */
  static setAssumedCodePage(codePage: number): void {
    if (codePage === 0 || typeForCodePage(codePage) !== undefined) this.codePageAssumed = codePage;
  }
  /** Check one of the four native AIFF text chunk IDs. */
  static isNativeField(id: string): boolean { return fieldKeys.has(id); }

  override get title(): string { return this.fieldText("NAME"); }
  override set title(value: string) { this.setFieldText("NAME",value); }
  override get artist(): string { return this.fieldText("AUTH"); }
  override set artist(value: string) { this.setFieldText("AUTH",value); }
  override get comment(): string { return this.fieldText("ANNO"); }
  override set comment(value: string) { this.setFieldText("ANNO",value); }

  override get album(): string { return ""; }
  override set album(_value: string) { /* No native field. */ }
  override get genre(): string { return ""; }
  override set genre(_value: string) { /* No native field. */ }
  override get year(): number { return 0; }
  override set year(_value: number) { /* No native field. */ }
  override get track(): number { return 0; }
  override set track(_value: number) { /* No native field. */ }
  override get isEmpty(): boolean { return this.fields.size === 0; }

  /** Read text from a native chunk by its four-character name. */
  fieldText(id: string): string { return this.fields.get(id) ?? ""; }
  /** Set a recognized text chunk or remove it if its value is empty. */
  setFieldText(id: string, value: string): void {
    if (!AiffNativeTag.isNativeField(id)) return;
    if (value) this.fields.set(id,value);
    else this.removeField(id);
  }
  /** Remove a native field by its ID. */
  removeField(id: string): void { this.fields.delete(id); }

  override properties(): PropertyMap {
    const map = new PropertyMap();
    for (const [id,key] of fieldKeys) {
      const value = this.fieldText(id);
      if (value) map.replace(key,[value]);
    }
    return map;
  }

  override setProperties(props: PropertyMap): PropertyMap {
    const ignored = new PropertyMap();
    const recognized = new Set<string>();
    for (const [id,key] of fieldKeys) {
      const values = props.get(key);
      if (values?.length) {
        this.setFieldText(id,values[0]);
        recognized.add(key);
      } else this.removeField(id);
    }
    for (const [key,values] of props.entries()) {
      if (!recognized.has(key)) ignored.replace(key,values);
    }
    return ignored;
  }

  override removeUnsupportedProperties(ids: string[]): void {
    for (const id of ids) this.removeField(id);
  }

  /** Render chunk payloads, with empty payloads marking deleted fields. */
  render(): Map<string, ByteVector> {
    return new Map([...fieldKeys.keys()].map(id => [id,encode(this.fieldText(id),this.charset)]));
  }
}
