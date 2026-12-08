/** @packageDocumentation ASF tag implementation with PropertyMap and complex property (picture) support. */

import { ByteVector } from "../byteVector.js";
import { Tag } from "../tag.js";
import { PropertyMap } from "../toolkit/propertyMap.js";
import { Variant } from "../toolkit/variant.js";
import type { VariantMap } from "../toolkit/variant.js";
import { AsfAttribute, AsfAttributeType } from "./asfAttribute.js";
import { AsfPicture, pictureTypeToString, pictureTypeFromString } from "./asfPicture.js";

// ---------------------------------------------------------------------------
// Key translation table: ASF attribute name → standard property key
// ---------------------------------------------------------------------------

/**
 * Bidirectional mapping between ASF `WM/*` / `MusicBrainz/*` attribute names
 * and the standard property key strings used by {@link PropertyMap}.
 */
const keyTranslation: [string, string, AsfAttributeType?][] = [
  ["WM/AlbumTitle", "ALBUM"],
  ["WM/AlbumArtist", "ALBUMARTIST"],
  ["WM/AuthorURL", "ARTISTWEBPAGE"],
  ["WM/Composer", "COMPOSER"],
  ["WM/Writer", "LYRICIST"],
  ["WM/Conductor", "CONDUCTOR"],
  ["WM/ModifiedBy", "REMIXER"],
  ["WM/Year", "DATE"],
  ["WM/OriginalAlbumTitle", "ORIGINALALBUM"],
  ["WM/OriginalArtist", "ORIGINALARTIST"],
  ["WM/OriginalFilename", "ORIGINALFILENAME"],
  ["WM/OriginalLyricist", "ORIGINALLYRICIST"],
  ["WM/OriginalReleaseYear", "ORIGINALDATE"],
  ["WM/Producer", "PRODUCER"],
  ["WM/ContentGroupDescription", "WORK"],
  ["WM/SubTitle", "SUBTITLE"],
  ["WM/SetSubTitle", "DISCSUBTITLE"],
  ["WM/TrackNumber", "TRACKNUMBER"],
  ["WM/PartOfSet", "DISCNUMBER"],
  ["WM/Genre", "GENRE"],
  ["WM/BeatsPerMinute", "BPM"],
  ["WM/Mood", "MOOD"],
  ["WM/InitialKey", "INITIALKEY"],
  ["WM/ISRC", "ISRC"],
  ["WM/Lyrics", "LYRICS"],
  ["WM/Media", "MEDIA"],
  ["WM/Publisher", "LABEL"],
  ["WM/CatalogNo", "CATALOGNUMBER"],
  ["WM/Barcode", "BARCODE"],
  ["WM/EncodedBy", "ENCODEDBY"],
  ["WM/EncodingSettings", "ENCODING"],
  ["WM/EncodingTime", "ENCODINGTIME", AsfAttributeType.QWordType],
  ["WM/AudioFileURL", "FILEWEBPAGE"],
  ["WM/AlbumSortOrder", "ALBUMSORT"],
  ["WM/AlbumArtistSortOrder", "ALBUMARTISTSORT"],
  ["WM/ArtistSortOrder", "ARTISTSORT"],
  ["WM/TitleSortOrder", "TITLESORT"],
  ["WM/Script", "SCRIPT"],
  ["WM/Language", "LANGUAGE"],
  ["WM/ARTISTS", "ARTISTS"],
  ["ASIN", "ASIN"],
  ["MusicBrainz/Track Id", "MUSICBRAINZ_TRACKID"],
  ["MusicBrainz/Artist Id", "MUSICBRAINZ_ARTISTID"],
  ["MusicBrainz/Album Id", "MUSICBRAINZ_ALBUMID"],
  ["MusicBrainz/Album Artist Id", "MUSICBRAINZ_ALBUMARTISTID"],
  ["MusicBrainz/Album Release Country", "RELEASECOUNTRY"],
  ["MusicBrainz/Album Status", "RELEASESTATUS"],
  ["MusicBrainz/Album Type", "RELEASETYPE"],
  ["MusicBrainz/Release Group Id", "MUSICBRAINZ_RELEASEGROUPID"],
  ["MusicBrainz/Release Track Id", "MUSICBRAINZ_RELEASETRACKID"],
  ["MusicBrainz/Work Id", "MUSICBRAINZ_WORKID"],
  ["MusicIP/PUID", "MUSICIP_PUID"],
  ["Acoustid/Id", "ACOUSTID_ID"],
  ["Acoustid/Fingerprint", "ACOUSTID_FINGERPRINT"],
  ["replaygain_track_gain", "REPLAYGAIN_TRACK_GAIN"],
  ["replaygain_track_peak", "REPLAYGAIN_TRACK_PEAK"],
  ["replaygain_album_gain", "REPLAYGAIN_ALBUM_GAIN"],
  ["replaygain_album_peak", "REPLAYGAIN_ALBUM_PEAK"],
  ["WM/MediaClassPrimaryID", "MEDIACLASSPRIMARYID", AsfAttributeType.GuidType],
  ["WM/MediaClassSecondaryID", "MEDIACLASSSECONDARYID", AsfAttributeType.GuidType],
  ["WM/WMCollectionGroupID", "COLLECTIONGROUPID", AsfAttributeType.GuidType],
  ["WM/WMCollectionID", "COLLECTIONID", AsfAttributeType.GuidType],
  ["WM/WMContentID", "CONTENTID", AsfAttributeType.GuidType],
  ["WM/ContentDistributor", "CONTENTDISTRIBUTOR"],
  ["WM/ParentalRating", "PARENTALRATING"],
  ["WM/Period", "PERIOD"],
  ["WM/PromotionURL", "PROMOTIONURL"],
  ["WM/ToolName", "TOOLNAME"],
  ["WM/ToolVersion", "TOOLVERSION"],
  ["WM/Provider", "PROVIDER"],
  ["WM/SharedUserRating", "RATING", AsfAttributeType.DWordType],
  ["WM/UniqueFileIdentifier", "UNIQUEFILEIDENTIFIER"],
  ["WMFSDKVersion", "WMFSDKVERSION"],
  ["WMFSDKNeeded", "WMFSDKNEEDED"],
  ["DeviceConformanceTemplate", "DEVICECONFORMANCETEMPLATE"],
  ["MediaFoundationVersion", "MEDIAFOUNDATIONVERSION"],
  ["IsVBR", "ISVBR", AsfAttributeType.BoolType],
  ["PeakValue", "PEAKVALUE", AsfAttributeType.DWordType],
  ["AverageLevel", "AVERAGELEVEL", AsfAttributeType.DWordType],
];

