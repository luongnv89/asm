// Property test for 55b45ed (#826, PR #827): countFiles returned the length
// of a recursive readdir, so folders and the contents of outside links were
// counted. Documented by countFiles: "Number of regular files in a skill
// folder ... Folders, empty or not, add 0 ... a link that leaves the folder,
// dangles or loops is never followed and adds 0".
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { countFiles } from "../scanner";

const SEED = 826;
const canLink = process.platform !== "win32";

const files = fc.uniqueArray(
  fc.record({
    dir: fc.array(fc.constantFrom("d1", "d2", "d3"), { maxLength: 3 }),
    name: fc.constantFrom("f1.md", "f2.txt", "f3"),
  }),
  { selector: (f) => [...f.dir, f.name].join("/"), maxLength: 8 },
);
const emptyDirs = fc.uniqueArray(
  fc.array(fc.constantFrom("e1", "e2"), { minLength: 1, maxLength: 3 }),
  { selector: (d) => d.join("/"), maxLength: 3 },
);
const links = fc.record({
  outsideFile: fc.boolean(),
  outsideDir: fc.boolean(),
  dangling: fc.boolean(),
  insideFile: fc.boolean(),
});

let tempDir: string;
let run = 0;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "prop-55b45ed-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

/** A fresh skill folder and, beside it, an outside folder holding 3 files. */
async function makeCase(): Promise<{ skill: string; outside: string }> {
  const base = join(tempDir, `r${run++}`);
  const skill = join(base, "skill");
  const outside = join(base, "outside");
  await mkdir(skill, { recursive: true });
  await mkdir(join(outside, "nested"), { recursive: true });
  await writeFile(join(outside, "secret.txt"), "outside");
  await writeFile(join(outside, "other.txt"), "outside");
  await writeFile(join(outside, "nested", "deep.txt"), "outside");
  return { skill, outside };
}

describe("countFiles counts regular files only (55b45ed, #826)", () => {
  it("equals the number of files written, whatever folders and links exist", async () => {
    await fc.assert(
      fc.asyncProperty(files, emptyDirs, links, async (fs, dirs, link) => {
        const { skill, outside } = await makeCase();
        for (const f of fs) {
          await mkdir(join(skill, ...f.dir), { recursive: true });
          await writeFile(join(skill, ...f.dir, f.name), "content");
        }
        for (const d of dirs) {
          await mkdir(join(skill, ...d), { recursive: true });
        }
        let expected = fs.length;
        if (canLink) {
          if (link.outsideFile) {
            await symlink(
              join(outside, "secret.txt"),
              join(skill, "l-out-file"),
            );
          }
          if (link.outsideDir) {
            await symlink(outside, join(skill, "l-out-dir"), "dir");
          }
          if (link.dangling) {
            await symlink(join(skill, "gone"), join(skill, "l-dangling"));
          }
          if (link.insideFile && fs.length > 0) {
            // A link that resolves inside the folder counts as its target.
            await symlink(
              join(skill, ...fs[0].dir, fs[0].name),
              join(skill, "l-in-file"),
            );
            expected += 1;
          }
        }

        expect(await countFiles(skill)).toBe(expected);

        if (canLink) {
          // A skill folder that is itself a symlink is counted at its target.
          const alias = join(skill, "..", "alias");
          await symlink(skill, alias, "dir");
          expect(await countFiles(alias)).toBe(expected);
        }
      }),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("prints 2 for the issue's shape: two files, an empty and a full folder", async () => {
    const { skill } = await makeCase();
    await writeFile(join(skill, "SKILL.md"), "# skill");
    await mkdir(join(skill, "references"));
    await mkdir(join(skill, "scripts"));
    await writeFile(join(skill, "scripts", "run.sh"), "echo hi");
    expect(await countFiles(skill)).toBe(2);
  });

  it("counts 1 for one file beside two links out of the folder", async () => {
    if (!canLink) return;
    const { skill, outside } = await makeCase();
    await writeFile(join(skill, "SKILL.md"), "# skill");
    await symlink(outside, join(skill, "linked-dir"), "dir");
    await symlink(join(outside, "secret.txt"), join(skill, "linked-file"));
    expect(await countFiles(skill)).toBe(1);
  });

  it("returns 0 for a folder that does not exist", async () => {
    expect(await countFiles(join(tempDir, "nope"))).toBe(0);
  });
});
