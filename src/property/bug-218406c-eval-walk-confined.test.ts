// Property test for 218406c (#825, PR #828): asm eval walked the skill with
// stat, so files and folders linked from outside were read, linted and scored.
// Documented by evaluator-files.ts: "nothing outside the skill folder's real
// path is opened, read, walked ... A link that leaves the folder, dangles or
// loops is reported once and never followed; a link that stays inside keeps working".
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, isAbsolute, join, relative, sep } from "path";
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { listSkillFiles, readSkillFile } from "../evaluator-files";

const SEED = 825;
const MARKER = "OUTSIDE-MARKER-825";

type TargetKind = "outside-file" | "outside-dir" | "dangling" | "inside-file";
interface LinkSpec {
  folder: "" | "scripts" | "references";
  target: TargetKind;
  relative: boolean;
}

const linkSpec: fc.Arbitrary<LinkSpec> = fc.record({
  folder: fc.constantFrom<"" | "scripts" | "references">(
    "",
    "scripts",
    "references",
  ),
  target: fc.constantFrom<TargetKind>(
    "outside-file",
    "outside-dir",
    "dangling",
    "inside-file",
  ),
  relative: fc.boolean(),
});

const EXPECTED_KIND: Record<Exclude<TargetKind, "inside-file">, string> = {
  "outside-file": "file",
  "outside-dir": "directory",
  dangling: "dangling",
};

function inside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  );
}

async function withSkill(
  run: (skill: string, outside: string) => Promise<void>,
): Promise<void> {
  const base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-825-")));
  try {
    const skill = join(base, "skill");
    const outside = join(base, "outside");
    await mkdir(join(skill, "scripts"), { recursive: true });
    await mkdir(join(skill, "references"), { recursive: true });
    await mkdir(join(skill, "lib"), { recursive: true });
    await mkdir(join(outside, "dir"), { recursive: true });
    await writeFile(join(skill, "SKILL.md"), "# skill\n");
    await writeFile(join(skill, "scripts", "ok.py"), "x = 1\n");
    await writeFile(join(skill, "references", "a.md"), "# a\n");
    await writeFile(join(skill, "lib", "inner.md"), "inner\n");
    await writeFile(join(outside, "secret.md"), `${MARKER}\n`);
    await writeFile(join(outside, "dir", "deep.md"), `${MARKER}\n`);
    await run(skill, outside);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

const OWN_FILES = [
  "SKILL.md",
  "lib/inner.md",
  "references/a.md",
  "scripts/ok.py",
];

describe("listSkillFiles stays inside the skill folder (218406c, #825)", () => {
  it("lists only files whose real path is inside, and reports every other link once", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(
        fc.array(linkSpec, { maxLength: 5 }),
        async (specs: LinkSpec[]) => {
          await withSkill(async (skill: string, outside: string) => {
            const expectedLinks: Record<string, string> = {};
            const expectedFiles = [...OWN_FILES];
            for (const [i, spec] of specs.entries()) {
              const relPath = `${spec.folder ? `${spec.folder}/` : ""}link${i}.md`;
              const linkPath = join(skill, spec.folder, `link${i}.md`);
              const target =
                spec.target === "outside-file"
                  ? join(outside, "secret.md")
                  : spec.target === "outside-dir"
                    ? join(outside, "dir")
                    : spec.target === "dangling"
                      ? join(outside, "missing.md")
                      : join(skill, "lib", "inner.md");
              await symlink(
                spec.relative ? relative(dirname(linkPath), target) : target,
                linkPath,
              );
              if (spec.target === "inside-file") expectedFiles.push(relPath);
              else expectedLinks[relPath] = EXPECTED_KIND[spec.target];
            }

            const listing = await listSkillFiles(skill);

            for (const file of listing.files) {
              expect(inside(skill, await realpath(file.fullPath))).toBe(true);
              expect((await readSkillFile(file)) ?? "").not.toContain(MARKER);
            }
            expect(listing.files.map((f) => f.relPath).sort()).toEqual(
              expectedFiles.sort(),
            );
            expect(
              Object.fromEntries(
                listing.externalSymlinks.map((l) => [l.path, l.kind]),
              ),
            ).toEqual(expectedLinks);
            expect(listing.externalSymlinks).toHaveLength(
              Object.keys(expectedLinks).length,
            );
          });
        },
      ),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("does not list the reported scripts/linked.py and scripts/linkdir", async () => {
    if (process.platform === "win32") return;
    await withSkill(async (skill: string, outside: string) => {
      await symlink(
        join(outside, "secret.md"),
        join(skill, "scripts", "linked.py"),
      );
      await symlink(join(outside, "dir"), join(skill, "scripts", "linkdir"));

      const listing = await listSkillFiles(skill);

      expect(listing.files.map((f) => f.relPath).sort()).toEqual(OWN_FILES);
      expect(
        Object.fromEntries(
          listing.externalSymlinks.map((l) => [l.path, l.kind]),
        ),
      ).toEqual({
        "scripts/linked.py": "file",
        "scripts/linkdir": "directory",
      });
    });
  });
});