/** Case-insensitive ASF name to property key. */
const propertyByName = new Map(keyTranslation.map(([name, key]) => [name.toUpperCase(), key]));
/** Property key to canonical ASF name and attribute type. */
const attributeByKey = new Map(keyTranslation.map(([name, key, type]) => [key, { name, type }]));

/** Convert a typed ASF value to its PropertyMap representation. */
function attributeToString(attr: AsfAttribute): string {
  switch (attr.type) {
    case AsfAttributeType.WordType:
    case AsfAttributeType.DWordType:
    case AsfAttributeType.QWordType:
    case AsfAttributeType.BoolType:
      return String(attr.toULongLong());
    case AsfAttributeType.GuidType: {
      const bytes = attr.toByteVector();
      if (bytes.length !== 16) return "";
      const hex = bytes.toHex().toString().toUpperCase();
      return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
    }
    default:
      return attr.toString();
  }
}

/** Parse an unsigned decimal ASF number, or return zero if invalid. */
function unsignedDecimal(value: string): bigint {
  const trimmed = value.trim();
  if (!/^\+?\d+$/.test(trimmed)) return 0n;
  const number = BigInt(trimmed);
  return number <= 0xffffffffffffffffn ? number : 0n;
}

/** Convert a PropertyMap string to the native ASF attribute type. */
function makeAttribute(value: string, type?: AsfAttributeType): AsfAttribute {
  switch (type) {
    case AsfAttributeType.WordType:
      return AsfAttribute.fromUShort(Number(BigInt.asUintN(16, unsignedDecimal(value))));
    case AsfAttributeType.DWordType:
      return AsfAttribute.fromUInt(Number(BigInt.asUintN(32, unsignedDecimal(value))));
    case AsfAttributeType.QWordType:
      return AsfAttribute.fromULongLong(unsignedDecimal(value));
    case AsfAttributeType.BoolType:
      return AsfAttribute.fromBool(value !== "" && value !== "0" && value.toUpperCase() !== "FALSE");
    case AsfAttributeType.GuidType: {
      const hex = value.replace(/[^a-f\d]/gi, "");
      const bytes = hex.length === 32 ? Uint8Array.from(hex.match(/../g)!, pair => Number.parseInt(pair, 16)) : new Uint8Array();
      return AsfAttribute.fromGuid(new ByteVector(bytes));
    }
    default:
      return AsfAttribute.fromString(value);
  }
}

