/** @packageDocumentation FLAC picture metadata block — parsing and rendering. */
import { ByteVector, StringType } from "../byteVector.js";
import { pictureTypeFromUInt } from "../toolkit/fileEnums.js";

/**
 * FLAC picture type codes (matching FLAC__STREAM_METADATA_PICTURE_TYPE_*).
 * @enum
 */
export enum FlacPictureType {
  /** Other */
  other = 0,
  /** 32x32 pixels "file icon" (PNG only) */
  fileIconStandard = 1,
  /** General file icon */
  fileIcon = 2,
  /** Cover (front) */
  frontCover = 3,
  /** Cover (back) */
  backCover = 4,
  /** Leaflet page */
  leafletPage = 5,
  /** Media (e.g. label side of CD) */
  media = 6,
  /** Lead artist / lead performer / soloist */
  leadArtist = 7,
  /** Artist / performer */
  artist = 8,
  /** Conductor */
  conductor = 9,
  /** Band / Orchestra */
  band = 10,
  /** Composer */
  composer = 11,
  /** Lyricist / text writer */
  lyricist = 12,
  /** Recording location */
  recordingLocation = 13,
  /** During recording */
  duringRecording = 14,
  /** During performance */
  duringPerformance = 15,
  /** Movie / video screen capture */
  videoScreenCapture = 16,
  /** A bright coloured fish */
  fish = 17,
  /** Illustration */
  illustration = 18,
  /** Band / artist logotype */
  bandLogotype = 19,
  /** Publisher / studio logotype */
  publisherLogotype = 20,
}

/**
 * FLAC picture metadata block. All integer fields are big-endian.
 *
 * Layout:
 *   pictureType(4) + mimeTypeLength(4) + mimeType(UTF-8) +
 *   descriptionLength(4) + description(UTF-8) +
 *   width(4) + height(4) + colorDepth(4) + numColors(4) +
 *   dataLength(4) + data
 */
export class FlacPicture {
  /** Whether a decoded metadata block passed all field bounds. */
  private _valid = true;

  /** Returns whether the picture contains a complete parsed block. */
  get isValid(): boolean { return this._valid; }

  /** Picture type code as defined by the ID3v2 APIC frame (e.g. 3 = cover art). */
  pictureType: FlacPictureType = FlacPictureType.other;
  /** MIME type string (e.g. `"image/jpeg"`). */
  mimeType: string = "";
  /** UTF-8 description of the picture. */
  description: string = "";
  /** Image width in pixels. */
  width: number = 0;
  /** Image height in pixels. */
  height: number = 0;
  /** Colour depth (bits per pixel). */
  colorDepth: number = 0;
  /** Number of colours for indexed images, or 0 for non-indexed formats. */
  numColors: number = 0;
  /** Raw binary image data. */
  data: ByteVector = new ByteVector();

  /**
   * Parse a FLAC picture block from raw bytes.
   * @param data The raw picture block payload (big-endian integers).
   * @returns A {@link FlacPicture} populated from the data, or a default instance if the data is too short.
   */
  static parse(data: ByteVector): FlacPicture {
    const pic = new FlacPicture();
    pic._valid = false;
    if (data.length < 32) return pic;

    let pos = 0;
    pic.pictureType = pictureTypeFromUInt(data.toUInt(pos, true)) as FlacPictureType;
    pos += 4;
    const mimeLen = data.toUInt(pos, true);
    pos += 4;
    if (mimeLen > data.length - pos - 24) return pic;
    pic.mimeType = data.mid(pos, mimeLen).toString(StringType.UTF8);
    pos += mimeLen;

    const descLen = data.toUInt(pos, true);
    pos += 4;
    if (descLen > data.length - pos - 20) return pic;
    pic.description = data.mid(pos, descLen).toString(StringType.UTF8);
    pos += descLen;

    pic.width = data.toUInt(pos, true);
    pos += 4;
    pic.height = data.toUInt(pos, true);
    pos += 4;
    pic.colorDepth = data.toUInt(pos, true);
    pos += 4;
    pic.numColors = data.toUInt(pos, true);
    pos += 4;

    const dataLen = data.toUInt(pos, true);
    pos += 4;
    if (dataLen > data.length - pos) return pic;
    pic.data = data.mid(pos, dataLen);
    pic._valid = true;

    return pic;
  }

  /**
   * Render the picture block back to bytes (big-endian).
   * @returns A {@link ByteVector} containing the serialised picture block payload.
   */
  render(): ByteVector {
    const mimeBytes = ByteVector.fromString(this.mimeType, StringType.UTF8);
    const descBytes = ByteVector.fromString(this.description, StringType.UTF8);

    // Pre-calculate total size: 4*9 fixed fields + mimeType + description + data
    const totalSize = 4 + 4 + mimeBytes.length + 4 + descBytes.length + 4 + 4 + 4 + 4 + 4 + this.data.length;
    const arr = new Uint8Array(totalSize);
    const view = new DataView(arr.buffer);
    let pos = 0;

    view.setUint32(pos, this.pictureType); pos += 4;
    view.setUint32(pos, mimeBytes.length); pos += 4;
    arr.set(mimeBytes.data, pos); pos += mimeBytes.length;
    view.setUint32(pos, descBytes.length); pos += 4;
    arr.set(descBytes.data, pos); pos += descBytes.length;
    view.setUint32(pos, this.width); pos += 4;
    view.setUint32(pos, this.height); pos += 4;
    view.setUint32(pos, this.colorDepth); pos += 4;
    view.setUint32(pos, this.numColors); pos += 4;
    view.setUint32(pos, this.data.length); pos += 4;
    arr.set(this.data.data, pos);

    return new ByteVector(arr);
  }
}
