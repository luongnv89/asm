// Property test for 451285f: validateBundle accepted an empty description or
// author. Documented by its messages: "Missing or empty 'description' field."
// and "Missing or empty 'author' field.".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { validateBundle } from "../bundler";

const SEED = 0x451285f;
const base = () => ({
  version: 1,
  name: "my-bundle",
  description: "A bundle",
  author: "me",
  createdAt: "2026-01-01T00:00:00.000Z",
  skills: [{ name: "a", installUrl: "github:o/r" }],
});
const emptyish = fc.constantFrom("", undefined, null, 0, false, [], {});
const text = fc.string({ minLength: 1, maxLength: 20 });

describe("validateBundle empty fields (451285f)", () => {
  it("rejects an empty or non-string description or author", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("description", "author"),
        emptyish,
        (field, value) => {
          const result = validateBundle({ ...base(), [field]: value });
          expect(result.valid).toBe(false);
          expect(result.errors.join("\n")).toContain(`'${field}'`);
        },
      ),
      { seed: SEED },
    );
  });

  it("accepts any non-empty description and author", () => {
    fc.assert(
      fc.property(text, text, (description, author) => {
        expect(validateBundle({ ...base(), description, author })).toEqual({
          valid: true,
          errors: [],
        });
      }),
      { seed: SEED },
    );
  });
});
