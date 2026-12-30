/**
 * What a file really holds, judged by its content (#1125): text, a known
 * image, font, audio, video or document format, or anything else (`binary`).
 * A bounded number of bytes is read: the first {@link HEAD_BYTES}, and at
 * most {@link MAX_READS} reads where the header points.
 *
 * Magic bytes alone never make a file media: a script can start with them,
 * and one invalid byte in a comment keeps it from being text. So each format
 * is followed as far as its structure goes cheaply (segments, chunks, boxes,
 * frames, tables), and what does not hold together there is `binary`, which
 * is reported. The media data itself is not decoded. Text is text whatever
 * magic it starts with. A script inside or after a file that passes these
 * checks is not found: a known limit. So a file too large to scan as text
 * needs a name in {@link MEDIA_EXTENSIONS} as well.
 */

import { isUtf8 } from "node:buffer";

/** Reads up to `length` bytes at `position`; shorter at the end of the file. */
export type ReadAt = (position: number, length: number) => Promise<Buffer>;

export type ContentKind =
  { kind: "text" } | { kind: "media"; format: string } | { kind: "binary" };

/**
 * Extensions of the media and document formats checked below. The name
 * matters here only for a file too large to scan. A smaller `run.sh` or
 * `.mcp.json` behind a media header is still scanned as text; a larger one is
 * read by nothing, so it must not pass as an image.
 */
export const MEDIA_EXTENSIONS: ReadonlySet<string> = new Set(
  (
    ".png .jpg .jpeg .gif .ico .bmp .webp .tif .tiff .icns .avif .heic " +
    ".woff .woff2 .ttf .otf .ttc .eot " +
    ".mp3 .wav .flac .ogg .oga .opus .m4a " +
    ".mp4 .m4v .mov .avi .webm .mkv .ogv " +
    ".pdf .doc .docx .xlsx .pptx"
  ).split(" "),
);

const HEAD_BYTES = 4096;
/** Read at once when a format's structure is followed. */
const WINDOW_BYTES = 64 * 1024;
/** Read when the last step was at least {@link FAR_STEP}: the next is likely too. */
const FAR_BYTES = 512;
const FAR_STEP = 16 * 1024;
/** Reads in one file; a file that needs more is not known media. */
const MAX_READS = 512;
/**
 * Reads of a file that cost its walk nothing. Real files hardly ever take
 * more: of 31,074 measured, 3 slide decks did, with 34 reads.
 */
const FREE_READS = 32;
/**
 * Reads beyond {@link FREE_READS} in one walk of a skill, so that many crafted
 * files cost little in all and thousands of real ones are still recognised. A
 * file that needs more once they have run out is not known media.
 */
export const WALK_READS = 4_096;
/** The longest ZIP end record: 22 bytes and a 65,535-byte comment. */
const ZIP_END_MAX = 22 + 0xffff;
/** A larger ZIP directory is not read: the file is then `binary`. */
const ZIP_DIRECTORY_MAX = 128 * 1024;
const ZIP_DESCRIPTOR_MAX = 24;
const OLE_DIRECTORY_BYTES = 4096;

/** Text: valid UTF-8 with no NUL byte. UTF-16 and other encodings are not. */
export function isText(bytes: Buffer): boolean {
  return !bytes.includes(0) && isUtf8(bytes);
}

/**
 * Text in another single-byte encoding (Latin-1): no byte that text never
 * holds. Compressed or compiled content has them.
 */
export function isLegacyText(bytes: Buffer): boolean {
  // By index: an iterator or a callback per byte is slow on large files.
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b < 0x20 && (b < 9 || b > 13) && b !== 0x1b) return false;
  }
  return true;
}

/** {@link isText} for the start of a file, which may end inside a character. */
function isTextHead(head: Buffer, size: number): boolean {
  if (head.includes(0)) return false;
  const maxCut = head.length < size ? 3 : 0;
  for (let cut = 0; cut <= maxCut; cut++) {
    if (isUtf8(head.subarray(0, head.length - cut))) return true;
  }
  return false;
}

