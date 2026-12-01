import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, mkdir, rm, writeFile, symlink } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { spawnSync } from "child_process";
import {
  buildSkillArchive,
  compareInventories,
  connectTimeoutFromEnv,
  DEFAULT_CONNECT_TIMEOUT_SEC,
  isDefaultSelected,
  isPushable,
  planInstall,
  pushSkills,
  selectByNames,
  SshConnectionError,
  SshRemote,
  SyncError,
  tailText,
  validateHost,
  type CommandRunner,
  type SyncEntry,
} from "./sync";
import { DIGEST_SCHEME } from "./exporter";
import type { ExportedSkill, LockFile } from "./utils/types";

function skill(
  over: Partial<ExportedSkill> & { dirName: string },
): ExportedSkill {
  return {
    name: over.dirName,
    version: "1.0.0",
    provider: "claude",
    scope: "global",
    path: `/x/${over.dirName}`,
    isSymlink: false,
    symlinkTarget: null,
    digest: `d-${over.dirName}`,
    modified: "2025-01-01T00:00:00.000Z",
    ...over,
  };
}

const EMPTY_LOCK: LockFile = { version: 1, skills: {} };

describe("validateHost", () => {
  it.each([
    "devbox",
    "me@devbox",
    "me@10.0.0.5",
    "build-01.internal.example.com",
    "_gateway",
    "[::1]",
    "me@[fe80::1]",
  ])("accepts %s", (host) => {
    expect(validateHost(host)).toBeNull();
  });

  it.each([
    ["a leading -", "-oProxyCommand=touch /tmp/x"],
    ["--help", "--help"],
    ["a shell command", "devbox; rm -rf ~"],
    ["spaces", "dev box"],
    ["a substitution", "$(id)"],
    ["backticks", "`id`"],
    ["quotes", "dev'box"],
    ["a newline", "devbox\nid"],
    ["a %-token", "dev%hbox"],
    ["a URI", "ssh://devbox"],
    ["a port suffix", "devbox:22"],
    ["empty", ""],
    ["a user starting with -", "-l@devbox"],
    ["an empty user", "@devbox"],
  ])("refuses %s", (_label, host) => {
    expect(validateHost(host)).toMatch(/^Invalid host/);
  });
});

describe("compareInventories", () => {
  it("puts every global skill in exactly one group", () => {
    const local = [
      skill({ dirName: "only-here" }),
      skill({ dirName: "same", digest: "x" }),
      skill({ dirName: "v-up", version: "1.10.2" }),
      skill({ dirName: "v-down", version: "2.2.2" }),
      skill({ dirName: "proj", scope: "project" }),
    ];
    const remote = [
      skill({ dirName: "same", digest: "x" }),
      skill({ dirName: "v-up", version: "1.10.0", digest: "older" }),
      skill({ dirName: "v-down", version: "2.2.3", digest: "newer" }),
      skill({ dirName: "only-there" }),
    ];
    const entries = compareInventories(local, remote);
    const groups = Object.fromEntries(entries.map((e) => [e.dirName, e.group]));
    expect(groups).toEqual({
      "only-here": "only-here",
      "only-there": "only-there",
      same: "same",
      "v-down": "newer-there",
      "v-up": "newer-here",
    });
    expect(entries.find((e) => e.dirName === "v-up")!.basis).toBe("version");
    // Project-scope skills are not part of a global sync.
    expect(entries.some((e) => e.dirName === "proj")).toBe(false);
  });

  it("matches on tool and folder: the same folder under two tools is two skills", () => {
    const entries = compareInventories(
      [skill({ dirName: "a", provider: "claude" })],
      [skill({ dirName: "a", provider: "codex" })],
    );
    expect(entries.map((e) => [e.key, e.group])).toEqual([
      ["claude/a", "only-here"],
      ["codex/a", "only-there"],
    ]);
  });

  it("uses the latest edit when versions match, as asm import does", () => {
    const [e] = compareInventories(
      [skill({ dirName: "a", modified: "2025-01-02T00:00:00.000Z" })],
      [skill({ dirName: "a", digest: "other" })],
    );
    expect([e.group, e.basis]).toEqual(["newer-here", "modified"]);
    const [f] = compareInventories(
      [skill({ dirName: "a" })],
      [skill({ dirName: "a", digest: "o", modified: "2025-02-01T00:00:00Z" })],
    );
    expect([f.group, f.basis]).toEqual(["newer-there", "modified"]);
  });

  it("puts a difference with no newer side under newer-there (not ticked)", () => {
    const [e] = compareInventories(
      [skill({ dirName: "a", modified: "2025-01-01T00:00:01.000Z" })],
      [skill({ dirName: "a", digest: "other" })],
    );
    expect([e.group, e.basis]).toEqual(["newer-there", "unknown"]);
    expect(isDefaultSelected(e)).toBe(false);
    expect(isPushable(e)).toBe(true);
  });

  it("never calls unreadable folders the same", () => {
    const [e] = compareInventories(
      [skill({ dirName: "a", digest: null })],
      [skill({ dirName: "a", digest: null })],
    );
    expect(e.group).not.toBe("same");
  });
});

