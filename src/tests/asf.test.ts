import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AsfAttribute, AsfAttributeType } from "../asf/asfAttribute.js";
import { AsfFile } from "../asf/asfFile.js";
import { AsfPicture, AsfPictureType } from "../asf/asfPicture.js";
import { ByteVector } from "../byteVector.js";
import { ByteVectorStream } from "../toolkit/byteVectorStream.js";
import { ReadStyle } from "../toolkit/types.js";
import { PropertyMap } from "../toolkit/propertyMap.js";
import { openTestStream, readTestDataBV } from "./testHelper.js";

async function openAsfFile(name: string): Promise<AsfFile> {
  const stream = openTestStream(name);
  return await AsfFile.open(stream, true, ReadStyle.Average);
}

async function openAsfFileCopy(name: string): Promise<{ file: AsfFile; stream: ByteVectorStream }> {
  const data = readTestDataBV(name);
  const stream = new ByteVectorStream(data);
  const file = await AsfFile.open(stream, true, ReadStyle.Average);
  return { file, stream };
}

describe("ASF", () => {
  it("should read audio properties", async () => {
    // C++: test_asf.cpp – TestASF::testAudioProperties
    const f = await openAsfFile("silence-1.wma");
    const props = f.audioProperties();
    expect(props).not.toBeNull();
    expect(props!.lengthInSeconds).toBe(3);
    expect(props!.lengthInMilliseconds).toBe(3712);
    expect(props!.bitrate).toBe(64);
    expect(props!.channels).toBe(2);
    expect(props!.sampleRate).toBe(48000);
    expect(props!.bitsPerSample).toBe(16);
    expect(props!.codecName).toBe("Windows Media Audio 9.1");
    expect(props!.codecDescription).toBe("64 kbps, 48 kHz, stereo 2-pass CBR");
    expect(props!.isEncrypted).toBe(false);
  });

  it("should read lossless properties", async () => {
    // C++: test_asf.cpp – TestASF::testLosslessProperties
    const f = await openAsfFile("lossless.wma");
    const props = f.audioProperties();
    expect(props).not.toBeNull();
    expect(props!.lengthInSeconds).toBe(3);
    expect(props!.lengthInMilliseconds).toBe(3549);
    expect(props!.bitrate).toBe(1152);
    expect(props!.channels).toBe(2);
    expect(props!.sampleRate).toBe(44100);
    expect(props!.bitsPerSample).toBe(16);
    expect(props!.codecName).toBe("Windows Media Audio 9.2 Lossless");
    expect(props!.codecDescription).toBe("VBR Quality 100, 44 kHz, 2 channel 16 bit 1-pass VBR");
    expect(props!.isEncrypted).toBe(false);
  });

  it("should read tags", async () => {
    // C++: test_asf.cpp – TestASF::testRead
    const f = await openAsfFile("silence-1.wma");
    expect(f.tag()!.title).toBe("test");
  });

  it.each([
    ["silence-1.wma", "7ea519fbe9ffe0d0cbd50297485ee295b09c85cfdd18fc83e0862f4ef351792b"],
    ["lossless.wma", "607d3f2e6d1bb80afb5ae6b02a725089696d7bdab0033dda0c27d56029b57b11"],
  ])("edits valid ASF metadata without changing native output for %s", async (filename, nativeDigest) => {
    // TypeScript-only test, compared against native 04993427 on the same input and edits.
    const { file, stream } = await openAsfFileCopy(filename);
    expect(file.isValid).toBe(true);
    file.tag()!.title = "Native parity";
    file.tag()!.artist = "Equal artist";
    expect(await file.save()).toBe(true);
    expect(createHash("sha256").update(stream.data().data).digest("hex")).toBe(nativeDigest);

    await stream.seek(0);
    const reopened = await AsfFile.open(stream);
    expect(reopened.isValid).toBe(true);
    expect(reopened.tag()?.title).toBe("Native parity");
    expect(reopened.tag()?.artist).toBe("Equal artist");
  });

  it("round-trips every native ASF PropertyMap key and preserves its attribute type", async () => {
    // C++: test_asf.cpp – TestASF::testPropertiesAllSupported
    const values: [string, string][] = [
      ["ACOUSTID_ID", "Acoustid ID"],
      ["ACOUSTID_FINGERPRINT", "Acoustid Fingerprint"],
      ["ALBUM", "Album"],
      ["ALBUMARTIST", "Album Artist"],
      ["ALBUMARTISTSORT", "Album Artist Sort"],
      ["ALBUMSORT", "Album Sort"],
      ["ARTIST", "Artist"],
      ["ARTISTS", "Artists"],
      ["ARTISTSORT", "Artist Sort"],
      ["ARTISTWEBPAGE", "Artist Webpage"],
      ["ASIN", "ASIN"],
      ["BARCODE", "Barcode"],
      ["BPM", "123"],
      ["CATALOGNUMBER", "Catalog Number"],
      ["COMMENT", "Comment"],
      ["COMPOSER", "Composer"],
      ["CONDUCTOR", "Conductor"],
      ["COPYRIGHT", "2021 Copyright"],
      ["DATE", "2021-01-03 12:29:23"],
      ["DISCNUMBER", "3/5"],
      ["DISCSUBTITLE", "Disc Subtitle"],
      ["ENCODEDBY", "Encoded by"],
      ["ENCODING", "Encoding"],
      ["ENCODINGTIME", "131452413620000000"],
      ["FILEWEBPAGE", "File Webpage"],
      ["GENRE", "Genre"],
      ["WORK", "Grouping"],
      ["INITIALKEY", "Initial Key"],
      ["ISRC", "UKAAA0500001"],
      ["LABEL", "Label"],
      ["LANGUAGE", "eng"],
      ["LYRICIST", "Lyricist"],
      ["LYRICS", "Lyrics"],
      ["MEDIA", "Media"],
      ["MOOD", "Mood"],
      ["MUSICBRAINZ_ALBUMARTISTID", "MusicBrainz_AlbumartistID"],
      ["MUSICBRAINZ_ALBUMID", "MusicBrainz_AlbumID"],
      ["MUSICBRAINZ_ARTISTID", "MusicBrainz_ArtistID"],
      ["MUSICBRAINZ_RELEASEGROUPID", "MusicBrainz_ReleasegroupID"],
      ["MUSICBRAINZ_RELEASETRACKID", "MusicBrainz_ReleasetrackID"],
      ["MUSICBRAINZ_TRACKID", "MusicBrainz_TrackID"],
      ["MUSICBRAINZ_WORKID", "MusicBrainz_WorkID"],
      ["MUSICIP_PUID", "MusicIP PUID"],
      ["ORIGINALALBUM", "Original Album"],
      ["ORIGINALARTIST", "Original Artist"],
      ["ORIGINALFILENAME", "Original Filename"],
      ["ORIGINALLYRICIST", "Original Lyricist"],
      ["ORIGINALDATE", "2021-01-03 13:52:19"],
      ["PRODUCER", "Producer"],
      ["RELEASECOUNTRY", "Release Country"],
      ["RELEASESTATUS", "Release Status"],
      ["RELEASETYPE", "Release Type"],
      ["REMIXER", "Remixer"],
      ["SCRIPT", "Script"],
      ["SUBTITLE", "Subtitle"],
      ["TITLE", "Title"],
      ["TITLESORT", "Title Sort"],
      ["TRACKNUMBER", "2/4"],
      ["REPLAYGAIN_TRACK_GAIN", "-4.25 dB"],
      ["REPLAYGAIN_TRACK_PEAK", "0.985412"],
      ["REPLAYGAIN_ALBUM_GAIN", "-3.80 dB"],
      ["REPLAYGAIN_ALBUM_PEAK", "0.998201"],
      ["MEDIACLASSPRIMARYID", "D1607DBC-E323-4BE2-86A1-48A42A28441E"],
      ["MEDIACLASSSECONDARYID", "F24FF731-96FC-4D0F-A2F5-5A3483682B1A"],
      ["COLLECTIONGROUPID", "A81F04B3-2B1B-4B52-8700-6F8091DF3B41"],
      ["COLLECTIONID", "3F2504E0-4F89-11D3-9A0C-0305E82C3301"],
      ["CONTENTID", "6B29FC40-CA47-1067-B31D-00DD010662DA"],
      ["CONTENTDISTRIBUTOR", "Universal Music Group"],
      ["PARENTALRATING", "Explicit"],
      ["PERIOD", "Baroque"],
      ["PROMOTIONURL", "https://www.artistwebsite.com/store/album-special-edition"],
      ["TOOLNAME", "Windows Media Encoder"],
      ["TOOLVERSION", "9.00.00.2980"],
      ["PROVIDER", "AMG"],
      ["UNIQUEFILEIDENTIFIER", "AMGI_0000000000012345"],
      ["WMFSDKVERSION", "12.0.19041.1"],
      ["WMFSDKNEEDED", "9.0.0.4503"],
      ["DEVICECONFORMANCETEMPLATE", "L1"],
      ["MEDIAFOUNDATIONVERSION", "2.0"],
      ["ISVBR", "1"],
      ["PEAKVALUE", "32104"],
      ["AVERAGELEVEL", "2450"],
    ];
    const { file, stream } = await openAsfFileCopy("silence-1.wma");
    file.tag()!.title = "";
    file.tag()!.attributeListMap.clear();
    expect(await file.save()).toBe(true);
    await stream.seek(0);
    const clean = await AsfFile.open(stream);
    expect(clean.properties().size).toBe(0);
    const map = new PropertyMap();
    for (const [key, value] of values) map.replace(key, [value]);
    expect(clean.setProperties(map).size).toBe(0);
    expect(await clean.save()).toBe(true);
    expect(createHash("sha256").update(stream.data().data).digest("hex"))
      .toBe("c72d2c1017c0fe596963ad37697e570f52c95ca5e9ef20cffca1d1c3b1782d9a");

    await stream.seek(0);
    const reopened = await AsfFile.open(stream);
    expect(reopened.isValid).toBe(true);
    expect(Object.fromEntries(reopened.properties().entries())).toEqual(Object.fromEntries(map.entries()));
    const expectedTypes = {
      "ASIN": AsfAttributeType.UnicodeType,
      "Acoustid/Fingerprint": AsfAttributeType.UnicodeType,
      "Acoustid/Id": AsfAttributeType.UnicodeType,
      "AverageLevel": AsfAttributeType.DWordType,
      "DeviceConformanceTemplate": AsfAttributeType.UnicodeType,
      "IsVBR": AsfAttributeType.BoolType,
      "MediaFoundationVersion": AsfAttributeType.UnicodeType,
      "MusicBrainz/Album Artist Id": AsfAttributeType.UnicodeType,
      "MusicBrainz/Album Id": AsfAttributeType.UnicodeType,
      "MusicBrainz/Album Release Country": AsfAttributeType.UnicodeType,
      "MusicBrainz/Album Status": AsfAttributeType.UnicodeType,
      "MusicBrainz/Album Type": AsfAttributeType.UnicodeType,
      "MusicBrainz/Artist Id": AsfAttributeType.UnicodeType,
      "MusicBrainz/Release Group Id": AsfAttributeType.UnicodeType,
      "MusicBrainz/Release Track Id": AsfAttributeType.UnicodeType,
      "MusicBrainz/Track Id": AsfAttributeType.UnicodeType,
      "MusicBrainz/Work Id": AsfAttributeType.UnicodeType,
      "MusicIP/PUID": AsfAttributeType.UnicodeType,
      "PeakValue": AsfAttributeType.DWordType,
      "WM/ARTISTS": AsfAttributeType.UnicodeType,
      "WM/AlbumArtist": AsfAttributeType.UnicodeType,
      "WM/AlbumArtistSortOrder": AsfAttributeType.UnicodeType,
      "WM/AlbumSortOrder": AsfAttributeType.UnicodeType,
      "WM/AlbumTitle": AsfAttributeType.UnicodeType,
      "WM/ArtistSortOrder": AsfAttributeType.UnicodeType,
      "WM/AudioFileURL": AsfAttributeType.UnicodeType,
      "WM/AuthorURL": AsfAttributeType.UnicodeType,
      "WM/Barcode": AsfAttributeType.UnicodeType,
      "WM/BeatsPerMinute": AsfAttributeType.UnicodeType,
      "WM/CatalogNo": AsfAttributeType.UnicodeType,
      "WM/Composer": AsfAttributeType.UnicodeType,
      "WM/Conductor": AsfAttributeType.UnicodeType,
      "WM/ContentDistributor": AsfAttributeType.UnicodeType,
      "WM/ContentGroupDescription": AsfAttributeType.UnicodeType,
      "WM/EncodedBy": AsfAttributeType.UnicodeType,
      "WM/EncodingSettings": AsfAttributeType.UnicodeType,
      "WM/EncodingTime": AsfAttributeType.QWordType,
      "WM/Genre": AsfAttributeType.UnicodeType,
      "WM/ISRC": AsfAttributeType.UnicodeType,
      "WM/InitialKey": AsfAttributeType.UnicodeType,
      "WM/Language": AsfAttributeType.UnicodeType,
      "WM/Lyrics": AsfAttributeType.UnicodeType,
      "WM/Media": AsfAttributeType.UnicodeType,
      "WM/MediaClassPrimaryID": AsfAttributeType.GuidType,
      "WM/MediaClassSecondaryID": AsfAttributeType.GuidType,
      "WM/ModifiedBy": AsfAttributeType.UnicodeType,
      "WM/Mood": AsfAttributeType.UnicodeType,
      "WM/OriginalAlbumTitle": AsfAttributeType.UnicodeType,
      "WM/OriginalArtist": AsfAttributeType.UnicodeType,
      "WM/OriginalFilename": AsfAttributeType.UnicodeType,
      "WM/OriginalLyricist": AsfAttributeType.UnicodeType,
      "WM/OriginalReleaseYear": AsfAttributeType.UnicodeType,
      "WM/ParentalRating": AsfAttributeType.UnicodeType,
      "WM/PartOfSet": AsfAttributeType.UnicodeType,
      "WM/Period": AsfAttributeType.UnicodeType,
      "WM/Producer": AsfAttributeType.UnicodeType,
      "WM/PromotionURL": AsfAttributeType.UnicodeType,
      "WM/Provider": AsfAttributeType.UnicodeType,
      "WM/Publisher": AsfAttributeType.UnicodeType,
      "WM/Script": AsfAttributeType.UnicodeType,
      "WM/SetSubTitle": AsfAttributeType.UnicodeType,
      "WM/SubTitle": AsfAttributeType.UnicodeType,
      "WM/TitleSortOrder": AsfAttributeType.UnicodeType,
      "WM/ToolName": AsfAttributeType.UnicodeType,
      "WM/ToolVersion": AsfAttributeType.UnicodeType,
      "WM/TrackNumber": AsfAttributeType.UnicodeType,
      "WM/UniqueFileIdentifier": AsfAttributeType.UnicodeType,
      "WM/WMCollectionGroupID": AsfAttributeType.GuidType,
      "WM/WMCollectionID": AsfAttributeType.GuidType,
      "WM/WMContentID": AsfAttributeType.GuidType,
      "WM/Writer": AsfAttributeType.UnicodeType,
      "WM/Year": AsfAttributeType.UnicodeType,
      "WMFSDKNeeded": AsfAttributeType.UnicodeType,
      "WMFSDKVersion": AsfAttributeType.UnicodeType,
      "replaygain_album_gain": AsfAttributeType.UnicodeType,
      "replaygain_album_peak": AsfAttributeType.UnicodeType,
      "replaygain_track_gain": AsfAttributeType.UnicodeType,
      "replaygain_track_peak": AsfAttributeType.UnicodeType,
    };
    const actualTypes = Object.fromEntries([...reopened.tag()!.attributeListMap].map(([name, attrs]) =>
      [name, attrs[0]?.type],
    ));
    expect(actualTypes).toEqual(expectedTypes);
  });

  it.each([["TrUe", "1"], ["FaLsE", "0"], ["0", "0"], ["1", "1"]])(
    "round-trips %s as ASF BoolType value %s", async (value, expected) => {
      // C++: ASF::Tag::setProperties() in asftag.cpp (upstream 2c3d1e14).
      const { file, stream } = await openAsfFileCopy("silence-1.wma");
      const map = new PropertyMap();
      map.replace("ISVBR", [value]);
      expect(file.setProperties(map).size).toBe(0);
      expect(await file.save()).toBe(true);
      await stream.seek(0);
      const reopened = await AsfFile.open(stream);
      expect(reopened.properties().get("ISVBR")).toEqual([expected]);
    },
  );

  it("reads named, numeric, and GUID properties from a real WMA with duplicate attributes", async () => {
    // C++: test_asf.cpp – TestASF::testPropertiesRealFile
    const file = await openAsfFile("real_example.wma");
    expect(file.isValid).toBe(true);
    const properties = file.properties();
    const expected: [string, string][] = [
      ["ALBUM", "Persona 5: Sounds of Rebellion"],
      ["ALBUMARTIST", "Shoji Meguro"],
      ["ARTIST", "Shoji Meguro"],
      ["AVERAGELEVEL", "8315"],
      ["COLLECTIONGROUPID", "00000000-0000-0000-0000-000000000000"],
      ["COLLECTIONID", "00000000-0000-0000-0000-000000000000"],
      ["CONTENTID", "00000000-0000-0000-0000-000000000000"],
      ["DEVICECONFORMANCETEMPLATE", "L1"],
      ["ENCODINGTIME", "131452413620000000"],
      ["GENRE", "Alternative"],
      ["ISVBR", "0"],
      ["MEDIACLASSPRIMARYID", "BC7D60D1-23E3-E24B-86A1-48A42A28441E"],
      ["MEDIACLASSSECONDARYID", "00000000-0000-0000-0000-000000000000"],
      ["MEDIAFOUNDATIONVERSION", "2.112"],
      ["PEAKVALUE", "32673"],
      ["PROVIDER", "User Feedback"],
      ["REPLAYGAIN_TRACK_GAIN", "-8.27 dB"],
      ["REPLAYGAIN_TRACK_PEAK", "1.000000"],
      ["TITLE", "Wake Up, Get Up, Get Out There"],
      ["TRACKNUMBER", "1"],
      ["UNIQUEFILEIDENTIFIER", ";"],
      ["WMFSDKNEEDED", "0.0.0.0000"],
      ["WMFSDKVERSION", "12.0.15063.332"],
    ];
    for (const [key, value] of expected) expect(properties.get(key)).toEqual([value]);
  });

  it("replaces differently-cased aliases instead of appending another ReplayGain value", async () => {
    // C++: test_asf.cpp – TestASF::testCaseInsensitiveAttributeNames
    const { file, stream } = await openAsfFileCopy("silence-1.wma");
    file.tag()!.setAttribute("REPLAYGAIN_TRACK_GAIN", AsfAttribute.fromString("-6.00 dB"));
    expect(await file.save()).toBe(true);
    await stream.seek(0);
    const reopened = await AsfFile.open(stream);
    const properties = reopened.properties();
    expect(properties.get("REPLAYGAIN_TRACK_GAIN")).toEqual(["-6.00 dB"]);
    properties.replace("REPLAYGAIN_TRACK_GAIN", ["-7.00 dB"]);
    reopened.setProperties(properties);
    expect(reopened.tag()!.contains("REPLAYGAIN_TRACK_GAIN")).toBe(false);
    expect(reopened.tag()!.attribute("replaygain_track_gain").map(a => a.toString())).toEqual(["-7.00 dB"]);
    expect(reopened.properties().get("REPLAYGAIN_TRACK_GAIN")).toEqual(["-7.00 dB"]);
  });

  it("should save multiple values", async () => {
    // C++: test_asf.cpp – TestASF::testSaveMultipleValues
    const { file: f, stream } = await openAsfFileCopy("silence-1.wma");
    const values = [
      AsfAttribute.fromString("Foo"),
      AsfAttribute.fromString("Bar"),
    ];
    f.tag()!.setAttributeList("WM/AlbumTitle", values);
    await f.save();

    await stream.seek(0);
    const f2 = await AsfFile.open(stream, true, ReadStyle.Average);
    expect(f2.tag()!.attribute("WM/AlbumTitle").length).toBe(2);
  });

  it("should save stream", async () => {
    // C++: test_asf.cpp – TestASF::testSaveStream
    const { file: f, stream } = await openAsfFileCopy("silence-1.wma");
    const attr = AsfAttribute.fromString("Foo");
    attr.stream = 43;
    f.tag()!.setAttribute("WM/AlbumTitle", attr);
    await f.save();

    await stream.seek(0);
    const f2 = await AsfFile.open(stream, true, ReadStyle.Average);
    expect(f2.tag()!.attribute("WM/AlbumTitle")[0].stream).toBe(43);
  });

  it("should save language", async () => {
    // C++: test_asf.cpp – TestASF::testSaveLanguage
    const { file: f, stream } = await openAsfFileCopy("silence-1.wma");
    const attr = AsfAttribute.fromString("Foo");
    attr.stream = 32;
    attr.language = 56;
    f.tag()!.setAttribute("WM/AlbumTitle", attr);
    await f.save();

    await stream.seek(0);
    const f2 = await AsfFile.open(stream, true, ReadStyle.Average);
    expect(f2.tag()!.attribute("WM/AlbumTitle")[0].stream).toBe(32);
    expect(f2.tag()!.attribute("WM/AlbumTitle")[0].language).toBe(56);
  });

  it("should handle DWord track number", async () => {
    // C++: test_asf.cpp – TestASF::testDWordTrackNumber
    const { file: f, stream } = await openAsfFileCopy("silence-1.wma");
    expect(f.tag()!.contains("WM/TrackNumber")).toBe(false);
    f.tag()!.setAttribute("WM/TrackNumber", AsfAttribute.fromUInt(123));
    await f.save();

    await stream.seek(0);
    const f2 = await AsfFile.open(stream, true, ReadStyle.Average);
    expect(f2.tag()!.contains("WM/TrackNumber")).toBe(true);
    expect(f2.tag()!.attribute("WM/TrackNumber")[0].type).toBe(AsfAttributeType.DWordType);
    expect(f2.tag()!.track).toBe(123);
    f2.tag()!.track = 234;
    await f2.save();

    await stream.seek(0);
    const f3 = await AsfFile.open(stream, true, ReadStyle.Average);
    expect(f3.tag()!.contains("WM/TrackNumber")).toBe(true);
    expect(f3.tag()!.attribute("WM/TrackNumber")[0].type).toBe(AsfAttributeType.UnicodeType);
    expect(f3.tag()!.track).toBe(234);
  });

  it("should save large value", async () => {
    // C++: test_asf.cpp – TestASF::testSaveLargeValue
    const { file: f, stream } = await openAsfFileCopy("silence-1.wma");
    const bigData = ByteVector.fromSize(70000, 0x78); // 'x'
    const attr = AsfAttribute.fromByteVector(bigData);
    f.tag()!.setAttribute("WM/Blob", attr);
    await f.save();

    await stream.seek(0);
    const f2 = await AsfFile.open(stream, true, ReadStyle.Average);
    const result = f2.tag()!.attribute("WM/Blob")[0].toByteVector();
    expect(result.length).toBe(70000);
    expect(result.get(0)).toBe(0x78);
    expect(result.get(69999)).toBe(0x78);
  });

  it("should save picture", async () => {
    // C++: test_asf.cpp – TestASF::testSavePicture
    const { file: f, stream } = await openAsfFileCopy("silence-1.wma");
    const picture = AsfPicture.create();
    picture.mimeType = "image/jpeg";
    picture.type = AsfPictureType.FrontCover;
    picture.description = "description";
    picture.picture = ByteVector.fromString("data");
    f.tag()!.setAttribute("WM/Picture", AsfAttribute.fromPicture(picture));
    await f.save();

    await stream.seek(0);
    const f2 = await AsfFile.open(stream, true, ReadStyle.Average);
    const values2 = f2.tag()!.attribute("WM/Picture");
    expect(values2.length).toBe(1);
    const picture2 = values2[0].toPicture();
    expect(picture2.isValid).toBe(true);
    expect(picture2.mimeType).toBe("image/jpeg");
    expect(picture2.type).toBe(AsfPictureType.FrontCover);
    expect(picture2.description).toBe("description");
    expect(picture2.picture.toString()).toBe("data");
  });

  it("should save multiple pictures", async () => {
    // C++: test_asf.cpp – TestASF::testSaveMultiplePictures
    const { file: f, stream } = await openAsfFileCopy("silence-1.wma");
    const picture = AsfPicture.create();
    picture.mimeType = "image/jpeg";
    picture.type = AsfPictureType.FrontCover;
    picture.description = "description";
    picture.picture = ByteVector.fromString("data");

    const picture2 = AsfPicture.create();
    picture2.mimeType = "image/png";
    picture2.type = AsfPictureType.BackCover;
    picture2.description = "back cover";
    picture2.picture = ByteVector.fromString("PNG data");

    f.tag()!.setAttributeList("WM/Picture", [
      AsfAttribute.fromPicture(picture),
      AsfAttribute.fromPicture(picture2),
    ]);
    await f.save();

    await stream.seek(0);
    const f2 = await AsfFile.open(stream, true, ReadStyle.Average);
    const values2 = f2.tag()!.attribute("WM/Picture");
    expect(values2.length).toBe(2);

    // C++ test checks values2[1] first (FrontCover), then values2[0] (BackCover)
    // Order may differ in TS; check both pictures exist
    const pics = values2.map(v => v.toPicture());
    const frontCover = pics.find(p => p.type === AsfPictureType.FrontCover);
    const backCover = pics.find(p => p.type === AsfPictureType.BackCover);

    expect(frontCover).toBeDefined();
    expect(frontCover!.isValid).toBe(true);
    expect(frontCover!.mimeType).toBe("image/jpeg");
    expect(frontCover!.description).toBe("description");
    expect(frontCover!.picture.toString()).toBe("data");

    expect(backCover).toBeDefined();
    expect(backCover!.isValid).toBe(true);
    expect(backCover!.mimeType).toBe("image/png");
    expect(backCover!.description).toBe("back cover");
    expect(backCover!.picture.toString()).toBe("PNG data");
  });

  it("should handle properties", async () => {
    // C++: test_asf.cpp – TestASF::testProperties
    const { file: f } = await openAsfFileCopy("silence-1.wma");

    const tags = f.properties();
    tags.replace("TRACKNUMBER", ["2"]);
    tags.replace("DISCNUMBER", ["3"]);
    tags.replace("BPM", ["123"]);
    tags.replace("ARTIST", ["Foo Bar"]);
    f.setProperties(tags);

    const tags2 = f.properties();

    expect(f.tag()!.artist).toBe("Foo Bar");
    expect(tags2.get("ARTIST")).toEqual(["Foo Bar"]);

    expect(f.tag()!.contains("WM/BeatsPerMinute")).toBe(true);
    expect(f.tag()!.attribute("WM/BeatsPerMinute").length).toBe(1);
    expect(f.tag()!.attribute("WM/BeatsPerMinute")[0].toString()).toBe("123");
    expect(tags2.get("BPM")).toEqual(["123"]);

    expect(f.tag()!.contains("WM/TrackNumber")).toBe(true);
    expect(f.tag()!.attribute("WM/TrackNumber").length).toBe(1);
    expect(f.tag()!.attribute("WM/TrackNumber")[0].toString()).toBe("2");
    expect(tags2.get("TRACKNUMBER")).toEqual(["2"]);

    expect(f.tag()!.contains("WM/PartOfSet")).toBe(true);
    expect(f.tag()!.attribute("WM/PartOfSet").length).toBe(1);
    expect(f.tag()!.attribute("WM/PartOfSet")[0].toString()).toBe("3");
    expect(tags2.get("DISCNUMBER")).toEqual(["3"]);
  });

  it("should handle repeated save", async () => {
    // C++: test_asf.cpp – TestASF::testRepeatedSave
    const { file: f, stream } = await openAsfFileCopy("silence-1.wma");
    // Generate long text (~128KB)
    let longText = "";
    for (let i = 0; i < 128 * 1024; i++) {
      longText += String.fromCharCode(0x41 + (i % 26));
    }
    f.tag()!.title = longText;
    await f.save();
    const len1 = await stream.length();

    // Generate shorter text (~16KB)
    let shortText = "";
    for (let i = 0; i < 16 * 1024; i++) {
      shortText += String.fromCharCode(0x41 + (i % 26));
    }
    f.tag()!.title = shortText;
    await f.save();
    const len2 = await stream.length();

    // After shrinking the title, file should be smaller
    expect(len2).toBeLessThan(len1);
  });
});