// ---------------------------------------------------------------------------
// AsfTag
// ---------------------------------------------------------------------------

/**
 * Represents the collection of metadata stored in an ASF file.
 *
 * Simple fields (title, artist, copyright, comment, rating) are stored
 * directly.  All other attributes are held in an attribute-list map keyed
 * by the ASF attribute name.
 */
export class AsfTag extends Tag {
  /** Track title from the Content Description Object. */
  private _title = "";
  /** Lead artist from the Content Description Object. */
  private _artist = "";
  /** Copyright notice from the Content Description Object. */
  private _copyright = "";
  /** User comment from the Content Description Object. */
  private _comment = "";
  /** Content rating from the Content Description Object. */
  private _rating = "";
  /** All other attributes keyed by ASF attribute name. */
  private _attributeListMap: Map<string, AsfAttribute[]> = new Map();

  // -- Tag interface --

  /** Track title (Content Description Object). */
  get title(): string { return this._title; }
  /** @param value - New title. */
  set title(value: string) { this._title = value; }

  /** Lead artist (Content Description Object). */
  get artist(): string { return this._artist; }
  /** @param value - New artist. */
  set artist(value: string) { this._artist = value; }

  /**
   * Album title, read from the `WM/AlbumTitle` attribute.
   * Returns `""` when not present.
   */
  get album(): string {
    const attrs = this._attributeListMap.get("WM/AlbumTitle");
    if (attrs && attrs.length > 0) {
      return Tag.joinTagValues(attrs.map(a => a.toString()));
    }
    return "";
  }
  /** @param value - New album title; sets the `WM/AlbumTitle` attribute. */
  set album(value: string) { this.setAttribute("WM/AlbumTitle", AsfAttribute.fromString(value)); }

  /** User comment (Content Description Object). */
  get comment(): string { return this._comment; }
  /** @param value - New comment. */
  set comment(value: string) { this._comment = value; }

  /**
   * Genre, read from the `WM/Genre` attribute.
   * Returns `""` when not present.
   */
  get genre(): string {
    const attrs = this._attributeListMap.get("WM/Genre");
    if (attrs && attrs.length > 0) {
      return Tag.joinTagValues(attrs.map(a => a.toString()));
    }
    return "";
  }
  /** @param value - New genre; sets the `WM/Genre` attribute. */
  set genre(value: string) { this.setAttribute("WM/Genre", AsfAttribute.fromString(value)); }

  /**
   * Release year, read from the `WM/Year` attribute.
   * Returns `0` when not present.
   */
  get year(): number {
    const attrs = this._attributeListMap.get("WM/Year");
    if (attrs && attrs.length > 0) {
      return parseInt(attrs[0].toString(), 10) || 0;
    }
    return 0;
  }
  /** @param value - New year; sets the `WM/Year` attribute. */
  set year(value: number) { this.setAttribute("WM/Year", AsfAttribute.fromString(String(value))); }

