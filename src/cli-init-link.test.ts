import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { createDirSymlink } from "./utils/fs";
import { join } from "path";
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
  chmod,
  readdir,
} from "fs/promises";
import { execFileSync } from "child_process";
import { tmpdir, homedir } from "os";
import { runCLI, runCliInProcess } from "./cli-test-harness";
import { plantDeepPath } from "./utils/test-deep-path";
import { snapshotTree } from "./utils/test-tree-snapshot";

// Making a link at `noLinkAt` fails, as on a file system without links; with
// `keepBackup`, removing a link's backup fails, as with an immutable file.
const mock = vi.hoisted(() => ({ noLinkAt: "", keepBackup: false }));

vi.mock("fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs/promises")>();
  return {
    ...actual,
    symlink: (async (target, path, type) => {
      if (path === mock.noLinkAt)
        throw Object.assign(new Error("EPERM: operation not permitted"), {
          code: "EPERM",
        });
      return actual.symlink(target, path, type);
    }) as typeof actual.symlink,
    rm: (async (path, options) => {
      if (mock.keepBackup && String(path).includes(".link-backup-"))
        throw Object.assign(
          new Error(`EPERM: operation not permitted, unlink '${path}'`),
          { code: "EPERM" },
        );
      return actual.rm(path, options);
    }) as typeof actual.rm,
  };
});

// `asm init`/`asm link` CLI tests — split from cli.test.ts (issue #678).
// ─── CLI integration: init ──────────────────────────────────────────────────

describe("CLI integration: init", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "asm-test-init-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  test("init missing name exits 2", async () => {
    const { stderr, exitCode } = await runCLI("init");
    expect(exitCode).toBe(2);
    expect(stderr).toContain("Missing required argument");
  });

  test("init with --path scaffolds skill directory", async () => {
    const skillDir = join(tempDir, "test-skill");
    const { stderr, exitCode } = await runCLI(
      "init",
      "test-skill",
      "--path",
      skillDir,
    );
    expect(exitCode).toBe(0);
    expect(stderr).toContain("Done!");

    // Verify SKILL.md was created
    const skillMd = await readFile(join(skillDir, "SKILL.md"), "utf-8");
    expect(skillMd).toContain("name: test-skill");
  });

  test("init creates SKILL.md with correct content", async () => {
    const skillDir = join(tempDir, "my-skill");
    await runCLI("init", "my-skill", "--path", skillDir);
    const skillMd = await readFile(join(skillDir, "SKILL.md"), "utf-8");
    expect(skillMd).toContain("name: my-skill");
    expect(skillMd).toContain("version: 0.1.0");
    expect(skillMd).toContain("# my-skill");
  });

  test("init with --path --force overwrites existing", async () => {
    const skillDir = join(tempDir, "force-skill");
    // First init
    const { exitCode: code1 } = await runCLI(
      "init",
      "my-skill",
      "--path",
      skillDir,
    );
    expect(code1).toBe(0);

    // Second init with --force
    const { exitCode: code2 } = await runCLI(
      "init",
      "my-skill",
      "--path",
      skillDir,
      "--force",
    );
    expect(code2).toBe(0);
  });

  test("init existing dir without --force in non-TTY exits 2", async () => {
    const skillDir = join(tempDir, "existing-skill");
    // First init to create the directory
    await runCLI("init", "my-skill", "--path", skillDir);

    // Second init without --force
    const { stderr, exitCode } = await runCLI(
      "init",
      "my-skill",
      "--path",
      skillDir,
    );
    expect(exitCode).toBe(2);
    expect(stderr).toContain("already exists");
  });

  test("main --help includes init command", async () => {
    const { stdout } = await runCLI("--help");
    expect(stdout).toContain("init");
  });
});

// ─── CLI integration: link ──────────────────────────────────────────────────

