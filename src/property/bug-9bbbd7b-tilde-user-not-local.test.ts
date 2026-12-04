// Property test for 9bbbd7b: "~user" was wrongly treated as a local tilde
// path. Documented by isLocalPath: only "~", "~/" and "~\\" are home forms.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { isLocalPath } from "../installer-core";

const SEED = 0x9bbbd7b;
const word = fc.stringMatching(/^[A-Za-z0-9_-]{1,10}$/);
const rest = fc
  .array(word, { maxLength: 3 })
  .map((p) => p.map((s) => `/${s}`).join(""));

describe("isLocalPath and ~user (9bbbd7b)", () => {
  it("never treats ~user or ~user/path as local", () => {
    fc.assert(
      fc.property(word, rest, (user, tail) => {
        expect(isLocalPath(`~${user}${tail}`)).toBe(false);
      }),
      { seed: SEED },
    );
  });

  it("treats ~, ~/path and ~\\path as local", () => {
    fc.assert(
      fc.property(word, rest, (first, tail) => {
        expect(isLocalPath("~")).toBe(true);
        expect(isLocalPath(`~/${first}${tail}`)).toBe(true);
        expect(isLocalPath(`~\\${first}`)).toBe(true);
      }),
      { seed: SEED },
    );
  });
});
