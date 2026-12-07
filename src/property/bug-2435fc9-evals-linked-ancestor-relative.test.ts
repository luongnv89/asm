// Property test for the eval-lookup linked-ancestor fix in 2435fc9 (#980):
// a symlink high above the skill (for example macOS /var -> /private/var, or
// a workspace alias) does not make `../` invalid from the typed skill path,
// while a symlink at the skill folder itself does.
import { describe, expect, test } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "fs/promises";
import { realpathSync } from "fs";
import { tmpdir } from "os";
import { isAbsolute, join } from "path";
import { evalCasesReport } from "../evaluator-evals";
import { listSkillFiles } from "../evaluator-files";

const SEED = 2435997;
const NUM_RUNS = 30;

const skillNameArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,12}$/);
const evalIdArb = fc.integer({ min: 1, max: 100000 });

async function writeSkillAndDocs(
  parent: string,
  skillName: string,
  evalId: number,
): Promise<void> {
  await mkdir(join(parent, skillName), { recursive: true });
  await writeFile(join(parent, skillName, "SKILL.md"), `# ${skillName}\n`);
  await mkdir(join(parent, `${skillName}-docs`, "evals"), { recursive: true });
  await writeFile(
    join(parent, `${skillName}-docs`, "evals", "evals.json"),
    JSON.stringify({ evals: [{ id: evalId, prompt: "prompt" }] }),
  );
}

async function reportFor(typedSkillDir: string) {
  return evalCasesReport(await listSkillFiles(typedSkillDir), {
    skillDir: typedSkillDir,
  });
}

describe("eval lookup distinguishes linked ancestors from linked skills (2435fc9, #980)", () => {
  test("an ancestor symlink keeps the docs evals path relative", async () => {
    await fc.assert(
      fc.asyncProperty(skillNameArb, evalIdArb, async (skillName, evalId) => {
        const base = realpathSync(
          await mkdtemp(join(tmpdir(), "asm-prop-2435fc9-ancestor-")),
        );
        try {
          const realParent = join(base, "real-parent");
          const aliasDir = join(base, "alias-parent");
          await mkdir(realParent, { recursive: true });
          await symlink(realParent, aliasDir);
          await writeSkillAndDocs(realParent, skillName, evalId);

          const typedSkillDir = join(aliasDir, skillName);
          const { evalCases } = await reportFor(typedSkillDir);

          expect(evalCases).toMatchObject({
            location: "docs",
            count: 1,
            file: `../${skillName}-docs/evals/evals.json`,
          });
          expect(isAbsolute(evalCases.file!)).toBe(false);
        } finally {
          await rm(base, { recursive: true, force: true });
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  test("a direct symlink to the skill folder reports an absolute real docs path", async () => {
    await fc.assert(
      fc.asyncProperty(skillNameArb, evalIdArb, async (skillName, evalId) => {
        const base = realpathSync(
          await mkdtemp(join(tmpdir(), "asm-prop-2435fc9-direct-")),
        );
        try {
          const realParent = join(base, "real-parent");
          await mkdir(realParent, { recursive: true });
          await writeSkillAndDocs(realParent, skillName, evalId);

          const realSkillDir = join(realParent, skillName);
          const aliasSkillDir = join(base, `linked-${skillName}`);
          await symlink(realSkillDir, aliasSkillDir);
          const { evalCases } = await reportFor(aliasSkillDir);

          const expectedRealFile = join(
            realParent,
            `${skillName}-docs`,
            "evals",
            "evals.json",
          );
          expect(evalCases).toMatchObject({
            location: "docs",
            count: 1,
            file: expectedRealFile,
          });
          expect(isAbsolute(evalCases.file!)).toBe(true);
        } finally {
          await rm(base, { recursive: true, force: true });
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });
});
