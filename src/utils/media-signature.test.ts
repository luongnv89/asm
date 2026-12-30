import { describe, expect, test } from "vitest";
import {
  classifyContent,
  isLegacyText,
  isText,
  MEDIA_EXTENSIONS,
} from "./media-signature";
import {
  ASCII_PDF,
  BAD_LINES,
  DISGUISED,
  docx,
  MEDIA,
  OPAQUE,
  zip,
} from "./test-media";
import { BINARY_EXTENSIONS } from "./fs";

const classify = (bytes: Buffer) => {
  const reads: number[] = [];
  return classifyContent(async (position, length) => {
    reads.push(length);
    return bytes.subarray(position, position + length);
  }, bytes.length).then((content) => ({ content, reads }));
};

describe("classifyContent (#1125)", () => {
  test.each(Object.entries(MEDIA))(
    "%s is media",
    async (_name, { bytes, format }) => {
      expect((await classify(bytes)).content).toEqual({
        kind: "media",
        format,
      });
    },
  );

  test.each(Object.entries(OPAQUE))("%s is binary", async (_name, bytes) => {
    expect((await classify(bytes)).content).toEqual({ kind: "binary" });
  });

  test.each(Object.entries(DISGUISED))("%s is text", async (_name, text) => {
    expect((await classify(Buffer.from(text))).content).toEqual({
      kind: "text",
    });
  });

  test("an empty file is text", async () => {
    expect((await classify(Buffer.alloc(0))).content.kind).toBe("text");
  });

  test("a character cut by the head's end is still text; a bad byte is not", async () => {
    // 4095 ASCII bytes, then a 3-byte character across the 4096 limit.
    const cut = Buffer.from("a".repeat(4095) + "€ and more");
    expect((await classify(cut)).content.kind).toBe("text");
    const bad = Buffer.concat([Buffer.from("caf"), Buffer.from([0xe9, 0x0a])]);
    expect((await classify(bad)).content.kind).toBe("binary");
  });

  test("an all-ASCII PDF is text, so it is scanned", async () => {
    expect(isText(ASCII_PDF)).toBe(true);
    expect((await classify(ASCII_PDF)).content).toEqual({ kind: "text" });
  });

  test("formats without a listed extension", async () => {
    const pad = Buffer.alloc(64);
    const files: Record<string, Buffer> = {
      flac: Buffer.concat([Buffer.from("fLaC\0\0\0\x22"), pad]),
      ogg: Buffer.concat([
        Buffer.from("OggS"),
        Buffer.alloc(22),
        Buffer.from([1, 3, 0, 1, 2]),
        Buffer.from("OggS"),
      ]),
      webm: Buffer.concat([
        Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x87, 0x42, 0x82, 0x84]),
        Buffer.from("webm"),
        pad,
      ]),
      tiff: Buffer.concat([Buffer.from("II*\0\x08\0\0\0\x01\0"), pad]),
      icns: Buffer.concat([Buffer.from("icns\0\0\0\x48"), pad]),
    };
    for (const [format, bytes] of Object.entries(files)) {
      expect((await classify(bytes)).content).toEqual({
        kind: "media",
        format,
      });
      const broken = Buffer.from(bytes);
      broken.fill(0xff, 4, bytes.length);
      expect((await classify(broken)).content.kind).toBe("binary");
    }
  });

  /** A file of at most 512 KB: `head`, then `step(gap)` every `gap` bytes. */
  const steps = (head: Buffer, gap: number, step: (gap: number) => Buffer) => {
    const count = Math.floor((512 * 1024 - head.length) / gap);
    const one = Buffer.concat([step(gap), Buffer.alloc(gap)], gap);
    return Buffer.concat([head, ...Array<Buffer>(count).fill(one)]);
  };
  const raw = (...parts: Array<string | number>) =>
    Buffer.concat(
      parts.map((p) => {
        if (typeof p === "string") return Buffer.from(p, "latin1");
        const b = Buffer.alloc(4);
        b.writeUInt32BE(p);
        return b;
      }),
    );
  const le = (n: number) => raw(n).reverse().toString("latin1");
  const jump = (name: string, at: Buffer) => [name, at] as const;
  test.each(
    // Within one window, just past 4 KB, and far apart.
    [2, 300, 4200, 60_000].flatMap((gap) => {
      const wide = Math.max(gap, 16);
      const chunk = (n: number) => raw("JUNK", le(n - 8));
      return [
        jump(
          `GIF ${gap}`,
          steps(raw("GIF89a\x01\0\x01\0\0\0\0!\xfe"), gap, (n) =>
            Buffer.concat(
              Array.from({ length: Math.ceil(n / 256) }, (_, i) =>
                Buffer.alloc(
                  Math.min(256, n - 256 * i),
                  Math.min(256, n - 256 * i) - 1,
                ),
              ),
            ),
          ),
        ),
        jump(
          `PNG ${gap}`,
          steps(raw("\x89PNG\r\n\x1a\n", 13, "IHDR", 1, 1, "\x08\x02\0\0\0", 0), wide, (n) => raw(n - 12, "tEXt")), // prettier-ignore
        ),
        jump(
          `JPEG ${gap}`,
          steps(raw("\xff\xd8"), wide, (n) =>
            raw("\xff\xe1", String.fromCharCode((n - 2) >> 8, (n - 2) & 0xff)),
          ),
        ),
        jump(`WAV ${gap}`, steps(raw("RIFF", 0xffffffff, "WAVE"), wide, chunk)),
        jump(
          `AVI ${gap}`,
          steps(
            raw("RIFF", 0xffffffff, "AVI LIST", le(20), "hdrlavih", 0, 0, 0),
            wide,
            chunk,
          ),
        ),
        jump(
          `MP4 ${gap}`,
          steps(raw(16, "ftypisom", 0), wide, (n) => raw(n, "free")),
        ),
        jump(
          `ZIP ${gap}`,
          docx(
            Array.from({ length: Math.min(4000, 480_000 / (gap + 110)) }, (_, i) => [`word/${i}.xml`, "x".repeat(gap)]), // prettier-ignore
          ),
        ),
      ];
    }),
  )("%s: steps through a small file take few reads", async (_name, bytes) => {
    expect(bytes.length).toBeLessThanOrEqual(512 * 1024);
    // The head, then one 64 KB window at a time, however long the steps are.
    expect((await classify(bytes)).reads.length).toBeLessThanOrEqual(12);
  });

  test("a ZIP directory over 128 KB is not walked", async () => {
    const parts = (count: number) =>
      docx(Array.from({ length: count }, (_, i) => [`word/${i}.xml`, ""]));
    expect((await classify(parts(2000))).content.kind).toBe("media");
    const { content, reads } = await classify(parts(2500));
    expect(content.kind).toBe("binary");
    expect(Math.max(...reads)).toBeLessThan(70 * 1024);
  });

  test("a file that needs more reads than the limit is not known media", async () => {
    const parts = (count: number) =>
      docx(
        Array.from({ length: count }, (_, i) => [
          `word/${i}.xml`,
          "x".repeat(66_000),
        ]),
      );
    expect((await classify(parts(300))).content.kind).toBe("media");
    const { content, reads } = await classify(parts(600));
    expect(content.kind).toBe("binary");
    expect(reads.length).toBeLessThanOrEqual(513);
  });

  test("steps far apart in a large file cost small reads", async () => {
    const parts = Array.from({ length: 300 }, (_, i): [string, string] => [
      `word/${i}.xml`,
      "x".repeat(66_000),
    ]);
    const { content, reads } = await classify(docx(parts));
    expect(content.kind).toBe("media");
    expect(reads.reduce((a, b) => a + b, 0)).toBeLessThan(500 * 1024);
  });

  test("only a file's reads after its first 32 count against its walk", async () => {
    const walk = { left: 100 };
    const kind = async (bytes: Buffer) =>
      (
        await classifyContent(
          async (at, length) => bytes.subarray(at, at + length),
          bytes.length,
          walk,
        )
      ).kind;
    for (const { bytes } of Object.values(MEDIA)) await kind(bytes);
    expect(walk.left).toBe(100);
    const long = docx(
      Array.from({ length: 100 }, (_, i) => [
        `word/${i}.xml`,
        "x".repeat(66_000),
      ]),
    );
    expect(await kind(long)).toBe("media");
    expect(walk.left).toBeLessThan(40);
    expect(await kind(long)).toBe("binary");
    // Used up: real files are still recognised.
    for (const { bytes } of Object.values(MEDIA))
      expect(await kind(bytes)).toBe("media");
  });

  test("a script that starts like an Ogg file is not one", async () => {
    const page = `OggS=1 #${" ".repeat(18)} ${" ".repeat(32)}\xe9`;
    const script = `${page.padEnd(27 + 32 + 32 * 32, "-")}OggS\n${BAD_LINES}`;
    expect((await classify(Buffer.from(script, "latin1"))).content.kind).toBe(
      "binary",
    );
  });

  test("the media names are the binary ones without archives and executables, and more", () => {
    const opaque = ".zip .tar .gz .bz2 .7z .exe .dll .so .dylib".split(" ");
    expect(
      [...BINARY_EXTENSIONS].filter((e) => !MEDIA_EXTENSIONS.has(e)),
    ).toEqual(opaque);
    for (const e of ".sh .js .cjs .py .json .md .bin .svg .html .xml".split(
      " ",
    ))
      expect(MEDIA_EXTENSIONS.has(e)).toBe(false);
  });

  test("a file that shrinks while it is read never throws; a failed read does", async () => {
    for (const { bytes } of Object.values(MEDIA)) {
      // Larger than a window, so that the structure takes several reads.
      const file = Buffer.concat([bytes, Buffer.alloc(200_000)]);
      for (let whole = 0; whole < 5; whole++) {
        for (const size of [0, 1, 27, bytes.length >> 1]) {
          let n = 0;
          const { kind } = await classifyContent(
            async (at, length) =>
              (n++ < whole ? file : file.subarray(0, size)).subarray(
                at,
                at + length,
              ),
            file.length,
          );
          expect(["text", "media", "binary"]).toContain(kind);
        }
      }
    }
    await expect(
      classifyContent(async (at, length) => {
        if (length > 4096) throw new Error("EIO");
        return MEDIA["a.png"].bytes.subarray(at, at + length);
      }, 1000),
    ).rejects.toThrow("EIO");
  });

  test("Latin-1 text has no control byte but tab, line ends and escape", () => {
    expect(
      isLegacyText(Buffer.from("caf\xe9\t\r\n\f\v\x1b[0m", "latin1")),
    ).toBe(true);
    for (const b of [0, 8, 14, 26, 28, 31])
      expect(isLegacyText(Buffer.from([0x61, 0xe9, b]))).toBe(false);
  });

  test("Word's document2.xml counts as the main part", async () => {
    const parts: Array<[string, string]> = [
      ["[Content_Types].xml", ""],
      ["word/document2.xml", ""],
    ];
    expect((await classify(zip(parts))).content.kind).toBe("media");
    expect((await classify(zip(parts.slice(0, 1)))).content.kind).toBe(
      "binary",
    );
  });

  test("a ZIP with bytes between its directory and end record is binary", async () => {
    const good = docx();
    const gap = Buffer.concat([
      good.subarray(0, -22),
      Buffer.from("extra"),
      good.subarray(-22),
    ]);
    expect((await classify(gap)).content.kind).toBe("binary");
  });

  test("a GIF with a long XMP block is media, read in bounded steps", async () => {
    const gif = MEDIA["a.gif"].bytes;
    // After the header and its colour table: an extension of 1-byte blocks.
    const at = 13 + (gif[10] & 0x80 ? 3 * 2 ** ((gif[10] & 7) + 1) : 0);
    const withBlocks = (n: number) =>
      Buffer.concat([
        gif.subarray(0, at),
        Buffer.from([0x21, 0xff]),
        Buffer.alloc(2 * n, 1),
        Buffer.from([0]),
        gif.subarray(at),
      ]);
    expect((await classify(withBlocks(1000))).content.kind).toBe("media");
    const { content, reads } = await classify(withBlocks(20_000));
    expect(content.kind).toBe("binary");
    expect(reads.length).toBeLessThan(5);
  });

  test("no truncated or altered header throws", async () => {
    for (const { bytes } of Object.values(MEDIA)) {
      const step = Math.max(1, Math.floor(bytes.length / 64));
      for (let cut = 0; cut < bytes.length; cut += step) {
        await classify(bytes.subarray(0, cut));
        for (const value of [0, 0x7f, 0xff]) {
          const altered = Buffer.from(bytes);
          altered[cut] = value;
          await classify(altered);
        }
      }
    }
  });

  test("reads a bounded amount, whatever the file size or its claims", async () => {
    const huge = Buffer.concat([docx(), Buffer.alloc(3 * 1024 * 1024)]);
    const { reads } = await classify(huge);
    expect(reads.reduce((a, b) => a + b, 0)).toBeLessThan(400 * 1024);
    // An end record that claims a 4 GB directory is not followed.
    const claim = docx();
    claim.writeUInt32LE(0xffffffff, claim.length - 10);
    const lied = await classify(claim);
    expect(lied.content.kind).toBe("binary");
    expect(Math.max(...lied.reads)).toBeLessThan(70 * 1024);
  });
});
