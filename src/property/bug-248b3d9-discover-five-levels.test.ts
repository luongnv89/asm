// Property test for 248b3d9 (#185): discoverSkills stopped three folders
// down, so plugin-nested skills (plugins/<group>/skills/<skill>/SKILL.md) were
// never found. Documented by the commit subject ("scan 5 levels deep") and
// the installer test "does not recurse deeper than 5 levels".
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { discoverSkills } from "../installer";

const SEED = 0x248b3d9;

let base: string;
let run = 0;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-248b3d9-")));
  run = 0;
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

async function plant(root: string, segments: string[], name: string) {
  const dir = join(root, ...segments);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "SKILL.md"),
    "---\nname: " + name + "\ndescription: d\n---\nbody\n",
  );
}

// No hyphen or underscore, and never "meta": none is a skipped folder name.
const segment = fc
  .stringMatching(/^[a-z][a-z0-9]{0,6}$/)
  .filter((s) => s !== "meta");
// Each skill gets its own top folder (added below), then 0 to 4 more levels:
// a skill folder 1 to 5 levels below the root.
const tail = fc.array(segment, { minLength: 0, maxLength: 4 });

describe("discoverSkills depth (248b3d9, #185)", () => {
  it("finds every SKILL.md whose folder is 1 to 5 levels below the root", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(tail, { minLength: 1, maxLength: 4 }),
        async (tails) => {
          const root = join(base, "r" + run++);
          const paths = tails.map((t, i) => ["t" + i, ...t]);
          for (const [i, p] of paths.entries())
            await plant(root, p, "skill" + i);

          const found = await discoverSkills(root);

          expect(found.map((s) => s.relPath).sort()).toEqual(
            paths.map((p) => p.join("/")).sort(),
          );
          for (const [i, p] of paths.entries()) {
            expect(found.find((s) => s.relPath === p.join("/"))?.name).toBe(
              "skill" + i,
            );
          }
        },
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("finds the plugin-nested layout at 5 levels and stops at 6", async () => {
    const root = join(base, "pinned");
    await plant(root, ["a", "b", "c", "d", "e", "f"], "too-deep");
    await plant(
      root,
      ["plugins", "group", "skills", "my-skill"],
      "plugin-skill",
    );
    await plant(root, ["v", "w", "x", "y", "z"], "five-deep");
    const found = await discoverSkills(root);
    expect(found.map((s) => s.name)).toEqual(["five-deep", "plugin-skill"]);
  });
});