/** Thrown by {@link bounded} when a file has used up its reads. */
const OUT_OF_READS = Symbol("out of reads");

/**
 * The one bound on what a file can cost, whatever its format: reads close to
 * each other are served from one window, so steps through a file of at most
 * 512 KB take few reads however they are laid out, and a larger file gets
 * {@link MAX_READS} in all, those after the first {@link FREE_READS} out of
 * what `walk` has left.
 */
function bounded(read: ReadAt, walk: { left: number }): ReadAt {
  let reads = 0;
  let start = 0;
  let last = 0;
  let window: Buffer | null = null;
  let atEnd = false;
  const readFile: ReadAt = (position, length) => {
    if (++reads > MAX_READS || (reads > FREE_READS && walk.left-- <= 0))
      throw OUT_OF_READS;
    return read(position, length);
  };
  return async (position, length) => {
    if (length > WINDOW_BYTES) return readFile(position, length);
    const far = Math.abs(position - last) >= FAR_STEP;
    last = position;
    const inside =
      window !== null &&
      position >= start &&
      // A short window ends at the end of the file.
      (position + length <= start + window.length || atEnd);
    if (!inside) {
      const bytes = far ? Math.max(length, FAR_BYTES) : WINDOW_BYTES;
      window = await readFile(position, bytes);
      atEnd = window.length < bytes;
      start = position;
    }
    return window!.subarray(position - start, position - start + length);
  };
}

export async function classifyContent(
  read: ReadAt,
  size: number,
  walk = { left: WALK_READS },
): Promise<ContentKind> {
  if (isTextHead(await read(0, HEAD_BYTES), size)) return { kind: "text" };
  const format = await mediaFormat(read, size, walk);
  return format === null ? { kind: "binary" } : { kind: "media", format };
}

/**
 * The known media or document format of a file that is not all text, or null.
 * An error of `read` is passed on.
 */
export async function mediaFormat(
  read: ReadAt,
  size: number,
  walk = { left: WALK_READS },
): Promise<string | null> {
  try {
    return await findFormat(bounded(read, walk), size);
  } catch (error) {
    if (error === OUT_OF_READS) return null;
    throw error;
  }
}

async function findFormat(read: ReadAt, size: number): Promise<string | null> {
  const head = await read(0, HEAD_BYTES);
  if (await isPdf(head, read, size)) return "pdf";
  // No format below is shorter, and every fixed offset read is inside this.
  if (head.length < MIN_BINARY_BYTES) return null;
  return (
    (await imageFormat(head, read, size)) ??
    (await fontFormat(head, read, size)) ??
    (await riffFormat(head, read, size)) ??
    (await mp3Format(head, read, size)) ??
    (await boxFormat(read, size)) ??
    (await otherFormat(head, read, size)) ??
    (await documentFormat(head, read, size))
  );
}

/** Media asm has no extension for: such a file is also scanned as text. */
async function otherFormat(
  b: Buffer,
  read: ReadAt,
  size: number,
): Promise<string | null> {
  const magic = ascii(b, 0, 4);
  if (magic === "fLaC") return b.readUInt32BE(4) << 1 === 68 ? "flac" : null;
  if (magic === "icns") return b.readUInt32BE(4) === size ? "icns" : null;
  // Version 0 and three flags: two bytes no script can hold as text.
  if (magic === "OggS" && b[4] === 0 && b[5] < 8) {
    // The first page leads to the next.
    const lengths = b.subarray(27, 27 + b[26]);
    const next = 27 + lengths.length + lengths.reduce((a, v) => a + v, 0);
    return ascii(await read(next, 4), 0, 4) === "OggS" ? "ogg" : null;
  }
  if (startsWith(b, 0x1a, 0x45, 0xdf, 0xa3))
    return /\x42\x82[\x84\x88](?:webm|matroska)/.test(ascii(b, 0, 64))
      ? "webm"
      : null;
  const little = startsWith(b, 0x49, 0x49, 42, 0);
  if (little || startsWith(b, 0x4d, 0x4d, 0, 42)) {
    const at = little ? b.readUInt32LE(4) : b.readUInt32BE(4);
    const count = await read(at, 2);
    if (at < 8 || count.length < 2) return null;
    const tags = little ? count.readUInt16LE(0) : count.readUInt16BE(0);
    return tags > 0 && at + 2 + 12 * tags <= size ? "tiff" : null;
  }
  return null;
}

