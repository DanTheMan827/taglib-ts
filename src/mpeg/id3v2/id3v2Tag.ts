/** @packageDocumentation ID3v2 tag implementation supporting read, write, and PropertyMap access for all standard frame types. */
import { ByteVector, StringType } from "../../byteVector.js";
import { Tag } from "../../tag.js";
import { PropertyMap } from "../../toolkit/propertyMap.js";
import type { VariantMap } from "../../toolkit/variant.js";
import { Variant } from "../../toolkit/variant.js";
import type { offset_t } from "../../toolkit/types.js";
import type { IOStream } from "../../toolkit/ioStream.js";
import { Id3v2Header } from "./id3v2Header.js";
import { Id3v2ExtendedHeader } from "./id3v2ExtendedHeader.js";
import { Id3v2Footer } from "./id3v2Footer.js";
import { Id3v2FrameHeader, type Id3v2Frame } from "./id3v2Frame.js";
import { Id3v2FrameFactory } from "./id3v2FrameFactory.js";
import { SynchData } from "./id3v2SynchData.js";
import { TextIdentificationFrame, UserTextIdentificationFrame } from "./frames/textIdentificationFrame.js";
import { CommentsFrame } from "./frames/commentsFrame.js";
import { AttachedPictureFrame, PictureType } from "./frames/attachedPictureFrame.js";
import { UniqueFileIdentifierFrame } from "./frames/uniqueFileIdentifierFrame.js";
import { UnsynchronizedLyricsFrame } from "./frames/unsynchronizedLyricsFrame.js";
import { UrlLinkFrame, UserUrlLinkFrame } from "./frames/urlLinkFrame.js";
import { PodcastFrame } from "./frames/podcastFrame.js";
import { genre as id3v1Genre } from "../id3v1/id3v1Genres.js";

/**
 * Standard frame ID → property name mapping for ID3v2.
 * Maps four-character frame IDs (e.g. `"TIT2"`) to TagLib property names (e.g. `"TITLE"`).
 * @internal
 */
export const frameIdToProperty = new Map<string, string>([
  ["TIT1", "WORK"],
  ["TIT2", "TITLE"],
  ["TIT3", "SUBTITLE"],
  ["TPE1", "ARTIST"],
  ["TPE2", "ALBUMARTIST"],
  ["TPE3", "CONDUCTOR"],
  ["TPE4", "REMIXER"],
  ["TALB", "ALBUM"],
  ["TCOM", "COMPOSER"],
  ["TEXT", "LYRICIST"],
  ["TRCK", "TRACKNUMBER"],
  ["TPOS", "DISCNUMBER"],
  ["TDRC", "DATE"],
  ["TDOR", "ORIGINALDATE"],
  ["TYER", "DATE"],
  ["TCON", "GENRE"],
  ["TSRC", "ISRC"],
  ["TBPM", "BPM"],
  ["TCOP", "COPYRIGHT"],
  ["TENC", "ENCODEDBY"],
  ["TMOO", "MOOD"],
  ["TMED", "MEDIA"],
  ["TPUB", "LABEL"],
  ["TCMP", "COMPILATION"],
  ["TSOA", "ALBUMSORT"],
  ["TSOT", "TITLESORT"],
  ["TSOP", "ARTISTSORT"],
  ["TLAN", "LANGUAGE"],
  ["WCOP", "COPYRIGHTURL"],
  ["WOAF", "FILEWEBPAGE"],
  ["WOAR", "ARTISTWEBPAGE"],
  ["TSSE", "ENCODING"],
  ["TKEY", "INITIALKEY"],
  ["TOAL", "ORIGINALALBUM"],
  ["TOLY", "ORIGINALLYRICIST"],
  ["TOFN", "ORIGINALFILENAME"],
  ["TDLY", "PLAYLISTDELAY"],
  ["TFLT", "FILETYPE"],
  ["TLEN", "LENGTH"],
  ["TSO2", "ALBUMARTISTSORT"],
  ["TSOC", "COMPOSERSORT"],
  ["TCAT", "PODCASTCATEGORY"],
  ["TDES", "PODCASTDESC"],
  ["TGID", "PODCASTID"],
  ["TDRL", "RELEASEDATE"],
  ["WFED", "PODCASTURL"],
  ["MVNM", "MOVEMENTNAME"],
  ["MVIN", "MOVEMENTNUMBER"],
  ["GRP1", "GROUPING"],
  ["TDEN", "ENCODINGTIME"],
  ["TDTG", "TAGGINGDATE"],
  ["TOPE", "ORIGINALARTIST"],
  ["TOWN", "OWNER"],
  ["TPRO", "PRODUCEDNOTICE"],
  ["TRSN", "RADIOSTATION"],
  ["TRSO", "RADIOSTATIONOWNER"],
  ["TSST", "DISCSUBTITLE"],
  ["WOAS", "AUDIOSOURCEWEBPAGE"],
  ["WORS", "RADIOSTATIONWEBPAGE"],
  ["WPAY", "PAYMENTWEBPAGE"],
  ["WPUB", "PUBLISHERWEBPAGE"],
  ["PCST", "PODCAST"],
]);

