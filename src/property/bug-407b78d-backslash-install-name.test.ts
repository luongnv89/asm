// Property test for 407b78d: install-name extraction treats `/` and `\` as
// equivalent path separators on every host, so a Windows-style local path
// contributes only its final segment as the installed skill name.
import { describe, expect, test } from "vitest";
import fc from "fast-check";
import { getInstallNameFromPath, sanitizeName } from "../installer-core";

const SEED = 407780;
const NUM_RUNS = 100;

const skillNameArb = fc.stringMatching(
  /^[A-Za-z0-9][A-Za-z0-9_-]{0,10}(?:\.[A-Za-z0-9_-]{1,10}){0,2}$/,
);
const parentSegmentArb = fc.stringMatching(/^[A-Za-z0-9 ._-]{1,16}$/);
const separatorRunArb = fc.stringMatching(/^[/\\]{1,3}$/);
const trailingSeparatorsArb = fc.stringMatching(/^[/\\]{0,2}$/);

const pathCaseArb = fc.record({
  parents: fc.array(
    fc.record({
      segment: parentSegmentArb,
      separators: separatorRunArb,
    }),
    { minLength: 0, maxLength: 5 },
  ),
  leaf: skillNameArb,
  trailing: trailingSeparatorsArb,
});

function buildPath(input: {
  parents: Array<{ segment: string; separators: string }>;
  leaf: string;
  trailing: string;
}): string {
  return (
    input.parents
      .map((parent) => `${parent.segment}${parent.separators}`)
      .join("") +
    input.leaf +
    input.trailing
  );
}

describe("backslash path separators in install-name extraction (407b78d)", () => {
  test("mixed slash/backslash parent paths always yield the sanitized leaf", async () => {
    await fc.assert(
      fc.property(pathCaseArb, (input) => {
        const path = buildPath(input);
        expect(getInstallNameFromPath(path)).toBe(sanitizeName(input.leaf));
        expect(getInstallNameFromPath(path)).not.toContain("/");
        expect(getInstallNameFromPath(path)).not.toContain("\\");
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  test("swapping slash and backslash separators never changes the extracted name", async () => {
    await fc.assert(
      fc.property(pathCaseArb, (input) => {
        const path = buildPath(input);
        const expected = getInstallNameFromPath(path);
        expect(getInstallNameFromPath(path.replace(/\//g, "\\"))).toBe(
          expected,
        );
        expect(getInstallNameFromPath(path.replace(/\\/g, "/"))).toBe(expected);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  test("explicit reproducing mixed-separator examples", () => {
    expect(getInstallNameFromPath("skills\\my-skill")).toBe("my-skill");
    expect(getInstallNameFromPath("foo\\bar/baz\\my-skill\\")).toBe("my-skill");
  });
});