const MIN_BINARY_BYTES = 26;
/** Segments, chunks, boxes or tables followed in one file. */
const MAX_STEPS = 256;
/** Data blocks of at most 255 bytes followed in one GIF. */
const MAX_GIF_BLOCKS = 4096;

const ascii = (b: Buffer, from: number, to: number) =>
  b.toString("latin1", from, to);
const startsWith = (b: Buffer, ...bytes: number[]) =>
  b.length >= bytes.length && bytes.every((v, i) => b[i] === v);
/** Four printable characters: a chunk, box or table name. */
const isTag = (tag: string) => /^[\x20-\x7e]{4}$/.test(tag);

/**
 * Header, and an end marker that leads to the cross-reference: a table with
 * an entry that leads to an object, or the stream object that replaces it.
 */
async function isPdf(
  head: Buffer,
  read: ReadAt,
  size: number,
): Promise<boolean> {
  if (!/^%PDF-\d\.\d\s/.test(ascii(head, 0, 9))) return false;
  const text = async (position: number, length: number) => {
    const b = await read(position, length);
    return ascii(b, 0, b.length);
  };
  const tail = await text(Math.max(0, size - 1024), 1024);
  const end = /startxref\s{1,4}(\d{1,15})\s{1,4}%%EOF/.exec(tail);
  if (!end) return false;
  const at = await text(Number(end[1]), 4096);
  if (/^\s{0,4}\d{1,10} \d{1,5} obj\b/.test(at))
    return /\/Type\s{0,4}\/XRef\b/.test(at);
  if (!/^\s{0,4}xref\s{1,4}\d{1,10} \d/.test(at)) return false;
  const entry = /\b(\d{10}) \d{5} n/.exec(at);
  return (
    entry !== null &&
    /^\s{0,4}\d{1,10} \d{1,5} obj\b/.test(await text(Number(entry[1]), 32))
  );
}

async function imageFormat(
  b: Buffer,
  read: ReadAt,
  size: number,
): Promise<string | null> {
  if (startsWith(b, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))
    return (await isPng(b, read, size)) ? "png" : null;
  if (startsWith(b, 0xff, 0xd8, 0xff))
    return (await isJpeg(read)) ? "jpeg" : null;
  if (/^GIF8[79]a$/.test(ascii(b, 0, 6)))
    return (await isGif(b, read)) ? "gif" : null;
  if (ascii(b, 0, 2) === "BM") return isBmp(b, size) ? "bmp" : null;
  if (startsWith(b, 0, 0, 1, 0) || startsWith(b, 0, 0, 2, 0)) {
    const count = b.readUInt16LE(4);
    const length = b.readUInt32LE(14);
    const offset = b.readUInt32LE(18);
    if (count === 0 || offset < 6 + 16 * count || offset + length > size)
      return null;
    // The first image is a PNG or a bitmap header.
    const image = await read(offset, 8);
    return startsWith(image, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) ||
      startsWith(image, 40, 0, 0, 0)
      ? "ico"
      : null;
  }
  return null;
}

/** An image header, then chunks up to the image data. */
async function isPng(b: Buffer, read: ReadAt, size: number): Promise<boolean> {
  if (
    b.readUInt32BE(8) !== 13 ||
    ascii(b, 12, 16) !== "IHDR" ||
    b.readUInt32BE(16) === 0 ||
    b.readUInt32BE(20) === 0 ||
    ![1, 2, 4, 8, 16].includes(b[24]) ||
    ![0, 2, 3, 4, 6].includes(b[25])
  )
    return false;
  let at = 33;
  for (let step = 0; step < MAX_STEPS; step++) {
    const chunk = await read(at, 8);
    if (chunk.length < 8) return false;
    const type = ascii(chunk, 4, 8);
    at += 12 + chunk.readUInt32BE(0);
    if (!/^[A-Za-z]{4}$/.test(type) || at > size) return false;
    if (type === "IDAT") return true;
  }
  return false;
}

