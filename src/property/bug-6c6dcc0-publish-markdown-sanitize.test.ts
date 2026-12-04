// Property test for 6c6dcc0: untrusted SKILL.md fields went raw into the PR
// markdown. Documented by sanitizeForMarkdown: "Strips control characters
// first, then escapes markdown syntax".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { sanitizeForMarkdown } from "../publisher";

const SEED = 0x6c6dcc0;
const ESC = String.fromCharCode(0x1b);
const piece = fc.constantFrom(
  "a",
  "B",
  " ",
  "é",
  "`",
  "[",
  "]",
  "<",
  ">",
  "|",
  "\\",
  "\n",
  "\t",
  ESC,
  ESC + "[31m",
  String.fromCharCode(0),
  String.fromCharCode(7),
  String.fromCharCode(0x7f),
  "](http://evil)",
  "<script>",
);
const text = fc.array(piece, { maxLength: 20 }).map((p) => p.join(""));

function isControl(code: number): boolean {
  return (
    (code < 0x20 && code !== 0x0a && code !== 0x09 && code !== 0x0d) ||
    code === 0x7f
  );
}

describe("sanitizeForMarkdown (6c6dcc0)", () => {
  it("leaves no control character and no unescaped markdown syntax", () => {
    fc.assert(
      fc.property(text, (input) => {
        const out = sanitizeForMarkdown(input);
        expect([...out].some((ch) => isControl(ch.charCodeAt(0)))).toBe(false);
        expect(out).not.toMatch(/[<>]/);
        for (let i = 0; i < out.length; i++) {
          if ("`[]|".includes(out[i])) {
            // Escaped: an odd number of backslashes right before it.
            let slashes = 0;
            while (i - 1 - slashes >= 0 && out[i - 1 - slashes] === "\\")
              slashes++;
            expect(slashes % 2).toBe(1);
          }
        }
      }),
      { seed: SEED, numRuns: 300 },
    );
  });

  it("neutralises a link and a tag", () => {
    expect(sanitizeForMarkdown("[x](y) <b>|")).toBe("\\[x\\](y) &lt;b&gt;\\|");
  });
});
