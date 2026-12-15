// Property test for a8acfb1 (#1019, PR #1020): with the tool folder linked to
// the skills folder (`.claude/skills -> ../skills`), `asm install -f` resolved
// its target to the source, removed it and lost the user's files. The fix
// states the rule ("If they are the same folder, or one holds the other, the
// install stops before anything is removed or copied"), as do the W4 tests in
// src/installer.test.ts.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from "fs/promises";
import { dirname, join, relative } from "path";
import { tmpdir } from "os";
import { executeInstall, parseSource } from "../installer";
import type { InstallPlan } from "../utils/types";

const SEED = 1019;

/** How the install target comes to overlap the source. */
type Overlap =
  // .claude/skills is a link to the skills folder: the target is the source.
  | "tool-folder-links-to-skills"
  // The same, through a second link.
  | "tool-folder-links-twice"
  // .claude is a link to a folder whose skills entry links to the source's parent.
  | "tool-home-linked"
  // The tool folder is a link to the checkout: the target holds the source.
  | "target-holds-source"
  // Installing from the skill folder into a tool folder inside it.
  | "target-inside-source";

const fileName = fc.stringMatching(/^[a-z][a-z0-9_-]{0,8}\.(md|txt|py)$/);
const files = fc.dictionary(
  fc
    .tuple(fc.constantFrom("", "references", "scripts/lib"), fileName)
    .map(([dir, name]) => (dir ? dir + "/" + name : name)),
  fc.string({ maxLength: 40 }),
  { maxKeys: 5 },
);

let base: string;
let run = 0;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-a8acfb1-")));
  run = 0;
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

/** Every entry under `root`: a file's bytes, a link's own text, a folder. */
async function snapshot(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string): Promise<void> => {
    const path = join(root, rel);
    const info = await lstat(path);
    if (info.isSymbolicLink()) out[rel] = "link " + (await readlink(path));
    else if (info.isDirectory()) {
      out[rel] = "dir";
      for (const name of (await readdir(path)).sort())
        await walk(join(rel, name));
    } else out[rel] = "file " + (await readFile(path)).toString("base64");
  };
  await walk("");
  return out;
}

async function check(
  name: string,
  extra: Record<string, string>,
  overlap: Overlap,
  absoluteLink: boolean,
  force: boolean,
): Promise<void> {
  const root = join(base, "r" + run++);
  const repo = join(root, "R");
  const skill = join(repo, "skills", name);
  await mkdir(join(repo, ".git"), { recursive: true });
  await writeFile(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
  await mkdir(skill, { recursive: true });
  await writeFile(
    join(skill, "SKILL.md"),
    `---\nname: ${name}\nversion: 1.0.0\nlicense: MIT\n---\n# Demo\n`,
  );
  await writeFile(join(skill, "notes.md"), "uncommitted\n");
  for (const [rel, text] of Object.entries(extra)) {
    await mkdir(dirname(join(skill, rel)), { recursive: true });
    await writeFile(join(skill, rel), text);
  }
  const link = async (to: string, path: string): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await symlink(absoluteLink ? to : relative(dirname(path), to), path, "dir");
  };

  let targetDir: string;
  if (overlap === "tool-folder-links-to-skills") {
    await link(join(repo, "skills"), join(repo, ".claude", "skills"));
    targetDir = join(repo, ".claude", "skills", name);
  } else if (overlap === "tool-folder-links-twice") {
    await link(join(repo, "skills"), join(repo, "alias"));
    await link(join(repo, "alias"), join(repo, ".claude", "skills"));
    targetDir = join(repo, ".claude", "skills", name);
  } else if (overlap === "tool-home-linked") {
    await link(repo, join(root, "home", ".claude"));
    targetDir = join(root, "home", ".claude", "skills", name);
  } else if (overlap === "target-holds-source") {
    await link(repo, join(root, "provider"));
    targetDir = join(root, "provider", "skills");
  } else {
    targetDir = join(skill, ".claude", "skills", name);
  }

  const plan: InstallPlan = {
    source: parseSource(skill),
    tempDir: skill,
    sourceDir: skill,
    targetDir,
    skillName: name,
    force,
    providerName: "claude",
    providerLabel: "Claude Code",
    scope: "project",
  };
  const before = await snapshot(repo);
  const thrown: unknown = await executeInstall(plan).then(
    () => null,
    (e: unknown) => e,
  );
  // Nothing of the checkout is removed, changed or added, -f or not.
  expect(await snapshot(repo)).toEqual(before);
  // And the install does not report success.
  expect(thrown).toBeInstanceOf(Error);
  // It says which way the target and the source overlap.
  expect((thrown as Error).message).toMatch(
    overlap === "target-holds-source"
      ? /contains the source/
      : overlap === "target-inside-source"
        ? /is inside the source/
        : /is the source .* itself.*Nothing was removed or copied/s,
  );
}

describe("install never removes or writes into its source through a link (a8acfb1, #1019)", () => {
  it("refuses a target that is, holds or sits in the source, leaving the checkout byte for byte", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/),
        files,
        fc.constantFrom<Overlap>(
          "tool-folder-links-to-skills",
          "tool-folder-links-twice",
          "tool-home-linked",
          "target-holds-source",
          "target-inside-source",
        ),
        fc.boolean(),
        fc.boolean(),
        check,
      ),
      {
        seed: SEED,
        numRuns: 40,
        // The report: R/.claude/skills -> ../skills, asm install ./skills/w4 -f.
        examples: [["w4", {}, "tool-folder-links-to-skills", false, true]],
      },
    );
  });
});