  /**
   * Track number, read from `WM/TrackNumber` (falling back to `WM/Track`).
   * Returns `0` when not present.
   */
  get track(): number {
    const attrs = this._attributeListMap.get("WM/TrackNumber");
    if (attrs && attrs.length > 0) {
      const attr = attrs[0];
      if (attr.type === AsfAttributeType.DWordType) return attr.toUInt();
      return parseInt(attr.toString(), 10) || 0;
    }
    const trackAttrs = this._attributeListMap.get("WM/Track");
    if (trackAttrs && trackAttrs.length > 0) return trackAttrs[0].toUInt();
    return 0;
  }
  /** @param value - New track number; sets the `WM/TrackNumber` attribute. */
  set track(value: number) { this.setAttribute("WM/TrackNumber", AsfAttribute.fromString(String(value))); }

  // -- ASF-specific --

  /** Copyright notice (Content Description Object). */
  get copyright(): string { return this._copyright; }
  /** @param value - New copyright string. */
  set copyright(value: string) { this._copyright = value; }

  /** Content rating (Content Description Object). */
  get rating(): string { return this._rating; }
  /** @param value - New rating string. */
  set rating(value: string) { this._rating = value; }

  /** The full map of all ASF attributes, keyed by attribute name. */
  get attributeListMap(): Map<string, AsfAttribute[]> { return this._attributeListMap; }

  /**
   * Return `true` if `key` has at least one attribute in the map.
   * @param key - ASF attribute name.
   */
  contains(key: string): boolean {
    return this._attributeListMap.has(key);
  }

  /**
   * Remove all attributes stored under `key`.
   * @param key - ASF attribute name.
   */
  removeItem(key: string): void {
    this._attributeListMap.delete(key);
  }

  /**
   * Return the list of attributes stored under `name`, or `[]` when absent.
   * @param name - ASF attribute name.
   */
  attribute(name: string): AsfAttribute[] {
    return this._attributeListMap.get(name) ?? [];
  }

  /**
   * Replace all attributes for `name` with a single `attribute`.
   * @param name - ASF attribute name.
   * @param attribute - The attribute to store.
   */
  setAttribute(name: string, attribute: AsfAttribute): void {
    this._attributeListMap.set(name, [attribute]);
  }

  /**
   * Replace all attributes for `name` with the given list.
   * @param name - ASF attribute name.
   * @param values - The attribute list to store.
   */
  setAttributeList(name: string, values: AsfAttribute[]): void {
    this._attributeListMap.set(name, values);
  }

  /**
   * Append `attribute` to the list stored under `name`, creating the entry if
   * it doesn't exist.
   *
   * @param name - ASF attribute name.
   * @param attribute - The attribute to append.
   */
  addAttribute(name: string, attribute: AsfAttribute): void {
    const existing = this._attributeListMap.get(name);
    if (existing) {
      existing.push(attribute);
    } else {
      this._attributeListMap.set(name, [attribute]);
    }
  }

  override get isEmpty(): boolean {
    return (
      super.isEmpty &&
      this._copyright === "" &&
      this._rating === "" &&
      this._attributeListMap.size === 0
    );
  }

  // -- PropertyMap --

  override properties(): PropertyMap {
    const props = new PropertyMap();

    if (this._title !== "") props.replace("TITLE", [this._title]);
    if (this._artist !== "") props.replace("ARTIST", [this._artist]);
    if (this._copyright !== "") props.replace("COPYRIGHT", [this._copyright]);
    if (this._comment !== "") props.replace("COMMENT", [this._comment]);

    let sharedRatings: AsfAttribute[] = [];
    let popularimeters: AsfAttribute[] = [];
    const addUnique = (key: string, value: string): void => {
      if (!props.get(key)?.includes(value)) props.insert(key, [value]);
    };
    for (const [name, attributes] of [...this._attributeListMap].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
      const key = propertyByName.get(name.toUpperCase());
      if (key === "RATING") sharedRatings = attributes;
      else if (key) {
        for (const attr of attributes) addUnique(key, attributeToString(attr));
      } else if (name.toUpperCase() === "POPULARIMETER") popularimeters = attributes;
      else props.addUnsupportedData(name);
    }
    if (sharedRatings.length > 0) {
      for (const attr of sharedRatings) addUnique("RATING", attributeToString(attr));
    } else {
      for (const attr of popularimeters) {
        const parts = attr.toString().split("|");
        if (parts.length === 3 && parts[1]) addUnique("RATING", parts[1]);
      }
    }
    return props;
  }

