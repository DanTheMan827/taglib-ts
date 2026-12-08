import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ByteVector } from "../byteVector.js";
import { ID3v1Tag } from "../mpeg/id3v1/id3v1Tag.js";
import { ByteVectorStream } from "../toolkit/byteVectorStream.js";
import { genre, genreIndex, genreList, genreMap } from "../mpeg/id3v1/id3v1Genres.js";

describe("ID3v1", () => {
  it("substitutes a question mark when the default Latin-1 cannot encode a character", () => {
    // C++: test_id3v1.cpp – TestID3v1::testRenderLatin1Substitutes
    const tag = new ID3v1Tag();
    tag.artist = "A Ж B";
    const rendered = tag.render();
    expect(rendered.mid(33, 5).equals(ByteVector.fromString("A ? B"))).toBe(true);
    expect(createHash("sha256").update(rendered.data).digest("hex"))
      .toBe("d1266e4c99b1b7af66b1bedbe6f4627171e7ff17cf5d8a38a15febaeb7e15718");
  });

  it("lets an explicit code page override the default and round-trip legacy bytes", async () => {
    // C++: test_id3v1.cpp – TestID3v1::testConstructorCodePage
    const initial = ID3v1Tag.assumedCodePage;
    try {
      ID3v1Tag.assumedCodePage = 65001;
      const raw = new ID3v1Tag().render();
      const ansi = Uint8Array.of(0x43, 0x61, 0x66, 0xe9, 0x20, 0x80);
      raw.data.set(ansi, 33);
      const tag = await ID3v1Tag.readFrom(new ByteVectorStream(raw), 0, 1252);
      expect(tag.artist).toBe("Café €");
      expect(tag.render().mid(33, ansi.length).equals(new ByteVector(ansi))).toBe(true);
      expect((await ID3v1Tag.readFrom(new ByteVectorStream(raw), 0)).artist).toBe("");
    } finally {
      ID3v1Tag.assumedCodePage = initial;
    }
  });

  it("uses the default, declared code page or explicit handler in that order", async () => {
    // C++: TestID3v1::testAssumedCodePageDefaultIsLatin1, testCommentUsesCodePage,
    // testUnsupportedCodePage, testUserHandlerBeatsCodePage
    const oldPage = ID3v1Tag.assumedCodePage;
    const oldHandler = ID3v1Tag.stringHandler;
    const bytes = new ID3v1Tag().render();
    const artist = Uint8Array.of(0x41, 0x20, 0x80, 0x20, 0x93, 0x71, 0x94);
    bytes.data.set(artist, 33);
    bytes.data.set(artist, 97);
    bytes.set(126, 0x78); // An ID3v1.0 comment, not an ID3v1.1 track marker.
    const stream = new ByteVectorStream(bytes);
    try {
      ID3v1Tag.assumedCodePage = 0;
      expect((await ID3v1Tag.readFrom(stream, 0)).artist).toBe("A \u0080 \u0093q\u0094");
      ID3v1Tag.assumedCodePage = 1252;
      ID3v1Tag.assumedCodePage = 932;
      expect(ID3v1Tag.assumedCodePage).toBe(1252);
      const decoded = await ID3v1Tag.readFrom(stream, 0, 932);
      expect(decoded.artist).toBe("A € “q”");
      expect(decoded.comment).toContain("A € “q”");
      expect(decoded.render().mid(33, artist.length).data).toEqual(artist);
      ID3v1Tag.stringHandler = {
        parse: () => "from the handler",
        render: () => ByteVector.fromString("from the handler"),
      };
      const handled = await ID3v1Tag.readFrom(stream, 0, 1252);
      expect(handled.artist).toBe("from the handler");
      expect(handled.render().mid(33, 16).toString()).toBe("from the handler");
    } finally {
      ID3v1Tag.assumedCodePage = oldPage;
      ID3v1Tag.stringHandler = oldHandler;
    }
  });

  it("should look up genre by index", () => {
    // C++: test_id3v1.cpp – TestID3v1::testGenres
    expect(genre(50)).toBe("Darkwave");
  });

  it("should look up genre index by name", () => {
    // C++: test_id3v1.cpp – TestID3v1::testGenres
    expect(genreIndex("Humour")).toBe(100);
  });

  it("should contain Heavy Metal in genre list", () => {
    // C++: test_id3v1.cpp – TestID3v1::testGenres
    expect(genreList()).toContain("Heavy Metal");
  });

  it("should map Hard Rock to index 79", () => {
    // C++: test_id3v1.cpp – TestID3v1::testGenres
    expect(genreMap().get("Hard Rock")).toBe(79);
  });

  it("should look up Bebop (renamed genre)", () => {
    // C++: test_id3v1.cpp – TestID3v1::testRenamedGenres
    expect(genre(85)).toBe("Bebop");
    expect(genreIndex("Bebop")).toBe(85);
  });
});