describe("CLI integration: link", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "asm-test-link-"));
    // Create a valid skill source
    await mkdir(join(tempDir, "source-skill"), { recursive: true });
    await writeFile(
      join(tempDir, "source-skill", "SKILL.md"),
      `---
name: test-link-skill
metadata:
  version: 1.0.0
---
# Test Link Skill
`,
    );
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  test("link missing path exits 2", async () => {
    const { stderr, exitCode } = await runCLI("link");
    expect(exitCode).toBe(2);
    expect(stderr).toContain("Missing required argument");
  });

  test("link non-existent path exits 1 with a polished error (not a Node crash)", async () => {
    const { stderr, exitCode } = await runCLI(
      "link",
      "/tmp/asm-nonexistent-path-999999",
    );
    expect(exitCode).toBe(1);
    // Polished error from `error()` — must not include a Node stack trace.
    expect(stderr).toMatch(/Error: No such skill or path/);
    expect(stderr).not.toMatch(/at discoverLinkableSkills/);
    expect(stderr).not.toMatch(/at async cmdLink/);
  });

  test("link with bare registry-style name suggests `asm install` (issue #261)", async () => {
    // A bare name that does not exist as a local path is the user-reported
    // failure mode in #261. The previous behavior crashed with a Node stack
    // trace; the fix prints an actionable suggestion.
    const { stderr, exitCode } = await runCLI("link", "code-review");
    expect(exitCode).toBe(1);
    expect(stderr).toMatch(/No such skill or path: code-review/);
    expect(stderr).toMatch(/looks like a registry name/);
    expect(stderr).toMatch(/asm install code-review/);
    expect(stderr).not.toMatch(/at discoverLinkableSkills/);
  });

  test("link with scoped registry name (author/name) suggests `asm install`", async () => {
    const { stderr, exitCode } = await runCLI("link", "luongnv89/code-review");
    expect(exitCode).toBe(1);
    expect(stderr).toMatch(/No such skill or path: luongnv89\/code-review/);
    expect(stderr).toMatch(/looks like a registry name/);
    expect(stderr).toMatch(/asm install luongnv89\/code-review/);
  });

  test("link follows directory symlinks at the source path (issue #261)", async () => {
    // Linking via a path that is itself a symlink-to-directory used to crash
    // because `lstat` on the symlink reports `isDirectory()=false`.
    const realDir = join(tempDir, "real-skill");
    await mkdir(realDir);
    await writeFile(
      join(realDir, "SKILL.md"),
      `---\nname: link-via-symlink\nversion: 1.0.0\n---\n# Body\n`,
    );
    const linkedSrc = join(tempDir, "linked-src");
    await createDirSymlink(realDir, linkedSrc);
    // The link name comes from the source directory basename, not the SKILL.md
    // name field, so the resulting symlink lives under "linked-src".
    const providerLink = join(homedir(), ".claude", "skills", "linked-src");
    try {
      const { exitCode, stdout } = await runCLI(
        "link",
        linkedSrc,
        "--force",
        "--tool",
        "claude",
        "--json",
      );
      expect(exitCode).toBe(0);
      const result = JSON.parse(stdout);
      expect(result.success).toBe(true);
      expect(result.name).toBe("linked-src");
    } finally {
      await rm(providerLink, { force: true }).catch(() => {});
    }
  });

  test("link path without any SKILL.md exits 1", async () => {
    // Create a directory with no SKILL.md at root or in subdirectories
    const emptyDir = join(tempDir, "empty-dir");
    await mkdir(emptyDir, { recursive: true });
    await mkdir(join(emptyDir, "subdir"), { recursive: true });
    const { stderr, exitCode } = await runCLI("link", emptyDir);
    expect(exitCode).toBe(1);
    expect(stderr).toContain("Error");
  });

  test("link --name with multi-skill folder exits 2", async () => {
    // Create a folder with multiple skill subdirectories
    const multiDir = join(tempDir, "multi");
    await mkdir(join(multiDir, "skill-a"), { recursive: true });
    await mkdir(join(multiDir, "skill-b"), { recursive: true });
    await writeFile(
      join(multiDir, "skill-a", "SKILL.md"),
      `---\nname: skill-a\nversion: 1.0.0\n---\n# Skill A\n`,
    );
    await writeFile(
      join(multiDir, "skill-b", "SKILL.md"),
      `---\nname: skill-b\nversion: 1.0.0\n---\n# Skill B\n`,
    );
    const { stderr, exitCode } = await runCLI(
      "link",
      multiDir,
      "--name",
      "custom",
    );
    expect(exitCode).toBe(2);
    expect(stderr).toContain(
      "--name cannot be used when linking multiple skills",
    );
  });

  test("link --name with single discovered skill in multi-skill mode applies the custom name", async () => {
    // Create a folder with a single skill subdirectory (no root SKILL.md)
    const multiDir = join(tempDir, "multi-single");
    await mkdir(join(multiDir, "only-skill"), { recursive: true });
    await writeFile(
      join(multiDir, "only-skill", "SKILL.md"),
      `---\nname: only-skill\nversion: 1.0.0\n---\n# Only Skill\n`,
    );

    const providerDir = join(homedir(), ".claude", "skills");
    const customLink = join(providerDir, "custom");

    try {
      const { stdout, exitCode } = await runCLI(
        "link",
        multiDir,
        "--name",
        "custom",
        "--force",
        "--tool",
        "claude",
        "--json",
      );
      expect(exitCode).toBe(0);

      const result = JSON.parse(stdout);
      expect(result.success).toBe(true);
      expect(result.linked.length).toBe(1);
      expect(result.linked[0].name).toBe("custom");
    } finally {
      await rm(customLink, { force: true }).catch(() => {});
    }
  });

  test("link multi-skill folder with --force creates symlinks for all skills", async () => {
    // Create a folder with two skill subdirectories
    const multiDir = join(tempDir, "multi-happy");
    await mkdir(join(multiDir, "test-link-skill-a"), { recursive: true });
    await mkdir(join(multiDir, "test-link-skill-b"), { recursive: true });
    await writeFile(
      join(multiDir, "test-link-skill-a", "SKILL.md"),
      `---\nname: test-link-skill-a\nversion: 1.0.0\n---\n# Test Link Skill A\n`,
    );
    await writeFile(
      join(multiDir, "test-link-skill-b", "SKILL.md"),
      `---\nname: test-link-skill-b\nversion: 2.0.0\n---\n# Test Link Skill B\n`,
    );

    const providerDir = join(homedir(), ".claude", "skills");
    const linkA = join(providerDir, "test-link-skill-a");
    const linkB = join(providerDir, "test-link-skill-b");

    try {
      const { stdout, exitCode } = await runCLI(
        "link",
        multiDir,
        "--force",
        "--tool",
        "claude",
        "--json",
      );
      expect(exitCode).toBe(0);

      const result = JSON.parse(stdout);
      expect(result.success).toBe(true);
      expect(result.linked.length).toBe(2);
      expect(result.linked.map((l: any) => l.name).sort()).toEqual([
        "test-link-skill-a",
        "test-link-skill-b",
      ]);

      // Verify symlinks actually exist
      const statsA = await lstat(linkA);
      expect(statsA.isSymbolicLink()).toBe(true);
      const targetA = await readlink(linkA);
      expect(targetA).toBe(join(multiDir, "test-link-skill-a"));

      const statsB = await lstat(linkB);
      expect(statsB.isSymbolicLink()).toBe(true);
      const targetB = await readlink(linkB);
      expect(targetB).toBe(join(multiDir, "test-link-skill-b"));
    } finally {
      // Clean up created symlinks
      await rm(linkA, { force: true }).catch(() => {});
      await rm(linkB, { force: true }).catch(() => {});
    }
  });

  test("link multi-skill partial failure returns JSON with results and failures and exits 1", async () => {
    // Create a folder with two skill subdirectories
    const multiDir = join(tempDir, "multi-partial");
    await mkdir(join(multiDir, "partial-skill-ok"), { recursive: true });
    await mkdir(join(multiDir, "partial-skill-fail"), { recursive: true });
    await writeFile(
      join(multiDir, "partial-skill-ok", "SKILL.md"),
      `---\nname: partial-skill-ok\nversion: 1.0.0\n---\n# Partial OK\n`,
    );
    await writeFile(
      join(multiDir, "partial-skill-fail", "SKILL.md"),
      `---\nname: partial-skill-fail\nversion: 1.0.0\n---\n# Partial Fail\n`,
    );

    const providerDir = join(homedir(), ".claude", "skills");
    const linkOk = join(providerDir, "partial-skill-ok");
    const linkFail = join(providerDir, "partial-skill-fail");

    // Pre-create the target for partial-skill-fail as a regular directory so
    // linking it without --force will fail (non-TTY, no --force).
    await mkdir(linkFail, { recursive: true });

    try {
      const { stdout, exitCode } = await runCLI(
        "link",
        multiDir,
        "--tool",
        "claude",
        "--json",
      );
      expect(exitCode).toBe(1);

      const result = JSON.parse(stdout);
      expect(result.success).toBe(false);

      // One skill should have linked successfully
      expect(result.linked.length).toBe(1);
      expect(result.linked[0].name).toBe("partial-skill-ok");

      // One skill should have failed
      expect(result.failures.length).toBe(1);
      expect(result.failures[0].name).toBe("partial-skill-fail");
      expect(result.failures[0].error).toContain("already exists");
    } finally {
      await rm(linkOk, { force: true }).catch(() => {});
      await rm(linkFail, { recursive: true, force: true }).catch(() => {});
    }
  });

  test("link two explicit skill paths links both --json", async () => {
    // Create two individual skill directories
    const skillA = join(tempDir, "explicit-skill-a");
    const skillB = join(tempDir, "explicit-skill-b");
    await mkdir(skillA, { recursive: true });
    await mkdir(skillB, { recursive: true });
    await writeFile(
      join(skillA, "SKILL.md"),
      `---\nname: explicit-skill-a\nversion: 1.0.0\n---\n# Explicit Skill A\n`,
    );
    await writeFile(
      join(skillB, "SKILL.md"),
      `---\nname: explicit-skill-b\nversion: 1.0.0\n---\n# Explicit Skill B\n`,
    );

    const providerDir = join(homedir(), ".claude", "skills");
    const linkA = join(providerDir, "explicit-skill-a");
    const linkB = join(providerDir, "explicit-skill-b");

    try {
      const { stdout, exitCode } = await runCLI(
        "link",
        skillA,
        skillB,
        "--tool",
        "claude",
        "--force",
        "--json",
      );
      expect(exitCode).toBe(0);

      const result = JSON.parse(stdout);
      expect(result.success).toBe(true);
      expect(result.linked.length).toBe(2);
      const names = result.linked.map((r: { name: string }) => r.name).sort();
      expect(names).toEqual(["explicit-skill-a", "explicit-skill-b"]);
      expect(result.failures.length).toBe(0);
    } finally {
      await rm(linkA, { force: true }).catch(() => {});
      await rm(linkB, { force: true }).catch(() => {});
    }
  });

  test("link multiple explicit paths with --name exits 2", async () => {
    const skillA = join(tempDir, "name-guard-skill-a");
    const skillB = join(tempDir, "name-guard-skill-b");
    await mkdir(skillA, { recursive: true });
    await mkdir(skillB, { recursive: true });
    await writeFile(
      join(skillA, "SKILL.md"),
      `---\nname: name-guard-skill-a\nversion: 1.0.0\n---\n# Guard A\n`,
    );
    await writeFile(
      join(skillB, "SKILL.md"),
      `---\nname: name-guard-skill-b\nversion: 1.0.0\n---\n# Guard B\n`,
    );

    const { stderr, exitCode } = await runCLI(
      "link",
      skillA,
      skillB,
      "--name",
      "custom",
      "--tool",
      "claude",
    );
    expect(exitCode).toBe(2);
    expect(stderr).toContain(
      "--name cannot be used when linking multiple paths",
    );
  });

  test("link multiple explicit paths one invalid continues and reports failure --json", async () => {
    const skillA = join(tempDir, "partial-explicit-ok");
    await mkdir(skillA, { recursive: true });
    await writeFile(
      join(skillA, "SKILL.md"),
      `---\nname: partial-explicit-ok\nversion: 1.0.0\n---\n# Partial Explicit OK\n`,
    );
    const badPath = join(tempDir, "nonexistent-skill");

    const providerDir = join(homedir(), ".claude", "skills");
    const linkA = join(providerDir, "partial-explicit-ok");

    try {
      const { stdout, exitCode } = await runCLI(
        "link",
        skillA,
        badPath,
        "--tool",
        "claude",
        "--force",
        "--json",
      );
      expect(exitCode).toBe(1);

      const result = JSON.parse(stdout);
      expect(result.success).toBe(false);
      expect(result.linked.length).toBe(1);
      expect(result.linked[0].name).toBe("partial-explicit-ok");
      expect(result.failures.length).toBe(1);
    } finally {
      await rm(linkA, { force: true }).catch(() => {});
    }
  });

  test("main --help includes link command", async () => {
    const { stdout } = await runCLI("--help");
    expect(stdout).toContain("link");
  });
});