/** Native TXXX description aliases and involved-person role names. */
const textAlias = new Map([
  ["MUSICBRAINZ ALBUM ID", "MUSICBRAINZ_ALBUMID"],
  ["MUSICBRAINZ ARTIST ID", "MUSICBRAINZ_ARTISTID"],
  ["MUSICBRAINZ ALBUM ARTIST ID", "MUSICBRAINZ_ALBUMARTISTID"],
  ["MUSICBRAINZ ALBUM RELEASE COUNTRY", "RELEASECOUNTRY"],
  ["MUSICBRAINZ ALBUM STATUS", "RELEASESTATUS"],
  ["MUSICBRAINZ ALBUM TYPE", "RELEASETYPE"],
  ["MUSICBRAINZ RELEASE GROUP ID", "MUSICBRAINZ_RELEASEGROUPID"],
  ["MUSICBRAINZ RELEASE TRACK ID", "MUSICBRAINZ_RELEASETRACKID"],
  ["MUSICBRAINZ WORK ID", "MUSICBRAINZ_WORKID"],
  ["ACOUSTID ID", "ACOUSTID_ID"],
  ["ACOUSTID FINGERPRINT", "ACOUSTID_FINGERPRINT"],
  ["MUSICIP PUID", "MUSICIP_PUID"],
]);
const textDescription = new Map([...textAlias].map(([name, key]) => [key, name]));
const involvedPeople = new Map([
  ["ARRANGER", "ARRANGER"],
  ["ENGINEER", "ENGINEER"],
  ["PRODUCER", "PRODUCER"],
  ["DJ-MIX", "DJMIXER"],
  ["MIX", "MIXER"],
]);
const involvedRole = new Map([...involvedPeople].map(([role, key]) => [key, role]));

/** Convert a native credit frame to canonical metadata keys. */
function creditProperties(frame: Id3v2Frame): PropertyMap | undefined {
  if (!(frame instanceof TextIdentificationFrame)) return undefined;
  const id = frame.header.frameId.toString(StringType.Latin1);
  if (id !== "TIPL" && id !== "TMCL") return undefined;
  const result = new PropertyMap();
  const fields = frame.fieldList;
  if (fields.length % 2 !== 0) return result;
  for (let i = 0; i < fields.length; i += 2) {
    const role = fields[i].toUpperCase();
    const key = id === "TIPL" ? involvedPeople.get(role) : role && "PERFORMER:" + role;
    if (!key) return new PropertyMap();
    result.insert(key, fields[i + 1].split(","));
  }
  return result;
}

/**
 * Reverse mapping built from {@link frameIdToProperty}: property name → frame ID.
 * Only the first frame ID encountered for each property is stored (giving v2.4 IDs priority).
 */
const propertyToFrameId = new Map<string, string>();
for (const [fid, prop] of frameIdToProperty) {
  if (!propertyToFrameId.has(prop)) {
    propertyToFrameId.set(prop, fid);
  }
}

/**
 * Resolve a normalized ID3v2 genre field to its name or literal value.
 * @param value - One TCON value.
 * @returns The named genre for an ID3v1 code, or the original text.
 */
function genreFieldValue(value: string): string {
  if (/^[+-]?\d+$/.test(value.trim())) {
    const index = Number(value);
    if (index >= 0 && index <= 255) return id3v1Genre(index);
  }
  return value;
}

const MAX_ID3V2_FRAME_COUNT = 50_000;

/**
 * ID3v2 tag implementation.
 */
