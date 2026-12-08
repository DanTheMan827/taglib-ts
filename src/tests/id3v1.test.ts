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