describe("selectByNames", () => {
  const entries = compareInventories(
    [
      skill({ dirName: "a" }),
      skill({ dirName: "a", provider: "codex" }),
      skill({ dirName: "b-dir", name: "b-name" }),
      skill({ dirName: "same", digest: "s" }),
    ],
    [skill({ dirName: "same", digest: "s" }), skill({ dirName: "there" })],
  );

  it("matches the folder, the name or tool/folder, across tools", () => {
    const pick = selectByNames(entries, ["a", "b-name", "codex/a"]);
    expect(pick.selected.map((e) => e.key)).toEqual([
      "claude/a",
      "codex/a",
      "claude/b-dir",
    ]);
    expect(pick.unknown).toEqual([]);
  });

  it("separates names it cannot push and names it does not know", () => {
    const pick = selectByNames(entries, ["same", "there", "ghost"]);
    expect(pick.selected).toEqual([]);
    expect(pick.notPushable.map((e) => e.dirName)).toEqual(["same", "there"]);
    expect(pick.unknown).toEqual(["ghost"]);
  });
});

describe("planInstall", () => {
  const lockWith = (entry: Record<string, unknown>): LockFile => ({
    version: 1,
    skills: {
      a: {
        source: "github:acme/skills",
        commitHash: "abc",
        ref: "v1",
        installedAt: "",
        provider: "claude",
        skillPath: "skills/a",
        sourceType: "github",
        ...entry,
      } as LockFile["skills"][string],
    },
  });
  const a = skill({ dirName: "a" });

  it("uses the recorded GitHub source, ref and path", () => {
    expect(planInstall(a, lockWith({}))).toEqual({
      method: "github",
      source: "github:acme/skills#v1:skills/a",
    });
    expect(planInstall(a, lockWith({ skillPath: "" }))).toEqual({
      method: "github",
      source: "github:acme/skills#v1",
    });
    expect(planInstall(a, lockWith({ sourceType: "registry" })).method).toBe(
      "github",
    );
  });

  it.each([
    ["no lock entry", EMPTY_LOCK],
    [
      "a local source",
      lockWith({ source: "local:/src/a", sourceType: "local" }),
    ],
    ["a link", lockWith({ source: "link:/x", sourceType: "local" })],
    ["another tool's install", lockWith({ provider: "codex" })],
    ["a ref with shell syntax", lockWith({ ref: "v1;id" })],
    ["a path with shell syntax", lockWith({ skillPath: "$(id)" })],
    ["a path without a ref", lockWith({ ref: null })],
    ["an odd repo", lockWith({ source: "github:a b/c" })],
  ])("copies the folder for %s", (_label, lock) => {
    expect(planInstall(a, lock)).toEqual({ method: "copy" });
  });

  it("trusts a recorded targetDir only for that exact folder", () => {
    // Same tool, but the entry was installed to another folder.
    expect(planInstall(a, lockWith({ targetDir: "/x/other" }))).toEqual({
      method: "copy",
    });
    // targetDir is this folder: the recorded source is used.
    expect(planInstall(a, lockWith({ targetDir: a.path }))).toEqual({
      method: "github",
      source: "github:acme/skills#v1:skills/a",
    });
  });

  it("copies a renamed folder found only by its frontmatter name", () => {
    // ~/.claude/skills/a-mine still says `name: a`; the lock entry is a's.
    const mine = skill({ dirName: "a-mine", name: "a" });
    expect(planInstall(mine, lockWith({}))).toEqual({ method: "copy" });
    // Without targetDir, an entry under the folder name, same tool, is used.
    expect(planInstall(a, lockWith({ targetDir: undefined }))).toEqual({
      method: "github",
      source: "github:acme/skills#v1:skills/a",
    });
  });
});

