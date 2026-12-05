// Property test for 1f53061 (#869): install preview and discovery read a
// SKILL.md that is a symlink leaving its skill folder. Documented on
// readSourceSkillMd / discoverSkills: "A link out of the folder is refused
// unread", "skipped unread and not recursed into; onRefused gets its relPath",
// and by the #869 cases in src/installer.test.ts.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join, relative } from "path";
import { discoverSkills, validateSkill } from "../installer-core";

const SEED = 869;
const secret = fc.stringMatching(/^[A-Z]{8,14}$/).map((s) => `SECRET-${s}`);
const leak = fc.stringMatching(/^[A-Z]{8,14}$/).map((s) => `LEAKED-${s}`);
const segments = fc.array(fc.stringMatching(/^d[a-z0-9]{1,5}$/), {
  maxLength: 2,
});

describe("a SKILL.md that links outside the skill folder (1f53061, #869)", () => {
  let base: string;
  let runs = 0;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-prop-869-"));
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  /** A fresh folder holding outside/SKILL.md with the secret in it. */
  async function scene(name: string, description: string) {
    const root = join(base, `run-${runs++}`);
    const outsideMd = join(root, "outside", "SKILL.md");
    await mkdir(dirname(outsideMd), { recursive: true });
    await writeFile(
      outsideMd,
      `---\nname: ${name}\ndescription: ${description}\n---\n# Secret\n`,
    );
    return { root, outsideMd };
  }

  /** Make dir a skill folder whose SKILL.md is a link to the outside file. */
  async function linkedSkill(
    dir: string,
    target: string,
    relativeLink: boolean,
  ) {
    await mkdir(dir, { recursive: true });
    await symlink(
      relativeLink ? relative(dir, target) : target,
      join(dir, "SKILL.md"),
    );
  }

  async function refusal(dir: string): Promise<unknown> {
    return validateSkill(dir).then(
      (result) => result,
      (err: unknown) => err,
    );
  }

  it("validateSkill refuses it, naming the link and nothing from the file", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(
        secret,
        leak,
        segments,
        fc.boolean(),
        async (name, description, segs, relativeLink) => {
          const { root, outsideMd } = await scene(name, description);
          const skillDir = join(root, "repo", ...segs, "skill");
          await linkedSkill(skillDir, outsideMd, relativeLink);

          const outcome = await refusal(skillDir);

          expect(outcome).toBeInstanceOf(Error);
          const err = outcome as Error;
          expect(err.name).toBe("SkillMdOutsideFolderError");
          expect(err.message).toContain(
            `SKILL.md -> ${await realpath(outsideMd)}`,
          );
          expect(err.message).toContain("NOT read");
          expect(err.message).not.toContain(name);
          expect(err.message).not.toContain(description);
        },
      ),
      { seed: SEED, numRuns: 15 },
    );
  });

  it("discoverSkills skips it unread, reports it, and keeps the other skills", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(
        secret,
        leak,
        segments,
        fc.boolean(),
        fc.boolean(),
        async (name, description, segs, relativeLink, rootLinked) => {
          const { root, outsideMd } = await scene(name, description);
          const repo = join(root, "repo");
          const badRel = [...segs, "bad"].join("/");
          await linkedSkill(
            join(repo, ...segs, "bad"),
            outsideMd,
            relativeLink,
          );
          if (rootLinked) await linkedSkill(repo, outsideMd, relativeLink);
          await mkdir(join(repo, "good"), { recursive: true });
          await writeFile(
            join(repo, "good", "SKILL.md"),
            "---\nname: good\n---\n",
          );
          const refused: string[] = [];

          const discovered = await discoverSkills(
            repo,
            5,
            (relPath: string) => {
              refused.push(relPath);
            },
          );

          expect(discovered.map((s) => s.relPath)).toEqual(["good"]);
          expect(refused.sort()).toEqual(
            (rootLinked ? ["", badRel] : [badRel]).sort(),
          );
          const shown = JSON.stringify(discovered);
          expect(shown).not.toContain(name);
          expect(shown).not.toContain(description);
        },
      ),
      { seed: SEED, numRuns: 15 },
    );
  });

  it("still reads a SKILL.md linked inside its own folder", async () => {
    if (process.platform === "win32") return;
    const skillDir = join(base, "inside", "skill");
    await mkdir(skillDir, { recursive: true });
    await writeFile(join(skillDir, "real.md"), "---\nname: in-folder\n---\n");
    await symlink("./real.md", join(skillDir, "SKILL.md"));

    expect((await validateSkill(skillDir)).name).toBe("in-folder");
  });

  it("refuses the reported layout", async () => {
    if (process.platform === "win32") return;
    const { root, outsideMd } = await scene("OUTSIDE-SECRET-869", "LEAKED-869");
    const skillDir = join(root, "skill");
    await linkedSkill(skillDir, outsideMd, false);

    const outcome = await refusal(skillDir);

    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).name).toBe("SkillMdOutsideFolderError");
    expect((outcome as Error).message).not.toContain("OUTSIDE-SECRET-869");
    expect((outcome as Error).message).not.toContain("LEAKED-869");
  });
});