// ─── CLI integration: -p all with no detected agent (#937) ──────────────────

describe("CLI integration: init/link -p all with no agent home (#937)", () => {
  let home: string;

  beforeEach(async () => {
    // A fresh HOME holds no agent home at all, so #908's detection finds none.
    home = await mkdtemp(join(tmpdir(), "asm-937-home-"));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  test("init <name> -p all creates the skill under agents", async () => {
    const { stderr, exitCode } = await runCliInProcess(
      ["init", "demo-937", "-p", "all"],
      { env: { HOME: home } },
    );
    expect(stderr).not.toContain("Fatal error");
    expect(stderr).not.toContain("--all-enabled");
    expect(exitCode).toBe(0);
    const skillMd = await readFile(
      join(home, ".agents", "skills", "demo-937", "SKILL.md"),
      "utf-8",
    );
    expect(skillMd).toContain("name: demo-937");
  });

  test("link <dir> -p all links the skill under agents", async () => {
    const skillDir = join(home, "src", "linked-937");
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      "---\nname: linked-937\nversion: 1.0.0\n---\n# Linked\n",
    );
    const { stderr, exitCode } = await runCliInProcess(
      ["link", skillDir, "-p", "all"],
      { env: { HOME: home } },
    );
    expect(stderr).not.toContain("Fatal error");
    expect(stderr).not.toContain("--all-enabled");
    expect(exitCode).toBe(0);
    const link = join(home, ".agents", "skills", "linked-937");
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readlink(link)).toBe(skillDir);
  });
});