/** Marker segments up to the image data, with a frame header among them. */
async function isJpeg(read: ReadAt): Promise<boolean> {
  let at = 2;
  let frame = false;
  for (let step = 0; step < MAX_STEPS; step++) {
    const b = await read(at, 4);
    if (b.length < 4 || b[0] !== 0xff) return false;
    const marker = b[1];
    if (marker === 0xff) {
      at++; // a fill byte
      continue;
    }
    if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd9)) return false;
    const length = b.readUInt16BE(2);
    if (length < 2) return false;
    if (marker === 0xda) return frame;
    if (marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      // Its length follows from the number of colour components.
      const components = (await read(at + 9, 1))[0];
      if (length !== 8 + 3 * components) return false;
      frame = true;
    }
    at += 2 + length;
  }
  return false;
}

/** Extension blocks up to an image that fits the screen, and its data. */
async function isGif(b: Buffer, read: ReadAt): Promise<boolean> {
  const table = (flags: number) =>
    flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0;
  let blocks = MAX_GIF_BLOCKS;
  /** The position after a run of data blocks; -1 when the run is broken. */
  const skipBlocks = async (at: number): Promise<number> => {
    for (;;) {
      const [length] = await read(at, 1);
      if (length === undefined || blocks-- <= 0) return -1;
      at += 1 + length;
      if (length === 0) return at;
    }
  };
  let at = 13 + table(b[10]);
  for (let step = 0; step < MAX_STEPS; step++) {
    const block = await read(at, 10);
    if (block[0] === 0x2c && block.length === 10) {
      const width = block.readUInt16LE(5);
      const height = block.readUInt16LE(7);
      const data = at + 10 + table(block[9]);
      const [code] = await read(data, 1);
      if (
        width === 0 ||
        height === 0 ||
        block.readUInt16LE(1) + width > b.readUInt16LE(6) ||
        block.readUInt16LE(3) + height > b.readUInt16LE(8) ||
        !(code >= 2 && code <= 11)
      )
        return false;
      const next = await skipBlocks(data + 1);
      // A large image: enough of its blocks held together.
      if (next === -1) return blocks < 0;
      return [0x21, 0x2c, 0x3b].includes((await read(next, 1))[0]);
    }
    if (block[0] !== 0x21) return false;
    at = await skipBlocks(at + 2);
    if (at === -1) return false;
  }
  return false;
}

function isBmp(b: Buffer, size: number): boolean {
  const header = b.readUInt32LE(14);
  const pixels = b.readUInt32LE(10);
  if (b.readUInt32LE(6) !== 0 || pixels < 14 + header || pixels >= size)
    return false;
  if (header === 12)
    return b.readUInt16LE(22) === 1 && [1, 4, 8, 24].includes(b[24]);
  if (![40, 52, 56, 64, 108, 124].includes(header) || b.length < 34)
    return false;
  const width = b.readInt32LE(18);
  const height = Math.abs(b.readInt32LE(22));
  const bits = b.readUInt16LE(28);
  const compression = b.readUInt32LE(30);
  if (width <= 0 || height === 0 || b.readUInt16LE(26) !== 1) return false;
  if (![0, 1, 4, 8, 16, 24, 32].includes(bits) || compression > 6) return false;
  // Uncompressed pixels are all in the file.
  const row = 4 * Math.ceil((width * bits) / 32);
  return compression !== 0 || pixels + row * height <= size;
}

