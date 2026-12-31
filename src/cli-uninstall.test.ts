import {
  describe,
  test,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { spawnSync } from "child_process";
import { join, dirname } from "path";
import {
  chmod,
  cp,
  mkdtemp,
  rm,
  writeFile,
  mkdir,
  readdir,
  readFile,
  lstat,
  readlink,
  realpath,
  rename,
  symlink,
} from "fs/promises";
import { tmpdir } from "os";
import { runCLI, runCliInProcess } from "./cli-test-harness";
import { snapshotTree } from "./utils/test-tree-snapshot";

// A hook run just before `removeLockEntryIf` takes the lock-file lock, to
// stage an `asm install` that lands between uninstall's first look at a
// stale entry and its removal (#1021). Everything else passes through.
const lockHooks = vi.hoisted(() => ({
  beforeRemoveIf: null as null | (() => Promise<void>),
}));
vi.mock("./utils/lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/lock")>();
  return {
    ...actual,
    removeLockEntryIf: async (
      ...args: Parameters<typeof actual.removeLockEntryIf>
    ) => {
      await lockHooks.beforeRemoveIf?.();
      return actual.removeLockEntryIf(...args);
    },
  };
});

// A hook run just before the removal starts, to stage a folder that appears
// after the scan (#1059). Everything else passes through.
const uninstallerHooks = vi.hoisted(() => ({
  beforeRemoval: null as null | (() => Promise<void>),
}));
vi.mock("./uninstaller", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./uninstaller")>();
  return {
    ...actual,
    executeRemoval: async (
      ...args: Parameters<typeof actual.executeRemoval>
    ) => {
      await uninstallerHooks.beforeRemoval?.();
      return actual.executeRemoval(...args);
    },
  };
});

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
      lockHooks.beforeRemoveIf = null;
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
      expect(res.stderr).toMatch(/is reached through the linked folder .* -> /);
      expect(res.stderr).toContain("really lives at");
      expect(res.stderr).toContain(
        "asm does not delete folders reached through a link",
      );
      expect(res.stderr).toContain("Nothing was removed");
      expect(res.stderr).not.toContain("the skill's source");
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

    test("a linked provider folder (dotfiles): even a copy asm installed there is refused, and the copy and the folder link are kept", async () => {
      // Decided for #1021: asm never deletes a real folder reached through a
      // link, whatever the lock says. The user deletes it by hand.
      const dotfiles = join(base, "dotfiles", "skills");
      await mkdir(dotfiles, { recursive: true });
      await mkdir(join(home, ".claude"));
      await symlink(dotfiles, join(home, ".claude", "skills"));
      const inst = await asm("install", "./skills/w4", "-p", "claude", "-y");
      expect(inst.exitCode).toBe(0);
      const before = await snapshotTree(join(base, "dotfiles"));
      const res = await asm("uninstall", "w4", "-p", "claude", "-y");
      expectRefused(res);
      expect(res.stderr).toContain(`really lives at ${join(dotfiles, "w4")}`);
      expect(await snapshotTree(join(base, "dotfiles"))).toEqual(before);
      expect(await readlink(join(home, ".claude", "skills"))).toBe(dotfiles);
    });

    test("a copy asm installed before the provider folder was linked to the collection is refused", async () => {
      // The lock still names ~/.claude/skills/w4, but that path now leads
      // into the collection: removing it would delete the source.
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

    test("a lock entry naming the source as asm's own (a pre-fix targetRealPath) is ignored: still refused", async () => {
      await mkdir(join(home, ".claude"));
      await symlink(join(repo, "skills"), join(home, ".claude", "skills"));
      const cfg = dirname((await asm("config", "path")).stdout.trim());
      await mkdir(cfg, { recursive: true });
      await writeFile(
        join(cfg, ".skill-lock.json"),
        JSON.stringify({
          version: 1,
          skills: {
            w4: {
              source: "github:x/y",
              commitHash: "abc",
              ref: "main",
              installedAt: "2026-01-01T00:00:00Z",
              provider: "claude",
              scope: "global",
              targetDir: join(home, ".claude", "skills", "w4"),
              targetRealPath: join(repo, "skills", "w4"),
              sourceType: "github",
            },
          },
        }),
      );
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

    test("a link chain (~/.claude/skills -> ../mid -> collection): refused, every link kept", async () => {
      await mkdir(join(home, ".claude"));
      await symlink(join(repo, "skills"), join(home, "mid"));
      await symlink("../mid", join(home, ".claude", "skills"));
      const before = await snapshotTree(repo);
      expectRefused(await asm("uninstall", "w4", "-p", "claude", "-y"));
      expect(await snapshotTree(repo)).toEqual(before);
      expect(await readlink(join(home, ".claude", "skills"))).toBe("../mid");
      expect(await readlink(join(home, "mid"))).toBe(join(repo, "skills"));
    });

    test("a provider linked to the source's parent (~/.claude -> R/dot): refused, the link kept", async () => {
      await writeSkill(join(repo, "dot", "skills", "w4"), "w4");
      await symlink(join(repo, "dot"), join(home, ".claude"));
      const before = await snapshotTree(repo);
      const res = await asm(
        "uninstall",
        "w4",
        "-p",
        "claude",
        "-s",
        "global",
        "-y",
      );
      expectRefused(res);
      expect(res.stderr).toContain(
        `the linked folder ${join(home, ".claude")} -> ${join(repo, "dot")}`,
      );
      expect(await snapshotTree(repo)).toEqual(before);
      expect(await readlink(join(home, ".claude"))).toBe(join(repo, "dot"));
    });

    test("X1: a provider path outside HOME and the project, below a linked folder, is refused", async () => {
      // claude's global path set to <base>/ext/skills, with <base>/ext -> <base>/coll.
      await writeSkill(join(base, "coll", "skills", "w4"), "w4");
      await symlink(join(base, "coll"), join(base, "ext"));
      const cfgPath = (await asm("config", "path")).stdout.trim();
      expect((await asm("list", "--json")).exitCode).toBe(0);
      const cfg = JSON.parse(await readFile(cfgPath, "utf-8"));
      for (const provider of cfg.providers)
        if (provider.name === "claude")
          provider.global = join(base, "ext", "skills");
      await writeFile(cfgPath, JSON.stringify(cfg, null, 2));
      const before = await snapshotTree(join(base, "coll"));
      expectRefused(
        await asm("uninstall", "w4", "-p", "claude", "-s", "global", "-y"),
      );
      expect(await snapshotTree(join(base, "coll"))).toEqual(before);
      expect(await readlink(join(base, "ext"))).toBe(join(base, "coll"));
    });

    test("an asm link link inside a linked provider folder is unlinked; its target and the folder link are kept", async () => {
      // ~/.claude -> ~/dot/claude (a stow-folded dotfiles repo).
      const dot = join(base, "dot", "claude");
      await mkdir(join(dot, "skills"), { recursive: true });
      await symlink(dot, join(home, ".claude"));
      const before = await snapshotTree(repo);
      const link = await asm("link", "./skills/w4", "-p", "claude");
      expect(link.exitCode).toBe(0);
      expect((await lstat(join(dot, "skills", "w4"))).isSymbolicLink()).toBe(
        true,
      );
      const res = await asm("uninstall", "w4", "-p", "claude", "-y");
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain("Removed symlink");
      await expect(lstat(join(dot, "skills", "w4"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(await snapshotTree(repo)).toEqual(before);
      expect(await readlink(join(home, ".claude"))).toBe(dot);
      // The emptied folder sits behind the link: it is not removed either.
      expect((await lstat(join(dot, "skills"))).isDirectory()).toBe(true);
    });

    // On Windows the current folder keeps the junction it was entered through
    // (`cd ~\.claude\skills; asm uninstall w4`); POSIX getcwd is always the
    // real path, so the logical one is faked. A link that holds the current
    // folder still counts for a global entry.
    const fromCwd = async (cwd: string, args: string[]) => {
      const spy = vi.spyOn(process, "cwd").mockReturnValue(cwd);
      try {
        return await runCliInProcess(args, { env: { HOME: home } });
      } finally {
        spy.mockRestore();
      }
    };

    for (const sub of [[], ["w4"]]) {
      test(`global layout, run from inside the linked folder${sub.length ? " (its w4)" : ""} as on Windows: refused, the source is byte-identical`, async () => {
        await mkdir(join(home, ".claude"));
        await symlink(join(repo, "skills"), join(home, ".claude", "skills"));
        const before = await snapshotTree(repo);
        expectRefused(
          await fromCwd(join(home, ".claude", "skills", ...sub), [
            "uninstall",
            "w4",
            "-y",
          ]),
        );
        expect(await snapshotTree(repo)).toEqual(before);
      });
    }

    test("a project entered through a link (cwd keeps the link, as on Windows): its project copy is still removed", async () => {
      const proj = join(base, "proj");
      const copy = join(proj, ".claude", "skills", "w4");
      await writeSkill(copy, "w4");
      await symlink(proj, join(base, "plink"));
      const before = await snapshotTree(repo);
      const res = await fromCwd(join(base, "plink"), [
        "uninstall",
        "w4",
        "-p",
        "claude",
        "-s",
        "project",
        "-y",
      ]);
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain("Done.");
      await expect(lstat(copy)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await snapshotTree(repo)).toEqual(before);
    });

    test("a refused copy deleted by hand: uninstall forgets its lock entry, exit 0, nothing on disk changes", async () => {
      // ~/.claude -> ~/dot/claude: asm's copy there is refused, the user
      // deletes it as told, and the lock entry must not linger forever.
      const dot = join(base, "dot", "claude");
      await mkdir(join(dot, "skills"), { recursive: true });
      await symlink(dot, join(home, ".claude"));
      expect(
        (await asm("install", "./skills/w4", "-p", "claude", "-y")).exitCode,
      ).toBe(0);
      expectRefused(await asm("uninstall", "w4", "-p", "claude", "-y"));
      await rm(join(dot, "skills", "w4"), { recursive: true });
      const lockFile = join(
        dirname((await asm("config", "path")).stdout.trim()),
        ".skill-lock.json",
      );
      const lockSkills = async () =>
        JSON.parse(await readFile(lockFile, "utf-8")).skills;
      expect(await lockSkills()).toHaveProperty("w4");
      const before = await snapshotTree(base);
      // A filter the entry does not match leaves it alone.
      const other = await asm("uninstall", "w4", "-p", "codex", "-y");
      expect(other.exitCode).toBe(1);
      expect(other.stderr).toContain("not found or nothing to remove");
      expect(await lockSkills()).toHaveProperty("w4");
      const res = await asm("uninstall", "w4", "-p", "claude", "-y");
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain(
        'Skill "w4" is no longer on disk (~/.claude/skills/w4). Removed its lock entry; nothing on disk was changed.',
      );
      expect(await lockSkills()).not.toHaveProperty("w4");
      const noLock = (tree: Record<string, string>) =>
        Object.entries(tree).filter(([k]) => !k.endsWith(".skill-lock.json"));
      expect(noLock(await snapshotTree(base))).toEqual(noLock(before));
      // Run again: nothing left to forget.
      const again = await asm("uninstall", "w4", "-y");
      expect(again.exitCode).toBe(1);
      expect(again.stderr).toContain("not found or nothing to remove");
    });

    // ── The stale-lock cleanup: forget an entry only when its folder is
    // really gone, and only one the filters select. ──
    const lockFile = async () =>
      join(
        dirname((await asm("config", "path")).stdout.trim()),
        ".skill-lock.json",
      );
    const lockSkills = async () =>
      JSON.parse(await readFile(await lockFile(), "utf-8")).skills;
    const globalCopy = () => join(home, ".claude", "skills", "w4");
    /** A global claude install of w4, its copy then deleted by hand. */
    const installThenDelete = async () => {
      expect(
        (await asm("install", "./skills/w4", "-p", "claude", "-y")).exitCode,
      ).toBe(0);
      await rm(globalCopy(), { recursive: true });
      return (await lockSkills()).w4;
    };
    const expectKept = async (
      res: { exitCode: number; stdout: string; stderr: string },
      entry: unknown,
    ) => {
      expect(res.exitCode).toBe(1);
      expect(res.stderr).not.toContain("Removed its lock entry");
      expect((await lockSkills()).w4).toEqual(entry);
    };

    test('stale lock: an empty folder at the recorded folder is not "gone": exit 1, entry kept, disk unchanged', async () => {
      const entry = await installThenDelete();
      await mkdir(globalCopy());
      const before = await snapshotTree(base);
      const res = await asm("uninstall", "w4", "-y");
      await expectKept(res, entry);
      expect(res.stderr).toContain("not found or nothing to remove");
      expect(await snapshotTree(base)).toEqual(before);
    });

    test("stale lock: a dangling link at the recorded folder is unlinked, its lock entry is removed, exit 0 (#1025)", async () => {
      await installThenDelete();
      await symlink(join(base, "nowhere"), globalCopy());
      const res = await asm("uninstall", "w4", "-y");
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain("(dangling symlink)");
      expect(res.stderr).toContain("Removed symlink");
      await expect(lstat(globalCopy())).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(await lockSkills()).not.toHaveProperty("w4");
    });

    test("stale lock: -s project leaves a global entry alone; -s global forgets it", async () => {
      const entry = await installThenDelete();
      const res = await asm("uninstall", "w4", "-s", "project", "-y");
      await expectKept(res, entry);
      expect(res.stderr).toContain("not found or nothing to remove");
      const ok = await asm("uninstall", "w4", "-s", "global", "-y");
      expect(ok.exitCode).toBe(0);
      expect(ok.stderr).toContain("Removed its lock entry");
      expect(await lockSkills()).not.toHaveProperty("w4");
    });

    test.skipIf(process.getuid?.() === 0)(
      'stale lock: an unreadable parent (mode 000) is not "gone": exit 1, the error shown, entry and copy kept',
      async () => {
        expect(
          (await asm("install", "./skills/w4", "-p", "claude", "-y")).exitCode,
        ).toBe(0);
        const entry = (await lockSkills()).w4;
        const parent = join(home, ".claude", "skills");
        await chmod(parent, 0o000);
        let res;
        try {
          res = await asm("uninstall", "w4", "-y");
        } finally {
          await chmod(parent, 0o755);
        }
        await expectKept(res, entry);
        expect(res.stderr).toContain(
          'Could not check whether skill "w4" is still on disk (~/.claude/skills/w4): ',
        );
        expect(res.stderr).toContain("EACCES");
        expect(res.stderr).toContain(
          "Kept its lock entry; nothing was changed.",
        );
        expect((await lstat(join(globalCopy(), "SKILL.md"))).isFile()).toBe(
          true,
        );
      },
    );

    // Hooks run inside the uninstall run: no nested CLI call (it would undo
    // the harness's process.exit stub), so the lock path is resolved first.
    let racedLockFile = "";
    for (const [what, race] of [
      [
        "rewrote the lock entry",
        async () => {
          const file = racedLockFile;
          const lock = JSON.parse(await readFile(file, "utf-8"));
          lock.skills.w4.installedAt = "2099-01-01T00:00:00.000Z";
          await writeFile(file, JSON.stringify(lock, null, 2));
        },
      ],
      ["put the folder back", () => writeSkill(globalCopy(), "w4")],
    ] as const) {
      test(`stale lock: an install that ${what} between the check and the removal keeps the entry`, async () => {
        await installThenDelete();
        racedLockFile = await lockFile();
        lockHooks.beforeRemoveIf = race;
        const res = await asm("uninstall", "w4", "-y");
        lockHooks.beforeRemoveIf = null;
        const now = (await lockSkills()).w4;
        await expectKept(res, now);
        expect(now).toBeDefined();
        expect(res.stderr).toContain(
          'Skill "w4" changed while asm was checking it (installed again?). Kept its lock entry; nothing was changed.',
        );
      });
    }

    test("stale lock: an older project entry without targetDir is never resolved against the current folder", async () => {
      const proj = join(base, "proj");
      const work = join(base, "work");
      await mkdir(proj);
      await mkdir(work);
      const inst = await runCliInProcess(
        [
          "install",
          join(repo, "skills", "w4"),
          "-p",
          "claude",
          "-s",
          "project",
          "-y",
        ],
        { cwd: proj, env: { HOME: home } },
      );
      expect(inst.exitCode).toBe(0);
      // A lock written before targetDir existed (c6dd9fd).
      const file = await lockFile();
      const lock = JSON.parse(await readFile(file, "utf-8"));
      expect(lock.skills.w4.scope).toBe("project");
      delete lock.skills.w4.targetDir;
      await writeFile(file, JSON.stringify(lock, null, 2));
      const entry = lock.skills.w4;
      const before = await snapshotTree(base);
      const res = await runCliInProcess(["uninstall", "w4", "-y"], {
        cwd: work,
        env: { HOME: home },
      });
      await expectKept(res, entry);
      expect(res.stderr).toContain(
        "can't tell where it was installed. Kept its lock entry; nothing was changed.",
      );
      expect(res.stderr).toContain(
        'If it is still installed, run "asm uninstall w4" from that project\'s folder. If it is gone, delete the "w4" entry from ',
      );
      expect(res.stderr).not.toContain(work);
      expect(await snapshotTree(base)).toEqual(before);
    });

    test("HOME itself under a link: a normal copy is still removed (folders holding HOME are not counted)", async () => {
      const realHome = join(base, "realhome");
      await mkdir(realHome);
      const linkedHome = join(base, "linkhome");
      await symlink(realHome, linkedHome);
      const run = (...args: string[]) =>
        runCliInProcess(args, { cwd: repo, env: { HOME: linkedHome } });
      expect(
        (await run("install", "./skills/w4", "-p", "claude", "-y")).exitCode,
      ).toBe(0);
      const copy = join(realHome, ".claude", "skills", "w4");
      expect((await lstat(copy)).isDirectory()).toBe(true);
      const res = await run("uninstall", "w4", "-p", "claude", "-y");
      expect(res.exitCode).toBe(0);
      await expect(lstat(copy)).rejects.toMatchObject({ code: "ENOENT" });
    });

    for (const scope of ["global", "project"]) {
      test(`normal layout: -p all (${scope}) still uninstalls the copy and every link`, async () => {
        const before = await snapshotTree(join(repo, "skills"));
        const inst = await asm(
          "install",
          "./skills/w4",
          "-p",
          "all",
          "--all-enabled",
          "-s",
          scope,
          "-y",
        );
        expect(inst.exitCode).toBe(0);
        const root = scope === "global" ? home : repo;
        const copy = join(root, ".agents", "skills", "w4");
        const link = join(root, ".claude", "skills", "w4");
        expect((await lstat(copy)).isDirectory()).toBe(true);
        expect((await lstat(link)).isSymbolicLink()).toBe(true);
        const res = await asm("uninstall", "w4", "-s", scope, "-y");
        expect(res.exitCode).toBe(0);
        await expect(lstat(copy)).rejects.toMatchObject({ code: "ENOENT" });
        await expect(lstat(link)).rejects.toMatchObject({ code: "ENOENT" });
        expect(await snapshotTree(join(repo, "skills"))).toEqual(before);
      });
    }

    // ── Dangling links left after moving/deleting a linked source (#1025) ──

    test("asm link then moving the source: uninstall unlinks only the dangling link and exits 0 (#1025)", async () => {
      const link = await asm("link", "./skills/w4", "-p", "claude");
      expect(link.exitCode).toBe(0);
      const linkPath = join(home, ".claude", "skills", "w4");
      expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);

      const moved = join(repo, "skills", "w4.moved");
      await rename(join(repo, "skills", "w4"), moved);
      const movedBefore = await snapshotTree(moved);

      const res = await asm("uninstall", "w4", "-y");
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain("(dangling symlink)");
      expect(res.stderr).toContain("Removed symlink");
      expect(res.stderr).toContain("Done.");
      await expect(lstat(linkPath)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await snapshotTree(moved)).toEqual(movedBefore);
    });

    test("dangling link respects -p and -s filters and non-interactive confirmation (#1025)", async () => {
      expect((await asm("link", "./skills/w4", "-p", "claude")).exitCode).toBe(
        0,
      );
      await rename(
        join(repo, "skills", "w4"),
        join(repo, "skills", "w4.moved"),
      );
      const linkPath = join(home, ".claude", "skills", "w4");

      // Wrong provider or scope must not touch the dangling link.
      const wrongProvider = await asm("uninstall", "w4", "-p", "codex", "-y");
      expect(wrongProvider.exitCode).toBe(1);
      expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);

      const wrongScope = await asm("uninstall", "w4", "-s", "project", "-y");
      expect(wrongScope.exitCode).toBe(1);
      expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);

      // Without -y in non-interactive mode: refuses with exit 2 and keeps the link.
      const noYes = await asm("uninstall", "w4", "-p", "claude");
      expect(noYes.exitCode).toBe(2);
      expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);

      // Matching filters with -y unlinks only the link.
      const ok = await asm(
        "uninstall",
        "w4",
        "-p",
        "claude",
        "-s",
        "global",
        "-y",
      );
      expect(ok.exitCode).toBe(0);
      await expect(lstat(linkPath)).rejects.toMatchObject({ code: "ENOENT" });
    });

    test("dangling link inside a linked provider folder is unlinked; folder link stays intact (#1025)", async () => {
      const dot = join(base, "dot", "claude");
      await mkdir(join(dot, "skills"), { recursive: true });
      await symlink(dot, join(home, ".claude"));
      expect((await asm("link", "./skills/w4", "-p", "claude")).exitCode).toBe(
        0,
      );
      await rename(
        join(repo, "skills", "w4"),
        join(repo, "skills", "w4.moved"),
      );
      const linkPath = join(dot, "skills", "w4");
      expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);

      const res = await asm("uninstall", "w4", "-p", "claude", "-y");
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain("Removed symlink");
      await expect(lstat(linkPath)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readlink(join(home, ".claude"))).toBe(dot);
      expect((await lstat(join(dot, "skills"))).isDirectory()).toBe(true);
    });

    test("partial uninstall of a dangling link keeps a surviving valid install and its lock entry (#1025)", async () => {
      expect(
        (await asm("install", "./skills/w4", "-p", "codex", "-y")).exitCode,
      ).toBe(0);
      await mkdir(join(home, ".claude", "skills"), { recursive: true });
      const danglingPath = join(home, ".claude", "skills", "w4");
      await symlink(join(base, "missing-source"), danglingPath);

      const res = await asm("uninstall", "w4", "-p", "claude", "-y");
      expect(res.exitCode).toBe(0);
      await expect(lstat(danglingPath)).rejects.toMatchObject({
        code: "ENOENT",
      });
      // Codex copy and lock entry survive untouched.
      expect(
        (await lstat(join(home, ".codex", "skills", "w4"))).isDirectory(),
      ).toBe(true);
      expect(await lockSkills()).toHaveProperty("w4");
    });

    test("removing another tool keeps a disabled tool's dangling link discoverable", async () => {
      const entry = await installThenDelete();
      await symlink(join(base, "moved"), globalCopy());
      const cfgPath = (await asm("config", "path")).stdout.trim();
      await asm("list", "--json");
      const cfg = JSON.parse(await readFile(cfgPath, "utf-8"));
      for (const provider of cfg.providers) {
        if (provider.name === "claude") provider.enabled = false;
      }
      await writeFile(cfgPath, JSON.stringify(cfg));
      await writeSkill(join(home, ".codex", "skills", "w4"), "w4");

      expect((await asm("uninstall", "w4", "-p", "codex", "-y")).exitCode).toBe(
        0,
      );
      expect((await lockSkills()).w4).toEqual(entry);
      expect((await lstat(globalCopy())).isSymbolicLink()).toBe(true);
      expect(
        (await asm("uninstall", "w4", "-p", "claude", "-y")).exitCode,
      ).toBe(0);
      await expect(lstat(globalCopy())).rejects.toMatchObject({
        code: "ENOENT",
      });
    });

    const danglingProjectLink = async () => {
      const install = await asm(
        "install",
        "./skills/w4",
        "-p",
        "claude",
        "-s",
        "project",
        "-y",
      );
      expect(install.exitCode).toBe(0);
      const link = join(repo, ".claude", "skills", "w4");
      await rm(link, { recursive: true });
      await symlink(join(base, "moved"), link);
      return link;
    };

    test("a project-scoped uninstall leaves a different project's dangling link alone", async () => {
      const link = await danglingProjectLink();
      const entry = (await lockSkills()).w4;
      const other = join(base, "other");
      await mkdir(other);
      const res = await runCliInProcess(
        ["uninstall", "w4", "-s", "project", "-y"],
        {
          cwd: other,
          env: { HOME: home },
        },
      );
      await expectKept(res, entry);
      expect((await lstat(link)).isSymbolicLink()).toBe(true);
    });

    test("a project folder now pointing at the global folder cannot remove its dangling link", async () => {
      const link = await danglingProjectLink();
      const entry = (await lockSkills()).w4;
      await mkdir(dirname(globalCopy()), { recursive: true });
      await rename(link, globalCopy());
      await rm(dirname(link), { recursive: true });
      await symlink(dirname(globalCopy()), dirname(link));

      const res = await asm("uninstall", "w4", "-s", "project", "-y");
      await expectKept(res, entry);
      expect((await lstat(globalCopy())).isSymbolicLink()).toBe(true);
    });

    test("relocating a global copy does not preserve the removed project link's lock", async () => {
      const link = await danglingProjectLink();
      await writeSkill(globalCopy(), "w4");
      const codex = join(home, ".codex", "skills", "w4");
      await mkdir(dirname(codex), { recursive: true });
      await symlink(globalCopy(), codex);

      const res = await asm("uninstall", "w4", "-p", "claude", "-y");
      expect(res.exitCode).toBe(0);
      expect((await lstat(codex)).isDirectory()).toBe(true);
      await expect(lstat(link)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await lockSkills()).not.toHaveProperty("w4");
    });

    test("dangling link recorded in lock for a disabled provider is still found and unlinked (#1025)", async () => {
      await installThenDelete();
      await symlink(join(base, "nowhere"), globalCopy());
      const cfgPath = (await asm("config", "path")).stdout.trim();
      expect((await asm("list", "--json")).exitCode).toBe(0);
      const cfg = JSON.parse(await readFile(cfgPath, "utf-8"));
      for (const provider of cfg.providers) {
        if (provider.name === "claude") provider.enabled = false;
      }
      await writeFile(cfgPath, JSON.stringify(cfg, null, 2));

      const res = await asm("uninstall", "w4", "-y");
      expect(res.exitCode).toBe(0);
      await expect(lstat(globalCopy())).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(await readdir(dirname(globalCopy()))).toEqual([]);
      expect(await lockSkills()).not.toHaveProperty("w4");
    });

    test.skipIf(process.getuid?.() === 0)(
      "retains lock entry and exits non-zero when unlinking a dangling symlink fails (#1025)",
      async () => {
        await installThenDelete();
        await symlink(join(base, "nowhere"), globalCopy());
        const skillsDir = dirname(globalCopy());
        await chmod(skillsDir, 0o555);
        try {
          const res = await asm("uninstall", "w4", "-y");
          expect(res.exitCode).toBe(1);
          expect(res.stderr).toContain("Failed to remove");
          expect(res.stderr).toContain("Uninstall incomplete");
          expect(res.stderr).not.toContain("Done.");
          expect((await lstat(globalCopy())).isSymbolicLink()).toBe(true);
          expect(await lockSkills()).toHaveProperty("w4");
        } finally {
          await chmod(skillsDir, 0o755);
        }
      },
    );

    test.skipIf(process.getuid?.() === 0)(
      "records completed provider relocation even when another dangling target fails to unlink (#1025)",
      async () => {
        expect(
          (await asm("install", "./skills/w4", "-p", "claude", "-y")).exitCode,
        ).toBe(0);
        const claudeGlobal = join(home, ".claude", "skills", "w4");
        const codexGlobal = join(home, ".codex", "skills", "w4");
        await mkdir(dirname(codexGlobal), { recursive: true });
        await symlink(claudeGlobal, codexGlobal);

        const projectClaudeSkills = join(repo, ".claude", "skills");
        const projectDangling = join(projectClaudeSkills, "w4");
        await mkdir(projectClaudeSkills, { recursive: true });
        await symlink(join(base, "missing-source"), projectDangling);
        await chmod(projectClaudeSkills, 0o555);

        try {
          const res = await asm("uninstall", "w4", "-p", "claude", "-y");
          expect(res.exitCode).toBe(1);
          expect(res.stderr).toContain("Relocated real folder");
          expect(res.stderr).toContain("Failed to remove");
          expect(res.stderr).toContain("Uninstall incomplete");
          expect(res.stderr).not.toContain("Done.");

          await expect(lstat(claudeGlobal)).rejects.toMatchObject({
            code: "ENOENT",
          });
          expect((await lstat(codexGlobal)).isDirectory()).toBe(true);
          expect((await lstat(projectDangling)).isSymbolicLink()).toBe(true);

          const locks = await lockSkills();
          expect(locks).toHaveProperty("w4");
          expect(locks.w4.provider).toBe("codex");
        } finally {
          await chmod(projectClaudeSkills, 0o755);
        }

        // Retrying after permissions are restored finishes cleanup and keeps
        // the relocated codex install and lock entry intact.
        const retry = await asm("uninstall", "w4", "-p", "claude", "-y");
        expect(retry.exitCode).toBe(0);
        expect(retry.stderr).toContain("Done.");
        await expect(lstat(projectDangling)).rejects.toMatchObject({
          code: "ENOENT",
        });
        expect((await lstat(codexGlobal)).isDirectory()).toBe(true);
        expect((await lockSkills()).w4.provider).toBe("codex");
      },
    );

    test("scope-filtered uninstall of a project dangling link preserves a global live install's lock entry (#1025)", async () => {
      expect(
        (
          await asm(
            "install",
            "./skills/w4",
            "-p",
            "claude",
            "-s",
            "global",
            "-y",
          )
        ).exitCode,
      ).toBe(0);
      const entryBefore = (await lockSkills()).w4;
      expect(entryBefore).toBeDefined();

      const projectClaudeSkills = join(repo, ".claude", "skills");
      const projectDangling = join(projectClaudeSkills, "w4");
      await mkdir(projectClaudeSkills, { recursive: true });
      await symlink(join(base, "missing-source"), projectDangling);

      const res = await asm("uninstall", "w4", "-s", "project", "-y");
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain("Done.");
      await expect(lstat(projectDangling)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect((await lstat(globalCopy())).isDirectory()).toBe(true);
      expect((await lockSkills()).w4).toEqual(entryBefore);
    });

    test.skipIf(process.getuid?.() === 0)(
      "unreadable lock file warns but does not block uninstalling a known disk target (#1025)",
      async () => {
        expect(
          (await asm("install", "./skills/w4", "-p", "claude", "-y")).exitCode,
        ).toBe(0);
        const file = await lockFile();
        await chmod(file, 0o000);
        let res;
        try {
          res = await asm("uninstall", "w4", "-y");
        } finally {
          await chmod(file, 0o644);
        }
        expect(res.exitCode).toBe(0);
        expect(res.stderr).toContain("Warning: could not read lock file");
        expect(res.stderr).toContain("Done.");
        await expect(lstat(globalCopy())).rejects.toMatchObject({
          code: "ENOENT",
        });
      },
    );

    test("partial uninstall removing the lock's provider copy drops the lock entry so asm update never overwrites a hand-written copy in another tool (#1025)", async () => {
      // Offline bare git repo standing in for github:acme/skills.
      const work = join(base, "upstream-work");
      const bare = join(base, "skills.git");
      const runGit = (...args: string[]) => {
        const r = spawnSync(
          "git",
          [
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "-c",
            "maintenance.auto=false",
            "-c",
            "gc.auto=0",
            ...args,
          ],
          { cwd: work, encoding: "utf8" },
        );
        if (r.status !== 0) throw new Error(r.stderr);
        return r.stdout.trim();
      };
      await mkdir(join(work, "skills", "w4"), { recursive: true });
      await writeFile(
        join(work, "skills", "w4", "SKILL.md"),
        `---\nname: w4\ndescription: "Upstream skill w4."\nmetadata:\n  version: 1.0.0\n---\n# upstream v1\n`,
      );
      runGit("init", "-q", "-b", "main");
      expect(
        spawnSync("git", ["init", "-q", "--bare", bare], { encoding: "utf8" })
          .status,
      ).toBe(0);
      runGit("add", "-A");
      runGit("commit", "-qm", "v1");
      runGit("push", "-q", bare, "HEAD:refs/heads/main");
      const v1 = runGit("rev-parse", "HEAD");

      await writeFile(
        join(home, ".gitconfig"),
        `[url "file://${bare}"]\n\tinsteadOf = https://github.com/acme/skills.git\n\tinsteadOf = https://github.com/acme/skills\n`,
      );

      // Install v1 in claude and record its lock entry.
      await mkdir(dirname(globalCopy()), { recursive: true });
      await cp(join(work, "skills", "w4"), globalCopy(), { recursive: true });
      const file = await lockFile();
      await mkdir(dirname(file), { recursive: true });
      await writeFile(
        file,
        JSON.stringify(
          {
            version: 1,
            skills: {
              w4: {
                source: "github:acme/skills",
                commitHash: v1,
                ref: "main",
                installedAt: "2026-11-01T00:00:00.000Z",
                provider: "claude",
                scope: "global",
                skillPath: "skills/w4",
                targetDir: globalCopy(),
                sourceType: "github",
              },
            },
          },
          null,
          2,
        ),
      );

      // Hand-written codex copy with the same name but different content.
      const codexGlobal = join(home, ".codex", "skills", "w4");
      await mkdir(codexGlobal, { recursive: true });
      await writeFile(
        join(codexGlobal, "SKILL.md"),
        `---\nname: w4\ndescription: "Hand-written codex skill."\nmetadata:\n  version: 9.9.9\n---\n# hand-written codex\n`,
      );
      await writeFile(
        join(codexGlobal, "handwritten.md"),
        "hand-written notes\n",
      );
      const codexBefore = await snapshotTree(codexGlobal);

      // Publish v2 upstream so a repointed lock entry would overwrite codex.
      await writeFile(
        join(work, "skills", "w4", "SKILL.md"),
        `---\nname: w4\ndescription: "Upstream skill w4."\nmetadata:\n  version: 2.0.0\n---\n# upstream v2\n`,
      );
      runGit("add", "-A");
      runGit("commit", "-qm", "v2");
      runGit("push", "-q", bare, "HEAD:refs/heads/main");

      // Uninstall claude's copy: lock must drop, not repoint to codex.
      const res = await asm("uninstall", "w4", "-p", "claude", "-y");
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain("Done.");
      await expect(lstat(globalCopy())).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(await lockSkills()).not.toHaveProperty("w4");
      expect(await snapshotTree(codexGlobal)).toEqual(codexBefore);

      // Subsequent `asm update w4` must leave the hand-written codex copy untouched.
      await asm("update", "w4", "--yes");
      expect(await snapshotTree(codexGlobal)).toEqual(codexBefore);
    });

    test("partial uninstall removing a dangling link at the lock's provider drops the lock entry and leaves a different-content copy in another tool untouched (#1025)", async () => {
      expect(
        (await asm("install", "./skills/w4", "-p", "claude", "-y")).exitCode,
      ).toBe(0);
      expect((await lockSkills()).w4.provider).toBe("claude");

      // Hand-written codex copy with different content.
      const codexGlobal = join(home, ".codex", "skills", "w4");
      await mkdir(codexGlobal, { recursive: true });
      await writeFile(
        join(codexGlobal, "SKILL.md"),
        `---\nname: w4\ndescription: "Hand-written codex skill."\nmetadata:\n  version: 9.9.9\n---\n# hand-written codex\n`,
      );
      await writeFile(join(codexGlobal, "custom.md"), "own codex content\n");
      const codexBefore = await snapshotTree(codexGlobal);

      // Replace the lock's claude copy with a dangling symlink while codex stays live.
      await rm(globalCopy(), { recursive: true, force: true });
      await symlink(join(base, "missing-source"), globalCopy());

      const res = await asm("uninstall", "w4", "-p", "claude", "-y");
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain("Done.");
      await expect(lstat(globalCopy())).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(await lockSkills()).not.toHaveProperty("w4");
      expect(await snapshotTree(codexGlobal)).toEqual(codexBefore);
    });

    test("global relocation preserves an unrelated project lock entry and lets later project uninstall drop it (#1025)", async () => {
      // Global claude install + global codex symlink pointing to it.
      expect(
        (
          await asm(
            "install",
            "./skills/w4",
            "-p",
            "claude",
            "-s",
            "global",
            "-y",
          )
        ).exitCode,
      ).toBe(0);
      const claudeGlobal = join(home, ".claude", "skills", "w4");
      const codexGlobal = join(home, ".codex", "skills", "w4");
      await mkdir(dirname(codexGlobal), { recursive: true });
      await symlink(claudeGlobal, codexGlobal);

      // Project codex install overwrites the lock entry to track the project install.
      expect(
        (
          await asm(
            "install",
            "./skills/w4",
            "-p",
            "codex",
            "-s",
            "project",
            "-y",
          )
        ).exitCode,
      ).toBe(0);
      const projectCodex = join(repo, ".codex", "skills", "w4");
      const projectLockBefore = (await lockSkills()).w4;
      expect(projectLockBefore.scope).toBe("project");
      expect(projectLockBefore.provider).toBe("codex");
      expect(projectLockBefore.targetDir).toBe(projectCodex);

      // Uninstalling global claude relocates global claude -> global codex,
      // and must NOT overwrite the unrelated project lock entry.
      const globalRes = await asm(
        "uninstall",
        "w4",
        "-p",
        "claude",
        "-s",
        "global",
        "-y",
      );
      expect(globalRes.exitCode).toBe(0);
      expect(globalRes.stderr).toContain("Relocated real folder");
      await expect(lstat(claudeGlobal)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect((await lstat(codexGlobal)).isDirectory()).toBe(true);
      expect((await lockSkills()).w4).toEqual(projectLockBefore);

      // A later project-only uninstall removes the project copy AND drops its lock entry.
      const projectRes = await asm("uninstall", "w4", "-s", "project", "-y");
      expect(projectRes.exitCode).toBe(0);
      await expect(lstat(projectCodex)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(await lockSkills()).not.toHaveProperty("w4");
      // Relocated global codex install stays intact.
      expect((await lstat(codexGlobal)).isDirectory()).toBe(true);
    });

    test("cross-scope relocation updates lock provider, targetDir, and scope (#1025)", async () => {
      // Global claude real install tracked in lock + project codex symlink to it.
      expect(
        (
          await asm(
            "install",
            "./skills/w4",
            "-p",
            "claude",
            "-s",
            "global",
            "-y",
          )
        ).exitCode,
      ).toBe(0);
      const claudeGlobal = join(home, ".claude", "skills", "w4");
      const codexProject = join(repo, ".codex", "skills", "w4");
      await mkdir(dirname(codexProject), { recursive: true });
      await symlink(claudeGlobal, codexProject);

      const res = await asm("uninstall", "w4", "-p", "claude", "-y");
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain("Relocated real folder");
      await expect(lstat(claudeGlobal)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect((await lstat(codexProject)).isDirectory()).toBe(true);
      expect((await lstat(codexProject)).isSymbolicLink()).toBe(false);

      const lockAfter = (await lockSkills()).w4;
      expect(lockAfter).toBeDefined();
      expect(lockAfter.provider).toBe("codex");
      expect(lockAfter.scope).toBe("project");
      expect(lockAfter.targetDir).toBe(codexProject);

      // A later -s global uninstall does not touch the relocated project install or lock.
      const globalMiss = await asm("uninstall", "w4", "-s", "global", "-y");
      expect(globalMiss.exitCode).toBe(1);
      expect((await lockSkills()).w4).toEqual(lockAfter);

      // A later -s project uninstall removes both disk copy and lock entry.
      const projectDrop = await asm("uninstall", "w4", "-s", "project", "-y");
      expect(projectDrop.exitCode).toBe(0);
      await expect(lstat(codexProject)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(await lockSkills()).not.toHaveProperty("w4");
    });

    test("legacy project lock entry without targetDir is kept unchanged with warning during project relocation (#1025)", async () => {
      expect(
        (
          await asm(
            "install",
            "./skills/w4",
            "-p",
            "claude",
            "-s",
            "project",
            "-y",
          )
        ).exitCode,
      ).toBe(0);
      const claudeProject = join(repo, ".claude", "skills", "w4");
      const codexProject = join(repo, ".codex", "skills", "w4");
      await mkdir(dirname(codexProject), { recursive: true });
      await symlink(claudeProject, codexProject);

      // Strip targetDir to simulate a legacy lock entry written before targetDir existed.
      const file = await lockFile();
      const lock = JSON.parse(await readFile(file, "utf-8"));
      delete lock.skills.w4.targetDir;
      await writeFile(file, JSON.stringify(lock, null, 2));
      const legacyBefore = lock.skills.w4;

      const res = await asm(
        "uninstall",
        "w4",
        "-p",
        "claude",
        "-s",
        "project",
        "-y",
      );
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain("Relocated real folder");
      expect(res.stderr).toContain(
        "project install from an older asm without targetDir",
      );
      expect(res.stderr).toContain("Kept its lock entry unchanged");
      await expect(lstat(claudeProject)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect((await lstat(codexProject)).isDirectory()).toBe(true);
      expect((await lockSkills()).w4).toEqual(legacyBefore);
    });
  },
);

// ─── CLI integration: uninstall -p keeps other tools' real copies (#1049) ───
//
// `asm uninstall x -p claude` listed every surviving instance for a repoint,
// real folders included, so another tool's own copy was replaced by a link.

describe.skipIf(process.platform === "win32")(
  "CLI integration: uninstall -p never replaces another tool's real copy (#1049)",
  () => {
    let base: string;
    let home: string;
    let proj: string;

    const copyOf = (tool: string) => join(home, tool, "skills", "x");

    const writeCopy = async (tool: string) => {
      await mkdir(copyOf(tool), { recursive: true });
      await writeFile(
        join(copyOf(tool), "SKILL.md"),
        `---\nname: x\ndescription: demo\nversion: 1.0.0\n---\n# x\n`,
      );
      await writeFile(
        join(copyOf(tool), "notes.md"),
        `own content of ${tool}\n`,
      );
    };

    const expectOwnCopy = async (tool: string) => {
      expect((await lstat(copyOf(tool))).isSymbolicLink()).toBe(false);
      expect((await lstat(copyOf(tool))).isDirectory()).toBe(true);
      expect(await readFile(join(copyOf(tool), "notes.md"), "utf-8")).toBe(
        `own content of ${tool}\n`,
      );
    };

    beforeEach(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "asm-1049-un-")));
      home = join(base, "home");
      proj = join(base, "proj");
      await mkdir(home);
      await mkdir(proj);
    });

    afterEach(async () => {
      uninstallerHooks.beforeRemoval = null;
      await rm(base, { recursive: true, force: true });
    });

    const asm = (...args: string[]) =>
      runCliInProcess(args, { cwd: proj, env: { HOME: home } });

    test("three independent real copies: only the claude copy is removed", async () => {
      for (const tool of [".claude", ".codex", ".agents"])
        await writeCopy(tool);

      const res = await asm("uninstall", "x", "-p", "claude", "-y");

      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain("Done.");
      expect(res.stderr).not.toContain("Repointed symlink");
      expect(res.stderr).not.toContain("Real folder relocation");
      expect(res.stderr).not.toContain("Links will be repointed");
      // No AGENTS.md exists in this HOME, so none was cleaned (#1061).
      expect(res.stderr).not.toContain("Cleaned AGENTS.md block");
      await expect(lstat(copyOf(".claude"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expectOwnCopy(".codex");
      await expectOwnCopy(".agents");
    });

    test("a link to the removed copy is still repointed; the other real copy is kept", async () => {
      await writeCopy(".claude");
      await writeCopy(".codex");
      await mkdir(dirname(copyOf(".agents")), { recursive: true });
      await symlink(copyOf(".claude"), copyOf(".agents"));

      const res = await asm("uninstall", "x", "-p", "claude", "-y");

      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain("Repointed symlink");
      // Only links move, so the plan names no folder relocation (#1060).
      expect(res.stderr).not.toContain("Real folder relocation");
      expect(res.stderr).toContain(
        `Links will be repointed to the kept copy: ${copyOf(".codex")} (codex)`,
      );
      await expect(lstat(copyOf(".claude"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expectOwnCopy(".codex");
      expect((await lstat(copyOf(".agents"))).isSymbolicLink()).toBe(true);
      expect(await realpath(copyOf(".agents"))).toBe(copyOf(".codex"));
    });

    test("a link also reached through a linked skills folder at another depth still resolves (#1104)", async () => {
      await writeCopy(".agents");
      await writeCopy(".hermes");
      await mkdir(dirname(copyOf(".claude")), { recursive: true });
      await symlink("../../.agents/skills/x", copyOf(".claude"));
      const opencode = join(home, ".config", "opencode", "skills");
      await mkdir(dirname(opencode), { recursive: true });
      await symlink(dirname(copyOf(".claude")), opencode);

      const res = await asm("uninstall", "x", "-p", "agents", "-y");

      expect(res.exitCode).toBe(0);
      await expect(lstat(copyOf(".agents"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(await realpath(copyOf(".claude"))).toBe(copyOf(".hermes"));
      expect(await realpath(join(opencode, "x"))).toBe(copyOf(".hermes"));
      await expectOwnCopy(".hermes");
    });

    test("a real folder that appears in the relocation slot after the scan: exit 1, both folders kept (#1059)", async () => {
      await writeCopy(".claude");
      await mkdir(dirname(copyOf(".codex")), { recursive: true });
      await symlink(copyOf(".claude"), copyOf(".codex"));
      uninstallerHooks.beforeRemoval = async () => {
        await rm(copyOf(".codex"));
        await writeCopy(".codex");
      };

      const res = await asm("uninstall", "x", "-p", "claude", "-y");

      expect(res.exitCode).toBe(1);
      expect(res.stderr).toContain("Failed to relocate real folder");
      expect(res.stderr).not.toContain("Done.");
      await expectOwnCopy(".claude");
      await expectOwnCopy(".codex");
    });

    test("links only: the real folder still moves to a surviving link's slot", async () => {
      await writeCopy(".claude");
      for (const tool of [".codex", ".agents"]) {
        await mkdir(dirname(copyOf(tool)), { recursive: true });
        await symlink(copyOf(".claude"), copyOf(tool));
      }

      const res = await asm("uninstall", "x", "-p", "claude", "-y");

      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain("Real folder relocation");
      expect(res.stderr).not.toContain("Links will be repointed");
      await expect(lstat(copyOf(".claude"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      const kinds = await Promise.all(
        [".codex", ".agents"].map(async (tool) =>
          (await lstat(copyOf(tool))).isSymbolicLink() ? "link" : "real",
        ),
      );
      expect(kinds.sort()).toEqual(["link", "real"]);
      for (const tool of [".codex", ".agents"]) {
        expect(await readFile(join(copyOf(tool), "notes.md"), "utf-8")).toBe(
          "own content of .claude\n",
        );
      }
    });
  },
);

// ─── CLI integration: uninstall -p keeps a folder another tool links to (#1104) ───
//
// With `~/.codex/skills -> ~/.claude/skills` the scan lists one physical
// folder twice, as a real folder both times. `-p claude` took the codex entry
// for a separate copy and deleted the only one.

describe.skipIf(process.platform === "win32")(
  "CLI integration: uninstall -p keeps a skill another tool reaches through a linked skills folder (#1104)",
  () => {
    let base: string;
    let home: string;
    let proj: string;

    const skillsOf = (tool: string) => join(home, tool, "skills");

    const writeCopy = async (tool: string) => {
      const dir = join(skillsOf(tool), "x");
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "SKILL.md"),
        `---\nname: x\ndescription: demo\nversion: 1.0.0\n---\n# x\n`,
      );
      await writeFile(join(dir, "notes.md"), `own content of ${tool}\n`);
    };

    /** Make `link`, with its parent folders, a link to `target`. */
    const linkTo = async (target: string, link: string) => {
      await mkdir(dirname(link), { recursive: true });
      await symlink(target, link);
    };

    beforeEach(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "asm-1104-un-")));
      home = join(base, "home");
      proj = join(base, "proj");
      await mkdir(home);
      await mkdir(proj);
      await writeCopy(".claude");
    });

    afterEach(async () => {
      await rm(base, { recursive: true, force: true });
    });

    const asm = (...args: string[]) =>
      runCliInProcess(args, { cwd: proj, env: { HOME: home } });

    /** Everything on disk but asm's own config folder. */
    const snapshot = async () =>
      Object.fromEntries(
        Object.entries(await snapshotTree(base)).filter(
          ([path]) => !path.startsWith(join("home", ".config")),
        ),
      );

    /** Run the uninstall; it must refuse, name `user`, and change nothing. */
    const expectRefused = async (user: string, ...args: string[]) => {
      const before = await snapshot();
      const res = await asm("uninstall", "x", "-p", "claude", "-y", ...args);
      expect(res.exitCode).toBe(1);
      expect(res.stderr).toContain(`is also used by ${user}`);
      expect(res.stderr).toContain("Nothing was removed");
      expect(res.stdout + res.stderr).not.toContain("Done.");
      expect(await snapshot()).toEqual(before);
    };

    test("~/.codex/skills links to ~/.claude/skills: refused, both skills folders kept", async () => {
      await linkTo("../.claude/skills", skillsOf(".codex"));
      await expectRefused("Codex");
      expect(await realpath(join(skillsOf(".codex"), "x"))).toBe(
        join(skillsOf(".claude"), "x"),
      );
    });

    test("the whole tool folder is the link (~/.codex -> ~/.claude): refused", async () => {
      await linkTo(".claude", join(home, ".codex"));
      await expectRefused("Codex");
    });

    test("a third tool's link to the copy still resolves", async () => {
      await linkTo("../.claude/skills", skillsOf(".codex"));
      const third = join(skillsOf(".agents"), "x");
      await linkTo("../../.claude/skills/x", third);
      await expectRefused("Codex");
      expect(await readFile(join(third, "notes.md"), "utf-8")).toBe(
        "own content of .claude\n",
      );
    });

    test("a separate copy elsewhere does not help the tool that shares the folder: refused", async () => {
      await linkTo("../.claude/skills", skillsOf(".codex"));
      await writeCopy(".agents");
      await expectRefused("Codex");
    });

    test("-s global still sees a project skills folder that links to the global one", async () => {
      await linkTo(skillsOf(".claude"), join(proj, ".codex", "skills"));
      await expectRefused("Codex", "-s", "global");
    });

    test("removing a dangling link keeps the empty folder another tool uses", async () => {
      const entry = join(skillsOf(".claude"), "x");
      await rename(entry, join(home, "moved-x"));
      await symlink(join(home, "missing-x"), entry);
      await linkTo("../.claude/skills", skillsOf(".codex"));

      const res = await asm("uninstall", "x", "-p", "claude", "-y");

      expect(res.exitCode).toBe(0);
      expect(await readdir(skillsOf(".claude"))).toEqual([]);
      expect(await realpath(skillsOf(".codex"))).toBe(skillsOf(".claude"));
    });

    test("the claude entry is itself a link: it is removed, the emptied folder Codex links to stays", async () => {
      const source = join(home, "src", "x");
      await mkdir(dirname(source));
      await rename(join(skillsOf(".claude"), "x"), source);
      await symlink(source, join(skillsOf(".claude"), "x"));
      await linkTo("../.claude/skills", skillsOf(".codex"));

      const res = await asm("uninstall", "x", "-p", "claude", "-y");

      expect(res.exitCode).toBe(0);
      expect(await readdir(skillsOf(".claude"))).toEqual([]);
      expect(await realpath(skillsOf(".codex"))).toBe(skillsOf(".claude"));
      expect(await readFile(join(source, "notes.md"), "utf-8")).toBe(
        "own content of .claude\n",
      );
    });

    test("the other tool has its own separate copy: the claude copy is removed", async () => {
      await writeCopy(".codex");

      const res = await asm("uninstall", "x", "-p", "claude", "-y");

      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain("Done.");
      await expect(lstat(join(skillsOf(".claude"), "x"))).rejects.toMatchObject(
        { code: "ENOENT" },
      );
      expect(
        await readFile(join(skillsOf(".codex"), "x", "notes.md"), "utf-8"),
      ).toBe("own content of .codex\n");
    });

    test("the other tool's linked skills folder leads elsewhere: the claude copy is removed", async () => {
      await writeCopy(".agents");
      await linkTo("../.agents/skills", skillsOf(".codex"));

      const res = await asm("uninstall", "x", "-p", "claude", "-y");

      expect(res.exitCode).toBe(0);
      await expect(lstat(join(skillsOf(".claude"), "x"))).rejects.toMatchObject(
        { code: "ENOENT" },
      );
      expect(
        await readFile(join(skillsOf(".codex"), "x", "notes.md"), "utf-8"),
      ).toBe("own content of .agents\n");
    });
  },
);
