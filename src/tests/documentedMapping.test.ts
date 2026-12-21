/** @packageDocumentation Verify documented TagLib storage names and property round trips. */
import { describe, expect, it } from "vitest";
import { ApeTag } from "../ape/apeTag.js";
import { AsfTag } from "../asf/asfTag.js";
import { StringType } from "../byteVector.js";
import { MatroskaTag } from "../matroska/matroskaTag.js";
import { Mp4Atoms } from "../mp4/mp4Atoms.js";
import { Mp4Tag } from "../mp4/mp4Tag.js";
import { CommentsFrame } from "../mpeg/id3v2/frames/commentsFrame.js";
import { UserTextIdentificationFrame } from "../mpeg/id3v2/frames/textIdentificationFrame.js";
import { UnsynchronizedLyricsFrame } from "../mpeg/id3v2/frames/unsynchronizedLyricsFrame.js";
import { UserUrlLinkFrame } from "../mpeg/id3v2/frames/urlLinkFrame.js";
import { Id3v2Tag } from "../mpeg/id3v2/id3v2Tag.js";
import { XiphComment } from "../ogg/xiphComment.js";
import { RiffInfoTag } from "../riff/infoTag.js";
import type { Tag } from "../tag.js";
import { ByteVectorStream } from "../toolkit/byteVectorStream.js";
import { PropertyMap } from "../toolkit/propertyMap.js";
import { readTestData } from "./testHelper.js";

/** Return the names actually serialized into the one-property RIFF tag. */
function riffNames(tag: RiffInfoTag): string[] {
  const bytes = tag.render();
  const names: string[] = [];
  for (let pos = 0; pos + 8 <= bytes.length;) {
    names.push(bytes.mid(pos, 4).toString(StringType.Latin1));
    const length = bytes.mid(pos + 4, 4).toUInt(false);
    pos += 8 + length + (length & 1);
  }
  return names;
}

/** Return the ID3 frame IDs with their applicable descriptions. */
function id3Names(tag: Id3v2Tag): string[] {
  return tag.frameList.map(f => {
    const id = f.header.frameId.toString(StringType.Latin1);
    if (f instanceof UserTextIdentificationFrame || f instanceof CommentsFrame ||
      f instanceof UnsynchronizedLyricsFrame || f instanceof UserUrlLinkFrame) {
      if (f.description) return id + ":" + f.description;
    }
    return id;
  });
}

describe("TagLib format mapping", () => {
  it("testDocumentedMappings", async () => {
    // C++: test_propertymap.cpp – TestPropertyMap::testDocumentedMappings
    const rows = new TextDecoder().decode(readTestData("propertymapping-3ec4da1.txt"))
      .split("\n").filter(line => line.startsWith("|") && !/^[|:\s-]+$/.test(line))
      .map(line => line.replace(/\\<[^>]+>/g, "SAMPLE").split("\\----").join("----")
        .split("&copy;").join("©").split("%").join("")
        .split("|").slice(1, -1).map(cell => cell.trim()));
    const hdr = rows.shift();
    expect(hdr).toEqual(["Key", "ID3v2", "RIFF", "MP4", "APE", "ASF", "Matroska"]);
    expect(rows.length).toBeGreaterThan(100);
    const mismatches: string[] = [];
    for (const row of rows) {
      expect(row).toHaveLength(hdr!.length);
      const [key, id3Cell, riffCell, mp4Cell, apeCell, asfCell, mkCell] = row;
      const value = key === "GENRE" ? "Jazz" : [
        "COLLECTIONGROUPID", "COLLECTIONID", "CONTENTID", "MEDIACLASSPRIMARYID", "MEDIACLASSSECONDARYID",
      ].includes(key) ? "01234567-89AB-CDEF-0123-456789ABCDEF" : "1";
      const mp4Stream = new ByteVectorStream();
      const mp4 = await Mp4Tag.create(mp4Stream, await Mp4Atoms.create(mp4Stream));
      const id3 = new Id3v2Tag();
      const xiph = new XiphComment();
      const ape = new ApeTag();
      const asf = new AsfTag();
      const riff = new RiffInfoTag();
      const mk = new MatroskaTag();
      const mkName = mkCell || key;
      const formats: [string, Tag, string, string, () => string[]][] = [
        ["Vorbis", xiph, "", key, () => [...xiph.fieldListMap().keys()]],
        ["ID3v2", id3, id3Cell, id3Cell || "TXXX:" + key, () => id3Names(id3)],
        ["RIFF", riff, riffCell, riffCell, () => riffNames(riff)],
        ["MP4", mp4, mp4Cell, mp4Cell || "----:com.apple.iTunes:" + key, () => [...mp4.items.keys()]],
        ["APE", ape, apeCell, apeCell || key, () => [...ape.itemListMap().values()].map(item => item.key)],
        ["ASF", asf, asfCell, asfCell, () => [
          ...(asf.title ? ["Title"] : []), ...(asf.artist ? ["Author"] : []),
          ...(asf.copyright ? ["Copyright"] : []), ...(asf.comment ? ["Description"] : []),
          ...asf.attributeListMap.keys(),
        ]],
        ["Matroska", mk, mkCell, mkName.includes("/") ? mkName : mkName + "/30",
          () => mk.simpleTags.map(tag => tag.name + "/" + tag.targetTypeValue)],
      ];
      for (const [format, tag, cell, documented, names] of formats) {
        const input = new PropertyMap();
        input.insert(key, [value]);
        const rejected = tag.setProperties(input).contains(key);
        const actual = [...names(), ...(rejected ? ["(unsupported)"] : [])].join(", ");
        if (actual !== (documented || "(unsupported)")) {
          mismatches.push(format + " " + key + ": " + actual + " != " + (documented || "(unsupported)"));
        } else if (documented) {
          const entries = [...tag.properties().entries()];
          const expected = format === "ID3v2" && key === "PODCAST" ? [] : [value];
          if (entries.length !== 1 || entries[0][0] !== key || JSON.stringify(entries[0][1]) !== JSON.stringify(expected)) {
            mismatches.push(format + " " + key + ": read back " + JSON.stringify(entries));
          }
        }
        const fallback: Record<string, string> = {
          ID3v2: "TXXX:" + key, MP4: "----:com.apple.iTunes:" + key, APE: key, Matroska: key + "/30",
        };
        if (cell && documented === fallback[format]) mismatches.push(format + " " + key + ": redundant documentation cell");
      }
    }
    expect(mismatches).toEqual([]);
  });
});
