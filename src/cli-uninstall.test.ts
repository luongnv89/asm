import {
  describe,
  test,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
} from "vitest";
import { join, dirname } from "path";
import {
  mkdtemp,
  rm,
  writeFile,
  mkdir,
  readFile,
  lstat,
  readlink,
  realpath,
  symlink,
} from "fs/promises";
import { tmpdir } from "os";
import { runCLI, runCliInProcess } from "./cli-test-harness";
import { snapshotTree } from "./utils/test-tree-snapshot";

// `asm uninstall` CLI tests — split from cli.test.ts (issue #678).
describe("CLI integration: uninstall", () => {
  test("missing skill name exits 2", async () => {
    const { stderr, exitCode } = await runCLI("uninstall");
    expect(exitCode).toBe(2);
    expect(stderr).toContain("Missing required argument");
  });

  test("non-existent skill exits 1", async () => {
    const { stderr, exitCode } = await runCLI(
      "uninstall",
      "zzz-nonexistent-skill-xyz-99999",
      "--yes",
    );
    expect(exitCode).toBe(1);
    expect(stderr).toContain("not found");
  });
});

// ─── CLI integration: uninstall lock-entry cleanup (issue #284) ─────────────
//
// Partial uninstall via `-t <provider>` must preserve `.skill-lock.json`
// source-tracking metadata (source, commitHash, ref) when other providers
// still have the skill installed. Full uninstall (no `-t`) still drops the
// entry. The lock entry's `provider` field is repointed when a real-folder
// relocation moved the canonical home, and left as-is otherwise.

describe("CLI integration: uninstall lock-entry cleanup", () => {
  let lockPath: string;

  beforeAll(async () => {
    const { stdout } = await runCLI("config", "path");
    // config path looks like /<home>/.config/agent-skill-manager/config.json
    lockPath = join(dirname(stdout.trim()), ".skill-lock.json");
  });

  async function readLockSkill(name: string) {
    try {
      const raw = await readFile(lockPath, "utf-8");
      const lock = JSON.parse(raw);
      return lock.skills?.[name] ?? null;
    } catch (err: any) {
      if (err.code === "ENOENT") return null;
      throw err;
    }
  }

  test("partial uninstall with -t preserves lock entry when other provider survives", async () => {
    const tmpDir = await mkdtemp(
      join(tmpdir(), "cli-uninstall-lock-preserve-"),
    );
    const skillDir = join(tmpDir, "lock-preserve-skill");
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      `---\nname: lock-preserve-skill\ndescription: A test skill\nversion: 1.0.0\n---\n# lock-preserve-skill\n`,
    );

    try {
      // Install into both providers (two separate real-folder installs)
      const r1 = await runCLI(
        "install",
        skillDir,
        "--yes",
        "--force",
        "--tool",
        "claude",
      );
      expect(r1.exitCode).toBe(0);
      const r2 = await runCLI(
        "install",
        skillDir,
        "--yes",
        "--force",
        "--tool",
        "codex",
      );
      expect(r2.exitCode).toBe(0);

      // Lock entry exists after the second install
      const before = await readLockSkill("lock-preserve-skill");
      expect(before).not.toBeNull();
      const sourceBefore = before.source;
      const installedAtBefore = before.installedAt;

      // Partial uninstall of claude only; codex still installed
      const u = await runCLI(
        "uninstall",
        "lock-preserve-skill",
        "--yes",
        "--tool",
        "claude",
      );
      expect(u.exitCode).toBe(0);

      // Lock entry must still exist and retain source-tracking metadata
      const after = await readLockSkill("lock-preserve-skill");
      expect(after).not.toBeNull();
      expect(after.source).toBe(sourceBefore);
      expect(after.installedAt).toBe(installedAtBefore);
    } finally {
      // Clean up remaining install (codex) — full uninstall drops the entry
      await runCLI("uninstall", "lock-preserve-skill", "--yes");
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("full uninstall (no -t) removes the lock entry", async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), "cli-uninstall-lock-full-"));
    const skillDir = join(tmpDir, "lock-full-uninstall-skill");
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      `---\nname: lock-full-uninstall-skill\ndescription: A test skill\nversion: 1.0.0\n---\n# lock-full-uninstall-skill\n`,
    );

    try {
      const r = await runCLI(
        "install",
        skillDir,
        "--yes",
        "--force",
        "--tool",
        "claude",
      );
      expect(r.exitCode).toBe(0);
      expect(await readLockSkill("lock-full-uninstall-skill")).not.toBeNull();

      const u = await runCLI("uninstall", "lock-full-uninstall-skill", "--yes");
      expect(u.exitCode).toBe(0);

      expect(await readLockSkill("lock-full-uninstall-skill")).toBeNull();
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("partial uninstall with -t removes lock entry when no other providers survive", async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), "cli-uninstall-lock-tonly-"));
    const skillDir = join(tmpDir, "lock-tonly-skill");
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      `---\nname: lock-tonly-skill\ndescription: A test skill\nversion: 1.0.0\n---\n# lock-tonly-skill\n`,
    );

    try {
      // Install only into claude
      const r = await runCLI(
        "install",
        skillDir,
        "--yes",
        "--force",
        "--tool",
        "claude",
      );
      expect(r.exitCode).toBe(0);
      expect(await readLockSkill("lock-tonly-skill")).not.toBeNull();

      // Partial uninstall via -t claude, no other providers — entry must drop
      const u = await runCLI(
        "uninstall",
        "lock-tonly-skill",
        "--yes",
        "--tool",
        "claude",
      );
      expect(u.exitCode).toBe(0);

      expect(await readLockSkill("lock-tonly-skill")).toBeNull();
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});