export class Id3v2Tag extends Tag {
  /** The tag header (version, flags, size). */
  private _header: Id3v2Header;
  /** The optional extended header, present when the corresponding header flag is set. */
  private _extendedHeader: Id3v2ExtendedHeader | null = null;
  /** The optional footer (v2.4 only), present when the footer-present header flag is set. */
  private _footer: Id3v2Footer | null = null;
  /** Ordered list of all frames contained in this tag. */
  private _frames: Id3v2Frame[] = [];

  /** Creates a new, empty ID3v2 tag with a default version-4 header. */
  constructor() {
    super();
    this._header = new Id3v2Header();
  }

  /**
   * An ID3v2 tag is empty only when it contains no frames at all.
   * This ensures tags that contain only non-text frames (e.g. APIC pictures)
   * are not incorrectly stripped during save.
   */
  override get isEmpty(): boolean {
    return this._frames.length === 0;
  }

  /**
   * Asynchronously read an ID3v2 tag from a stream at the given offset.
   * Returns a `Promise<Id3v2Tag>`.
   */
  static async readFrom(
    stream: IOStream,
    offset: offset_t,
    factory?: Id3v2FrameFactory,
  ): Promise<Id3v2Tag> {
    const tag = new Id3v2Tag();
    const frameFactory = factory ?? Id3v2FrameFactory.instance;

    // Read and parse the header
    await stream.seek(offset);
    const headerData = await stream.readBlock(Id3v2Header.size);
    const header = Id3v2Header.parse(headerData);
    if (!header) {
      return tag;
    }
    tag._header = header;

    const version = header.majorVersion;

    // Read all tag data (after the header, before any footer)
    const tagData = await stream.readBlock(header.tagSize);

    // If the tag uses unsynchronisation (v2.3 whole-tag unsync), decode it
    let frameData: ByteVector;
    if (header.unsynchronisation && version < 4) {
      frameData = SynchData.decode(tagData);
    } else {
      frameData = tagData;
    }

    let pos = 0;

    // Parse extended header if present
    if (header.extendedHeader) {
      tag._extendedHeader = new Id3v2ExtendedHeader();
      tag._extendedHeader.parse(frameData, version);
      pos += tag._extendedHeader.size;
    }

    // Parse frames
    const headerSize = version < 3 ? 6 : 10;
    let frameCount = 0;

    while (pos + headerSize <= frameData.length) {
      // Check for padding (all zeros)
      let isPadding = true;
      for (let i = 0; i < headerSize && pos + i < frameData.length; i++) {
        if (frameData.get(pos + i) !== 0) {
          isPadding = false;
          break;
        }
      }
      if (isPadding) break;
      if (frameCount++ >= MAX_ID3V2_FRAME_COUNT) break;

      const result = frameFactory.createFrame(frameData, header, pos);
      if (!result.frame || result.size === 0) {
        const unreadable = new Id3v2FrameHeader(frameData.mid(pos, headerSize), version);
        const next = pos + headerSize + unreadable.frameSize;
        if (next === frameData.length) break;
        const idLength = version < 3 ? 3 : 4;
        if (next > pos && next < frameData.length &&
          (frameData.get(next) === 0 || (next + idLength <= frameData.length &&
            /^[A-Z0-9]+$/.test(frameData.mid(next, idLength).toString(StringType.Latin1))))) {
          pos = next;
          continue;
        }
        break;
      }

      pos += result.size;
      // Zero-size frames are invalid; drop them but continue parsing the tag
      // so subsequent frames are not lost. C++: id3v2tag.cpp – ID3v2::Tag::parse
      if (result.frame.size > 0) {
        tag._frames.push(result.frame);
      }
    }

    return tag;
  }

  // ---------------------------------------------------------------------------
  // Tag interface
  // ---------------------------------------------------------------------------

  /** Gets the track title from the TIT2 frame. */
  get title(): string {
    return this._getTextFrameValue("TIT2");
  }

  /**
   * Sets the track title in the TIT2 frame.
   * @param value - The title string; pass an empty string to remove the frame.
   */
  set title(value: string) {
    this._setTextFrameValue("TIT2", value);
  }

  /** Gets the lead artist/performer from the TPE1 frame. */
  get artist(): string {
    return this._getTextFrameValue("TPE1");
  }