// ─── CLI integration: link -f never replaces the source (#1021) ─────────────
//
// With the provider folder linked to the collection, the link path IS the
// source: main removed it and left `skills/w4 -> skills/w4`, a link to itself.

describe.skipIf(process.platform === "win32")(
  "CLI integration: link -f never replaces the source with a link to itself (#1021)",
  () => {
    let base: string;
    let home: string;
    let repo: string;

    beforeEach(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "asm-1021-link-")));
      home = join(base, "home");
      repo = join(base, "R");
      await mkdir(home);
      await mkdir(join(repo, "skills", "w4"), { recursive: true });
      await writeFile(
        join(repo, "skills", "w4", "SKILL.md"),
        `---\nname: w4\ndescription: "Use when testing. Does a thing."\nlicense: MIT\nmetadata:\n  version: 1.0.0\n---\n\n# w4\n\nBody.\n`,
      );
      await writeFile(join(repo, "skills", "w4", "notes.md"), "notes\n");
    });

    afterEach(async () => {
      await rm(base, { recursive: true, force: true });
    });

    const link = (homeDir: string, ...args: string[]) =>
      runCliInProcess(["link", ...args], {
        cwd: repo,
        env: { HOME: homeDir, ASM_CONFIG_DIR: join(base, "cfg") },
      });

    const expectRefused = (res: {
      exitCode: number;
      stdout: string;
      stderr: string;
    }) => {
      expect(res.exitCode).not.toBe(0);
      expect(res.stderr).toContain("is the source");
      expect(res.stderr).toContain("Nothing was removed or linked");
      expect(res.stdout + res.stderr).not.toContain("Done!");
    };

    for (const force of [["-f"], []]) {
      test(`global layout (~/.claude/skills -> collection) ${force.join(" ") || "(no -f)"}: refused, the source is byte-identical`, async () => {
        await mkdir(join(home, ".claude"));
        await symlink(join(repo, "skills"), join(home, ".claude", "skills"));
        const before = await snapshotTree(repo);
        expectRefused(
          await link(home, "./skills/w4", "-p", "claude", ...force),
        );
        expect(await snapshotTree(repo)).toEqual(before);
        expect(await readlink(join(home, ".claude", "skills"))).toBe(
          join(repo, "skills"),
        );
      });
    }

    test("relative layout (~/.claude/skills -> ../skills, HOME is the checkout): refused, the source is byte-identical", async () => {
      await mkdir(join(repo, ".claude"));
      await symlink("../skills", join(repo, ".claude", "skills"));
      const before = await snapshotTree(repo);
      expectRefused(await link(repo, "./skills/w4", "-p", "claude", "-f"));
      expect(await snapshotTree(repo)).toEqual(before);
    });

    test("normal layout: link, then link -f again, still work and point at the source", async () => {
      const before = await snapshotTree(repo);
      const path = join(home, ".claude", "skills", "w4");
      expect((await link(home, "./skills/w4", "-p", "claude")).exitCode).toBe(
        0,
      );
      const again = await link(home, "./skills/w4", "-p", "claude", "-f");
      expect(again.exitCode).toBe(0);
      expect(await readlink(path)).toBe(join(repo, "skills", "w4"));
      expect(await snapshotTree(repo)).toEqual(before);
    });

    test("a source named through the link it would replace is refused, and the link is kept", async () => {
      // `asm link ~/.claude/skills/w4 -f`: main unlinked it and linked it to
      // itself.
      const path = join(home, ".claude", "skills", "w4");
      expect((await link(home, "./skills/w4", "-p", "claude")).exitCode).toBe(
        0,
      );
      const before = await snapshotTree(repo);
      const res = await link(home, path, "-p", "claude", "-f");
      expect(res.exitCode).not.toBe(0);
      expect(res.stderr).toContain("reached through");
      expect(res.stderr).toContain("Nothing was removed or linked");
      expect(await readlink(path)).toBe(join(repo, "skills", "w4"));
      expect(await snapshotTree(repo)).toEqual(before);
    });

    test("a link chain (~/.claude/skills -> ../mid -> collection) -f: refused, every link kept", async () => {
      await mkdir(join(home, ".claude"));
      await symlink(join(repo, "skills"), join(home, "mid"));
      await symlink("../mid", join(home, ".claude", "skills"));
      const before = await snapshotTree(repo);
      expectRefused(await link(home, "./skills/w4", "-p", "claude", "-f"));
      expect(await snapshotTree(repo)).toEqual(before);
      expect(await readlink(join(home, ".claude", "skills"))).toBe("../mid");
    });

    test("a provider linked to the source's parent (~/.claude -> R/dot) -f: refused, the link kept", async () => {
      await mkdir(join(repo, "dot", "skills", "w4"), { recursive: true });
      await writeFile(
        join(repo, "dot", "skills", "w4", "SKILL.md"),
        `---\nname: w4\ndescription: d\n---\n# w4\n`,
      );
      await symlink(join(repo, "dot"), join(home, ".claude"));
      const before = await snapshotTree(repo);
      expectRefused(await link(home, "./dot/skills/w4", "-p", "claude", "-f"));
      expect(await snapshotTree(repo)).toEqual(before);
      expect(await readlink(join(home, ".claude"))).toBe(join(repo, "dot"));
    });

    test("X1: a provider path outside HOME and the project, below a linked folder, -f: refused", async () => {
      // claude's global path is <base>/ext/skills with <base>/ext -> <base>/coll,
      // where coll/skills/w4 is the user's own folder (not the source).
      await mkdir(join(base, "coll", "skills", "w4"), { recursive: true });
      await writeFile(join(base, "coll", "skills", "w4", "mine.md"), "mine\n");
      await symlink(join(base, "coll"), join(base, "ext"));
      const cfgPath = join(base, "cfg", "config.json");
      await runCliInProcess(["list", "--json"], {
        cwd: repo,
        env: { HOME: home, ASM_CONFIG_DIR: join(base, "cfg") },
      });
      const cfg = JSON.parse(await readFile(cfgPath, "utf-8"));
      for (const provider of cfg.providers)
        if (provider.name === "claude")
          provider.global = join(base, "ext", "skills");
      await writeFile(cfgPath, JSON.stringify(cfg, null, 2));
      const before = await snapshotTree(join(base, "coll"));
      const res = await link(home, "./skills/w4", "-p", "claude", "-f");
      expect(res.exitCode).not.toBe(0);
      expect(res.stderr).toMatch(
        /is reached through the linked folder .* -> .*: it really lives at .*asm does not delete folders reached through a link.*Nothing was removed or linked/s,
      );
      expect(await snapshotTree(join(base, "coll"))).toEqual(before);
    });

    test("a real folder (not the source) at the link path, reached through a linked folder, -f: refused and kept", async () => {
      // ~/.claude -> ~/dot/claude holding the user's own w4: main deleted it.
      const dot = join(base, "dot", "claude");
      await mkdir(join(dot, "skills", "w4"), { recursive: true });
      await writeFile(join(dot, "skills", "w4", "mine.md"), "mine\n");
      await symlink(dot, join(home, ".claude"));
      const before = await snapshotTree(join(base, "dot"));
      const res = await link(home, "./skills/w4", "-p", "claude", "-f");
      expect(res.exitCode).not.toBe(0);
      expect(res.stderr).toContain(
        `really lives at ${join(dot, "skills", "w4")}`,
      );
      expect(res.stderr).toContain("Nothing was removed or linked");
      expect(await snapshotTree(join(base, "dot"))).toEqual(before);
    });

    test("the same, run from inside the linked folder (cwd keeps the link, as on Windows): still refused", async () => {
      // POSIX getcwd is the real path; Windows keeps the junction path.
      const dot = join(base, "dot", "claude");
      await mkdir(join(dot, "skills", "w4"), { recursive: true });
      await writeFile(join(dot, "skills", "w4", "mine.md"), "mine\n");
      await symlink(dot, join(home, ".claude"));
      const before = await snapshotTree(join(base, "dot"));
      const cwd = vi
        .spyOn(process, "cwd")
        .mockReturnValue(join(home, ".claude", "skills"));
      let res;
      try {
        res = await runCliInProcess(
          ["link", join(repo, "skills", "w4"), "-p", "claude", "-f"],
          { env: { HOME: home, ASM_CONFIG_DIR: join(base, "cfg") } },
        );
      } finally {
        cwd.mockRestore();
      }
      expect(res.exitCode).not.toBe(0);
      expect(res.stderr).toContain(
        `really lives at ${join(dot, "skills", "w4")}`,
      );
      expect(res.stderr).toContain("Nothing was removed or linked");
      expect(await snapshotTree(join(base, "dot"))).toEqual(before);
    });

    test("an existing link at the link path inside a linked folder is replaced with -f", async () => {
      const dot = join(base, "dot", "claude");
      await mkdir(join(dot, "skills"), { recursive: true });
      await mkdir(join(base, "old"));
      await symlink(join(base, "old"), join(dot, "skills", "w4"));
      await symlink(dot, join(home, ".claude"));
      const res = await link(home, "./skills/w4", "-p", "claude", "-f");
      expect(res.exitCode).toBe(0);
      expect(await readlink(join(dot, "skills", "w4"))).toBe(
        join(repo, "skills", "w4"),
      );
      expect((await lstat(join(base, "old"))).isDirectory()).toBe(true);
    });
  },
);