describe("connectTimeoutFromEnv", () => {
  it.each([
    [undefined, DEFAULT_CONNECT_TIMEOUT_SEC],
    ["", DEFAULT_CONNECT_TIMEOUT_SEC],
    ["3", 3],
    ["0", DEFAULT_CONNECT_TIMEOUT_SEC],
    ["301", DEFAULT_CONNECT_TIMEOUT_SEC],
    ["2.5", DEFAULT_CONNECT_TIMEOUT_SEC],
    ["abc", DEFAULT_CONNECT_TIMEOUT_SEC],
  ])("%s -> %d", (value, expected) => {
    expect(connectTimeoutFromEnv(value)).toBe(expected);
  });
});

describe("tailText", () => {
  it("keeps the last non-empty lines within the limit", () => {
    expect(tailText("a\n\nb\nc\n", 2)).toBe("b\nc");
    expect(tailText("x".repeat(50), 1, 10)).toBe("x".repeat(10));
  });
});

describe("SshRemote", () => {
  it("refuses an invalid host at construction", () => {
    expect(() => new SshRemote("-oProxyCommand=x")).toThrow(SyncError);
  });

  it("builds a non-interactive argv with the host after --", () => {
    const r = new SshRemote("devbox", { connectTimeoutSec: 7 });
    expect(r.argv("'asm' '--version'")).toEqual([
      "ssh",
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=7",
      "--",
      "devbox",
      "'asm' '--version'",
    ]);
  });

  const fake =
    (
      reply: (cmd: string) => {
        exitCode: number;
        stdout?: string;
        stderr?: string;
        timedOut?: boolean;
      },
      seen: string[] = [],
    ): CommandRunner =>
    async (argv) => {
      const cmd = argv.at(-1)!;
      seen.push(cmd);
      const r = reply(cmd);
      return { stdout: "", stderr: "", ...r };
    };

  it("turns a timeout, exit 255 and a missing ssh into connection errors", async () => {
    for (const reply of [
      { exitCode: 124, timedOut: true },
      { exitCode: 255, stderr: "Permission denied (publickey)." },
      { exitCode: 127, stderr: "spawn ssh ENOENT" },
    ]) {
      const r = new SshRemote("devbox", { run: fake(() => reply) });
      await expect(r.asmVersion()).rejects.toBeInstanceOf(SshConnectionError);
    }
  });

  it("reads the remote version and inventory", async () => {
    const manifest = {
      version: 1,
      exportedAt: "x",
      digest: DIGEST_SCHEME,
      skills: [skill({ dirName: "a" })],
    };
    const r = new SshRemote("devbox", {
      run: fake((cmd) =>
        cmd.includes("--version")
          ? { exitCode: 0, stdout: "asm v2.27.0 (abc1234)\n" }
          : { exitCode: 0, stdout: JSON.stringify(manifest) },
      ),
    });
    expect(await r.asmVersion()).toBe("2.27.0");
    expect((await r.inventory("2.27.0")).skills[0].dirName).toBe("a");
  });

  it("reports a missing or old remote asm with the install command", async () => {
    const missing = new SshRemote("devbox", {
      run: fake(() => ({ exitCode: 127, stderr: "sh: asm: not found" })),
    });
    await expect(missing.asmVersion()).rejects.toMatchObject({
      message: expect.stringContaining("asm is not installed on devbox"),
      hint: expect.stringContaining("npm install -g agent-skill-manager"),
    });
    const noDigest = new SshRemote("devbox", {
      run: fake(() => ({
        exitCode: 0,
        stdout: JSON.stringify({ version: 1, exportedAt: "x", skills: [] }),
      })),
    });
    await expect(noDigest.inventory("2.26.0")).rejects.toThrow(/too old/);
  });

  it("refuses an inventory that is not JSON or not a manifest", async () => {
    for (const stdout of ["nope", JSON.stringify({ version: 2 })]) {
      const r = new SshRemote("devbox", {
        run: fake(() => ({ exitCode: 0, stdout })),
      });
      await expect(r.inventory("x")).rejects.toBeInstanceOf(SyncError);
    }
  });

  it("accepts only a mktemp path it recognises", async () => {
    const odd = new SshRemote("devbox", {
      run: fake(() => ({ exitCode: 0, stdout: "/tmp/x; rm -rf ~\n" })),
    });
    await expect(odd.makeTempDir()).rejects.toThrow(/temp folder/);
    const ok = new SshRemote("devbox", {
      run: fake(() => ({ exitCode: 0, stdout: "/tmp/asm-sync.AbC123\n" })),
    });
    expect(await ok.makeTempDir()).toBe("/tmp/asm-sync.AbC123");
  });

  it("reads an install failure from --json, then stderr, then the exit code", async () => {
    const a = skill({ dirName: "a" });
    const run = (r: { exitCode: number; stdout?: string; stderr?: string }) =>
      new SshRemote("devbox", { run: fake(() => r) }).install("src", a, false);
    expect(await run({ exitCode: 0, stdout: "{}" })).toBeNull();
    expect(
      await run({
        exitCode: 1,
        stdout: JSON.stringify({ success: false, error: "blocked" }),
      }),
    ).toBe("blocked");
    expect(await run({ exitCode: 1, stderr: "x\nlast line\n" })).toBe(
      "last line",
    );
    expect(await run({ exitCode: 9 })).toBe("remote asm install exited 9");
    // asm exits 0 with [] when the one skill failed: not an install.
    expect(
      await run({
        exitCode: 0,
        stdout: "[]\n",
        stderr: "  ✗ a: copy failed\n",
      }),
    ).toBe("✗ a: copy failed");
    expect(await run({ exitCode: 0, stdout: "[]" })).toBe(
      "remote asm install reported no installed skill",
    );
    expect(await run({ exitCode: 0, stdout: "Installed!" })).toBe(
      "remote asm install reported no installed skill",
    );
    expect(await run({ exitCode: 0, stdout: '[{"name":"a"}]' })).toBeNull();
  });
});