async function fontFormat(
  b: Buffer,
  read: ReadAt,
  size: number,
): Promise<string | null> {
  const magic = ascii(b, 0, 4);
  if (magic === "wOFF" || magic === "wOF2") {
    if (b.length < 48 || b.readUInt32BE(8) !== size || b.readUInt16BE(14) !== 0)
      return null;
    if (!isSfntMagic(b, 4) && ascii(b, 4, 8) !== "ttcf") return null;
    return magic === "wOFF"
      ? (await isWoffDirectory(b, read, size))
        ? "woff"
        : null
      : isWoff2Directory(b, size)
        ? "woff2"
        : null;
  }
  if (magic === "ttcf") {
    const fonts = b.readUInt32BE(8);
    return fonts > 0 &&
      fonts <= 1024 &&
      (await isSfnt(read, b.readUInt32BE(12), size))
      ? "ttc"
      : null;
  }
  if (isSfntMagic(b, 0)) return (await isSfnt(read, 0, size)) ? "ttf" : null;
  if (b.length >= 36 && b.readUInt16LE(34) === 0x504c) {
    const data = b.readUInt32LE(4);
    if (b.readUInt32LE(0) !== size || data === 0 || data > size - 36)
      return null;
    if (![0x00010000, 0x00020001, 0x00020002].includes(b.readUInt32LE(8)))
      return null;
    // The font sits at the end, unless it is compressed or XOR-ed.
    const packed = (b.readUInt32LE(12) & 0x10000004) !== 0;
    return packed || (await isSfnt(read, size - data, size)) ? "eot" : null;
  }
  return null;
}

const isSfntMagic = (b: Buffer, at: number) =>
  b.readUInt32BE(at) === 0x00010000 ||
  /^(?:OTTO|true|typ1)$/.test(ascii(b, at, at + 4));

/** A table directory whose every table is in the file, `head` included. */
async function isSfnt(
  read: ReadAt,
  at: number,
  size: number,
): Promise<boolean> {
  const header = await read(at, 12);
  if (header.length < 12 || !isSfntMagic(header, 0)) return false;
  const tables = header.readUInt16BE(4);
  if (tables === 0 || tables > MAX_STEPS) return false;
  const directory = await read(at + 12, 16 * tables);
  if (directory.length < 16 * tables) return false;
  let head = -1;
  for (let r = 0; r < directory.length; r += 16) {
    const offset = directory.readUInt32BE(r + 8);
    // An EOT's font counts offsets from its own start.
    const inFile = (base: number) =>
      base + offset + directory.readUInt32BE(r + 12) <= size;
    const tag = ascii(directory, r, r + 4);
    if (!isTag(tag) || !inFile(0)) return false;
    if (tag === "head") head = offset;
  }
  if (head === -1) return false;
  for (const base of new Set([0, at])) {
    const table = await read(base + head + 12, 4);
    if (startsWith(table, 0x5f, 0x0f, 0x3c, 0xf5)) return true;
  }
  return false;
}

async function isWoffDirectory(
  b: Buffer,
  read: ReadAt,
  size: number,
): Promise<boolean> {
  const tables = b.readUInt16BE(12);
  if (tables === 0 || tables > MAX_STEPS) return false;
  const directory = await read(44, 20 * tables);
  if (directory.length < 20 * tables) return false;
  for (let r = 0; r < directory.length; r += 20) {
    const offset = directory.readUInt32BE(r + 4);
    const length = directory.readUInt32BE(r + 8);
    if (!isTag(ascii(directory, r, r + 4))) return false;
    if (offset < 44 + 20 * tables || offset + length > size) return false;
    if (length > directory.readUInt32BE(r + 12)) return false;
  }
  return true;
}

