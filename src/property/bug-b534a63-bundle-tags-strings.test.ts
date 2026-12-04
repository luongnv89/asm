// Property test for b534a63: validateBundle accepted tags that were not
// strings. Documented by its messages: "'tags' must be an array of strings if
// provided." and "'tags' must contain only strings.".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { validateBundle } from "../bundler";

const SEED = 0xb534a63;
const base = () => ({
  version: 1,
  name: "my-bundle",
  description: "A bundle",
  author: "me",
  createdAt: "2026-01-01T00:00:00.000Z",
  skills: [{ name: "a", installUrl: "github:o/r" }],
});
const nonString = fc.oneof(
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.constant({}),
  fc.array(fc.string(), { maxLength: 2 }),
);

describe("validateBundle tags (b534a63)", () => {
  it("accepts an absent tags field or any array of strings", () => {
    fc.assert(
      fc.property(
        fc.option(fc.array(fc.string(), { maxLength: 5 }), { nil: undefined }),
        (tags) => {
          const bundle = tags === undefined ? base() : { ...base(), tags };
          expect(validateBundle(bundle).valid).toBe(true);
        },
      ),
      { seed: SEED },
    );
  });

  it("rejects tags that hold a non-string or are not an array", () => {
    fc.assert(
      fc.property(
        fc.array(fc.string(), { maxLength: 3 }),
        nonString,
        fc.array(fc.string(), { maxLength: 3 }),
        fc.boolean(),
        (before, bad, after, asArray) => {
          const tags = asArray
            ? [...before, bad, ...after]
            : Array.isArray(bad)
              ? "x"
              : bad;
          const result = validateBundle({ ...base(), tags });
          expect(result.valid).toBe(false);
          expect(result.errors.join("\n")).toContain("'tags'");
        },
      ),
      { seed: SEED },
    );
  });
});
