/**
 * Keep control characters from author-controlled strings (skill names, folder
 * and file names, link paths, frontmatter, index data) out of what asm prints
 * (issue #830).
 *
 * - Human output: {@link stripControlBytes} / {@link stripControlBytesDeep}
 *   replace every C0 (except TAB), DEL and C1 character, and every Unicode
 *   bidi control (issue #835), with `?`, so nothing an author wrote can act
 *   as a terminal control sequence or reorder the text a reader sees
 *   ("Trojan Source").
 *   {@link stripControlBytesLine} also replaces TAB, for single-line display
 *   fields such as table cells and list names.
 * - Strip only at render: sorting, grouping, dedupe keys, comparisons and
 *   anything that leads to an action run on the original strings. Two
 *   different strings can strip to the same text, so a stripped copy is for
 *   printing only.
 * - `--json` / `--machine` output: {@link stringifyForOutput} is
 *   `JSON.stringify` plus `\uXXXX` escapes for DEL, C1 and the bidi
 *   controls. `JSON.stringify` already escapes C0, so the JSON stays valid
 *   and decodes to the original characters, while no raw control character
 *   reaches stdout.
 */

/*
 * The bidi controls (issue #835) in each class below: ALM (U+061C), LRM and
 * RLM (U+200E, U+200F), the embeddings and overrides LRE/RLE/PDF/LRO/RLO
 * (U+202A–U+202E) and the isolates LRI/RLI/FSI/PDI (U+2066–U+2069).
 * Right-to-left letters (Arabic, Hebrew) and the joiners ZWNJ/ZWJ (U+200C,
 * U+200D) are not in them.
 */

/** C0 except TAB, plus DEL (U+007F), C1 (U+0080–U+009F) and bidi controls. */
const CONTROL_BYTES =
  // eslint-disable-next-line no-control-regex
  /[\x00-\x08\x0a-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** {@link CONTROL_BYTES} plus TAB, for single-line display fields. */
const CONTROL_BYTES_AND_TAB =
  // eslint-disable-next-line no-control-regex
  /[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** DEL, C1 and bidi controls: the characters `JSON.stringify` leaves raw. */
const JSON_RAW_CONTROLS =
  /[\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Replace every control byte and bidi control in `text` with `?` (TAB is
 * kept). Use it on an author-controlled string before it reaches human
 * output.
 */
export function stripControlBytes(text: string): string {
  return text.replace(CONTROL_BYTES, "?");
}

/**
 * {@link stripControlBytes} for a message git spreads over several lines: its
 * line breaks stay, blank lines go, and each continuation line is indented, so
 * it never starts where a result line does.
 */
export function stripControlBytesIndented(
  text: string,
  indent = "    ",
): string {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map(stripControlBytes)
    .join(`\n${indent}`);
}

/**
 * `text` cut to at most `max` UTF-16 units, `marker` included, for human
 * output. The cut never lands inside a surrogate pair, so an emoji at the
 * edge is dropped whole instead of printing as U+FFFD (#886).
 */
export function clipText(text: string, max: number, marker = "..."): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  if (marker.length > max) {
    let end = max;
    const last = marker.charCodeAt(end - 1);
    if (end > 0 && last >= 0xd800 && last <= 0xdbff) end--;
    return marker.slice(0, end);
  }
  let end = Math.max(0, max - marker.length);
  const last = text.charCodeAt(end - 1);
  if (end > 0 && last >= 0xd800 && last <= 0xdbff) end--;
  return text.slice(0, end) + marker;
}

/**
 * {@link stripControlBytes} that also replaces TAB with `?`. Use it on a
 * single-line display field (a table cell, a list name), where a TAB would
 * break the column alignment.
 */
export function stripControlBytesLine(text: string): string {
  return text.replace(CONTROL_BYTES_AND_TAB, "?");
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Return a copy of `value` with {@link stripControlBytes} applied to every
 * string inside it — object keys included — walking arrays and plain objects.
 * Other values (numbers, Dates, class instances) are kept as they are.
 *
 * `strip` picks the per-string treatment: {@link stripControlBytes} (the
 * default) or {@link stripControlBytesLine} for single-line display fields.
 *
 * Call it on the values a formatter is about to print, after every decision:
 * keys that collide after stripping merge, and different strings can compare
 * equal, so never sort, group, dedupe, compare or look up on the result, and
 * never pass it to file system calls. Its strings are for display only.
 */
export function stripControlBytesDeep<T>(
  value: T,
  strip: (text: string) => string = stripControlBytes,
): T {
  const seen = new Map<object, unknown>();
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return strip(v);
    if (v === null || typeof v !== "object") return v;
    if (seen.has(v)) return seen.get(v);
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      seen.set(v, out);
      for (const item of v) out.push(walk(item));
      return out;
    }
    if (!isPlainObject(v)) return v;
    const out: Record<string, unknown> = {};
    seen.set(v, out);
    for (const [key, item] of Object.entries(v)) {
      Object.defineProperty(out, strip(key), {
        value: walk(item),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  };
  return walk(value) as T;
}

/**
 * `JSON.stringify` for anything asm prints to stdout or stderr (`--json`,
 * `--machine`). Same arguments (no replacer) and same output, except that DEL,
 * C1 and bidi control characters appear as `\uXXXX` escapes (`\u007f`,
 * `\u202e`, …) instead of raw characters. A JSON
 * text holds those characters only inside strings, so the escapes keep the
 * shape and decode to the same values; output without them is byte for byte
 * what `JSON.stringify` returns.
 *
 * JSON written to files (lock, index, config) keeps plain `JSON.stringify`.
 */
export function stringifyForOutput(
  value: unknown,
  replacer?: null,
  space?: string | number,
): string {
  // `JSON.stringify(undefined)` returns undefined at runtime; pass it through.
  const json = JSON.stringify(value, replacer, space) as string | undefined;
  if (json === undefined) return json as unknown as string;
  return json.replace(
    JSON_RAW_CONTROLS,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}
