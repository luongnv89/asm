// Property test for 148862a (#963, PR #964): the trailing-punctuation trim in
// extractCitedPaths, /[.,;:!?*]+$/, rescanned a punctuation run from every
// position, so a long run before a path's last character stalled asm eval.
// Documented by the commit message ("matches the same language ... linear")
// and by the #902 test "strips anchors and trailing punctuation".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { extractCitedPaths } from "../eval/providers/skill-best-practice/v1/index";

const SEED = 963;
const dir = fc.constantFrom("references", "scripts", "templates", "assets");
// Not "x" or "x.md": those are placeholders, not citations of a file.
const word = fc.stringMatching(/^[a-wyz][a-z0-9_-]{0,7}$/);
const file = fc
  .tuple(word, fc.constantFrom("md", "py", "sh", "txt", "json"))
  .map(([name, ext]: [string, string]) => `${name}.${ext}`);
const citedPath = fc
  .tuple(dir, fc.array(word, { maxLength: 2 }), file)
  .map(([d, folders, f]: [string, string[], string]) =>
    [d, ...folders, f].join("/"),
  );
const punctuation = fc
  .array(fc.constantFrom(".", ",", ";", ":", "!", "?", "*"), {
    minLength: 0,
    maxLength: 12,
  })
  .map((chars: string[]) => chars.join(""));

describe("extractCitedPaths trailing punctuation (148862a, #963)", () => {
  it("cites the bare path whatever punctuation run follows it", () => {
    fc.assert(
      fc.property(citedPath, punctuation, (path: string, tail: string) => {
        expect(extractCitedPaths(`See ${path}${tail} next.\n`)).toEqual([path]);
        expect(extractCitedPaths(`Read \`${path}${tail}\`\n`)).toEqual([path]);
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("cites two paths separated only by punctuation and a space once each", () => {
    fc.assert(
      fc.property(
        citedPath,
        citedPath,
        punctuation,
        (a: string, b: string, tail: string) => {
          expect(extractCitedPaths(`${a}${tail} ${b}${tail}\n`)).toEqual([
            ...new Set([a, b]),
          ]);
        },
      ),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("strips the punctuation of the documented example", () => {
    expect(
      extractCitedPaths(
        "See references/a.md, ./references/a.md and scripts/run.sh.\n",
      ),
    ).toEqual(["references/a.md", "scripts/run.sh"]);
  });

  it.each([".", ",", "!"])(
    "reads a 128 KiB run of %j before the end of a cited path in linear time",
    (unit: string) => {
      // The reported input: the run does not end the path, so the old trim
      // retried from each of its characters (271 s for dots in the fix's PR).
      const body = `references/${unit.repeat(131_072)}x\n`;
      const started = Date.now();
      const cited = extractCitedPaths(body);
      expect(Date.now() - started).toBeLessThan(5000);
      expect(cited.length).toBeLessThanOrEqual(1);
    },
  );
});