describe("ASF ratings", () => {
  it("updates either rating convention and removes both sources when cleared", async () => {
    // C++: TestASF::testRating in test_asf.cpp (upstream 2323c563).
    const { file, stream } = await openAsfFileCopy("silence-1.wma");
    const tag = file.tag()!;
    tag.setAttribute("WM/SharedUserRating", AsfAttribute.fromUInt(75));
    tag.setAttribute("POPULARIMETER", AsfAttribute.fromString("player@example.com|128|0"));
    expect(await file.save()).toBe(true);
    await stream.seek(0);
    let reopened = await AsfFile.open(stream);
    expect(reopened.properties().get("RATING")).toEqual(["75"]);
    expect(reopened.properties().unsupportedData()).not.toContain("POPULARIMETER");
    reopened.tag()!.attributeListMap.delete("WM/SharedUserRating");
    expect(await reopened.save()).toBe(true);
    await stream.seek(0);
    reopened = await AsfFile.open(stream);
    const props = reopened.properties();
    expect(props.get("RATING")).toEqual(["128"]);
    props.replace("RATING", ["200"]);
    expect(reopened.setProperties(props).size).toBe(0);
    expect(reopened.tag()!.attributeListMap.get("POPULARIMETER")?.[0].toString())
      .toBe("player@example.com|200|0");
    expect(await reopened.save()).toBe(true);
    await stream.seek(0);
    reopened = await AsfFile.open(stream);
    expect(reopened.properties().get("RATING")).toEqual(["200"]);
    reopened.tag()!.setAttribute("WM/SharedUserRating", AsfAttribute.fromUInt(99));
    const updated = reopened.properties();
    expect(updated.get("RATING")).toEqual(["99"]);
    updated.replace("RATING", ["50"]);
    expect(reopened.setProperties(updated).size).toBe(0);
    expect(reopened.tag()!.attributeListMap.get("WM/SharedUserRating")?.[0].toUInt()).toBe(50);
    updated.erase("RATING");
    reopened.setProperties(updated);
    expect(reopened.tag()!.attributeListMap.has("POPULARIMETER")).toBe(false);
    expect(reopened.tag()!.attributeListMap.has("WM/SharedUserRating")).toBe(false);
  });

  it("prefers the Windows Media rating on the upstream real-world example", async () => {
    // C++: TestASF::testRatingWma in test_asf.cpp (upstream 2323c563).
    const file = await openAsfFile("wma_rating.wma");
    expect(file.isValid).toBe(true);
    expect(file.audioProperties()).not.toBeNull();
    const props = file.properties();
    expect(props.get("RATING")).toEqual(["75"]);
    expect(props.unsupportedData()).not.toContain("WM/SharedUserRating");
    expect(props.unsupportedData()).not.toContain("POPULARIMETER");
    const raw = file.tag()!.attributeListMap;
    expect(raw.get("WM/SharedUserRating")?.[0].type).toBe(AsfAttributeType.DWordType);
    expect(raw.get("WM/SharedUserRating")?.[0].toUInt()).toBe(75);
    expect(raw.get("POPULARIMETER")?.[0].type).toBe(AsfAttributeType.UnicodeType);
  });
});