/** The table directory, and compressed data that fills the rest of the file. */
function isWoff2Directory(b: Buffer, size: number): boolean {
  const tables = b.readUInt16BE(12);
  if (tables === 0 || tables > MAX_STEPS) return false;
  let at = 48;
  const base128 = () => {
    for (let i = 0; i < 5; i++) if (!(b[at++] & 0x80)) return;
    at = Infinity;
  };
  for (let t = 0; t < tables; t++) {
    const flags = b[at++];
    const known = flags & 0x3f;
    if (known === 0x3f) at += 4;
    base128();
    // glyf and loca are transformed unless marked otherwise; others the reverse.
    const version = flags >> 6;
    if (known === 10 || known === 11 ? version !== 3 : version !== 0) base128();
    if (!(at <= b.length)) return false;
  }
  // A collection has a second directory; its data then starts later.
  const collection = ascii(b, 4, 8) === "ttcf";
  const end = at + b.readUInt32BE(20);
  const extra = b.readUInt32BE(28) !== 0 || b.readUInt32BE(40) !== 0;
  return end <= size && (extra || collection || size - end < 4);
}

/**
 * WebP, WAV and AVI: a RIFF size the file has room for, and chunks inside it
 * that lead to the image, the samples or the movie data.
 */
async function riffFormat(
  b: Buffer,
  read: ReadAt,
  size: number,
): Promise<string | null> {
  if (ascii(b, 0, 4) !== "RIFF") return null;
  const declared = b.readUInt32LE(4);
  // A recorder that writes to a pipe cannot know the size.
  const open = declared === 0xffffffff;
  if (!open && declared + 8 > size) return null;
  const end = open ? size : declared + 8;
  const type = ascii(b, 8, 12);
  const first = ascii(b, 12, 16);
  const length = b.readUInt32LE(16);
  if (type === "WEBP") {
    if (20 + length > end || b.length < 34) return null;
    if (first === "VP8 ")
      return startsWith(b.subarray(23), 0x9d, 0x01, 0x2a) ? "webp" : null;
    if (first === "VP8L") return b[20] === 0x2f ? "webp" : null;
    return first === "VP8X" &&
      length === 10 &&
      /^(?:ICCP|ANIM|ANMF|ALPH|VP8 |VP8L|EXIF|XMP )$/.test(ascii(b, 30, 34))
      ? "webp"
      : null;
  }
  if (type === "AVI ") {
    if (ascii(b, 20, 28) !== "hdrlavih") return null;
    let list = 12;
    for (let step = 0; step < MAX_STEPS; step++) {
      const chunk = await read(list, 12);
      if (chunk.length < 12 || !isTag(ascii(chunk, 0, 4))) return null;
      if (ascii(chunk, 0, 4) === "LIST" && ascii(chunk, 8, 12) === "movi")
        return "avi";
      const bytes = chunk.readUInt32LE(4);
      list += 8 + bytes + (bytes & 1);
      if (list >= end) return null;
    }
    return null;
  }
  if (type !== "WAVE") return null;
  let at = 12;
  let format = false;
  for (let step = 0; step < MAX_STEPS; step++) {
    const chunk = await read(at, 16);
    if (chunk.length < 8 || !isTag(ascii(chunk, 0, 4))) return null;
    const bytes = chunk.readUInt32LE(4);
    if (ascii(chunk, 0, 4) === "data")
      return format && (open || at + 8 + bytes <= size) ? "wav" : null;
    if (ascii(chunk, 0, 4) === "fmt ") {
      if (chunk.length < 16 || bytes < 16 || bytes > 256) return null;
      const channels = chunk.readUInt16LE(10);
      format = channels > 0 && channels <= 64 && chunk.readUInt32LE(12) > 0;
    }
    at += 8 + bytes + (bytes & 1);
  }
  return null;
}

const MP3_RATES = [44100, 48000, 32000];
const MP3_KBPS_V1 = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
];
const MP3_KBPS_V2 = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160,
];
/** Frame headers that must follow each other: 11 bits each prove little. */
const MP3_FRAMES = 8;

