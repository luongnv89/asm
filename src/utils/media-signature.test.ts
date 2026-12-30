import { describe, expect, test } from "vitest";
import { classifyContent, isText } from "./media-signature";
import { ASCII_PDF, DISGUISED, docx, MEDIA, OPAQUE, zip } from "./test-media";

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

  test("an all-ASCII PDF is a document", async () => {
    expect(isText(ASCII_PDF)).toBe(true);
    expect((await classify(ASCII_PDF)).content).toEqual({
      kind: "media",
      format: "pdf",
    });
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
    expect(reads.length).toBeLessThan(5000);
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
