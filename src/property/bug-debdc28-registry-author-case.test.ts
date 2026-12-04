// Property test for debdc28: checkAuthorIdentity rejected GitHub usernames
// that differ only in letter case. Documented by the function: "Comparison is
// case-insensitive because GitHub usernames are case-insensitive".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { checkAuthorIdentity, type RegistryManifest } from "../registry";

const SEED = 0xdebdc28;
const login = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9-]{0,12}$/);
const mask = fc.array(fc.boolean(), { minLength: 1, maxLength: 13 });
const recase = (s: string, m: boolean[]) =>
  [...s]
    .map((c, i) => (m[i % m.length] ? c.toUpperCase() : c.toLowerCase()))
    .join("");
const manifest = (author: string) => ({ author }) as RegistryManifest;

describe("checkAuthorIdentity (debdc28)", () => {
  it("matches the same login in any letter case", () => {
    fc.assert(
      fc.property(login, mask, mask, (name, m1, m2) => {
        expect(
          checkAuthorIdentity(manifest(recase(name, m1)), recase(name, m2)),
        ).toBe(true);
      }),
      { seed: SEED },
    );
  });

  it("gives the same answer when only the letter case changes", () => {
    fc.assert(
      fc.property(login, login, mask, mask, (a, b, m1, m2) => {
        expect(
          checkAuthorIdentity(manifest(recase(a, m1)), recase(b, m2)),
        ).toBe(checkAuthorIdentity(manifest(a), b));
      }),
      { seed: SEED },
    );
  });

  it("accepts the reported pair", () => {
    expect(checkAuthorIdentity(manifest("LuongNV89"), "luongnv89")).toBe(true);
  });
});