  override removeUnsupportedProperties(properties: string[]): void {
    for (const prop of properties) {
      this._attributeListMap.delete(prop);
    }
  }

  override setProperties(props: PropertyMap): PropertyMap {
    const origProps = this.properties();
    const eraseAttribute = (name: string): void => {
      const upper = name.toUpperCase();
      for (const stored of this._attributeListMap.keys()) {
        if (stored.toUpperCase() === upper) this._attributeListMap.delete(stored);
      }
    };
    const singleFields = new Map<string, "_title" | "_artist" | "_comment" | "_copyright">([
      ["TITLE", "_title"], ["ARTIST", "_artist"], ["COMMENT", "_comment"], ["COPYRIGHT", "_copyright"],
    ]);

    for (const [prop] of origProps.entries()) {
      if ((props.get(prop)?.length ?? 0) > 0) continue;
      const field = singleFields.get(prop);
      if (field) this[field] = "";
      else if (prop === "RATING") {
        eraseAttribute("WM/SharedUserRating");
        eraseAttribute("POPULARIMETER");
      } else {
        const cfg = attributeByKey.get(prop);
        if (cfg) eraseAttribute(cfg.name);
      }
    }

    const ignoredProps = new PropertyMap();
    for (const [prop, values] of props.entries()) {
      const cfg = attributeByKey.get(prop);
      const field = singleFields.get(prop);
      if (cfg) {
        if (prop === "RATING" && !this._attributeListMap.has(cfg.name)) {
          const popularimeter = this._attributeListMap.get("POPULARIMETER")?.[0];
          if (popularimeter) {
            const parts = popularimeter.toString().split("|");
            eraseAttribute("POPULARIMETER");
            for (const value of values) {
              this.addAttribute("POPULARIMETER", AsfAttribute.fromString(parts.length === 3
                ? [parts[0], value, parts[2]].join("|")
                : value));
            }
            continue;
          }
        }
        eraseAttribute(cfg.name);
        for (const value of values) this.addAttribute(cfg.name, makeAttribute(value, cfg.type));
      } else if (field) {
        this[field] = values[0] ?? "";
        if (values.length > 1) ignoredProps.replace(prop, values.slice(1));
      } else {
        ignoredProps.replace(prop, values);
      }
    }

    return ignoredProps;
  }

  // -- Complex properties (pictures) --

  override complexPropertyKeys(): string[] {
    const keys: string[] = [];
    if (this._attributeListMap.has("WM/Picture")) {
      keys.push("PICTURE");
    }
    return keys;
  }

  override complexProperties(key: string): VariantMap[] {
    const result: VariantMap[] = [];
    if (key.toUpperCase() === "PICTURE") {
      const pictures = this._attributeListMap.get("WM/Picture") ?? [];
      for (const attr of pictures) {
        const picture = attr.toPicture();
        if (!picture.isValid) continue;
        const property: VariantMap = new Map();
        property.set("data", Variant.fromByteVector(picture.picture));
        property.set("mimeType", Variant.fromString(picture.mimeType));
        property.set("description", Variant.fromString(picture.description));
        property.set("pictureType", Variant.fromString(pictureTypeToString(picture.type)));
        result.push(property);
      }
    }
    return result;
  }

  override setComplexProperties(key: string, value: VariantMap[]): boolean {
    if (key.toUpperCase() === "PICTURE") {
      this.removeItem("WM/Picture");
      for (const property of value) {
        const picture = AsfPicture.create();
        picture.picture = property.get("data")?.toByteVector() ?? picture.picture;
        picture.mimeType = property.get("mimeType")?.toString() ?? "";
        picture.description = property.get("description")?.toString() ?? "";
        picture.type = pictureTypeFromString(property.get("pictureType")?.toString() ?? "");
        this.addAttribute("WM/Picture", AsfAttribute.fromPicture(picture));
      }
      return true;
    }
    return false;
  }
}
