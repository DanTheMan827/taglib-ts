/** @packageDocumentation WAV file handler. Reads and writes ID3v2 and RIFF INFO tags embedded in WAV/RIFF containers. */

import { ByteVector, StringType } from "../../byteVector.js";
import { RiffFile } from "../riffFile.js";
import { WavProperties } from "./wavProperties.js";
import { RiffInfoTag } from "../infoTag.js";
import { PropertyMap } from "../../toolkit/propertyMap.js";
import { CodePage } from "../../toolkit/charset.js";
import { Id3v2Tag } from "../../mpeg/id3v2/id3v2Tag.js";
import { CombinedTag } from "../../combinedTag.js";
import type { Tag } from "../../tag.js";
import type { ReadStyle } from "../../toolkit/types.js";
import type { IOStream } from "../../toolkit/ioStream.js";

/**
 * Bitmask identifying which tag formats are present in a WAV file.
 * Used with {@link WavFile.strip} to select which tags to remove.
 */
export enum WavTagTypes {
  /** No tag types. */
  NoTags  = 0x0000,
  /** Matches ID3v2 tags. */
  ID3v2   = 0x0001,
  /** Matches RIFF INFO tags. */
  Info    = 0x0002,
  /** Matches all tag types. */
  AllTags = 0xffff,
}

/**
 * WAV file handler.
 *
 * WAV is a little-endian RIFF container (`"RIFF"` / `"WAVE"`) that may hold:
 * - `"fmt "` – audio format description
 * - `"data"` – raw audio samples
 * - `"ID3 "` / `"id3 "` – ID3v2 tag
 * - `"LIST"` – with sub-type `"INFO"` → RIFF INFO tag
 */
export class WavFile extends RiffFile {
  /** Audio properties parsed from the `"fmt "` chunk, or `null` if not yet read. */
  private _properties: WavProperties | null = null;
  /** ID3v2 tag read from the `"ID3 "` chunk, or `null` if absent. */
  private _id3v2Tag: Id3v2Tag | null = null;
  /** RIFF INFO tag read from the `"LIST"` / `"INFO"` chunk, or `null` if absent. */
  private _infoTag: RiffInfoTag | null = null;
  /** Priority-ordered combined view of all tags (ID3v2 preferred over INFO). */
  private _combinedTag: CombinedTag;

  /** Zero-based index of the `"ID3 "` chunk in the chunk list, or `-1` if absent. */
  private _id3v2ChunkIndex: number = -1;
  /** Zero-based index of the `"LIST"` chunk containing `"INFO"` data, or `-1` if absent. */
  private _infoChunkIndex: number = -1;

  /** Raw BEXT (Broadcast Audio Extension) chunk payload; empty if no BEXT chunk present. */
  private _bextData: ByteVector = ByteVector.fromSize(0);
  /** Whether a `"bext"` chunk was found on disk. */
  private _hasBext: boolean = false;

  /** Raw iXML chunk payload as a UTF-8 string; empty if no iXML chunk present. */
  private _iXMLData: string = "";
  /** Whether an `"iXML"` chunk was found on disk. */
  private _hasiXML: boolean = false;
  /** Raw display chunks in file order. */
  private _dispData: ByteVector[] = [];
  /** Whether a DISP chunk was found or written. */
  private _hasDISP = false;
  /** Whether the caller replaced the pending display chunk list. */
  private _dispModified = false;


  /**
   * Private constructor — use {@link WavFile.open} to create instances.
   * @param stream - The underlying I/O stream for the WAV file.
   */
  private constructor(stream: IOStream) {
    super(stream, /* bigEndian */ false);
    this._combinedTag = new CombinedTag([]);
  }