  /**
   * Sets the lead artist/performer in the TPE1 frame.
   * @param value - The artist string; pass an empty string to remove the frame.
   */
  set artist(value: string) {
    this._setTextFrameValue("TPE1", value);
  }

  /** Gets the album name from the TALB frame. */
  get album(): string {
    return this._getTextFrameValue("TALB");
  }

  /**
   * Sets the album name in the TALB frame.
   * @param value - The album string; pass an empty string to remove the frame.
   */
  set album(value: string) {
    this._setTextFrameValue("TALB", value);
  }

  /** Gets the comment text from the first available COMM frame. */
  get comment(): string {
    const frames = this.frameListByFrameId("COMM");
    for (const f of frames) {
      if (f instanceof CommentsFrame) {
        const text = f.text;
        if (text) return text;
      }
    }
    return "";
  }

  /**
   * Sets the comment in a COMM frame, creating one if none exists.
   * @param value - The comment string; pass an empty string to remove all COMM frames.
   */
  set comment(value: string) {
    if (!value) {
      this.removeFrames("COMM");
      return;
    }
    let existing: CommentsFrame | null = null;
    for (const f of this.frameListByFrameId("COMM")) {
      if (f instanceof CommentsFrame) {
        existing = f;
        break;
      }
    }
    if (existing) {
      existing.text = value;
    } else {
      const frame = new CommentsFrame(Id3v2FrameFactory.instance.defaultTextEncoding);
      frame.text = value;
      this.addFrame(frame);
    }
  }

  /** Gets the genre, resolving any ID3v1 numeric references in the TCON frame. */
  get genre(): string {
    const frame = this.frameListByFrameId("TCON")[0];
    if (!(frame instanceof TextIdentificationFrame)) return "";
    const values = frame.fieldList.filter(Boolean).map(genreFieldValue);
    return [...new Set(values)].join(" / ");
  }

  /**
   * Sets the genre in the TCON frame.
   * @param value - The genre string; pass an empty string to remove the frame.
   */
  set genre(value: string) {
    this._setTextFrameValue("TCON", value);
  }

  /** Gets the recording year from the TDRC (or legacy TYER) frame as an integer. */
  get year(): number {
    const dateStr = this._getTextFrameValue("TDRC") || this._getTextFrameValue("TYER");
    if (!dateStr) return 0;
    const parsed = parseInt(dateStr.substring(0, 4), 10);
    return isNaN(parsed) ? 0 : parsed;
  }

  /**
   * Sets the recording year in the TDRC frame.
   * @param value - The year as an integer; pass `0` to remove the frame.
   */
  set year(value: number) {
    if (value === 0) {
      this.removeFrames("TDRC");
      this.removeFrames("TYER");
      return;
    }
    this._setTextFrameValue("TDRC", String(value));
  }

  /** Gets the track number from the TRCK frame; supports "N/Total" format. */
  get track(): number {
    const trackStr = this._getTextFrameValue("TRCK");
    if (!trackStr) return 0;
    // May contain "3/12" format
    const slashIndex = trackStr.indexOf("/");
    const numStr = slashIndex >= 0 ? trackStr.substring(0, slashIndex) : trackStr;
    const parsed = parseInt(numStr, 10);
    return isNaN(parsed) ? 0 : parsed;
  }

  /**
   * Sets the track number in the TRCK frame.
   * @param value - The track number; pass `0` to remove the frame.
   */
  set track(value: number) {
    if (value === 0) {
      this.removeFrames("TRCK");
      return;
    }
    this._setTextFrameValue("TRCK", String(value));
  }

  // ---------------------------------------------------------------------------
  // ID3v2-specific accessors
  // ---------------------------------------------------------------------------

  /** Gets the tag header. */
  get header(): Id3v2Header {
    return this._header;
  }

  /** Gets the optional extended header, or `null` if none is present. */
  get extendedHeader(): Id3v2ExtendedHeader | null {
    return this._extendedHeader;
  }

  /** Gets the optional footer (v2.4 only), or `null` if none is present. */
  get footer(): Id3v2Footer | null {
    return this._footer;
  }

  // ---------------------------------------------------------------------------
  // Frame access
  // ---------------------------------------------------------------------------

  /** Gets a shallow copy of the ordered list of all frames in this tag. */
  get frameList(): Id3v2Frame[] {
    return [...this._frames];
  }

