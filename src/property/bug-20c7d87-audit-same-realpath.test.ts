// Property test for 20c7d87 (#416): two non-symlink rows with the same
// realPath (cwd === $HOME) were reported as duplicates, so `asm audit -y`
// removed the only copy. Documented in detectDuplicates ("Both non-symlinks
// with the same realPath - one physical install ... Prefer global scope")
// and by the #416 cases in src/auditor.test.ts.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { detectDuplicates } from "../auditor";
import type { SkillInfo } from "../utils/types";

const SEED = 416;
type Scope = "global" | "project";

interface Row {
  dirName: string;
  name: string;
  realPath: string;
  location: string;
  scope: Scope;
  isSymlink: boolean;
  body: string | undefined;
}

function skill(row: Row, index: number): SkillInfo {
  const path = row.isSymlink ? `/links/${index}/${row.dirName}` : row.realPath;
  return {
    name: row.name,
    version: "1.0.0",
    description: "A test skill",
    creator: "",
    license: "",
    compatibility: "",
    allowedTools: [],
    dirName: row.dirName,
    path,
    originalPath: path,
    location: row.location,
    scope: row.scope,
    provider: "agents",
    providerLabel: "Agents",
    isSymlink: row.isSymlink,
    symlinkTarget: row.isSymlink ? row.realPath : null,
    realPath: row.realPath,
    ...(row.body === undefined ? {} : { _skillMdContent: row.body }),
  };
}

const scope = fc.constantFrom<Scope>("global", "project");
const location = fc.constantFrom(
  "global-agents",
  "project-agents",
  "global-claude",
  "project-claude",
);
const row = (realPath: fc.Arbitrary<string>): fc.Arbitrary<Row> =>
  fc.record({
    dirName: fc.constantFrom("code-review", "Code_Review", "tdd", "docs"),
    name: fc.constantFrom("code-review", "tdd", "writer", ""),
    realPath,
    location,
    scope,
    isSymlink: fc.boolean(),
    body: fc.constantFrom(undefined, "# Steps", "# Other steps"),
  });
const anyRealPath = fc.constantFrom("/r/0", "/r/1", "/r/2", "/r/3", "/r/4");

describe("detectDuplicates and shared real paths (20c7d87, #416)", () => {
  it("never reports one real path twice, in or across groups", () => {
    fc.assert(
      fc.property(fc.array(row(anyRealPath), { maxLength: 10 }), (rows) => {
        const skills = rows.map(skill);
        const report = detectDuplicates(skills);
        const reported = report.duplicateGroups.flatMap((g) =>
          g.instances.map((i) => i.realPath),
        );
        expect(new Set(reported).size).toBe(reported.length);
        for (const group of report.duplicateGroups) {
          expect(group.instances.length).toBeGreaterThanOrEqual(2);
        }
        expect(report.totalDuplicateInstances).toBe(reported.length);
        expect(report.totalSkills).toBe(skills.length);
      }),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("reports no duplicate when every row is the same physical folder", () => {
    fc.assert(
      fc.property(
        fc.array(row(fc.constant("/home/user/.agents/skills/code-review")), {
          minLength: 1,
          maxLength: 6,
        }),
        (rows) => {
          const report = detectDuplicates(rows.map(skill));
          expect(report.duplicateGroups).toEqual([]);
          expect(report.totalDuplicateInstances).toBe(0);
          expect(report.totalSkills).toBe(rows.length);
        },
      ),
      { seed: SEED },
    );
  });

  it("keeps the global row of a shared folder when it groups with a real copy", () => {
    const shared = "/home/user/.agents/skills/code-review";
    const other = "/home/user/.codex/skills/code-review";
    fc.assert(
      fc.property(fc.array(scope, { minLength: 1, maxLength: 4 }), (scopes) => {
        const rows: Row[] = scopes.map((s) => ({
          dirName: "code-review",
          name: "code-review",
          realPath: shared,
          location: s === "global" ? "global-agents" : "project-agents",
          scope: s,
          isSymlink: false,
          body: undefined,
        }));
        rows.push({
          dirName: "code-review",
          name: "code-review",
          realPath: other,
          location: "global-codex",
          scope: "global",
          isSymlink: false,
          body: undefined,
        });
        const report = detectDuplicates(rows.map(skill));
        expect(report.duplicateGroups).toHaveLength(1);
        const instances = report.duplicateGroups[0].instances;
        expect(instances.map((i) => i.realPath).sort()).toEqual(
          [shared, other].sort(),
        );
        const kept = instances.find((i) => i.realPath === shared);
        expect(kept?.scope).toBe(
          scopes.includes("global") ? "global" : "project",
        );
      }),
      { seed: SEED },
    );
  });

  it("does not report ~/.agents/skills twice when cwd is home", () => {
    const home = "/home/user";
    const realPath = `${home}/.agents/skills/code-review`;
    const base: Row = {
      dirName: "code-review",
      name: "code-review",
      realPath,
      location: "global-agents",
      scope: "global",
      isSymlink: false,
      body: undefined,
    };
    const report = detectDuplicates([
      skill(base, 0),
      {
        ...skill({ ...base, location: "project-agents", scope: "project" }, 1),
        originalPath: "./.agents/skills/code-review",
      },
    ]);
    expect(report.duplicateGroups).toHaveLength(0);
    expect(report.totalDuplicateInstances).toBe(0);
  });
});
