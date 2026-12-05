// Property test for b4f1b32: the importer accepted entries without dirName.
// Documented by validateManifest's message: "missing or empty 'dirName'".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { validateManifest } from "../importer";

const SEED = 0xb4f1b32;
const good = (dirName: unknown) => ({
  name: "a",
  dirName,
  provider: "claude",
  scope: "global",
});
const manifest = (skills: unknown[]) => ({
  version: 1,
  exportedAt: "2026-01-01T00:00:00.000Z",
  skills,
});
const name = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/);
const missing = fc.constantFrom("", undefined, null, 0, false, [], {});

describe("import manifest dirName (b4f1b32)", () => {
  it("rejects a manifest in which any entry lacks a dirName", () => {
    fc.assert(
      fc.property(
        fc.array(name, { maxLength: 4 }),
        missing,
        fc.array(name, { maxLength: 4 }),
        (before, bad, after) => {
          const skills = [...before.map(good), good(bad), ...after.map(good)];
          const result = validateManifest(manifest(skills));
          expect(result.valid).toBe(false);
          expect(result.errors).toContain(
            `skills[${before.length}]: missing or empty 'dirName'.`,
          );
        },
      ),
      { seed: SEED },
    );
  });

  it("accepts a manifest whose entries all have a dirName", () => {
    fc.assert(
      fc.property(fc.array(name, { maxLength: 6 }), (names) => {
        expect(validateManifest(manifest(names.map(good))).valid).toBe(true);
      }),
      { seed: SEED },
    );
  });
});
