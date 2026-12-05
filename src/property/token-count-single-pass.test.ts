// Oracle test for the single-pass estimateTokenCount: it must return what
// the documented formula returns, "number of words (sequences of
// non-whitespace characters) + number of space characters (literal U+0020
// only)", for every whitespace character the regex class \s knows.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { estimateTokenCount } from "../utils/token-count";

function reference(content: string): number {
  if (!content) return 0;
  const words = content
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean).length;
  return words + content.split(" ").length - 1;
}

const WHITESPACE: string[] = [];
for (let code = 0; code <= 0xffff; code++) {
  const ch = String.fromCharCode(code);
  if (/\s/.test(ch)) WHITESPACE.push(ch);
}
const piece = fc.oneof(
  fc.constantFrom(...WHITESPACE),
  fc.constantFrom(" ", "  ", "\n", "\t", "a", "word", "é", "😀", "-", "x.y"),
  fc.string({ maxLength: 4 }),
);
const content = fc.array(piece, { maxLength: 40 }).map((p) => p.join(""));

describe("estimateTokenCount single pass", () => {
  it("agrees with the documented formula", () => {
    fc.assert(
      fc.property(content, (text) => {
        expect(estimateTokenCount(text)).toBe(reference(text));
      }),
      { seed: 188, numRuns: 2000 },
    );
  });

  it("treats every code unit as the regex class does", () => {
    for (let code = 0; code <= 0xffff; code++) {
      const ch = String.fromCharCode(code);
      expect(estimateTokenCount("a" + ch + "b")).toBe(
        reference("a" + ch + "b"),
      );
    }
  });

  it("keeps the documented examples", () => {
    expect(estimateTokenCount("")).toBe(0);
    expect(estimateTokenCount("   ")).toBe(3);
    expect(estimateTokenCount("hello world")).toBe(3);
  });
});
