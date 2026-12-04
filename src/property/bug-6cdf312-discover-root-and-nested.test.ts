// Property test for 6cdf312 (#305, PR #311): a repo with a SKILL.md at its
// root was indexed as that one skill and its nested skills were dropped.
// Documented by discoverSkills ("its own SKILL.md, then nested skill folders")
// and its comment "Index root SKILL.md when present, then discover nested skills".
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { discoverSkills } from "../installer";

const SEED = 305;

let base: string;
let run = 0;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-6cdf312-")));
  run = 0;
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

async function plant(dir: string, name: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "SKILL.md"),
    "---\nname: " + name + "\ndescription: d\n---\nbody\n",
  );
}

async function check(hasRoot: boolean, tails: string[][]): Promise<void> {
  const root = join(base, "r" + run++);
  await mkdir(root, { recursive: true });
  // A file beside the skills must not change what is found.
  await writeFile(join(root, "README.md"), "# repo\n");
  const expected = new Map<string, string>();
  if (hasRoot) {
    await plant(root, "root-skill");
    expected.set("", "root-skill");
  }
  for (const [i, t] of tails.entries()) {
    const segments = ["t" + i, ...t];
    await plant(join(root, ...segments), "nested" + i);
    expected.set(segments.join("/"), "nested" + i);
  }

  const found = await discoverSkills(root);

  expect(found.map((s) => s.relPath).sort()).toEqual(
    Array.from(expected.keys()).sort(),
  );
  for (const skill of found) {
    expect(skill.name).toBe(expected.get(skill.relPath));
  }
}

const segment = fc
  .stringMatching(/^[a-z][a-z0-9]{0,6}$/)
  .filter((s) => s !== "meta");
const tail = fc.array(segment, { minLength: 0, maxLength: 2 });

describe("discoverSkills completeness (6cdf312, #305)", () => {
  it("returns the root skill, when there is one, and every nested skill", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.array(tail, { minLength: 0, maxLength: 4 }),
        check,
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("lists the nested skills of a repo that also has a root SKILL.md", async () => {
    await check(true, [[], ["skills", "inner"]]);
    await check(true, []);
  });
});