  /**
   * Returns a map of frame ID to frame list, grouping all frames by their four-character ID.
   * This mirrors the C++ `frameListMap()` method.
   * @returns A `Map` from frame ID string to the array of frames with that ID.
   */
  frameListMap(): Map<string, Id3v2Frame[]> {
    const map = new Map<string, Id3v2Frame[]>();
    for (const frame of this._frames) {
      const id = frame.header.frameId.toString(StringType.Latin1);
      let list = map.get(id);
      if (!list) {
        list = [];
        map.set(id, list);
      }
      list.push(frame);
    }
    return map;
  }

  /**
   * Returns all frames matching the given frame ID.
   * @param frameId - A four-character frame ID string or `ByteVector`.
   * @returns An array of matching frames (may be empty).
   */
  frameListByFrameId(frameId: ByteVector | string): Id3v2Frame[] {
    const id = typeof frameId === "string"
      ? ByteVector.fromString(frameId, StringType.Latin1)
      : frameId;
    return this._frames.filter(
      f => f.header.frameId.equals(id),
    );
  }

  /**
   * Appends a frame to the end of the frame list.
   * @param frame - The frame to add.
   */
  addFrame(frame: Id3v2Frame): void {
    this._frames.push(frame);
  }

  /**
   * Removes a specific frame instance from the frame list.
   * @param frame - The frame to remove (matched by reference).
   */
  removeFrame(frame: Id3v2Frame): void {
    const idx = this._frames.indexOf(frame);
    if (idx >= 0) {
      this._frames.splice(idx, 1);
    }
  }

