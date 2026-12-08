import { createHash } from "node:crypto";
import { ByteVector } from "../byteVector.js";
import { FlacPicture, FlacPictureType } from "../flac/flacPicture.js";
import { OggVorbisFile } from "../ogg/vorbis/vorbisFile.js";
import { openTestStream } from "./testHelper.js";
import { describe, expect, it } from "vitest";
import { XiphComment } from "../ogg/xiphComment.js";

describe("XiphComment", () => {
  it("reads a wrapped Base64 picture and rewrites the native unwrapped form", async () => {
    // C++: test_xiphcomment.cpp – TestXiphComment::testWrappedPicture
    const stream = openTestStream("empty.ogg");
    const picture = new FlacPicture();
    picture.pictureType = FlacPictureType.frontCover;
    picture.mimeType = "image/jpeg";
    picture.data = ByteVector.fromSize(200, 0x78);
    const wrapped = picture.render().toBase64().toString().match(/.{1,76}/g)!.join("\n") + "\n";
    let file = await OggVorbisFile.open(stream);
    file.tag()!.addField("METADATA_BLOCK_PICTURE", wrapped);
    expect(await file.save()).toBe(true);

    file = await OggVorbisFile.open(stream);
    expect(file.tag()!.pictureList()[0]?.data.equals(picture.data)).toBe(true);
    file.tag()!.title = "Title";
    expect(await file.save()).toBe(true);
    expect(createHash("sha256").update(stream.data().data).digest("hex"))
      .toBe("a858dc75aafcb8ef6f55c5b371c4f3f08e7d6983aedc933dbeb6e2642fc4fae9");
    const final = (await OggVorbisFile.open(stream)).tag()!;
    expect(final.title).toBe("Title");
    expect(final.pictureList()).toHaveLength(1);
    expect(final.pictureList()[0].data.equals(picture.data)).toBe(true);
  });

  it("should return 0 for year with no fields", () => {
    // TypeScript-only test
    const cmt = new XiphComment();
    expect(cmt.year).toBe(0);
  });

  it("should read year from YEAR field", () => {
    // TypeScript-only test
    const cmt = new XiphComment();
    cmt.addField("YEAR", "2009");
    expect(cmt.year).toBe(2009);
  });

  it("should prefer DATE over YEAR", () => {
    // TypeScript-only test
    const cmt = new XiphComment();
    cmt.addField("YEAR", "2009");
    cmt.addField("DATE", "2008");
    expect(cmt.year).toBe(2008);
  });

  it("should set year to DATE and clear YEAR", () => {
    // TypeScript-only test
    const cmt = new XiphComment();
    cmt.addField("YEAR", "2009");
    cmt.addField("DATE", "2008");
    cmt.year = 1995;
    const map = cmt.fieldListMap();
    expect(map.get("YEAR") ?? []).toEqual([]);
    expect(map.get("DATE")?.[0]).toBe("1995");
  });

  it("should return 0 for track with no fields", () => {
    // TypeScript-only test
    const cmt = new XiphComment();
    expect(cmt.track).toBe(0);
  });

  it("should read track from TRACKNUMBER", () => {
    // TypeScript-only test
    const cmt = new XiphComment();
    cmt.addField("TRACKNUMBER", "8");
    expect(cmt.track).toBe(8);
  });

  it("should set track to TRACKNUMBER", () => {
    // TypeScript-only test
    const cmt = new XiphComment();
    cmt.addField("TRACKNUMBER", "8");
    cmt.track = 3;
    expect(cmt.fieldListMap().get("TRACKNUMBER")?.[0]).toBe("3");
  });

  it("should clear comment", () => {
    // TypeScript-only test
    const cmt = new XiphComment();
    cmt.addField("DESCRIPTION", "A comment");
    expect(cmt.comment).toBe("A comment");
    cmt.comment = "";
    expect(cmt.comment).toBe("");
  });

  it("should remove field", () => {
    // TypeScript-only test
    const cmt = new XiphComment();
    cmt.addField("TITLE", "Test");
    cmt.addField("ARTIST", "Art");
    cmt.removeField("TITLE");
    expect(cmt.fieldListMap().has("TITLE")).toBe(false);
    expect(cmt.fieldListMap().get("ARTIST")?.[0]).toBe("Art");
  });

  it("should add and replace fields", () => {
    // TypeScript-only test
    const cmt = new XiphComment();
    cmt.addField("ARTIST", "First", true);
    expect(cmt.fieldListMap().get("ARTIST")).toEqual(["First"]);
    cmt.addField("ARTIST", "Second", false);
    expect(cmt.fieldListMap().get("ARTIST")).toEqual(["First", "Second"]);
    cmt.addField("ARTIST", "Third", true);
    expect(cmt.fieldListMap().get("ARTIST")).toEqual(["Third"]);
  });

  it("should handle field count", () => {
    // TypeScript-only test
    const cmt = new XiphComment();
    expect(cmt.fieldCount).toBe(0);
    cmt.addField("TITLE", "Test");
    expect(cmt.fieldCount).toBe(1);
    cmt.addField("ARTIST", "Art");
    expect(cmt.fieldCount).toBe(2);
    cmt.addField("ARTIST", "Art2", false);
    expect(cmt.fieldCount).toBe(3);
  });

  it("should render and re-parse", () => {
    // TypeScript-only test
    const cmt = new XiphComment();
    cmt.vendorId = "TestVendor";
    cmt.addField("TITLE", "Hello");
    cmt.addField("ARTIST", "World");

    const rendered = cmt.render(false);
    const parsed = XiphComment.readFrom(rendered);

    expect(parsed.vendorId).toBe("TestVendor");
    expect(parsed.title).toBe("Hello");
    expect(parsed.artist).toBe("World");
  });

  it("should render with framing bit", () => {
    // TypeScript-only test
    const cmt = new XiphComment();
    cmt.vendorId = "Test";
    cmt.addField("TITLE", "Hello");

    const rendered = cmt.render(true);
    // Last byte should be framing bit (0x01)
    expect(rendered.get(rendered.length - 1)).toBe(0x01);
  });

  it("should handle properties", () => {
    // TypeScript-only test
    const cmt = new XiphComment();
    cmt.addField("TITLE", "Test Title");
    cmt.addField("ARTIST", "Test Artist");

    const props = cmt.properties();
    expect(props.get("TITLE")).toEqual(["Test Title"]);
    expect(props.get("ARTIST")).toEqual(["Test Artist"]);
  });
});