// Issue #1055: pins what each of the three link loops prints and returns. A
// skill's frontmatter name differs from its folder name throughout, and one
// link per run is refused because its target exists.
describe("CLI integration: link results per call site (#1055)", () => {
  let tempDir: string;
  const providerDir = join(homedir(), ".claude", "skills");
  const refusal = (dirName: string) =>
    `Target already exists: ${join(providerDir, dirName)}. Use --force to overwrite.`;

  async function makeSkill(parent: string, dirName: string, name: string) {
    await mkdir(join(parent, dirName), { recursive: true });
    await writeFile(
      join(parent, dirName, "SKILL.md"),
      `---\nname: ${name}\nversion: 1.0.0\n---\n# ${name}\n`,
    );
    return join(parent, dirName);
  }

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "asm-test-link-1055-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
    for (const dirName of ["d1055-ok", "d1055-taken"]) {
      await rm(join(providerDir, dirName), { recursive: true, force: true });
    }
  });

  // [title, the paths to link, the name a refused link is reported under]
  const sites: Array<[string, (dir: string) => string[], string]> = [
    [
      "several paths, each a skill",
      (dir) => [join(dir, "d1055-ok"), join(dir, "d1055-taken")],
      "d1055-taken",
    ],
    [
      "several paths, one a folder of skills",
      (dir) => [dir, join(dir, "missing")],
      "fm-taken",
    ],
    ["one path, a folder of skills", (dir) => [dir], "fm-taken"],
  ];

  describe.each(sites)("%s", (_title, pathsOf, failedName) => {
    let ok: string;
    let paths: string[];

    beforeEach(async () => {
      const collection = join(tempDir, "collection");
      ok = await makeSkill(collection, "d1055-ok", "fm-ok");
      await makeSkill(collection, "d1055-taken", "fm-taken");
      await mkdir(join(providerDir, "d1055-taken"), { recursive: true });
      paths = pathsOf(collection);
    });

    test("prints one line per link made and per link refused", async () => {
      const res = await runCliInProcess(["link", ...paths, "--tool", "claude"]);
      expect(res.exitCode).toBe(1);
      const lines = res.stderr.split("\n");
      expect(lines).toContain(`  Linked "d1055-ok" -> ${ok}`);
      expect(lines).toContain(
        `  Failed to link "${failedName}": ${refusal("d1055-taken")}`,
      );
      expect(await readlink(join(providerDir, "d1055-ok"))).toBe(ok);
    });

    test("--json names each link made and each link refused", async () => {
      const res = await runCliInProcess([
        "link",
        ...paths,
        "--tool",
        "claude",
        "--json",
      ]);
      expect(res.exitCode).toBe(1);
      expect(res.stderr).not.toContain("Linked");
      expect(res.stderr).not.toContain("Failed to link");
      const result = JSON.parse(res.stdout);
      expect(result.success).toBe(false);
      expect(result.linked).toEqual([
        {
          name: "d1055-ok",
          symlinkPath: join(providerDir, "d1055-ok"),
          targetPath: ok,
        },
      ]);
      expect(
        result.failures.filter(
          (f: { name: string }) => !f.name.endsWith("missing"),
        ),
      ).toEqual([{ name: failedName, error: refusal("d1055-taken") }]);
    });

    test("--force replaces the target that refused the link", async () => {
      const res = await runCliInProcess([
        "link",
        ...paths,
        "--tool",
        "claude",
        "--force",
        "--json",
      ]);
      const result = JSON.parse(res.stdout);
      expect(result.linked.map((l: { name: string }) => l.name).sort()).toEqual(
        ["d1055-ok", "d1055-taken"],
      );
      expect(await readlink(join(providerDir, "d1055-taken"))).toBe(
        join(tempDir, "collection", "d1055-taken"),
      );
    });
  });
});

