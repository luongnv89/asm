import { describe, expect, it, beforeEach, afterEach } from "vitest";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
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
const nonRoot =
  process.platform === "win32" || process.getuid?.() === 0 ? it.skip : it;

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
      // Larger than the outside file, so the size bound alone cannot catch it.
      await writeFile(join(src, "SKILL.md"), `# demo\n${"x".repeat(256)}\n`);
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

  posixOnly("removes its own target when a copy fails part-way", async () => {
    const plan = await planImportCopy(src);
    await rm(join(src, "docs", "a.md"));
    await expect(applyImportCopy(plan, dest)).rejects.toThrow(
      "docs/a.md changed during import",
    );
    await expect(lstat(dest)).rejects.toThrow();
  });

  posixOnly("refuses a link into .git, which is not copied", async () => {
    await mkdir(join(src, ".git"));
    await writeFile(join(src, ".git", "HEAD"), "ref\n");
    await symlink(".git/HEAD", join(src, "head.txt"));
    const plan = await planImportCopy(src);
    expect(plan.notCopied).toEqual([
      { path: "head.txt", reason: "link into .git, which is not copied" },
    ]);
  });

  posixOnly("keeps a chain of in-folder links relative", async () => {
    await symlink("docs/a.md", join(src, "b.md"));
    await symlink("b.md", join(src, "c.md"));
    const plan = await planImportCopy(src);
    expect(plan.notCopied).toEqual([]);
    await applyImportCopy(plan, dest);
    expect(await readlink(join(dest, "c.md"))).toBe("b.md");
    expect(await readFile(join(dest, "c.md"), "utf-8")).toBe("a\n");
  });

  (process.platform === "win32" || process.getuid?.() === 0 ? it.skip : it)(
    "fills a read-only folder and keeps its mode",
    async () => {
      await chmod(join(src, "docs"), 0o555);
      try {
        await applyImportCopy(await planImportCopy(src), dest);
        expect((await stat(join(dest, "docs"))).mode & 0o777).toBe(0o555);
        expect(await readFile(join(dest, "docs", "a.md"), "utf-8")).toBe("a\n");
      } finally {
        await chmod(join(src, "docs"), 0o755);
        await chmod(join(dest, "docs"), 0o755).catch(() => {});
      }
    },
  );

  posixOnly("drops setuid, setgid and sticky bits", async () => {
    await writeFile(join(src, "s.sh"), "#!/bin/sh\n");
    await chmod(join(src, "s.sh"), 0o4755);
    await writeFile(join(src, "g.sh"), "#!/bin/sh\n");
    await chmod(join(src, "g.sh"), 0o2755);
    await mkdir(join(src, "t"));
    await chmod(join(src, "t"), 0o1777);
    const special = async (p: string) => (await stat(p)).mode & 0o7000;
    // The source really holds each bit, so the test cannot pass vacuously.
    expect(await special(join(src, "s.sh"))).toBe(0o4000);
    expect(await special(join(src, "g.sh"))).toBe(0o2000);
    expect(await special(join(src, "t"))).toBe(0o1000);
    await applyImportCopy(await planImportCopy(src), dest);
    expect(await special(join(dest, "s.sh"))).toBe(0);
    expect(await special(join(dest, "g.sh"))).toBe(0);
    expect(await special(join(dest, "t"))).toBe(0);
  });

  posixOnly(
    "installs nothing world-writable, and applies the umask",
    async () => {
      await writeFile(join(src, "w.md"), "w\n");
      await chmod(join(src, "w.md"), 0o777);
      await chmod(join(src, "docs"), 0o777);
      await chmod(src, 0o777);
      await applyImportCopy(await planImportCopy(src), dest);
      const expected = 0o777 & ~(process.umask() | 0o002);
      for (const p of [dest, join(dest, "docs"), join(dest, "w.md")]) {
        expect((await stat(p)).mode & 0o777).toBe(expected);
      }
    },
  );

  posixOnly(
    "clears world write under umask 0 and applies a strict umask",
    async () => {
      await writeFile(join(src, "w.sh"), "#!/bin/sh\n");
      await chmod(join(src, "w.sh"), 0o777);
      await chmod(join(src, "docs"), 0o777);
      await chmod(src, 0o777);
      const modes = (d: string) =>
        Promise.all(
          [d, join(d, "docs"), join(d, "w.sh")].map(
            async (p) => (await stat(p)).mode & 0o777,
          ),
        );
      const old = process.umask(0o000);
      try {
        await applyImportCopy(await planImportCopy(src), dest);
        process.umask(0o077);
        await applyImportCopy(await planImportCopy(src), `${dest}-strict`);
      } finally {
        process.umask(old);
      }
      expect(await modes(dest)).toEqual([0o775, 0o775, 0o775]);
      expect(await modes(`${dest}-strict`)).toEqual([0o700, 0o700, 0o700]);
    },
  );

  nonRoot("names a file it cannot read, not one that changed", async () => {
    await chmod(join(src, "docs", "a.md"), 0o000);
    try {
      const plan = await planImportCopy(src);
      expect(plan.notCopied).toEqual([]);
      await expect(applyImportCopy(plan, dest)).rejects.toThrow(
        "docs/a.md could not be read (EACCES)",
      );
      await expect(lstat(dest)).rejects.toThrow();
    } finally {
      await chmod(join(src, "docs", "a.md"), 0o644);
    }
  });
});
