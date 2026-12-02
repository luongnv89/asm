// #980: a skill's `<name>-docs/` folder (human docs, evals, tests) sits
// beside the skill folder and has no SKILL.md. It is never listed, scanned
// or installed as a skill, and every copy asm makes of the skill (install,
// export, sync) is of the skill folder alone.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "fs/promises";
import { basename, join } from "path";
import { tmpdir } from "os";
import { getDefaultConfig } from "./config";
import { scanAllSkills } from "./scanner";
import { discoverSkills } from "./installer-core";
import { findChildSkillDirs } from "./evaluator-batch";
import { walkSkillTree } from "./exporter";
import { copySkillTree } from "./utils/fs";

const DOCS_MARKER = "docs-folder-content-980";

let base: string;
let skills: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "asm-docs-folder-980-"));
  // The luongnv89/skills shape, plus the skill-creator sibling docs folder.
  skills = join(base, "skills");
  await mkdir(join(skills, "foo", "references"), { recursive: true });
  await writeFile(
    join(skills, "foo", "SKILL.md"),
    "---\nname: foo\ndescription: Do foo things.\n---\n# foo\n",
  );
  await writeFile(join(skills, "foo", "references", "a.md"), "a\n");
  for (const docs of [join(skills, "foo-docs"), join(base, "meta", "foo")]) {
    await mkdir(join(docs, "evals"), { recursive: true });
    await writeFile(join(docs, "README.md"), `# ${DOCS_MARKER}\n`);
    await writeFile(
      join(docs, "evals", "evals.json"),
      JSON.stringify({ evals: [{ id: 1, prompt: DOCS_MARKER }] }),
    );
  }
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("a <name>-docs/ folder is not a skill (#980)", () => {
  it("is not listed by the scanner (asm list, search, the TUI)", async () => {
    const config = {
      ...getDefaultConfig(),
      providers: [
        {
          name: "test",
          label: "Test",
          global: skills,
          project: join(base, "no-project"),
          enabled: true,
        },
      ],
      customPaths: [],
    };
    const found = await scanAllSkills(config, "global");
    expect(found.map((s) => s.dirName)).toEqual(["foo"]);
  });

  it("is not discovered for install or the index", async () => {
    const found = await discoverSkills(base);
    expect(found.map((s) => s.relPath)).toEqual(["skills/foo"]);
  });

  it("is not a child skill of an eval collection", async () => {
    const found = await findChildSkillDirs(skills);
    expect(found.map((d) => basename(d))).toEqual(["foo"]);
  });

  it("is not part of the skill's copy (install) or its walk (export, sync)", async () => {
    const dest = join(base, "installed", "foo");
    await copySkillTree(join(skills, "foo"), dest);
    expect((await readdir(dest, { recursive: true })).sort()).toEqual([
      "SKILL.md",
      "references",
      join("references", "a.md"),
    ]);
    const { files, unread } = await walkSkillTree(join(skills, "foo"));
    expect(files.map((f) => f.relPath).sort()).toEqual([
      "SKILL.md",
      "references/a.md",
    ]);
    expect(unread).toEqual([]);
    expect(JSON.stringify(files)).not.toContain(DOCS_MARKER);
  });
});
