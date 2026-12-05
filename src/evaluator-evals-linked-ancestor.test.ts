// A skill under a linked ancestor folder (macOS keeps its temp folder under a
// linked /var) is not a linked skill: `../` from the folder as typed still
// names the folder above the real one, so the report shows the short
// relative path. Only a link within the levels the path climbs makes the
// report show the real path instead (#980).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "fs/promises";
import { realpathSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { evalCasesReport } from "./evaluator-evals";
import { listSkillFiles } from "./evaluator-files";

describe("eval lookup under a linked ancestor folder", () => {
  let base: string;

  beforeEach(async () => {
    base = realpathSync(await mkdtemp(join(tmpdir(), "asm-evals-ancestor-")));
    const repo = join(base, "real", "repo");
    await mkdir(join(repo, "skills", "foo"), { recursive: true });
    await writeFile(join(repo, "skills", "foo", "SKILL.md"), "# foo\n");
    await mkdir(join(repo, "skills", "foo-docs", "evals"), { recursive: true });
    await writeFile(
      join(repo, "skills", "foo-docs", "evals", "evals.json"),
      JSON.stringify({ evals: [{ id: 1, prompt: "p" }] }),
    );
    await symlink(join(base, "real"), join(base, "link"));
    await symlink(join(repo, "skills", "foo"), join(base, "foo"));
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("shows the relative path when only a folder further up is a link", async () => {
    const typed = join(base, "link", "repo", "skills", "foo");
    const { evalCases } = await evalCasesReport(await listSkillFiles(typed), {
      skillDir: typed,
    });
    expect(evalCases).toMatchObject({
      location: "docs",
      file: "../foo-docs/evals/evals.json",
      count: 1,
    });
  });

  it("still shows the real path when the skill folder itself is a link", async () => {
    const typed = join(base, "foo");
    const { evalCases } = await evalCasesReport(await listSkillFiles(typed), {
      skillDir: typed,
    });
    expect(evalCases).toMatchObject({
      location: "docs",
      file: join(
        base,
        "real",
        "repo",
        "skills",
        "foo-docs",
        "evals",
        "evals.json",
      ),
      count: 1,
    });
  });
});