  /**
   * Open and parse a WAV file from the given stream.
   * @param stream - The I/O stream to read from.
   * @param readProperties - Whether to parse audio properties. Defaults to `true`.
   * @param readStyle - Level of detail for audio property parsing.
   * @returns A fully initialised `WavFile` instance.
   */
  static async open(
    stream: IOStream,
    readProperties: boolean = true,
    readStyle?: ReadStyle,
  ): Promise<WavFile> {
    const file = new WavFile(stream);
    await file.parseHeader();
    await file.read(readProperties, readStyle);
    return file;
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * Returns the combined tag providing unified access to all tag data.
   * @returns The {@link CombinedTag} for this file (ID3v2 preferred over INFO).
   */
  tag(): Tag {
    return this._combinedTag;
  }

  override setProperties(properties: PropertyMap): PropertyMap {
    if (!this._isLongForm) return super.setProperties(properties);

    // Preserve native long-form WAV behavior: update INFO and ID3v2 in native key order.
    const sorted = new PropertyMap();
    for (const [key, values] of [...properties.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
      sorted.replace(key, values);
    }
    this.infoTag.setProperties(sorted);
    return this._id3v2Tag?.setProperties(sorted) ?? new PropertyMap();
  }

  /**
   * Returns the audio properties parsed from the `"fmt "` chunk.
   * @returns The {@link WavProperties}, or `null` if `readProperties` was `false` on open.
   */
  audioProperties(): WavProperties | null {
    return this._properties;
  }

  /**
   * The ID3v2 tag embedded in the `"ID3 "` chunk, or `null` if absent.
   * @returns The {@link Id3v2Tag}, or `null`.
   */
  get id3v2Tag(): Id3v2Tag | null {
    return this._id3v2Tag;
  }

  /**
   * Whether the file currently contains a non-empty ID3v2 tag chunk.
   * Returns `true` if an ID3v2 chunk was found during parsing (regardless of tag validity),
   * matching C++ `hasID3v2Tag()` behavior.
   * @returns `true` if an ID3v2 chunk is present.
   */
  get hasId3v2Tag(): boolean {
    return this._id3v2ChunkIndex >= 0;
  }

  /**
   * The RIFF INFO tag embedded in the `"LIST"` / `"INFO"` chunk, or `null` if absent.
   * Auto-creates an empty INFO tag on first access so callers can always write to it.
   * @returns The {@link RiffInfoTag}.
   */
  get infoTag(): RiffInfoTag {
    if (!this._infoTag) {
      this._infoTag = new RiffInfoTag();
    }
    return this._infoTag;
  }

  /**
   * Whether the file currently contains a RIFF INFO tag.
   * Returns `true` if a `LIST/INFO` chunk was found during parsing.
   * @returns `true` if an INFO tag chunk is present.
   */
  get hasInfoTag(): boolean {
    return this._infoChunkIndex >= 0;
  }

  /**
   * Returns the raw BEXT (Broadcast Audio Extension) chunk payload.
   * Empty `ByteVector` if no `"bext"` chunk is present.
   */
  get bextData(): ByteVector {
    return this._bextData;
  }

  /**
   * Sets the BEXT chunk payload. Pass an empty `ByteVector` to remove the
   * `"bext"` chunk on the next {@link save}.
   */
  set bextData(data: ByteVector) {
    this._bextData = data;
  }

  /**
   * Returns `true` if a `"bext"` chunk was found on disk when the file was opened.
   */
  get hasBextData(): boolean {
    return this._hasBext;
  }

  /**
   * Returns the raw iXML chunk payload as a UTF-8 string.
   * Empty string if no `"iXML"` chunk is present.
   */
  get iXMLData(): string {
    return this._iXMLData;
  }

  /**
   * Sets the iXML chunk data. Pass an empty string to remove the `"iXML"`
   * chunk on the next {@link save}.
   */
  set iXMLData(data: string) {
    this._iXMLData = data;
  }

  /**
   * Returns `true` if an `"iXML"` chunk was found on disk when the file was opened.
   */
  get hasiXMLData(): boolean {
    return this._hasiXML;
  }

  /** Raw DISP payloads, including clipboard format identifiers, in file order. */
  get dispData(): ByteVector[] {
    return this._dispData.map(ByteVector.fromByteVector);
  }

  /** Replace the display chunk list on the next save. An empty list removes it. */
  set dispData(data: ByteVector[]) {
    this._dispData = data.map(ByteVector.fromByteVector);
    this._dispModified = true;
  }

  /** Whether at least one display chunk exists on disk. */
  get hasDISPData(): boolean {
    return this._hasDISP;
  }

  /**
   * Writes all pending tag changes back to the underlying stream.
   * Matches C++ behavior: removes all existing tag chunks before re-writing.
   * @param version - Optional ID3v2 version to save as (2 or 3; default is 4).
   * @returns `true` on success, `false` if the file is read-only.
   */
  async save(version?: number): Promise<boolean> {
    if (this.readOnly) return false;

    // BEXT chunk
    if (this._bextData.length > 0) {
      await this.removeChunk("bext");
      await this.setChunkData("bext", this._bextData);
      this._hasBext = true;
    } else if (this._hasBext) {
      await this.removeChunk("bext");
      this._hasBext = false;
    }

    // iXML chunk
    if (this._iXMLData.length > 0) {
      await this.removeChunk("iXML");
      await this.setChunkData("iXML", ByteVector.fromString(this._iXMLData, StringType.UTF8));
      this._hasiXML = true;
    } else if (this._hasiXML) {
      await this.removeChunk("iXML");
      this._hasiXML = false;
    }

    // Remove all existing ID3 tag chunks (both case variants), then re-add if non-empty.
    await this.removeAllChunks("ID3 ");
    await this.removeAllChunks("id3 ");
    this._id3v2ChunkIndex = -1;

    if (this._id3v2Tag && !this._id3v2Tag.isEmpty) {
      await this.setChunkData("ID3 ", this._id3v2Tag.render(version));
      this._id3v2ChunkIndex = this.chunkCount - 1;
    }

    // Strip INFO and its encoding declaration without removing unrelated LIST chunks.
    for (let i = this.chunkCount - 1; i >= 0; --i) {
      if (this.chunkName(i) !== "LIST" || this.chunkDataSize(i) < 4) continue;
      await this.seek(this.chunkOffset(i));
      if ((await this.readBlock(4)).toString(StringType.Latin1) === "INFO") await this.removeChunkAt(i);
    }
    await this.removeAllChunks("CSET");
    this._infoChunkIndex = -1;

    const fields = this._infoTag?.render();
    if (fields && fields.length > 0) {
      const infoData = ByteVector.fromString("INFO", StringType.Latin1);
      infoData.append(fields);
      await this.setChunkData("LIST", infoData, false);
      this._infoChunkIndex = this.chunkCount - 1;
      const cset = ByteVector.fromUShort(CodePage.UTF8, false);
      await this.setChunkData("CSET", cset.resize(8));
    }

    if (this._dispModified) {
      const existing = Array.from({ length: this.chunkCount }, (_, i) => i)
        .filter(i => this.chunkName(i) === "DISP");
      for (const [i, data] of this._dispData.entries()) {
        if (i < existing.length) await this.setChunkDataAt(existing[i], data);
        else await this.appendChunk("DISP", data);
      }
      for (let i = existing.length - 1; i >= this._dispData.length; --i) await this.removeChunkAt(existing[i]);
      this._hasDISP = this._dispData.length > 0;
      this._dispModified = false;
    }

    return true;
  }

  /**
   * Removes the tag types indicated by `tags` from the in-memory representation.
   * Changes are written to disk the next time {@link save} is called.
   * @param tags - Bitmask of {@link WavTagTypes} to strip (default: all).
   */
  strip(tags: WavTagTypes = WavTagTypes.AllTags): void {
    if (tags & WavTagTypes.ID3v2) {
      this._id3v2Tag = new Id3v2Tag();
      this._id3v2ChunkIndex = -1;
    }
    if (tags & WavTagTypes.Info) {
      this._infoTag = null;
      this._infoChunkIndex = -1;
    }
    // Rebuild the combined tag from the surviving sub-tags
    const combinedTags: Tag[] = [];
    if (this._id3v2Tag) combinedTags.push(this._id3v2Tag);
    if (this._infoTag) combinedTags.push(this._infoTag);
    this._combinedTag.setTags(combinedTags);
  }

  // ---------------------------------------------------------------------------
  // Parsing
  // ---------------------------------------------------------------------------

  /**
   * Reads all chunks and (optionally) audio properties from the parsed chunk list.
   * @param readProperties - Whether to parse audio properties.
   * @param readStyle - Level of detail for audio property parsing.
   */
  private async read(readProperties: boolean, readStyle?: ReadStyle): Promise<void> {
    let fmtData: ByteVector | null = null;
    let streamLength = 0;
    let totalSamples = 0;
    let codePage: number | undefined;
    let infoData: ByteVector | undefined;

    for (let i = 0; i < this.chunkCount; i++) {
      const name = this.chunkName(i);

      if (name === "fmt " && readProperties && fmtData === null) {
        fmtData = await this.chunkData(i);
      } else if (name === "data" && readProperties && streamLength === 0) {
        streamLength = this.chunkDataSize64(i) + this.chunkPadding(i);
      } else if (name === "fact" && readProperties && totalSamples === 0) {
        const factData = await this.chunkData(i);
        if (factData.length >= 4) {
          totalSamples = factData.toUInt(0, false);
        }
      } else if ((name === "ID3 " || name === "id3 ") && this._id3v2ChunkIndex < 0) {
        this._id3v2ChunkIndex = i;
        this._id3v2Tag = await Id3v2Tag.readFrom(
          this._stream,
          this.chunkOffset(i),
        );
      } else if (name === "CSET" && codePage === undefined && this.chunkDataSize(i) >= 2) {
        await this.seek(this.chunkOffset(i));
        const data = await this.readBlock(2);
        if (data.length === 2) codePage = data.toUShort(0, false);
      } else if (name === "LIST") {
        if (this.chunkDataSize(i) < 4) continue;
        await this.seek(this.chunkOffset(i));
        const subType = (await this.readBlock(4)).toString(StringType.Latin1);
        if (subType === "INFO" && this._infoChunkIndex < 0) {
          this._infoChunkIndex = i;
          const infoSize = this.chunkDataSize(i) - 4;
          infoData = await this.readBlock(infoSize);
        }
      } else if (name === "iXML") {
        this._hasiXML = true;
        this._iXMLData = (await this.chunkData(i)).toString(StringType.UTF8);
      } else if (name === "bext") {
        this._hasBext = true;
        this._bextData = await this.chunkData(i);
      } else if (name === "DISP") {
        this._hasDISP = true;
        this._dispData.push(await this.chunkData(i));
      }
    }

    // CSET may appear after LIST/INFO; parse it only after walking the chunks.
    if (infoData) this._infoTag = RiffInfoTag.readFrom(infoData, codePage);

    // Ensure default ID3v2 tag exists
    if (!this._id3v2Tag) {
      this._id3v2Tag = new Id3v2Tag();
    }
    // Note: _infoTag is only created when an INFO chunk is found in the file or when
    // explicitly accessed via the infoTag getter.  It is NOT auto-created here so that
    // writing via the combined tag (tag.title = "...") only updates ID3v2, matching
    // C++ TagLib where WAV::File::tag() returns only the ID3v2 tag.

    // Build combined tag: ID3v2 is always primary; INFO is included only when present.
    const combinedTags: Tag[] = [this._id3v2Tag];
    if (this._infoTag) combinedTags.push(this._infoTag);
    this._combinedTag.setTags(combinedTags);

    if (readProperties && fmtData) {
      this._properties = new WavProperties(fmtData, streamLength, totalSamples, readStyle);
    }
  }
}
