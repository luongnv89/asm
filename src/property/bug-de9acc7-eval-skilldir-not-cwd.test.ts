// Property test for de9acc7 (#842, PR #870): the index ingester passed a
// clone-relative skillPath, which the file walk resolved against the process
// cwd, so no skill file was scanned and pii always scored 10. Documented by
// evaluateSkillContent's skillDir: "The skill folder on disk, when skillPath
// is only a label ... The file scorers walk this folder".
import { mkdir, mkdtemp, readdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { evaluateSkillContent } from "../evaluator";

const SEED = 842;
const name = fc.stringMatching(/^[a-z]{3,8}$/);
const email = fc
  .tuple(name, name)
  .map(([local, org]: [string, string]) => `${local}@acme-${org}.io`);
const place = fc.constantFrom(
  "SKILL.md",
  "references/notes.md",
  "references/deep/api.md",
  "assets/contacts.txt",
);

function skillMd(skillName: string, extra: string): string {
  return `---\nname: ${skillName}\ndescription: Use when testing the index walk.\n---\n# ${skillName}\n\nRead the notes first.\n${extra}`;
}

type Report = Awaited<ReturnType<typeof evaluateSkillContent>>;

function fileScores(report: Report): Record<string, unknown> {
  return Object.fromEntries(
    report.categories
      .filter((c) => c.id === "pii" || c.id === "script-lint")
      .map((c) => [c.id, { score: c.score, findings: c.findings }]),
  );
}

async function evaluate(
  skillName: string,
  where: string | null,
  address: string,
): Promise<{ byLabel: Report; byFolder: Report }> {
  const base = await mkdtemp(join(tmpdir(), "asm-prop-842-"));
  try {
    // A clone-relative label that cannot exist under the test's cwd.
    const label = join("packages", "core-842", "skills", skillName);
    const skillDir = join(base, "clone", label);
    const line = `Ask ${address} for access.\n`;
    const content = skillMd(skillName, where === "SKILL.md" ? line : "");
    const skillMdPath = join(skillDir, "SKILL.md");
    await mkdir(skillDir, { recursive: true });
    await writeFile(skillMdPath, content);
    if (where !== null && where !== "SKILL.md") {
      await mkdir(dirname(join(skillDir, where)), { recursive: true });
      await writeFile(join(skillDir, where), `# Notes\n\n${line}`);
    }
    const rootEntries = await readdir(skillDir);
    const byLabel = await evaluateSkillContent({
      content,
      skillPath: label,
      skillDir,
      skillMdPath,
      rootEntries,
    });
    const byFolder = await evaluateSkillContent({
      content,
      skillPath: skillDir,
      skillMdPath,
      rootEntries,
    });
    return { byLabel, byFolder };
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

const pii = (report: Report): number =>
  report.categories.find((c) => c.id === "pii")!.score;

describe("evaluateSkillContent walks skillDir, not the label (de9acc7, #842)", () => {
  it("scores the files of skillDir the same as evaluating that folder", async () => {
    await fc.assert(
      fc.asyncProperty(
        name,
        fc.option(place, { nil: null }),
        email,
        async (skillName: string, where: string | null, address: string) => {
          const { byLabel, byFolder } = await evaluate(
            skillName,
            where,
            address,
          );
          expect(pii(byLabel)).toBe(where === null ? 10 : 8);
          expect(fileScores(byLabel)).toEqual(fileScores(byFolder));
          expect(byLabel.skillPath).toBe(
            join("packages", "core-842", "skills", skillName),
          );
        },
      ),
      { seed: SEED, numRuns: 12 },
    );
  });

  it("finds the issue's address in references/web-components.md", async () => {
    const { byLabel, byFolder } = await evaluate(
      "ui-sdk",
      "references/web-components.md",
      "jane.doe@acme-widgets.io",
    );
    expect(pii(byLabel)).toBe(8);
    expect(pii(byFolder)).toBe(8);
    expect(byLabel.categories.find((c) => c.id === "pii")!.findings).toContain(
      "[email] references/web-components.md:3 — found 1 match(es)",
    );
  });
});