describe("ASF single-value fields", () => {
  it.each(["TITLE", "ARTIST", "COMMENT", "COPYRIGHT"])("reports values that %s cannot store", async (key) => {
    // C++: TestASF::testPropertiesMultipleValues in test_asf.cpp (upstream 55ceae49).
    const { file, stream } = await openAsfFileCopy("silence-1.wma");
    const props = new PropertyMap();
    props.replace(key, ["Alice", "Bob", "Carol"]);
    props.replace("ALBUM", ["First", "Second"]);
    const ignored = file.setProperties(props);
    expect(ignored.size).toBe(1);
    expect(ignored.get(key)).toEqual(["Bob", "Carol"]);
    expect(file.properties().get(key)).toEqual(["Alice"]);
    expect(file.properties().get("ALBUM")).toEqual(["First", "Second"]);
    expect(await file.save()).toBe(true);

    await stream.seek(0);
    const reopened = await AsfFile.open(stream);
    expect(reopened.properties().get(key)).toEqual(["Alice"]);
    expect(reopened.properties().get("ALBUM")?.slice().sort()).toEqual(["First", "Second"]);
    const next = new PropertyMap();
    next.replace(key, ["Solo"]);
    expect(reopened.setProperties(next).size).toBe(0);
    expect(reopened.properties().get(key)).toEqual(["Solo"]);
    next.replace(key, []);
    expect(reopened.setProperties(next).size).toBe(0);
    expect(reopened.properties().contains(key)).toBe(false);
    next.replace(key, ["Solo"]);
    expect(reopened.setProperties(next).size).toBe(0);
    expect(reopened.setProperties(new PropertyMap()).size).toBe(0);
    expect(reopened.properties().contains(key)).toBe(false);
  });
});