/** Length of the MPEG layer III frame that starts `b`, or null. */
function mp3FrameLength(b: Buffer): number | null {
  if (b.length < 3 || b[0] !== 0xff || (b[1] & 0xe0) !== 0xe0) return null;
  const version = (b[1] >> 3) & 3;
  const bitrate = b[2] >> 4;
  const rate = (b[2] >> 2) & 3;
  if (version === 1 || ((b[1] >> 1) & 3) !== 1) return null;
  if (bitrate === 0 || bitrate === 15 || rate === 3) return null;
  const v1 = version === 3;
  const hz = MP3_RATES[rate] / (v1 ? 1 : version === 2 ? 2 : 4);
  const kbps = (v1 ? MP3_KBPS_V1 : MP3_KBPS_V2)[bitrate];
  return Math.floor(((v1 ? 144 : 72) * kbps * 1000) / hz) + ((b[2] >> 1) & 1);
}

/**
 * An optional ID3 tag, padding, then MP3_FRAMES frames; a shorter file is
 * frames up to its exact end or its ID3v1 tag.
 */
async function mp3Format(
  b: Buffer,
  read: ReadAt,
  size: number,
): Promise<string | null> {
  let at = 0;
  if (ascii(b, 0, 3) === "ID3") {
    if (b[3] < 2 || b[3] > 4 || b.subarray(6, 10).some((v) => v >= 0x80))
      return null;
    at = 10 + b[9] + (b[8] << 7) + (b[7] << 14) + (b[6] << 21);
    if (b[5] & 0x10) at += 10;
    const after = await read(at, HEAD_BYTES);
    const audio = after.findIndex((v) => v !== 0);
    if (audio === -1) return null;
    at += audio;
  }
  let frames = 0;
  while (frames < MP3_FRAMES && at < size) {
    const header = await read(at, 4);
    if (ascii(header, 0, 3) === "TAG" && at + 128 === size) at = size;
    if (at === size) break;
    const length = mp3FrameLength(header);
    if (length === null) return null;
    at += length;
    frames++;
  }
  return frames === MP3_FRAMES || (frames >= 2 && at === size) ? "mp3" : null;
}

/** MP4, MOV and their kin: top-level boxes that lead to the movie header. */
async function boxFormat(read: ReadAt, size: number): Promise<string | null> {
  let at = 0;
  let format = "mov";
  for (let step = 0; step < MAX_STEPS && at < size; step++) {
    const b = await read(at, 16);
    if (b.length < 16) return null;
    const type = ascii(b, 4, 8);
    let length = b.readUInt32BE(0);
    if (length === 0) length = size - at;
    else if (length === 1)
      length = b.readUInt32BE(8) * 2 ** 32 + b.readUInt32BE(12);
    if (length < 8 || at + length > size) return null;
    if (step === 0) {
      if (type === "ftyp" && isTag(ascii(b, 8, 12)))
        format = ascii(b, 8, 12) === "qt  " ? "mov" : "mp4";
      else if (!/^(?:moov|mdat|wide|free|skip|pnot)$/.test(type)) return null;
    }
    if (!/^[A-Za-z0-9]{4}$/.test(type)) return null;
    if (type === "moov") {
      const child = b.readUInt32BE(8);
      return child >= 108 && child <= length && ascii(b, 12, 16) === "mvhd"
        ? format
        : null;
    }
    // AVIF and HEIC images: `meta` with its handler.
    if (type === "meta" && format === "mp4")
      return ascii(await read(at + 16, 4), 0, 4) === "hdlr" ? format : null;
    at += length;
  }
  return null;
}