// ─── CLI integration: link -f over an installed folder (#1103) ──────────────

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "CLI integration: link -f over an installed folder (#1103)",
  () => {
    // The name holds a control byte, which human output must not print.
    const dirName = "w4\u001b";
    let base: string;
    let home: string;
    let collection: string;
    let skills: string;

    const writeSkill = async (dir: string, text: string) => {
      await mkdir(join(dir, "ro"), { recursive: true });
      await writeFile(
        join(dir, "SKILL.md"),
        `---\nname: w4\nversion: 1.0.0\n---\n${text}\n`,
      );
      await writeFile(join(dir, "ro", "f"), text);
    };

    beforeEach(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "asm-1103-link-")));
      home = join(base, "home");
      collection = join(base, "collection");
      skills = join(home, ".claude", "skills");
      await writeSkill(join(collection, dirName), "new");
      await writeSkill(join(skills, dirName), "old");
    });

    afterEach(() => {
      mock.noLinkAt = "";
      mock.keepBackup = false;
      execFileSync("chmod", ["-R", "u+rwX", base]);
      // Not fs.rm: it cannot reach the end of plantDeepPath's folder.
      execFileSync("rm", ["-rf", base]);
    });

    const link = (...args: string[]) =>
      runCliInProcess(["link", ...args, "-p", "claude", "-f"], {
        cwd: base,
        env: { HOME: home, ASM_CONFIG_DIR: join(base, "cfg") },
      });

    // [title, the path to link, the exit status of a failed link]
    const paths: Array<[string, () => string, number]> = [
      ["one skill", () => join(collection, dirName), 2],
      ["a folder of skills", () => collection, 1],
    ];

    describe.each(paths)("%s", (_title, pathOf, failedExit) => {
      test.each([
        [
          "the link cannot be made",
          "EPERM",
          async () => {
            mock.noLinkAt = join(skills, dirName);
          },
        ],
        [
          "the skills folder is not writable",
          "EACCES",
          () => chmod(skills, 0o555),
        ],
      ])("%s: the installed folder is as it was", async (_why, code, spoil) => {
        await spoil();
        const before = await snapshotTree(skills);
        const res = await link(pathOf());
        expect(res.exitCode).toBe(failedExit);
        expect(res.stderr).toContain(code);
        expect(res.stderr).not.toContain("Done!");
        expect(await snapshotTree(skills)).toEqual(before);
      });

      test.each([
        ["read-only", 0o555],
        ["closed", 0o000],
      ])(
        "a %s folder in the installed one does not stop the link",
        async (_what, mode) => {
          await chmod(join(skills, dirName, "ro"), mode);
          const res = await link(pathOf());
          expect(res.exitCode).toBe(0);
          expect(res.stderr).not.toContain("warning:");
          expect(await readdir(skills)).toEqual([dirName]);
          expect(await readlink(join(skills, dirName))).toBe(
            join(collection, dirName),
          );
        },
      );

      test("an old folder that cannot be removed is refused, nothing changed", async () => {
        const planted = join(skills, dirName, "c");
        // snapshotTree cannot walk the planted path either: compare the rest.
        const before = await snapshotTree(skills);
        expect(plantDeepPath(join(skills, dirName))).toBe(0);
        const { ino } = await lstat(planted);
        const res = await link(pathOf());
        const json = await link(pathOf(), "--json");
        expect(await readdir(skills)).toEqual([dirName]);
        expect((await lstat(planted)).ino).toBe(ino);
        execFileSync("rm", ["-rf", planted]);
        expect(await snapshotTree(skills)).toEqual(before);

        const refusal = (dir: string) =>
          `Cannot replace ${dir}, nothing was changed: asm could not`;
        expect(res.exitCode).toBe(failedExit);
        expect(res.stderr).toContain(
          refusal(join(skills, dirName).replaceAll("\u001b", "?")),
        );
        expect(res.stderr).toContain("(ENAMETOOLONG).");
        expect(res.stderr).not.toContain("\u001b");
        expect(res.stderr).not.toContain("Done!");
        expect(json.exitCode).toBe(failedExit);
        const out = JSON.parse(json.stdout);
        expect(out.success).toBe(false);
        expect(out.failures ? out.failures[0].error : out.error).toContain(
          refusal(join(skills, dirName)),
        );
      });

      const leftover = async () => {
        const left = (await readdir(skills)).filter((n) => n !== dirName);
        expect(left).toHaveLength(1);
        return `The old copy could not be removed and is left at ${join(skills, left[0])}; `;
      };

      test("an old folder that turns out not to be removable is named in a warning", async () => {
        mock.keepBackup = true;
        const res = await link(pathOf());
        expect(res.exitCode).toBe(0);
        expect(res.stderr).toContain(
          `  warning: ${(await leftover()).replaceAll("\u001b", "?")}`,
        );
        expect(res.stderr).not.toContain("\u001b");
      });

      test("--json holds that warning, and only then", async () => {
        const resultOf = (stdout: string) => {
          const out = JSON.parse(stdout);
          return out.linked ? out.linked[0] : out;
        };
        mock.keepBackup = true;
        const res = await link(pathOf(), "--json");
        expect(res.exitCode).toBe(0);
        expect(resultOf(res.stdout).warning).toContain(await leftover());
        expect(res.stderr).not.toContain("warning:");

        mock.keepBackup = false;
        // The second run replaces the link the first one made.
        const again = await link(pathOf(), "--json");
        expect(again.exitCode).toBe(0);
        expect(resultOf(again.stdout)).not.toHaveProperty("warning");
      });
    });
  },
);
