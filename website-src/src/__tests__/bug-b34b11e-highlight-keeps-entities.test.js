// Property test for b34b11e: highlighting wrapped matches inside HTML
// entities and corrupted the markup. Documented by highlightMatches: "Safe
// because escapeHtml() is applied before any replacement, so only <mark>
// tags are introduced".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { highlightMatches } from "../lib/utils.js";

const SEED = 0xb34b11e;
const piece = fc.constantFrom(
  "a",
  "m",
  "p",
  "lt",
  "gt",
  "amp",
  "quot",
  "39",
  "&",
  "<",
  ">",
  '"',
  "'",
  " ",
  "x",
  "#",
  ";",
);
const text = fc.array(piece, { maxLength: 20 }).map((p) => p.join(""));
const query = fc.constantFrom(
  "amp",
  "lt",
  "gt",
  "quot",
  "39",
  "am",
  "mp",
  "lt gt",
  "a",
  "x amp",
);
const unmark = (html) =>
  html.replaceAll('<mark class="hl">', "").replaceAll("</mark>", "");

describe("highlightMatches (b34b11e)", () => {
  it("adds only mark tags to the escaped text", () => {
    fc.assert(
      fc.property(text, query, (t, q) => {
        const escaped = highlightMatches(t, "", null);
        expect(unmark(highlightMatches(t, q, null))).toBe(escaped);
        expect(unmark(highlightMatches(t, "", q.split(" ")))).toBe(escaped);
      }),
      { seed: SEED, numRuns: 500 },
    );
  });

  it("does not mark inside the entity of an ampersand", () => {
    expect(highlightMatches("a & b", "amp", null)).toBe("a &amp; b");
  });
});
