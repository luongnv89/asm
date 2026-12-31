import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import {
  chmod,
  mkdtemp,
  mkdir,
  rm,
  symlink,
  truncate,
  writeFile,
} from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { spawnSync } from "child_process";
import {
  buildSkillArchive,
  changedOnRemote,
  compareInventories,
  compareVersions,
  copyRefusal,
  MAX_COPY_BYTES,
  connectTimeoutFromEnv,
  DEFAULT_CONNECT_TIMEOUT_SEC,
  editNotCarried,
  isDefaultSelected,
  isPushable,
  MAX_INVENTORY_BYTES,
  MAX_OUTPUT_BYTES,
  planInstall,
  pushSkills,
  selectByNames,
  SshConnectionError,
  SshRemote,
  SyncError,
  tailText,
  sshDestination,
  validateHost,
  type CommandRunner,
  type PushControl,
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

/** What the remote asm prints for an installed skill: the --name folder. */
function ack(cmd: string): string {
  const m = /'--name' '([^']*)'/.exec(cmd);
  return JSON.stringify({ success: true, name: m ? m[1] : "" });
}

/** The temp-folder mkdir line, and the suffix asm chose for it. */
function tempSuffixOf(cmd: string): string | null {
  return cmd.includes("asm-sync.$1") && cmd.includes("mkdir")
    ? (/'([0-9a-f]{16})'$/.exec(cmd)?.[1] ?? null)
    : null;
}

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
  // `undefined` reads the default parameter, process.env: pin it.
  beforeEach(() => {
    vi.stubEnv("ASM_SYNC_CONNECT_TIMEOUT", undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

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
      "StrictHostKeyChecking=yes",
      "-o",
      "UpdateHostKeys=no",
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

  it("accepts only the temp path it named", async () => {
    const suffix = "0123456789abcdef";
    for (const stdout of [
      "/tmp/x; rm -rf ~\n",
      "/tmp/asm-sync.fedcba9876543210\n", // another folder's name
      "relative/asm-sync.0123456789abcdef\n",
    ]) {
      const odd = new SshRemote("devbox", {
        run: fake(() => ({ exitCode: 0, stdout })),
      });
      await expect(odd.makeTempDir(suffix)).rejects.toThrow(/temp folder/);
    }
    const seen: string[] = [];
    const ok = new SshRemote("devbox", {
      run: fake(
        () => ({ exitCode: 0, stdout: `/tmp/asm-sync.${suffix}` }),
        seen,
      ),
    });
    expect(await ok.makeTempDir(suffix)).toBe(`/tmp/asm-sync.${suffix}`);
    // A fixed sh script; the name asm chose is its $1 (mkdir, mode 0700).
    expect(seen[0]).toBe(
      `'sh' '-c' 'umask 077 && d="\${TMPDIR:-/tmp}/asm-sync.$1" && mkdir -- "$d" || exit 1; case "$d" in /*) bad=$(printf %s "$d" | LC_ALL=C tr -d "A-Za-z0-9._/-"; echo .) ;; *) bad=relative ;; esac; [ "$bad" = . ] || { rm -rf -- "$d"; echo "unusable temp folder path: $d" >&2; exit 3; }; echo "$d"' 'sh' '${suffix}'`,
    );
  });

  it("reads an install failure from --json, then stderr, then the exit code", async () => {
    const a = skill({ dirName: "a" });
    const run = (r: { exitCode: number; stdout?: string; stderr?: string }) =>
      new SshRemote("devbox", { run: fake(() => r) }).install("src", a, false);
    // A positive report of this skill: by folder or name, or by path.
    expect(
      await run({ exitCode: 0, stdout: '{"success":true,"name":"a"}' }),
    ).toBeNull();
    expect(
      await run({ exitCode: 0, stdout: '{"name":"A","path":"/r/skills/a/"}' }),
    ).toBeNull();
    // Exit 0 without one is not an install (#954 review).
    for (const stdout of [
      "{}",
      "[null]",
      "[{}]",
      '{"success":true,"name":"other","path":"/r/other"}',
      '[{"success":false,"name":"a"}]',
    ]) {
      expect(await run({ exitCode: 0, stdout })).toBe(
        "remote asm install reported no installed skill",
      );
    }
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
    // An older remote asm (before #1027) exits 0 with [] when the one skill
    // failed: not an install.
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
    // Since #1027 the remote exits 1 with the cause in `failed`: the reason
    // is that cause, not the count in `error`.
    expect(
      await run({
        exitCode: 1,
        stdout: JSON.stringify({
          success: false,
          error: "1 skill(s) failed to install: a",
          installed: [],
          failed: [{ name: "a", error: "Failed to install: EACCES" }],
        }),
        stderr: "  ✗ a: Failed to install: EACCES\n",
      }),
    ).toBe("Failed to install: EACCES");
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
    let tmp = "";
    const remote = new SshRemote("devbox", {
      run: async (argv) => {
        const cmd = argv.at(-1)!;
        seen.push(cmd);
        const suffix = tempSuffixOf(cmd);
        if (suffix) {
          tmp = `/tmp/asm-sync.${suffix}`;
          return { exitCode: 0, stdout: `${tmp}\n`, stderr: "" };
        }
        if (cmd.includes("'install'") && ++installs === 2) {
          return { exitCode: 255, stdout: "", stderr: "Connection reset" };
        }
        return { exitCode: 0, stdout: ack(cmd), stderr: "" };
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
    expect(seen.at(-1)).toBe(`'rm' '-rf' '--' '${tmp}'`);
    // Shell syntax runs as a fixed sh script; the login shell sees only
    // single-quoted words, and the folder is the script's $1.
    const suffix = tempSuffixOf(seen[0]);
    expect(suffix).toMatch(/^[0-9a-f]{16}$/);
    expect(seen[0]).toBe(
      `'sh' '-c' 'umask 077 && d="\${TMPDIR:-/tmp}/asm-sync.$1" && mkdir -- "$d" || exit 1; case "$d" in /*) bad=$(printf %s "$d" | LC_ALL=C tr -d "A-Za-z0-9._/-"; echo .) ;; *) bad=relative ;; esac; [ "$bad" = . ] || { rm -rf -- "$d"; echo "unusable temp folder path: $d" >&2; exit 3; }; echo "$d"' 'sh' '${suffix}'`,
    );
    expect(seen[1]).toBe(
      `'sh' '-c' 'mkdir -- "$1" && tar -xf - -C "$1"' 'sh' '${tmp}/1'`,
    );
    // The skill already on the remote was installed with --force.
    expect(seen.filter((c) => c.includes("'install'"))[1]).toContain(
      "'--force'",
    );
  });

  it("fails copies but still installs GitHub skills when no temp folder can be made", async () => {
    // A real folder: a missing one is refused before any temp folder.
    dir = await mkdtemp(join(tmpdir(), "asm-push-"));
    await writeFile(join(dir, "SKILL.md"), "x");
    const remote = new SshRemote("devbox", {
      run: async (argv) =>
        tempSuffixOf(argv.at(-1)!)
          ? { exitCode: 1, stdout: "", stderr: "mkdir: no space" }
          : { exitCode: 0, stdout: ack(argv.at(-1)!), stderr: "" },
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
    const control: PushControl = {};
    const out = await pushSkills(
      remote,
      [
        entry(skill({ dirName: "a", path: dir }), null),
        entry(skill({ dirName: "gh" }), null),
      ],
      lock,
      () => {},
      control,
    );
    expect(out.results.map((r) => [r.name, r.status, r.method])).toEqual([
      ["a", "failed", "copy"],
      ["gh", "installed", "github"],
    ]);
    expect(out.results[0].reason).toContain("temp folder");
    expect(out.tempDirRemoved).toBeNull();
    // No folder was made: a later Ctrl-C must not try to remove one.
    expect(control.tempSuffix).toBeUndefined();
  });

  it("#975 M3: removes the temp folder by its name when asm refuses the path made", async () => {
    dir = await mkdtemp(join(tmpdir(), "asm-push-"));
    await writeFile(join(dir, "SKILL.md"), "x");
    const seen: string[] = [];
    const remote = new SshRemote("devbox", {
      run: async (argv) => {
        const cmd = argv.at(-1)!;
        seen.push(cmd);
        const suffix = tempSuffixOf(cmd);
        // The script made the folder but printed a path asm refuses.
        return suffix
          ? { exitCode: 0, stdout: `/odd dir/asm-sync.${suffix}\n`, stderr: "" }
          : { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    const control: PushControl = {};
    const out = await pushSkills(
      remote,
      [entry(skill({ dirName: "a", path: dir }), null)],
      EMPTY_LOCK,
      () => {},
      control,
    );
    expect(out.results[0]).toMatchObject({ status: "failed" });
    expect(out.results[0].reason).toContain("temp folder");
    const suffix = tempSuffixOf(seen[0])!;
    expect(seen.slice(1)).toEqual([
      `'sh' '-c' 'rm -rf -- "\${TMPDIR:-/tmp}/asm-sync.$1"' 'sh' '${suffix}'`,
    ]);
    expect(control.tempSuffix).toBeUndefined();
  });

  it("#979: re-checks before each later install, skips skills gained mid-push, and shares one read across consecutive skips", async () => {
    dir = await mkdtemp(join(tmpdir(), "asm-push-"));
    await writeFile(join(dir, "SKILL.md"), "x");
    const seen: string[] = [];
    let installs = 0;
    const remote = new SshRemote("devbox", {
      run: async (argv) => {
        const cmd = argv.at(-1)!;
        seen.push(cmd);
        const suffix = tempSuffixOf(cmd);
        if (suffix) {
          return {
            exitCode: 0,
            stdout: `/tmp/asm-sync.${suffix}\n`,
            stderr: "",
          };
        }
        if (cmd.includes("'export'")) {
          const skills =
            installs >= 1
              ? [
                  skill({ dirName: "b", version: "9.0.0" }),
                  skill({ dirName: "c", version: "9.0.0" }),
                ]
              : [];
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              version: 1,
              exportedAt: "x",
              digest: DIGEST_SCHEME,
              skills,
            }),
            stderr: "",
          };
        }
        if (cmd.includes("'install'")) installs++;
        return { exitCode: 0, stdout: ack(cmd), stderr: "" };
      },
    });
    const out = await pushSkills(
      remote,
      [
        entry(skill({ dirName: "a", path: dir }), null),
        entry(skill({ dirName: "b", path: dir }), null),
        entry(skill({ dirName: "c", path: dir }), null),
        entry(skill({ dirName: "d", path: dir }), null),
      ],
      EMPTY_LOCK,
      () => {},
      {},
      { host: "devbox", remoteVersion: "2.99.0", initial: [] },
    );
    expect(
      out.results.map((r) => [r.name, r.status, r.method, r.reason]),
    ).toEqual([
      ["a", "installed", "copy", undefined],
      [
        "b",
        "skipped",
        null,
        "installed on devbox since the comparison; run asm sync again",
      ],
      [
        "c",
        "skipped",
        null,
        "installed on devbox since the comparison; run asm sync again",
      ],
      ["d", "installed", "copy", undefined],
    ]);
    // One mid-push export after `a` covered `b`, `c`, and `d` without
    // re-reading between skipped skills or duplicating the pre-push read.
    expect(seen.filter((c) => c.includes("'export'"))).toHaveLength(1);
    expect(seen.filter((c) => c.includes("tar -xf"))).toHaveLength(2);
    expect(seen.filter((c) => c.includes("'install'"))).toHaveLength(2);
    expect(out.tempDirRemoved).toBe(true);
  });

  it("#979: fails closed when the mid-push remote inventory fails and still cleans up", async () => {
    dir = await mkdtemp(join(tmpdir(), "asm-push-"));
    await writeFile(join(dir, "SKILL.md"), "x");
    const seen: string[] = [];
    const remote = new SshRemote("devbox", {
      run: async (argv) => {
        const cmd = argv.at(-1)!;
        seen.push(cmd);
        const suffix = tempSuffixOf(cmd);
        if (suffix) {
          return {
            exitCode: 0,
            stdout: `/tmp/asm-sync.${suffix}\n`,
            stderr: "",
          };
        }
        if (cmd.includes("'export'")) {
          return { exitCode: 1, stdout: "", stderr: "export boom" };
        }
        return { exitCode: 0, stdout: ack(cmd), stderr: "" };
      },
    });
    const out = await pushSkills(
      remote,
      [
        entry(skill({ dirName: "a", path: dir }), null),
        entry(skill({ dirName: "b", path: dir }), null),
      ],
      EMPTY_LOCK,
      () => {},
      {},
      { host: "devbox", remoteVersion: "2.99.0", initial: [] },
    );
    expect(out.results.map((r) => [r.name, r.status])).toEqual([
      ["a", "installed"],
      ["b", "failed"],
    ]);
    expect(out.results[1].reason).toContain('"asm export" failed on devbox');
    expect(seen.filter((c) => c.includes("'install'"))).toHaveLength(1);
    expect(out.tempDirRemoved).toBe(true);
  });

  it("#979: a Ctrl-C aborting the mid-push re-check skips remaining skills as interrupted", async () => {
    dir = await mkdtemp(join(tmpdir(), "asm-push-"));
    await writeFile(join(dir, "SKILL.md"), "x");
    const control: PushControl = {};
    const run: CommandRunner = (argv, opts) =>
      new Promise((resolve) => {
        const cmd = argv.at(-1)!;
        const suffix = tempSuffixOf(cmd);
        if (suffix) {
          resolve({
            exitCode: 0,
            stdout: `/tmp/asm-sync.${suffix}\n`,
            stderr: "",
          });
          return;
        }
        if (cmd.includes("'export'")) {
          opts.signal?.addEventListener("abort", () =>
            resolve({ exitCode: 130, stdout: "", stderr: "", aborted: true }),
          );
          queueMicrotask(() => {
            control.stop = true;
            remote.abortAll();
          });
          return;
        }
        resolve({ exitCode: 0, stdout: ack(cmd), stderr: "" });
      });
    const remote = new SshRemote("devbox", { run });
    const out = await pushSkills(
      remote,
      [
        entry(skill({ dirName: "a", path: dir }), null),
        entry(skill({ dirName: "b", path: dir }), null),
        entry(skill({ dirName: "c", path: dir }), null),
      ],
      EMPTY_LOCK,
      () => {},
      control,
      { host: "devbox", remoteVersion: "2.99.0", initial: [] },
    );
    expect(out.results.map((r) => [r.name, r.status, r.reason])).toEqual([
      ["a", "installed", undefined],
      ["b", "skipped", "interrupted"],
      ["c", "skipped", "interrupted"],
    ]);
    expect(out.aborted).toBeNull();
  });
});

describe("buildSkillArchive", () => {
  const hasTar =
    process.platform !== "win32" &&
    spawnSync("tar", ["--version"], { stdio: "ignore" }).status === 0;
  const hasMkfifo =
    process.platform !== "win32" &&
    spawnSync("mkfifo", ["--version"], { stdio: "ignore" }).error === undefined;

  let root: string;
  let src: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "asm-archive-"));
    src = join(root, "src");
    await mkdir(join(src, "refs", "deep"), { recursive: true });
    await writeFile(join(src, "SKILL.md"), "# s");
    await writeFile(join(src, "refs", "deep", "r.md"), "r");
    await mkdir(join(root, "outside-dir"));
    await writeFile(join(root, "outside-dir", "secret.txt"), "TOP-SECRET");
    await writeFile(join(root, "outside.md"), "TOP-SECRET-KEY");
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const list = (tar: Buffer) =>
    String(spawnSync("tar", ["-tf", "-"], { input: tar }).stdout)
      .split("\n")
      .filter(Boolean)
      .sort();

  it.skipIf(!hasTar)(
    "archives regular files and in-folder links as their content, skips .git",
    async () => {
      await mkdir(join(src, ".git"), { recursive: true });
      await writeFile(join(src, ".git", "HEAD"), "ref");
      await symlink("refs/deep/r.md", join(src, "alias.md"));
      await symlink("refs", join(src, "refs-link"));
      const tar = await buildSkillArchive(src);
      expect(list(tar)).toEqual([
        "SKILL.md",
        "alias.md",
        "refs-link/",
        "refs-link/deep/",
        "refs-link/deep/r.md",
        "refs/",
        "refs/deep/",
        "refs/deep/r.md",
      ]);
      const out = spawnSync("tar", ["-xOf", "-", "alias.md"], { input: tar });
      expect(String(out.stdout)).toBe("r");
    },
  );

  it.each([
    [
      "a link to a file outside the folder",
      async () => symlink(join(root, "outside.md"), join(src, "notes.md")),
      "notes.md (link to a file outside the folder)",
    ],
    [
      "a link to a folder outside the folder",
      async () => symlink(join(root, "outside-dir"), join(src, "linked")),
      "linked (link to a folder outside the folder)",
    ],
    [
      "a dangling link",
      async () => symlink(join(root, "gone.md"), join(src, "gone.md")),
      "gone.md (dangling link)",
    ],
    [
      "a looping link",
      async () => symlink("loop.md", join(src, "loop.md")),
      "loop.md (",
    ],
  ])("refuses to copy a skill with %s, naming it", async (_l, make, named) => {
    await make();
    const err = await buildSkillArchive(src).then(
      () => null,
      (e: Error) => e,
    );
    expect(err?.message).toContain("not copied: ");
    expect(err?.message).toContain(named);
    expect(err?.message).toContain(
      "asm sync copies only regular files inside the skill folder",
    );
    expect(err?.message).not.toContain("TOP-SECRET");
  });

  it.skipIf(!hasMkfifo)(
    "refuses a FIFO at once instead of blocking on it",
    async () => {
      spawnSync("mkfifo", [join(src, "pipe")]);
      const started = Date.now();
      await expect(buildSkillArchive(src)).rejects.toThrow(
        "pipe (not a regular file)",
      );
      expect(Date.now() - started).toBeLessThan(5_000);
    },
    10_000,
  );

  it("refuses a folder that is gone instead of sending an empty archive", async () => {
    await expect(buildSkillArchive(join(root, "gone"))).rejects.toThrow(
      "not copied: . (could not be read)",
    );
  });
});

describe("IPv6 hosts (#919 N4)", () => {
  it.each(["::1", "me@::1", "fe80::1", "[::1]", "me@[fe80::1]", "2001:db8::2"])(
    "accepts %s",
    (host) => {
      expect(validateHost(host)).toBeNull();
    },
  );

  it.each(["[::1", "::1]", "devbox:22", "a:b", "[devbox]", "-::1"])(
    "refuses %s",
    (host) => {
      expect(validateHost(host)).toMatch(/^Invalid host/);
    },
  );

  it("passes ssh the literal without brackets, still after --", () => {
    expect(sshDestination("[::1]")).toBe("::1");
    expect(sshDestination("me@[fe80::1]")).toBe("me@fe80::1");
    expect(sshDestination("devbox")).toBe("devbox");
    const argv = new SshRemote("me@[fe80::1]").argv("x");
    expect(argv.slice(-3)).toEqual(["--", "me@fe80::1", "x"]);
  });
});

describe("output cap (#919 N2)", () => {
  it("passes a cap on every call: 32 MiB for the inventory, 1 MiB elsewhere", async () => {
    const caps: number[] = [];
    const r = new SshRemote("devbox", {
      run: async (_argv, opts) => {
        caps.push(opts.maxOutputBytes);
        return {
          exitCode: 0,
          stdout: _argv.at(-1)!.includes("export")
            ? JSON.stringify({
                version: 1,
                exportedAt: "x",
                digest: DIGEST_SCHEME,
                skills: [],
              })
            : "asm v9.9.9",
          stderr: "",
        };
      },
    });
    await r.asmVersion();
    await r.inventory("9.9.9");
    expect(caps).toEqual([MAX_OUTPUT_BYTES, MAX_INVENTORY_BYTES]);
  });

  it("turns a flood into a SyncError, not a crash", async () => {
    const r = new SshRemote("devbox", {
      run: async () => ({
        exitCode: 124,
        stdout: "x".repeat(10),
        stderr: "",
        outputLimitExceeded: true,
      }),
    });
    const err = await r.inventory("9").then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(SyncError);
    expect(err).not.toBeInstanceOf(SshConnectionError);
    expect((err as Error).message).toContain("more than 32 MiB");
  });
});

describe("GitHub plans and local edits (#919 S2)", () => {
  const lock = (path: string): LockFile => ({
    version: 1,
    skills: {
      gh: {
        source: "github:o/r",
        commitHash: "",
        ref: "main",
        installedAt: "",
        provider: "claude",
        targetDir: path,
        sourceType: "github",
      },
    },
  });
  const entryOf = (basis: SyncEntry["basis"]): SyncEntry => {
    const [e] = compareInventories(
      [skill({ dirName: "gh", path: "/x/gh" })],
      [skill({ dirName: "gh", digest: "other" })],
    );
    return { ...e, group: "newer-here", basis };
  };

  it("does not tick a GitHub skill whose only change is a local edit", () => {
    for (const basis of ["modified", "unknown"] as const) {
      const e = entryOf(basis);
      expect(editNotCarried(e, lock("/x/gh"))).toBe(true);
      expect(isDefaultSelected(e, lock("/x/gh"))).toBe(false);
    }
  });

  it("still ticks a newer version from GitHub, and a copied skill", () => {
    expect(isDefaultSelected(entryOf("version"), lock("/x/gh"))).toBe(true);
    // Lock entry for another folder: the plan is a copy, which carries edits.
    expect(isDefaultSelected(entryOf("modified"), lock("/x/other"))).toBe(true);
    expect(isDefaultSelected(entryOf("modified"))).toBe(true);
  });
});

describe("pushSkills with a refused folder", () => {
  it("fails that skill before any remote call and still pushes the next", async () => {
    const root = await mkdtemp(join(tmpdir(), "asm-refuse-"));
    try {
      const bad = join(root, "bad");
      const good = join(root, "good");
      await mkdir(bad);
      await mkdir(good);
      await writeFile(join(bad, "SKILL.md"), "x");
      await writeFile(join(good, "SKILL.md"), "x");
      await writeFile(join(root, "key"), "TOP-SECRET");
      await symlink(join(root, "key"), join(bad, "notes.md"));
      const seen: string[] = [];
      const remote = new SshRemote("devbox", {
        run: async (argv) => {
          seen.push(argv.at(-1)!);
          const suffix = tempSuffixOf(argv.at(-1)!);
          return suffix
            ? { exitCode: 0, stdout: `/tmp/asm-sync.${suffix}\n`, stderr: "" }
            : { exitCode: 0, stdout: ack(argv.at(-1)!), stderr: "" };
        },
      });
      const mk = (dirName: string, path: string): SyncEntry => ({
        key: `claude/${dirName}`,
        name: dirName,
        dirName,
        provider: "claude",
        group: "only-here",
        basis: null,
        local: skill({ dirName, path }),
        remote: null,
      });
      const out = await pushSkills(
        remote,
        [mk("bad", bad), mk("good", good)],
        EMPTY_LOCK,
      );
      expect(out.results.map((r) => r.status)).toEqual(["failed", "installed"]);
      expect(out.results[0].reason).toContain(
        "notes.md (link to a file outside the folder)",
      );
      // The first remote call is the temp folder for "good".
      expect(tempSuffixOf(seen[0])).not.toBeNull();
      expect(seen.join("\n")).not.toContain("TOP-SECRET");
      // Alone, the refused skill makes no remote call at all.
      seen.length = 0;
      const alone = await pushSkills(remote, [mk("bad", bad)], EMPTY_LOCK);
      expect(alone.results.map((r) => r.status)).toEqual(["failed"]);
      expect(alone.tempDir).toBeNull();
      expect(seen).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("compareVersions: semver precedence (#954 review)", () => {
  it.each([
    ["2.0.0-rc.1", "2.0.0", -1],
    ["2.0.0", "2.0.0-rc.1", 1],
    ["1.0.0-alpha", "1.0.0-alpha.1", -1],
    ["1.0.0-alpha.1", "1.0.0-alpha.beta", -1],
    ["1.0.0-alpha.beta", "1.0.0-beta", -1],
    ["1.0.0-beta.2", "1.0.0-beta.11", -1],
    ["1.0.0-beta.11", "1.0.0-rc.1", -1],
    ["1.0.0+build.5", "1.0.0", 0],
    ["v1.10.0", "1.9.9", 1],
    ["1.10.2", "1.10.0", 1],
    ["1.0", "1.0.0", 0],
    ["99999999999999999999.0.0", "99999999999999999998.0.0", 1],
  ])("%s vs %s -> %d", (a, b, sign) => {
    expect(Math.sign(compareVersions(a, b))).toBe(sign);
  });

  it("a local prerelease of the remote release is newer there, not ticked", () => {
    const [e] = compareInventories(
      [skill({ dirName: "a", version: "2.0.0-rc.1", digest: "x" })],
      [skill({ dirName: "a", version: "2.0.0", digest: "y" })],
    );
    expect([e.group, e.basis]).toEqual(["newer-there", "version"]);
    expect(isDefaultSelected(e)).toBe(false);
  });
});

describe("planInstall lock entry choice (#954 review)", () => {
  const gh = (over: Record<string, unknown>) =>
    ({
      source: "github:acme/skills",
      commitHash: "abc",
      ref: "v1",
      installedAt: "",
      provider: "claude",
      sourceType: "github",
      ...over,
    }) as LockFile["skills"][string];

  it("prefers the entry recorded for this folder over an unrelated one under the folder name", () => {
    const s = skill({ dirName: "probe", name: "probe-skill" });
    const lock: LockFile = {
      version: 1,
      skills: {
        probe: gh({ targetDir: "/elsewhere/probe", skillPath: "skills/other" }),
        "probe-skill": gh({ targetDir: s.path, skillPath: "skills/probe" }),
      },
    };
    expect(planInstall(s, lock)).toEqual({
      method: "github",
      source: "github:acme/skills#v1:skills/probe",
    });
  });

  it("uses a repo path with spaces, never one with a .. segment", () => {
    const s = skill({ dirName: "a" });
    const lock = (skillPath: string): LockFile => ({
      version: 1,
      skills: { a: gh({ targetDir: s.path, skillPath }) },
    });
    expect(planInstall(s, lock("skills/my skill"))).toEqual({
      method: "github",
      source: "github:acme/skills#v1:skills/my skill",
    });
    expect(planInstall(s, lock("skills/../../x"))).toEqual({ method: "copy" });
    expect(planInstall(s, lock("skills/a!b"))).toEqual({ method: "copy" });
  });
});

describe("copyRefusal size check (#954 review)", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "asm-size-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("copies exactly MAX_COPY_BYTES and refuses one byte more, as the push does", async () => {
    await writeFile(join(root, "SKILL.md"), "");
    // Sparse: only the size counts, nothing is read.
    await writeFile(join(root, "big.bin"), "");
    await truncate(join(root, "big.bin"), MAX_COPY_BYTES);
    expect(await copyRefusal(root)).toBeNull();
    await writeFile(join(root, "SKILL.md"), "x");
    expect(await copyRefusal(root)).toMatch(/larger than 64 MiB/);
    await expect(buildSkillArchive(root)).rejects.toThrow(/larger than 64 MiB/);
  });
});

describe("remote inventory field types (#954 review)", () => {
  it("refuses a skill whose version, digest or modified has the wrong type", async () => {
    for (const bad of [
      { version: 2 },
      { digest: 5 },
      { modified: {} },
      { path: null },
    ]) {
      const stdout = JSON.stringify({
        version: 1,
        exportedAt: "x",
        digest: DIGEST_SCHEME,
        skills: [{ ...skill({ dirName: "a" }), ...bad }],
      });
      const r = new SshRemote("devbox", {
        run: async () => ({ exitCode: 0, stdout, stderr: "" }),
      });
      await expect(r.inventory("x")).rejects.toThrow(/invalid inventory/);
    }
  });
});

describe("changedOnRemote (#954 review)", () => {
  const entries = compareInventories(
    [
      skill({ dirName: "new", digest: "n" }),
      skill({ dirName: "upd", version: "2.0.0" }),
      skill({ dirName: "steady", version: "2.0.0" }),
    ],
    [
      skill({ dirName: "upd", version: "1.0.0", digest: "u1" }),
      skill({ dirName: "steady", version: "1.0.0", digest: "s1" }),
    ],
  );

  it("names skills installed or changed on the remote since the comparison", () => {
    const fresh = [
      skill({ dirName: "new", digest: "other" }),
      skill({ dirName: "upd", version: "1.5.0", digest: "u2" }),
      skill({ dirName: "steady", version: "1.0.0", digest: "s1" }),
    ];
    const changed = changedOnRemote(entries, fresh, "devbox");
    expect([...changed].map(([e, reason]) => [e.dirName, reason])).toEqual([
      ["new", "installed on devbox since the comparison; run asm sync again"],
      ["upd", "changed on devbox since the comparison; run asm sync again"],
    ]);
  });

  it("names nothing when the remote is as compared", () => {
    const fresh = entries.flatMap((e) => (e.remote ? [e.remote] : []));
    expect(changedOnRemote(entries, fresh, "devbox").size).toBe(0);
  });
});

describe("review round 2 (#954)", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "asm-r2-"));
  });
  afterEach(async () => {
    spawnSync("chmod", ["-R", "u+rwx", root]);
    await rm(root, { recursive: true, force: true });
  });

  const mk = (dirName: string, path: string, remote = false): SyncEntry => ({
    key: `claude/${dirName}`,
    name: dirName,
    dirName,
    provider: "claude",
    group: "only-here",
    basis: null,
    local: skill({ dirName, path }),
    remote: remote ? skill({ dirName }) : null,
  });

  it("B1c: the archive read checks the file is still inside the folder", async () => {
    const dir = join(root, "skill");
    await mkdir(dir);
    await writeFile(join(dir, "SKILL.md"), "x");
    // As long as the file it replaces, so only the root check can tell.
    await writeFile(join(root, "key"), "KEY!");
    // The walk saw a regular file; it was swapped for an outside link
    // before the read (a race the root check exists for).
    const { walkSkillTree } = await import("./exporter");
    const walked = await walkSkillTree(dir);
    await writeFile(join(dir, "notes.md"), "safe"); // 4 bytes, like "KEY!"
    const swappedWalk = async () => {
      const again = await walkSkillTree(dir);
      await rm(join(dir, "notes.md"));
      await symlink(join(root, "key"), join(dir, "notes.md"));
      return again;
    };
    expect(walked.unread).toEqual([]);
    await expect(buildSkillArchive(dir, swappedWalk)).rejects.toThrow(
      "could not read notes.md",
    );
  });

  it("N1b: pushSkills starts no further skill once stop is set", async () => {
    const dir = join(root, "s");
    await mkdir(dir);
    await writeFile(join(dir, "SKILL.md"), "x");
    const control: PushControl = {};
    const remote = new SshRemote("devbox", {
      run: async (argv) => {
        const cmd = argv.at(-1)!;
        const suffix = tempSuffixOf(cmd);
        if (suffix) {
          return { exitCode: 0, stdout: `/tmp/asm-sync.${suffix}`, stderr: "" };
        }
        if (cmd.includes("'install'")) control.stop = true; // Ctrl-C here
        if (cmd.startsWith("'rm'")) removes.push(cmd);
        return { exitCode: 0, stdout: ack(cmd), stderr: "" };
      },
    });
    const removes: string[] = [];
    const out = await pushSkills(
      remote,
      [mk("a", dir), mk("b", dir), mk("c", dir)],
      EMPTY_LOCK,
      () => {},
      control,
    );
    expect(out.results.map((r) => [r.name, r.status, r.reason])).toEqual([
      ["a", "installed", undefined],
      ["b", "skipped", "interrupted"],
      ["c", "skipped", "interrupted"],
    ]);
    // F1: the interrupt handler owns the cleanup after a Ctrl-C; a second
    // `rm` started here, after its abort, could outlive asm.
    expect(removes).toEqual([]);
    expect(out.tempDirRemoved).toBeNull();
  });

  it("nit 4: the temp folder's name is known before its mkdir returns, and abortAll stops the call", async () => {
    const dir = join(root, "s");
    await mkdir(dir);
    await writeFile(join(dir, "SKILL.md"), "x");
    const control: PushControl = {};
    let seenSuffix: string | undefined;
    // A runner that honours the abort signal like runCommand does.
    const run: CommandRunner = (argv, opts) =>
      new Promise((resolve) => {
        if (tempSuffixOf(argv.at(-1)!)) {
          seenSuffix = control.tempSuffix;
          opts.signal?.addEventListener("abort", () =>
            resolve({ exitCode: 130, stdout: "", stderr: "", aborted: true }),
          );
          queueMicrotask(() => remote.abortAll()); // Ctrl-C mid-mkdir
          return;
        }
        resolve({ exitCode: 0, stdout: "{}", stderr: "" });
      });
    const remote = new SshRemote("devbox", { run });
    const out = await pushSkills(
      remote,
      [mk("a", dir)],
      EMPTY_LOCK,
      () => {},
      control,
    );
    expect(seenSuffix).toMatch(/^[0-9a-f]{16}$/);
    expect(out.results[0]).toMatchObject({
      status: "failed",
      reason: "Interrupted.",
    });
    expect(out.aborted).toBeInstanceOf(SshConnectionError);
  });

  it.each([
    ["while its archive is built", "build"],
    ["after its upload, before its install", "upload"],
  ])(
    "a Ctrl-C %s starts no further ssh call for that skill",
    async (_label, when) => {
      const dir = join(root, "s");
      await mkdir(dir);
      await writeFile(join(dir, "SKILL.md"), "x");
      const control: PushControl = {};
      const seen: string[] = [];
      const remote = new SshRemote("devbox", {
        run: async (argv) => {
          const cmd = argv.at(-1)!;
          seen.push(cmd);
          const suffix = tempSuffixOf(cmd);
          if (suffix) {
            return {
              exitCode: 0,
              stdout: `/tmp/asm-sync.${suffix}`,
              stderr: "",
            };
          }
          // Ctrl-C as the second skill's upload returns.
          if (
            when === "upload" &&
            cmd.includes("tar -xf") &&
            cmd.endsWith("/2'")
          ) {
            control.stop = true;
          }
          return { exitCode: 0, stdout: ack(cmd), stderr: "" };
        },
      });
      const out = await pushSkills(
        remote,
        [mk("a", dir), mk("b", dir)],
        EMPTY_LOCK,
        // Ctrl-C right after the first result: the second skill has passed
        // the loop's own check and is building its archive.
        (r) => {
          if (when === "build" && r.name === "a") {
            queueMicrotask(() => (control.stop = true));
          }
        },
        control,
      );
      expect(out.results.map((r) => [r.name, r.status, r.reason])).toEqual([
        ["a", "installed", undefined],
        ["b", "skipped", "interrupted"],
      ]);
      const installs = seen.filter((c) => c.includes("'install'"));
      expect(installs).toHaveLength(1);
      expect(seen.filter((c) => c.includes("tar -xf"))).toHaveLength(
        when === "build" ? 1 : 2,
      );
    },
  );

  it("takes only a 16-hex temp suffix, so rm -rf cannot leave the temp folder", async () => {
    const seen: string[] = [];
    const remote = new SshRemote("devbox", {
      run: async (argv) => {
        seen.push(argv.at(-1)!);
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    for (const bad of [
      "x/../..",
      "",
      "0123456789ABCDEF",
      "0123456789abcdef0",
    ]) {
      await expect(remote.makeTempDir(bad)).rejects.toThrow(/suffix/);
      expect(await remote.removeTempBySuffix(bad)).toBe(false);
    }
    expect(seen).toEqual([]);
  });

  it("a Ctrl-C that aborts the call in flight skips the skills after it", async () => {
    const dir = join(root, "s");
    await mkdir(dir);
    await writeFile(join(dir, "SKILL.md"), "x");
    const control: PushControl = {};
    // Ctrl-C while the first install runs: the handler sets stop, then
    // aborts the call in flight.
    const run: CommandRunner = (argv, opts) =>
      new Promise((resolve) => {
        const cmd = argv.at(-1)!;
        const suffix = tempSuffixOf(cmd);
        if (suffix) {
          resolve({
            exitCode: 0,
            stdout: `/tmp/asm-sync.${suffix}`,
            stderr: "",
          });
          return;
        }
        if (cmd.includes("'install'")) {
          opts.signal?.addEventListener("abort", () =>
            resolve({ exitCode: 130, stdout: "", stderr: "", aborted: true }),
          );
          queueMicrotask(() => {
            control.stop = true;
            remote.abortAll();
          });
          return;
        }
        resolve({ exitCode: 0, stdout: "", stderr: "" });
      });
    const remote = new SshRemote("devbox", { run });
    const out = await pushSkills(
      remote,
      [mk("a", dir), mk("b", dir)],
      EMPTY_LOCK,
      () => {},
      control,
    );
    // Review nit 2: the skill in flight is interrupted, not failed.
    expect(out.results.map((r) => [r.name, r.status, r.reason])).toEqual([
      ["a", "skipped", "interrupted"],
      ["b", "skipped", "interrupted"],
    ]);
    expect(out.aborted).toBeNull();
  });

  it.each(["[.:.:]", ":::::::", "abc:def:1", "me@1:2:3", "[1:2]", "::g"])(
    "nit 7: refuses %s, which is not an IPv6 address",
    (host) => {
      expect(validateHost(host)).toMatch(/^Invalid host/);
    },
  );

  it.each(["::", "::ffff:1.2.3.4", "[DEAD::BEEF]", "u@[::1]"])(
    "nit 7: still accepts %s",
    (host) => {
      expect(validateHost(host)).toBeNull();
    },
  );

  it("nit 8: a signal-killed install names the signal", async () => {
    const r = new SshRemote("devbox", {
      run: async () => ({
        exitCode: -1,
        stdout: "",
        stderr: "",
        signal: "SIGTERM",
      }),
    });
    expect(await r.install("src", skill({ dirName: "a" }), false)).toBe(
      "ssh was stopped by SIGTERM",
    );
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "nit 1: the dry run predicts an unreadable file like the push",
    async () => {
      const dir = join(root, "locked");
      await mkdir(dir);
      await writeFile(join(dir, "SKILL.md"), "x");
      await writeFile(join(dir, "locked.md"), "y");
      await chmod(join(dir, "locked.md"), 0o000);
      expect(await copyRefusal(dir)).toBe("could not read locked.md");
      await expect(buildSkillArchive(dir)).rejects.toThrow(
        "could not read locked.md",
      );
      await chmod(join(dir, "locked.md"), 0o644);
      expect(await copyRefusal(dir)).toBeNull();
    },
  );
});
