// Property test for 90b42e4: untrusted skill names were printed raw, which
// allowed terminal escape injection. Documented by stripControlChars: "Strip
// ANSI escape sequences and ASCII control characters", keeping \n and \t.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { stripControlChars } from "../publisher";

const SEED = 0x90b42e4;
const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(7);
const piece = fc.oneof(
  fc.constantFrom(
    "a",
    "Z",
    "0",
    " ",
    "[",
    "]",
    ";",
    "m",
    "\n",
    "\t",
    "é",
    ESC,
    ESC + "[",
    ESC + "]",
    ESC + "[1;31m",
    ESC + "]0;title" + BEL,
    ESC + "c",
    BEL,
    String.fromCharCode(0),
    String.fromCharCode(0x0b),
    String.fromCharCode(0x7f),
  ),
  fc.integer({ min: 0, max: 0x7f }).map((c) => String.fromCharCode(c)),
);
const text = fc.array(piece, { maxLength: 24 }).map((p) => p.join(""));

describe("stripControlChars (90b42e4)", () => {
  it("removes every escape and control character except newline and tab", () => {
    fc.assert(
      fc.property(text, (input) => {
        const out = stripControlChars(input);
        for (const ch of out) {
          const code = ch.charCodeAt(0);
          const allowed = code === 0x0a || code === 0x09 || code === 0x0d;
          expect(code >= 0x20 || allowed).toBe(true);
          expect(code).not.toBe(0x7f);
        }
        expect(stripControlChars(out)).toBe(out);
      }),
      { seed: SEED, numRuns: 300 },
    );
  });

  it("strips a colour sequence and a title sequence", () => {
    expect(stripControlChars(ESC + "[31mred" + ESC + "[0m")).toBe("red");
    expect(stripControlChars(ESC + "]0;pwned" + BEL + "name")).toBe("name");
  });
});
