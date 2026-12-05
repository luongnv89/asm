// Property test for 4666120: skills loaded from an index written before the
// frontmatter-spec fields existed had no compatibility / allowedTools, so
// consumers read undefined. Documented by the commit message ("Backfill
// compatibility and allowedTools for legacy skill indices") and the backfill
// comment in loadIndicesFromDir (src/skill-index.ts).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { getIndexDir } from "../config";
import { _resetMemo, loadAllIndices } from "../skill-index";

const SEED = 4666120;
const OWNER = "prop-4666120";
const REPO = "legacy-fixture";

const word = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 .-]{0,15}$/);
const tool = fc.constantFrom("Read", "Write", "Bash", "Grep", "WebFetch");
// A field is either absent (a legacy index) or holds a valid value.
const fields = fc.record(
  {
    compatibility: word,
    allowedTools: fc.uniqueArray(tool, { maxLength: 4 }),
  },
  { requiredKeys: [] },
);
type Fields = { compatibility?: string; allowedTools?: string[] };

function rawSkill(i: number, extra: Fields): Record<string, unknown> {
  const id = "legacy-skill-" + String(i);
  return {
    name: id,
    description: "A " + id + " fixture",
    version: "1.0.0",
    installUrl: "github:" + OWNER + "/" + REPO + ":skills/" + id,
    relPath: "skills/" + id,
    ...extra,
  };
}

async function writeFixture(skills: Record<string, unknown>[]): Promise<void> {
  await mkdir(getIndexDir(), { recursive: true });
  await writeFile(
    join(getIndexDir(), OWNER + "_" + REPO + ".json"),
    JSON.stringify({
      repoUrl: "https://github.com/" + OWNER + "/" + REPO,
      owner: OWNER,
      repo: REPO,
      updatedAt: "2026-01-01T00:00:00.000Z",
      skillCount: skills.length,
      skills,
    }),
    "utf-8",
  );
}

describe("loaded index skills always carry compatibility and allowedTools (4666120)", () => {
  let configDir: string;
  let previous: string | undefined;

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), "asm-prop-4666120-"));
    previous = process.env.ASM_CONFIG_DIR;
    process.env.ASM_CONFIG_DIR = configDir;
    _resetMemo();
  });
  afterEach(async () => {
    if (previous === undefined) delete process.env.ASM_CONFIG_DIR;
    else process.env.ASM_CONFIG_DIR = previous;
    _resetMemo();
    await rm(configDir, { recursive: true, force: true });
  });

  it("backfills absent fields with defaults and keeps present ones", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fields, { minLength: 1, maxLength: 25 }),
        async (given: Fields[]) => {
          await writeFixture(given.map((extra, i) => rawSkill(i, extra)));
          _resetMemo();
          const indices = await loadAllIndices();

          const fixture = indices.find(
            (index) => index.owner === OWNER && index.repo === REPO,
          );
          expect(fixture).toBeDefined();
          expect(fixture?.skills).toHaveLength(given.length);
          given.forEach((extra, i) => {
            const skill = fixture?.skills[i];
            expect(skill?.compatibility).toBe(extra.compatibility ?? "");
            expect(skill?.allowedTools).toEqual(extra.allowedTools ?? []);
          });

          // The invariant holds for every index that loads, bundled or user.
          const undefinedFields: string[] = [];
          for (const index of indices) {
            for (const skill of index.skills) {
              if (
                typeof skill.compatibility !== "string" ||
                !Array.isArray(skill.allowedTools)
              ) {
                undefinedFields.push(
                  index.owner + "/" + index.repo + ":" + skill.name,
                );
              }
            }
          }
          expect(undefinedFields).toEqual([]);
        },
      ),
      { seed: SEED, numRuns: 3 },
    );
  });

  it("a legacy record with neither field loads with '' and []", async () => {
    await writeFixture([rawSkill(0, {})]);
    _resetMemo();
    const fixture = (await loadAllIndices()).find(
      (index) => index.owner === OWNER && index.repo === REPO,
    );
    expect(fixture?.skills[0].compatibility).toBe("");
    expect(fixture?.skills[0].allowedTools).toEqual([]);
  });
});
