// Property test for 6c4f230: NAME_PATTERN accepted manifest names ending in a
// hyphen. Documented by the commit: a name starts and ends with [a-z0-9].
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { validateManifest } from "../registry";

const SEED = 0x6c4f230;
const nameErrors = (name: string) =>
  validateManifest({ name }).filter((e) => e.field === "name");
const anyName = fc
  .array(fc.constantFrom("a", "z", "0", "9", "-", "-", "A", "_", "."), {
    minLength: 1,
    maxLength: 12,
  })
  .map((c) => c.join(""));
const goodName = fc.stringMatching(/^[a-z0-9]([a-z0-9-]{0,10}[a-z0-9])?$/);

describe("registry manifest name (6c4f230)", () => {
  it("accepts a name only when it starts and ends with [a-z0-9]", () => {
    fc.assert(
      fc.property(anyName, (name) => {
        if (nameErrors(name).length === 0) {
          expect(name).toMatch(/^[a-z0-9]/);
          expect(name).toMatch(/[a-z0-9]$/);
          expect(name).toMatch(/^[a-z0-9-]+$/);
        }
      }),
      { seed: SEED, numRuns: 500 },
    );
  });

  it("accepts every lower-case hyphenated name", () => {
    fc.assert(
      fc.property(goodName, (name) => {
        expect(nameErrors(name)).toEqual([]);
      }),
      { seed: SEED },
    );
  });

  it("rejects the reported trailing hyphen", () => {
    expect(nameErrors("my-skill-")).not.toEqual([]);
    expect(nameErrors("-my-skill")).not.toEqual([]);
  });
});