  /**
   * Removes all frames that match the given frame ID.
   * @param frameId - A four-character frame ID string or `ByteVector`.
   */
  removeFrames(frameId: ByteVector | string): void {
    const id = typeof frameId === "string"
      ? ByteVector.fromString(frameId, StringType.Latin1)
      : frameId;
    this._frames = this._frames.filter(
      f => !f.header.frameId.equals(id),
    );
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  /**
   * Render the complete ID3v2 tag (header + all frames + padding + optional footer) to a `ByteVector`.
   *
   * Padding strategy matches C++ TagLib:
   * - Minimum padding is always 1024 bytes.
   * - When an existing tag is being re-written and its frames still fit within
   *   the original allocated space, the original padding is preserved — but
   *   capped at `max(1024, fileSize / 100)` to avoid unbounded growth.
   *   Since we don't have file-size context here the cap is fixed at 1024.
   * - When the new frames exceed the original allocated space (or when there
   *   is no original tag), exactly 1024 bytes of padding are appended.
   *
   * @param version - The ID3v2 major version to render as; defaults to the tag's current version.
   * @param fileSize - Optional file size used for the 1% padding threshold (default: 0).
   * @returns The serialised tag bytes.
   */
  render(version?: number, fileSize: number = 0): ByteVector {
    const ver = version ?? this._header.majorVersion;
    const MIN_PADDING = 1024;
    const MAX_PADDING = 1024 * 1024;

    // Render all frames in insertion order, matching C++ TagLib which iterates
    // d->frameList (a List<Frame*>) in the order frames were added/parsed.
    const renderedFrames = new ByteVector();
    for (const frame of this._frames) {
      try {
        renderedFrames.append(frame.render(ver));
      } catch {
        // Skip frames that fail to render
      }
    }

    // Compute padding matching C++ TagLib id3v2tag.cpp:
    //   long paddingSize = originalSize - framesSize;
    //   if (paddingSize <= 0) paddingSize = MinPaddingSize;
    //   else { cap at max(1%, 1024) }
    const originalSize = this._header.tagSize; // 0 for new (never-read) tags
    let paddingSize = originalSize - renderedFrames.length;
    if (paddingSize <= 0) {
      paddingSize = MIN_PADDING;
    } else {
      const threshold = Math.min(
        Math.max(fileSize > 0 ? Math.trunc(fileSize / 100) : 0, MIN_PADDING),
        MAX_PADDING,
      );
      if (paddingSize > threshold) {
        paddingSize = MIN_PADDING;
      }
    }

    // Build header with size = frames + padding
    const header = new Id3v2Header();
    header.majorVersion = ver;
    header.tagSize = renderedFrames.length + paddingSize;

    const result = new ByteVector();
    result.append(header.render());
    result.append(renderedFrames);
    result.resize(result.length + paddingSize, 0);

    // Append footer for v2.4 with footer flag
    if (ver === 4 && this._header.footerPresent) {
      const footer = new Id3v2Footer();
      result.append(footer.render(header));
    }

    // Update the stored header tagSize so subsequent renders preserve padding,
    // matching C++ TagLib which calls d->header.setTagSize() after render().
    this._header.tagSize = header.tagSize;

    return result;
  }

  // ---------------------------------------------------------------------------
  // PropertyMap
  // ---------------------------------------------------------------------------

  /**
   * Translate a single frame into its property name and ordered values.
   * @param frame - Frame supplying the property.
   * @returns A single property entry, or undefined when it is not representable.
   */
  private frameProperty(frame: Id3v2Frame): [string, string[]] | undefined {
    const frameId = frame.header.frameId.toString(StringType.Latin1);
    const propName = frameIdToProperty.get(frameId);

    if (frame instanceof UserTextIdentificationFrame) {
      const values = frame.fieldList.slice(1);
      const description = frame.description.toUpperCase();
      return description && values.length ? [textAlias.get(description) ?? description, values] : undefined;
    }
    if (frame instanceof UniqueFileIdentifierFrame &&
      frame.owner === "http://musicbrainz.org" && frame.identifier.length > 0) {
      return ["MUSICBRAINZ_TRACKID", [frame.identifier.toString(StringType.Latin1)]];
    }
    if (frame instanceof PodcastFrame) return ["PODCAST", []];
    if (frame instanceof CommentsFrame && frame.text) {
      const description = frame.description.toUpperCase();
      return [!description || description === "COMMENT" ? "COMMENT" : "COMMENT:" + description, [frame.text]];
    }
    if (frame instanceof UnsynchronizedLyricsFrame && frame.text) {
      const description = frame.description.toUpperCase();
      return [!description || description === "LYRICS" ? "LYRICS" : "LYRICS:" + description, [frame.text]];
    }
    if (frame instanceof UserUrlLinkFrame && frame.url) {
      const description = frame.description.toUpperCase();
      return [!description || description === "URL" ? "URL" : "URL:" + description, [frame.url]];
    }
    if (propName && frame instanceof UrlLinkFrame && frame.url) return [propName, [frame.url]];
    if (propName && frame instanceof TextIdentificationFrame && frame.fieldList.length > 0) {
      return [propName, frameId === "TCON" ? frame.fieldList.map(genreFieldValue) : frame.fieldList];
    }
    return undefined;
  }

  /**
   * Returns metadata properties in frame order, combining values shared by several frames.
   * @returns The populated property map.
   */
  override properties(): PropertyMap {
    const map = new PropertyMap();
    for (const frame of this._frames) {
      const credits = creditProperties(frame);
      if (credits) {
        if (credits.size) map.merge(credits);
        else map.addUnsupportedData(frame.header.frameId.toString(StringType.Latin1));
        continue;
      }
      const property = this.frameProperty(frame);
      if (property) {
        map.insert(...property);
        continue;
      }
      const frameId = frame.header.frameId.toString(StringType.Latin1);
      if (!frameIdToProperty.has(frameId) && !["TXXX", "UFID", "COMM", "USLT", "WXXX"].includes(frameId)) {
        map.addUnsupportedData(frameId);
      }
    }
    return map;
  }

  /**
   * Update the only existing frame for an edited property when its type can hold the values.
   * @param frame - The frame that presently stores the property.
   * @param canonicalId - The standard ID for the key, if one exists.
   * @param values - New values.
   * @returns Whether the frame was updated in its original position.
   */
  private updatePropertyFrame(frame: Id3v2Frame, canonicalId: string | undefined, values: string[]): boolean {
    if (frame instanceof UserTextIdentificationFrame) {
      frame.fieldList = [frame.description, ...values];
      return true;
    }
    const id = frame.header.frameId.toString(StringType.Latin1);
    if (frame instanceof TextIdentificationFrame && id === canonicalId) {
      frame.fieldList = values.slice();
      return true;
    }
    if (values.length !== 1) return false;
    if (frame instanceof CommentsFrame || frame instanceof UnsynchronizedLyricsFrame) {
      frame.text = values[0];
      return true;
    }
    if (frame instanceof UserUrlLinkFrame || (frame instanceof UrlLinkFrame && id === canonicalId)) {
      frame.url = values[0];
      return true;
    }
    return false;
  }

  /**
   * Apply properties without replacing compatible or unchanged frames.
   * @param properties - The property map to apply.
   * @returns A property map containing values that could not be stored.
   */
  override setProperties(properties: PropertyMap): PropertyMap {
    const groups = new Map<string, Array<{ frame: Id3v2Frame; values: string[] }>>();
    for (const frame of this._frames) {
      const property = this.frameProperty(frame);
      if (!property) continue;
      const [key, values] = property;
      const group = groups.get(key) ?? [];
      group.push({ frame, values });
      groups.set(key, group);
    }

    const equalValues = (a: string[], b: string[]): boolean =>
      a.length === b.length && a.every((value, i) => value === b[i]);

    for (const [key, group] of groups) {
      if (!properties.contains(key)) {
        for (const { frame } of group) this.removeFrame(frame);
      }
    }

    for (const kind of ["TIPL", "TMCL"]) {
      const entries = [...properties.entries()].filter(([key]) =>
        kind === "TIPL" ? involvedRole.has(key) : key.startsWith("PERFORMER:"),
      );
      entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
      let retained = false;
      for (const frame of this.frameListByFrameId(kind)) {
        const existing = creditProperties(frame);
        if (!retained && existing?.size === entries.length && entries.every(([k, v]) => equalValues(existing.get(k) ?? [], v))) {
          retained = true;
        } else this.removeFrame(frame);
      }
      if (!retained && entries.length) {
        const frame = new TextIdentificationFrame(ByteVector.fromString(kind, StringType.Latin1));
        frame.fieldList = entries.flatMap(([k, v]) => [involvedRole.get(k) ?? k.slice("PERFORMER:".length), v.join(",")]);
        this.addFrame(frame);
      }
    }

    for (const [key, values] of properties.entries()) {
      if (involvedRole.has(key) || key.startsWith("PERFORMER:")) continue;
      const group = groups.get(key) ?? [];
      const frameId = propertyToFrameId.get(key);
      // The native frame grouping handles TIPL/TMCL separately.
      if (frameId !== "TIPL" && frameId !== "TMCL" &&
        equalValues(group.flatMap(entry => entry.values), values)) continue;

      if (values.length && group.length === 1 && frameId !== "TIPL" &&
        this.updatePropertyFrame(group[0].frame, frameId, values)) continue;

      const preferred = values.length ? group.find(entry => equalValues(entry.values, values)) : undefined;
      for (const entry of group) {
        if (entry !== preferred) this.removeFrame(entry.frame);
      }
      if (preferred || values.length === 0) continue;

      if (frameId === "PCST") {
        this.addFrame(new PodcastFrame());
      } else if (frameId?.startsWith("W") && frameId !== "WFED" && values.length === 1) {
        const frame = new UrlLinkFrame(ByteVector.fromString(frameId, StringType.Latin1));
        frame.url = values[0];
        this.addFrame(frame);
      } else if (frameId && (!frameId.startsWith("W") || frameId === "WFED")) {
        const frame = new TextIdentificationFrame(
          ByteVector.fromString(frameId, StringType.Latin1),
          Id3v2FrameFactory.instance.defaultTextEncoding,
        );
        frame.fieldList = values.slice();
        this.addFrame(frame);
      } else if ((key === "COMMENT" || key.startsWith("COMMENT:")) && values.length === 1) {
        const frame = new CommentsFrame(Id3v2FrameFactory.instance.defaultTextEncoding);
        if (key !== "COMMENT") frame.description = key.slice("COMMENT:".length);
        frame.text = values[0];
        this.addFrame(frame);
      } else if ((key === "LYRICS" || key.startsWith("LYRICS:")) && values.length === 1) {
        const frame = new UnsynchronizedLyricsFrame(Id3v2FrameFactory.instance.defaultTextEncoding);
        if (key !== "LYRICS") frame.description = key.slice("LYRICS:".length);
        frame.text = values[0];
        this.addFrame(frame);
      } else if ((key === "URL" || key.startsWith("URL:")) && values.length === 1) {
        const frame = new UserUrlLinkFrame(Id3v2FrameFactory.instance.defaultTextEncoding);
        if (key !== "URL") frame.description = key.slice("URL:".length);
        frame.url = values[0];
        this.addFrame(frame);
      } else if (key === "MUSICBRAINZ_TRACKID" && values.length === 1) {
        this.addFrame(new UniqueFileIdentifierFrame(
          "http://musicbrainz.org",
          ByteVector.fromString(values[0], StringType.Latin1),
        ));
      } else {
        const frame = new UserTextIdentificationFrame();
        frame.fieldList = [textDescription.get(key) ?? key, ...values];
        this.addFrame(frame);
      }
    }

    return new PropertyMap();
  }

  /**
   * Returns the list of complex-property keys supported by this tag.
   * Currently only `"PICTURE"` is supported.
   *
   * @returns An array of complex-property key strings.
   */
  override complexPropertyKeys(): string[] {
    const keys: string[] = [];
    const hasPicture = this._frames.some(
      f => f.header.frameId.toString(StringType.Latin1) === "APIC",
    );
    if (hasPicture) keys.push("PICTURE");
    return keys;
  }

  /**
   * Returns the complex properties for the given key.
   * For `"PICTURE"`, returns one map per APIC frame with `data`, `mimeType`,
   * `description`, and `pictureType` entries.
   *
   * @param key - The complex-property key (case-insensitive).
   * @returns An array of variant maps representing the complex property values.
   */
  override complexProperties(key: string): VariantMap[] {
    if (key.toUpperCase() === "PICTURE") {
      const result: VariantMap[] = [];
      for (const f of this.frameListByFrameId("APIC")) {
        if (f instanceof AttachedPictureFrame) {
          const m = new Map<string, Variant>();
          m.set("data", Variant.fromByteVector(f.picture));
          m.set("mimeType", Variant.fromString(f.mimeType));
          m.set("description", Variant.fromString(f.description));
          m.set("pictureType", Variant.fromString(String(f.pictureType)));
          result.push(m);
        }
      }
      return result;
    }
    return [];
  }

  /**
   * Replaces complex properties for the given key.
   * For `"PICTURE"`, all existing APIC frames are removed and replaced with
   * frames built from the provided variant maps.
   *
   * @param key - The complex-property key (case-insensitive).
   * @param value - An array of variant maps, each describing one property value.
   * @returns `true` if the key was handled; `false` otherwise.
   */
  override setComplexProperties(key: string, value: VariantMap[]): boolean {
    if (key.toUpperCase() === "PICTURE") {
      this.removeFrames("APIC");
      for (const m of value) {
        const frame = new AttachedPictureFrame(Id3v2FrameFactory.instance.defaultTextEncoding);
        const data = m.get("data");
        if (data) frame.picture = data.toByteVector();
        const mimeType = m.get("mimeType");
        if (mimeType) frame.mimeType = mimeType.toString();
        const desc = m.get("description");
        if (desc) frame.description = desc.toString();
        const picType = m.get("pictureType");
        if (picType) {
          const typeNum = parseInt(picType.toString(), 10);
          if (!isNaN(typeNum)) frame.pictureType = typeNum as PictureType;
        }
        this.addFrame(frame);
      }
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /**
   * Retrieves the text value of the first matching text-identification frame.
   *
   * @param frameId - The four-character frame ID string.
   * @returns The frame text, or an empty string if not found.
   */
  private _getTextFrameValue(frameId: string): string {
    const frames = this.frameListByFrameId(frameId);
    for (const f of frames) {
      if (f instanceof TextIdentificationFrame) {
        return f.text || "";
      }
    }
    return "";
  }

  /**
   * Sets the text value of the first matching text-identification frame, creating
   * a new frame if none exists, or removing all frames when `value` is empty.
   *
   * @param frameId - The four-character frame ID string.
   * @param value - The new text value; pass an empty string to remove the frame.
   */
  private _setTextFrameValue(frameId: string, value: string): void {
    if (!value) {
      this.removeFrames(frameId);
      return;
    }

    const frames = this.frameListByFrameId(frameId);
    for (const f of frames) {
      if (f instanceof TextIdentificationFrame) {
        f.text = value;
        return;
      }
    }

    const frame = new TextIdentificationFrame(
      ByteVector.fromString(frameId, StringType.Latin1),
      Id3v2FrameFactory.instance.defaultTextEncoding,
    );
    frame.text = value;
    this.addFrame(frame);
  }
}