// ─── CLI integration: uninstall never deletes the source (#1021) ────────────
//
// A provider folder that links to the user's skill collection
// (`.claude/skills -> ../skills`, `~/.claude/skills -> <collection>`) shows
// the collection's skills as installed ones. Main removed the source skill
// and the provider folder link itself, and printed "Done.".

describe.skipIf(process.platform === "win32")(
  "CLI integration: uninstall never removes the source through a linked provider folder (#1021)",
  () => {
    let base: string;
    let home: string;
    let repo: string;

    const writeSkill = async (dir: string, name: string) => {
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "SKILL.md"),
        `---\nname: ${name}\ndescription: "Use when testing. Does a thing."\nlicense: MIT\nmetadata:\n  version: 1.0.0\n---\n\n# ${name}\n\nBody.\n`,
      );
      await writeFile(join(dir, "notes.md"), "notes\n");
    };

    beforeEach(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "asm-1021-un-")));
      home = join(base, "home");
      repo = join(base, "R");
      await mkdir(home);
      await mkdir(join(repo, ".git", "objects"), { recursive: true });
      await writeFile(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
      await writeSkill(join(repo, "skills", "w4"), "w4");
    });

    afterEach(async () => {
      await rm(base, { recursive: true, force: true });
    });

    const asm = (...args: string[]) =>
      runCliInProcess(args, { cwd: repo, env: { HOME: home } });

    const expectRefused = (res: {
      exitCode: number;
      stdout: string;
      stderr: string;
    }) => {
      expect(res.exitCode).toBe(1);
      expect(res.stderr).toContain("w4");
      expect(res.stderr).toMatch(/linked folder/);
      expect(res.stderr).toContain("Nothing was removed");
      expect(res.stdout + res.stderr).not.toContain("Done.");
      expect(res.stdout + res.stderr).not.toContain("Removed");
    };

    test("project layout (.claude/skills -> ../skills): refused, exit 1, the source and the link are byte-identical", async () => {
      await mkdir(join(repo, ".claude"));
      await symlink("../skills", join(repo, ".claude", "skills"));
      const before = await snapshotTree(repo);
      expectRefused(
        await asm("uninstall", "w4", "-p", "claude", "-s", "project", "-y"),
      );
      expect(await snapshotTree(repo)).toEqual(before);
      expect(await readlink(join(repo, ".claude", "skills"))).toBe("../skills");
    });

    test("project layout without -p or -s: refused as a whole, nothing else is removed either", async () => {
      await mkdir(join(repo, ".claude"));
      await symlink("../skills", join(repo, ".claude", "skills"));
      // A real copy of the same skill elsewhere is kept too: nothing runs.
      await writeSkill(join(home, ".codex", "skills", "w4"), "w4");
      const before = await snapshotTree(repo);
      const copyBefore = await snapshotTree(join(home, ".codex", "skills"));
      expectRefused(await asm("uninstall", "w4", "-y"));
      expect(await snapshotTree(repo)).toEqual(before);
      expect(await snapshotTree(join(home, ".codex", "skills"))).toEqual(
        copyBefore,
      );
    });

    test("global layout (~/.claude/skills -> collection): refused, exit 1, the source and the link are byte-identical", async () => {
      await mkdir(join(home, ".claude"));
      await symlink(join(repo, "skills"), join(home, ".claude", "skills"));
      const before = await snapshotTree(repo);
      expectRefused(
        await asm("uninstall", "w4", "-p", "claude", "-s", "global", "-y"),
      );
      expect(await snapshotTree(repo)).toEqual(before);
      expect(await readlink(join(home, ".claude", "skills"))).toBe(
        join(repo, "skills"),
      );
    });

    test("normal layout: an installed copy is still removed, the source is untouched", async () => {
      const before = await snapshotTree(repo);
      const inst = await asm("install", "./skills/w4", "-p", "claude", "-y");
      expect(inst.exitCode).toBe(0);
      const copy = join(home, ".claude", "skills", "w4");
      expect((await lstat(copy)).isDirectory()).toBe(true);
      const res = await asm("uninstall", "w4", "-p", "claude", "-y");
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain("Done.");
      await expect(lstat(copy)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await snapshotTree(repo)).toEqual(before);
    });

    test("normal layout: a link made by asm link is unlinked, the source is untouched", async () => {
      const before = await snapshotTree(repo);
      const link = await asm("link", "./skills/w4", "-p", "claude");
      expect(link.exitCode).toBe(0);
      const path = join(home, ".claude", "skills", "w4");
      expect((await lstat(path)).isSymbolicLink()).toBe(true);
      const res = await asm("uninstall", "w4", "-p", "claude", "-y");
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain("Removed symlink");
      await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await snapshotTree(repo)).toEqual(before);
    });

    test("a linked provider folder (dotfiles): a copy asm installed there is removed, the folder link is kept", async () => {
      // ~/.claude/skills -> ~/dotfiles/skills; the skill comes from elsewhere.
      const dotfiles = join(base, "dotfiles", "skills");
      await mkdir(dotfiles, { recursive: true });
      await mkdir(join(home, ".claude"));
      await symlink(dotfiles, join(home, ".claude", "skills"));
      const before = await snapshotTree(repo);
      const inst = await asm("install", "./skills/w4", "-p", "claude", "-y");
      expect(inst.exitCode).toBe(0);
      expect((await lstat(join(dotfiles, "w4"))).isDirectory()).toBe(true);
      const res = await asm("uninstall", "w4", "-p", "claude", "-y");
      expect(res.exitCode).toBe(0);
      await expect(lstat(join(dotfiles, "w4"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      // The now-empty provider folder link is the user's: never removed.
      expect(await readlink(join(home, ".claude", "skills"))).toBe(dotfiles);
      expect((await lstat(dotfiles)).isDirectory()).toBe(true);
      expect(await snapshotTree(repo)).toEqual(before);
    });

    test("a copy asm installed before the provider folder was linked to the collection is not taken for the source's owner", async () => {
      // The lock still names ~/.claude/skills/w4, but that path now leads
      // into the collection: removing it would delete the source. The copy
      // came from elsewhere (as from GitHub), so no recorded source matches.
      await writeSkill(join(base, "upstream", "w4"), "w4");
      const inst = await asm(
        "install",
        join(base, "upstream", "w4"),
        "-p",
        "claude",
        "-y",
      );
      expect(inst.exitCode).toBe(0);
      await rm(join(home, ".claude", "skills"), { recursive: true });
      await symlink(join(repo, "skills"), join(home, ".claude", "skills"));
      const before = await snapshotTree(repo);
      expectRefused(await asm("uninstall", "w4", "-p", "claude", "-y"));
      expect(await snapshotTree(repo)).toEqual(before);
    });

    test("a folder inside a recorded local source (a repo-root skill) is still removed", async () => {
      // R is itself a skill installed globally from "."; a project skill
      // installed into R/.claude/skills sits inside that source.
      await writeSkill(repo, "rootskill");
      await writeSkill(join(base, "other", "x"), "x");
      const g = await asm("install", ".", "-p", "claude", "-s", "global", "-y");
      expect(g.exitCode).toBe(0);
      const p = await asm(
        "install",
        join(base, "other", "x"),
        "-p",
        "claude",
        "-s",
        "project",
        "-y",
      );
      expect(p.exitCode).toBe(0);
      const copy = join(repo, ".claude", "skills", "x");
      expect((await lstat(copy)).isDirectory()).toBe(true);
      const res = await asm(
        "uninstall",
        "x",
        "-p",
        "claude",
        "-s",
        "project",
        "-y",
      );
      expect(res.exitCode).toBe(0);
      await expect(lstat(copy)).rejects.toMatchObject({ code: "ENOENT" });
    });

    test("a linked provider folder: a skill asm did not install there is refused", async () => {
      const dotfiles = join(base, "dotfiles", "skills");
      await writeSkill(join(dotfiles, "w4"), "w4");
      await mkdir(join(home, ".claude"));
      await symlink(dotfiles, join(home, ".claude", "skills"));
      const before = await snapshotTree(join(base, "dotfiles"));
      expectRefused(await asm("uninstall", "w4", "-p", "claude", "-y"));
      expect(await snapshotTree(join(base, "dotfiles"))).toEqual(before);
    });
  },
);
