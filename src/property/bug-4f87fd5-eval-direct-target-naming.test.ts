// Property test for 4f87fd5 (#949): `asm eval <skill>/SKILL.md` matched the
// frontmatter name against the label "SKILL.md" instead of the skill's folder,
// so a direct target lost the naming bonus. Documented in evaluateSkillContent:
// "A direct target's `skillPath` names the file, so match its folder (#949)"
// and by the #949 cases in src/evaluator-fix.test.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { evaluateSkillContent } from "../evaluator-fix";

const SEED = 949;
const kebab = fc.stringMatching(/^[a-z][a-z0-9]{1,6}(-[a-z0-9]{1,6}){0,2}$/);
const BONUS = /Directory name matches/;

function skillMd(name: string): string {
  return `---\nname: ${name}\ndescription: Do a thing when triggered.\nversion: 1.0.0\n---\nbody\n`;
}

describe("eval naming for a direct SKILL.md target (4f87fd5, #949)", () => {
  let base: string;

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-prop-949-"));
  });

  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  // The folder is never created: the scorers only need the paths.
  async function naming(folder: string, name: string, skillPath: string) {
    const skillDir = join(base, folder);
    const report = await evaluateSkillContent({
      content: skillMd(name),
      skillPath,
      skillMdPath: join(skillDir, "SKILL.md"),
      skillDir,
    });
    return report.categories.find((c) => c.id === "naming");
  }

  it("scores a direct target's naming exactly as its folder's", async () => {
    await fc.assert(
      fc.asyncProperty(kebab, async (name) => {
        const asFolder = await naming(name, name, join(base, name));
        expect(asFolder).toBeDefined();
        expect(await naming(name, name, "SKILL.md")).toEqual(asFolder);
        expect(await naming(name, name, join(base, name, "SKILL.md"))).toEqual(
          asFolder,
        );
      }),
      { seed: SEED, numRuns: 10 },
    );
  });

  it("gives no naming bonus when the folder is not the skill's name", async () => {
    await fc.assert(
      fc.asyncProperty(kebab, kebab, async (name, folder) => {
        fc.pre(name !== folder);
        for (const skillPath of ["SKILL.md", join(base, folder, "SKILL.md")]) {
          const category = await naming(folder, name, skillPath);
          expect(category?.findings.some((f) => BONUS.test(f))).toBe(false);
        }
      }),
      { seed: SEED, numRuns: 10 },
    );
  });

  it("awards the bonus for the reported input", async () => {
    const category = await naming("my-skill", "my-skill", "SKILL.md");
    expect(category?.findings.some((f) => BONUS.test(f))).toBe(true);
  });
});
