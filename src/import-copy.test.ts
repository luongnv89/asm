import { describe, expect, it, beforeEach, afterEach } from "vitest";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "fs/promises";
import { spawnSync } from "child_process";
import { join } from "path";
import { tmpdir } from "os";
import {
  applyImportCopy,
  notCopiedReason,
  planImportCopy,
} from "./import-copy";

const OUTSIDE_MARKER = "outside-content-973-copy";
const posixOnly = process.platform === "win32" ? it.skip : it;

describe("confined import copy (#973)", () => {
  let tmp: string;
  let src: string;
  let dest: string;
  let outside: string;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "import-copy-"));
    src = join(tmp, "src");
    dest = join(tmp, "dest");
    outside = join(tmp, "outside");
    await mkdir(join(src, "docs"), { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(join(src, "SKILL.md"), "# demo\n");
    await writeFile(join(src, "docs", "a.md"), "a\n");
    await writeFile(join(outside, "id_key"), OUTSIDE_MARKER);
  });

  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it("plans folders, files and links, and passes over .git", async () => {
    await mkdir(join(src, ".git"));
    await writeFile(join(src, ".git", "HEAD"), "ref\n");
    const plan = await planImportCopy(src);
    expect(plan.notCopied).toEqual([]);
    expect(plan.entries.map((e) => `${e.type}:${e.rel}`)).toEqual([
      "dir:docs",
      "file:SKILL.md",
      "file:docs/a.md",
    ]);
    await applyImportCopy(plan, dest);
    expect((await readdir(dest)).sort()).toEqual(["SKILL.md", "docs"]);
  });

  posixOnly(
    "refuses a relative link that passes through another link",
    async () => {
      await symlink(".", join(src, "docs", "here"));
      await symlink("docs/here/a.md", join(src, "via.md"));
      const plan = await planImportCopy(src);
      expect(plan.notCopied).toContainEqual({
        path: "via.md",
        reason:
          "link that steps above the skill folder or through another link",
      });
      expect(notCopiedReason(plan.notCopied)).toMatch(/^not copied: /);
    },
  );

  posixOnly("never writes a plan that names entries not copied", async () => {
    await symlink(join(outside, "id_key"), join(src, "notes.md"));
    const plan = await planImportCopy(src);
    await expect(applyImportCopy(plan, dest)).rejects.toThrow(
      "not copied: notes.md",
    );
    await expect(lstat(dest)).rejects.toThrow();
  });

  posixOnly(
    "does not follow a file swapped for an outside link after the plan",
    async () => {
      const plan = await planImportCopy(src);
      await rm(join(src, "SKILL.md"));
      await symlink(join(outside, "id_key"), join(src, "SKILL.md"));
      await expect(applyImportCopy(plan, dest)).rejects.toThrow(
        "SKILL.md changed during import",
      );
      await expect(readFile(join(dest, "SKILL.md"), "utf-8")).rejects.toThrow();
    },
  );

  posixOnly(
    "does not read through a folder swapped for an outside link after the plan",
    async () => {
      const plan = await planImportCopy(src);
      await rename(join(src, "docs"), join(tmp, "docs-moved"));
      await mkdir(join(outside, "docs"));
      await writeFile(join(outside, "docs", "a.md"), OUTSIDE_MARKER);
      await symlink(join(outside, "docs"), join(src, "docs"));
      await expect(applyImportCopy(plan, dest)).rejects.toThrow(
        "docs changed during import",
      );
      await expect(
        readFile(join(dest, "docs", "a.md"), "utf-8"),
      ).rejects.toThrow();
    },
  );

  posixOnly(
    "does not open a file swapped for a FIFO after the plan",
    async () => {
      const plan = await planImportCopy(src);
      await rm(join(src, "SKILL.md"));
      expect(spawnSync("mkfifo", [join(src, "SKILL.md")]).status).toBe(0);
      await expect(applyImportCopy(plan, dest)).rejects.toThrow(
        "SKILL.md changed during import",
      );
    },
    10000,
  );

  posixOnly("does not copy past the size the plan saw", async () => {
    const plan = await planImportCopy(src);
    await writeFile(join(src, "docs", "a.md"), `a\n${OUTSIDE_MARKER}`, {
      flag: "a",
    });
    await expect(applyImportCopy(plan, dest)).rejects.toThrow(
      "docs/a.md changed during import",
    );
  });
});
