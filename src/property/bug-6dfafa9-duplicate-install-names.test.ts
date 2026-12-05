// Property test for 6dfafa9: a multi-skill install allowed paths that collide
// on the same install name. Documented by findDuplicateInstallNames and its
// tests: one group per install name that two or more selected paths share.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  findDuplicateInstallNames,
  getInstallNameFromPath,
} from "../installer-core";

const SEED = 0x6dfafa9;
const leaf = fc.constantFrom("alpha", "beta", "gamma", "delta");
const dir = fc.constantFrom("skills", "plugins/x/skills", "pkg", "a/b");
const relPath = fc.tuple(dir, leaf).map(([d, l]) => `${d}/${l}`);

describe("findDuplicateInstallNames (6dfafa9)", () => {
  it("groups exactly the install names that two or more paths share", () => {
    fc.assert(
      fc.property(fc.uniqueArray(relPath, { maxLength: 12 }), (paths) => {
        const expected = new Map<string, string[]>();
        for (const p of paths) {
          const name = getInstallNameFromPath(p);
          expected.set(name, [...(expected.get(name) ?? []), p]);
        }
        const groups = findDuplicateInstallNames(paths);
        expect(new Map(groups.map((g) => [g.name, g.paths]))).toEqual(
          new Map([...expected].filter(([, ps]) => ps.length > 1)),
        );
        for (const g of groups) expect(g.paths.length).toBeGreaterThan(1);
      }),
      { seed: SEED },
    );
  });

  it("reports the collision of two folders with the same leaf name", () => {
    expect(
      findDuplicateInstallNames(["skills/alpha", "pkg/alpha", "pkg/beta"]),
    ).toEqual([{ name: "alpha", paths: ["skills/alpha", "pkg/alpha"] }]);
  });
});
