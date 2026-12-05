// Property test for 89d2ab0: version sort used string comparison, so 0.10.0
// sorted before 0.9.0. Documented by the commit ("semver sort") and by
// compareSemver, which compares each dotted part as a number.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { compareSemver, sortSkills } from "../scanner";
import type { SkillInfo } from "../utils/types";

const SEED = 0x89d2ab0;
const version = fc.tuple(fc.nat(30), fc.nat(30), fc.nat(30));
const numeric = (a: number[], b: number[]) =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const skill = (v: number[]) => ({ version: v.join(".") }) as SkillInfo;

describe("version sort (89d2ab0)", () => {
  it("sorts skills in numeric version order", () => {
    fc.assert(
      fc.property(fc.array(version, { maxLength: 12 }), (versions) => {
        const sorted = sortSkills(versions.map(skill), "version").map((s) =>
          s.version.split(".").map(Number),
        );
        for (let i = 1; i < sorted.length; i++) {
          expect(numeric(sorted[i - 1], sorted[i])).toBeLessThanOrEqual(0);
        }
        expect(sorted.length).toBe(versions.length);
      }),
      { seed: SEED },
    );
  });

  it("compares like a numeric comparison, antisymmetrically", () => {
    fc.assert(
      fc.property(version, version, (a, b) => {
        const got = Math.sign(compareSemver(a.join("."), b.join(".")));
        expect(got).toBe(Math.sign(numeric(a, b)));
        expect(Math.sign(compareSemver(b.join("."), a.join(".")))).toBe(
          -got || 0,
        );
      }),
      { seed: SEED },
    );
  });

  it("puts 0.9.0 before 0.10.0", () => {
    expect(
      sortSkills([skill([0, 10, 0]), skill([0, 9, 0])], "version").map(
        (s) => s.version,
      ),
    ).toEqual(["0.9.0", "0.10.0"]);
  });
});