async function documentFormat(
  head: Buffer,
  read: ReadAt,
  size: number,
): Promise<string | null> {
  if (startsWith(head, 0x50, 0x4b, 0x03, 0x04)) {
    const names = await zipEntryNames(read, size);
    return names === null ? null : officeFormat(names);
  }
  if (startsWith(head, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) {
    if (head.length < 52 || head.readUInt16LE(28) !== 0xfffe) return null;
    const shift = head.readUInt16LE(30);
    if (shift !== 9 && shift !== 12) return null;
    // An OLE file is also a container (an MSI is one): it is a document
    // when its directory names Word's main stream.
    const directory = await read(
      (head.readUInt32LE(48) + 1) * 2 ** shift,
      OLE_DIRECTORY_BYTES,
    );
    const root = Buffer.from("Root Entry\0", "utf16le");
    if (!directory.subarray(0, root.length).equals(root)) return null;
    const word = Buffer.from("WordDocument\0", "utf16le");
    for (let at = 0; at + 128 <= directory.length; at += 128) {
      if (directory.subarray(at, at + word.length).equals(word)) return "doc";
    }
  }
  return null;
}

/**
 * Every entry name in a ZIP's directory, or null when the directory is not
 * whole or the file holds bytes that belong to no entry.
 */
async function zipEntryNames(
  read: ReadAt,
  size: number,
): Promise<string[] | null> {
  const tailAt = Math.max(0, size - ZIP_END_MAX);
  const tail = await read(tailAt, ZIP_END_MAX);
  const end = tail.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (end === -1 || end + 22 > tail.length) return null;
  if (end + 22 + tail.readUInt16LE(end + 20) !== tail.length) return null;
  const count = tail.readUInt16LE(end + 10);
  const length = tail.readUInt32LE(end + 12);
  const offset = tail.readUInt32LE(end + 16);
  // Nothing between the directory and the end record.
  if (offset + length !== tailAt + end || length > ZIP_DIRECTORY_MAX)
    return null;
  const directory = await read(offset, length);
  const names: string[] = [];
  const spans: Array<{ start: number; packed: number }> = [];
  let at = 0;
  while (at + 46 <= directory.length) {
    if (directory.readUInt32LE(at) !== 0x02014b50) return null;
    const nameEnd = at + 46 + directory.readUInt16LE(at + 28);
    names.push(directory.toString("utf8", at + 46, nameEnd));
    spans.push({
      start: directory.readUInt32LE(at + 42),
      packed: directory.readUInt32LE(at + 20),
    });
    at =
      nameEnd +
      directory.readUInt16LE(at + 30) +
      directory.readUInt16LE(at + 32);
  }
  if (at !== directory.length || names.length !== count) return null;
  // Entries follow each other from the first byte to the directory, with at
  // most a data descriptor after each.
  spans.sort((a, b) => a.start - b.start);
  let covered = 0;
  for (const { start, packed } of spans) {
    if (start < covered || start - covered > ZIP_DESCRIPTOR_MAX) return null;
    const local = await read(start, 30);
    if (local.length < 30 || local.readUInt32LE(0) !== 0x04034b50) return null;
    covered =
      start + 30 + local.readUInt16LE(26) + local.readUInt16LE(28) + packed;
  }
  return covered <= offset && offset - covered <= ZIP_DESCRIPTOR_MAX
    ? names
    : null;
}

/** The parts an Office document is made of; a macro project is not one. */
const OFFICE_PART =
  /^(?:\[Content_Types\]\.xml|(?:_rels|docProps|docMetadata|customXml|customUI|_xmlsignatures|word|xl|ppt)\/(?:[^/]+\/)*(?:[^/]*\.(?:xml|rels|vml|bin|png|jpe?g|gif|bmp|tiff?|emf|wmf|svg|wdp|ico|mp3|mp4|m4a|wav|odttf|fntdata|ttf|xlsx?|docx?|pptx?|sigs))?)$/i;
/** The main part; Word also writes it as `word/document2.xml`. */
const OFFICE_MAIN: Array<[RegExp, string]> = [
  [/^word\/document\d*\.xml$/, "docx"],
  [/^xl\/workbook\d*\.xml$/, "xlsx"],
  [/^ppt\/presentation\d*\.xml$/, "pptx"],
];

/**
 * An Office document is a ZIP whose every entry is an Office part. One entry
 * that is not (a script beside the document) makes it an archive.
 */
function officeFormat(names: string[]): string | null {
  if (!names.includes("[Content_Types].xml")) return null;
  if (!names.every((n) => OFFICE_PART.test(n) && !/vbaProject/i.test(n)))
    return null;
  return (
    OFFICE_MAIN.find(([main]) => names.some((n) => main.test(n)))?.[1] ?? null
  );
}
