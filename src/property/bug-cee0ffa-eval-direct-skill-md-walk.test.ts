// Property test for cee0ffa (#925): for a direct `<dir>/SKILL.md` target the
// evaluator walked the label "SKILL.md" against the working directory, so the
// skill's own files (PII, eval cases) were never read. Documented by
// evaluateSkill ("the walks read the file's own folder, never that label
// against the working directory") and src/evaluator.test.ts (#925).
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { evaluateSkill } from "../evaluator";

const SEED = 0xcee0ffa;
const SKILL_MD =
  '---\nname: real-skill\ndescription: "Use when testing. Prints hi."\nlicense: MIT\n---\n\n# real-skill\n\nPrints hi.\n';

interface Fixture {
  /** Extra files in the skill folder: relative path to content. */
  files: Record<string, string>;
  /** `kind` of each case in evals/evals.json; null for no evals file. */
  evals: (string | null)[] | null;
}

/** Evaluates the same skill twice: by its folder, and by its SKILL.md. */
async function evaluateBothWays(fixture: Fixture) {
  const base = await mkdtemp(join(tmpdir(), "asm-prop-925-"));
  try {
    const dir = join(base, "real-skill");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), SKILL_MD);
    for (const [rel, content] of Object.entries(fixture.files)) {
      await mkdir(dirname(join(dir, rel)), { recursive: true });
      await writeFile(join(dir, rel), content);
    }
    if (fixture.evals) {
      await mkdir(join(dir, "evals"), { recursive: true });
      await writeFile(
        join(dir, "evals", "evals.json"),
        JSON.stringify({
          evals: fixture.evals.map((kind, i) =>
            kind === null ? { id: i + 1 } : { id: i + 1, kind },
          ),
        }),
      );
    }
    const folder = await evaluateSkill(dir);
    const direct = await evaluateSkill(join(dir, "SKILL.md"));
    expect(direct.skillMdPath).toBe(join(dir, "SKILL.md"));
    return { folder, direct };
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

type Report = Awaited<ReturnType<typeof evaluateSkill>>;
const pii = (report: Report) => report.categories.find((c) => c.id === "pii");

const email = fc
  .tuple(
    fc.stringMatching(/^[a-z]{3,7}$/),
    fc.stringMatching(/^[a-z]{3,7}$/),
    fc.stringMatching(/^[a-z]{4,8}$/),
  )
  .map(([first, last, company]) => `${first}.${last}@${company}-corp.io`);
const fileContent = fc.oneof(
  fc.constant("Nothing personal in here.\n"),
  email.map((address) => `Contact ${address} for access.\n`),
);
const fixtures: fc.Arbitrary<Fixture> = fc.record({
  files: fc.dictionary(
    fc.constantFrom(
      "references/notes.md",
      "references/contacts.md",
      "assets/info.txt",
      "templates/mail.md",
      "CONTRIBUTORS.md",
    ),
    fileContent,
  ),
  evals: fc.option(
    fc.array(fc.constantFrom(null, "negative-trigger", "trigger"), {
      maxLength: 4,
    }),
    { nil: null },
  ),
});

describe("eval of a direct SKILL.md target (cee0ffa, #925)", () => {
  it("reports what its folder holds exactly as evaluating the folder does", async () => {
    await fc.assert(
      fc.asyncProperty(fixtures, async (fixture) => {
        const { folder, direct } = await evaluateBothWays(fixture);
        expect(pii(direct)).toBeDefined();
        expect(pii(direct)).toEqual(pii(folder));
        expect(direct.evalCases).toEqual(folder.evalCases);
        expect(direct.warnings).toEqual(folder.warnings);
        expect(direct.externalSymlinks).toEqual(folder.externalSymlinks);
      }),
      { seed: SEED, numRuns: 12 },
    );
  });

  it("finds the PII and eval cases of the reported layout", async () => {
    const { folder, direct } = await evaluateBothWays({
      files: {
        "references/notes.md": "Contact jane.doe@acme-corp.io for access.\n",
      },
      evals: [null, "negative-trigger"],
    });
    const found = pii(direct);
    expect(found).toBeDefined();
    expect(found!.score).toBeLessThan(found!.max);
    expect(found).toEqual(pii(folder));
    expect(direct.evalCases).toMatchObject({ count: 2, negativeTrigger: 1 });
    expect(direct.evalCases).toEqual(folder.evalCases);
  });
});