describe("pushSkills", () => {
  let dir: string | null = null;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = null;
  });

  const entry = (
    s: ExportedSkill,
    remote: ExportedSkill | null,
  ): SyncEntry => ({
    key: `${s.provider}/${s.dirName}`,
    name: s.name,
    dirName: s.dirName,
    provider: s.provider,
    group: remote ? "newer-here" : "only-here",
    basis: null,
    local: s,
    remote,
  });

  it("stops at a lost connection, fails the rest, and still removes the temp folder", async () => {
    dir = await mkdtemp(join(tmpdir(), "asm-push-"));
    await writeFile(join(dir, "SKILL.md"), "x");
    const seen: string[] = [];
    let installs = 0;
    const remote = new SshRemote("devbox", {
      run: async (argv) => {
        const cmd = argv.at(-1)!;
        seen.push(cmd);
        if (cmd.includes("mktemp")) {
          return { exitCode: 0, stdout: "/tmp/asm-sync.T3st\n", stderr: "" };
        }
        if (cmd.includes("'install'") && ++installs === 2) {
          return { exitCode: 255, stdout: "", stderr: "Connection reset" };
        }
        return { exitCode: 0, stdout: "{}", stderr: "" };
      },
    });
    const a = skill({ dirName: "a", path: dir });
    const out = await pushSkills(
      remote,
      [
        entry(a, null),
        entry(skill({ dirName: "b", path: dir }), a),
        entry(skill({ dirName: "c", path: dir }), null),
      ],
      EMPTY_LOCK,
    );
    expect(out.results.map((r) => r.status)).toEqual([
      "installed",
      "failed",
      "failed",
    ]);
    expect(out.aborted).toBeInstanceOf(SshConnectionError);
    expect(out.results[2].reason).toContain("Could not connect");
    expect(out.tempDirRemoved).toBe(true);
    expect(seen.at(-1)).toBe("'rm' '-rf' '--' '/tmp/asm-sync.T3st'");
    // Shell syntax runs as a fixed sh script; the login shell sees only
    // single-quoted words, and the folder is the script's $1.
    expect(seen[0]).toBe(
      `'sh' '-c' 'umask 077 && mktemp -d "\${TMPDIR:-/tmp}/asm-sync.XXXXXXXX"'`,
    );
    expect(seen[1]).toBe(
      `'sh' '-c' 'mkdir -- "$1" && tar -xf - -C "$1"' 'sh' '/tmp/asm-sync.T3st/1'`,
    );
    // The skill already on the remote was installed with --force.
    expect(seen.filter((c) => c.includes("'install'"))[1]).toContain(
      "'--force'",
    );
  });

  it("fails copies but still installs GitHub skills when no temp folder can be made", async () => {
    const remote = new SshRemote("devbox", {
      run: async (argv) =>
        argv.at(-1)!.includes("mktemp")
          ? { exitCode: 1, stdout: "", stderr: "mktemp: no space" }
          : { exitCode: 0, stdout: "{}", stderr: "" },
    });
    const lock: LockFile = {
      version: 1,
      skills: {
        gh: {
          source: "github:o/r",
          commitHash: "",
          ref: "main",
          installedAt: "",
          provider: "claude",
          sourceType: "github",
        },
      },
    };
    const out = await pushSkills(
      remote,
      [
        entry(skill({ dirName: "a" }), null),
        entry(skill({ dirName: "gh" }), null),
      ],
      lock,
    );
    expect(out.results.map((r) => [r.name, r.status, r.method])).toEqual([
      ["a", "failed", "copy"],
      ["gh", "installed", "github"],
    ]);
    expect(out.results[0].reason).toContain("temp folder");
    expect(out.tempDirRemoved).toBeNull();
  });
});

describe("buildSkillArchive", () => {
  const hasTar =
    process.platform !== "win32" &&
    spawnSync("tar", ["--version"], { stdio: "ignore" }).status === 0;

  it.skipIf(!hasTar)(
    "archives the import file walk: nested files, followed symlinks, no .git",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "asm-archive-"));
      try {
        const src = join(root, "src");
        await mkdir(join(src, "refs", "deep"), { recursive: true });
        await mkdir(join(src, ".git"), { recursive: true });
        await writeFile(join(src, "SKILL.md"), "# s");
        await writeFile(join(src, "refs", "deep", "r.md"), "r");
        await writeFile(join(src, ".git", "HEAD"), "ref");
        await writeFile(join(root, "outside.md"), "linked");
        await symlink(join(root, "outside.md"), join(src, "link.md"));
        const tar = await buildSkillArchive(src);
        const list = spawnSync("tar", ["-tf", "-"], { input: tar });
        expect(String(list.stdout).split("\n").filter(Boolean).sort()).toEqual([
          "SKILL.md",
          "link.md",
          "refs/",
          "refs/deep/",
          "refs/deep/r.md",
        ]);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});
