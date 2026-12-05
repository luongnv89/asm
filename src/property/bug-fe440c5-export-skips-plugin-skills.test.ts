// Property test for fe440c5: export included plugin-provider skills, which
// asm import cannot install. Documented by buildManifest: plugin skills are
// "not installable via asm import ... Exclude them from the manifest".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { buildManifest } from "../exporter";
import type { SkillInfo } from "../utils/types";

const SEED = 0xfe440c5;
const skill = fc
  .record({
    name: fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/),
    provider: fc.constantFrom("claude", "codex", "plugin", "plugin", "agents"),
    scope: fc.constantFrom("global", "project"),
  })
  .map(
    (s) =>
      ({
        ...s,
        version: "1.0.0",
        dirName: s.name,
        path: `/x/${s.name}`,
        isSymlink: false,
        symlinkTarget: null,
      }) as unknown as SkillInfo,
  );

describe("buildManifest (fe440c5)", () => {
  it("drops plugin skills and keeps the rest in order", () => {
    fc.assert(
      fc.property(fc.array(skill, { maxLength: 12 }), (skills) => {
        const manifest = buildManifest(skills);
        expect(manifest.skills.every((s) => s.provider !== "plugin")).toBe(
          true,
        );
        expect(manifest.skills.map((s) => [s.name, s.provider])).toEqual(
          skills
            .filter((s) => s.provider !== "plugin")
            .map((s) => [s.name, s.provider]),
        );
        expect(manifest.version).toBe(1);
      }),
      { seed: SEED },
    );
  });
});
