/**
 * `asm outdated` / `asm update` / `asm library update` for library skills and
 * private repositories (#1117, #1118), in-process, in a throwaway HOME. A
 * stub `git` first on PATH logs its argv and plays GitHub's answers; every
 * other call runs the real git, with github.com served from a local bare repo
 * through `~/.gitconfig`. No network.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { execFileSync } from "child_process";
import { existsSync } from "fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { runCliInProcess } from "./cli-test-harness";

const REAL_GIT = process.platform === "win32" ? "" : findGit();
function findGit(): string {
  return execFileSync("/bin/sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
}

const STUB = `#!/bin/sh
echo "$*" >> "$GIT_STUB_LOG"
for a in "$@"; do case "$a" in
  https://github.com/*) case "$STUB_HTTPS" in
    prompt) if [ "$GIT_TERMINAL_PROMPT" = 0 ]; then echo "fatal: could not read Username for 'https://github.com': terminal prompts disabled" >&2; else echo asked >> "$GIT_STUB_LOG"; fi; exit 128;;
    auth) echo "fatal: could not read Username for 'https://github.com': terminal prompts disabled" >&2; exit 128;;
    net) echo "fatal: unable to access '$a': Could not resolve host: github.com" >&2; exit 128;;
    ctl) printf 'Cloning into x\\nfatal: \\033[31mred\\007 \\302\\233 cr\\rover\\nx forged: Clone failed\\n' >&2; exit 128;;
  esac;;
  git@github.com:*) if [ "$STUB_SSH" = fail ]; then
    printf 'git@github.com: Permission denied (publickey).\\nfatal: Could not read from remote repository.\\n' >&2; exit 128; fi;;
esac; done
exec "${REAL_GIT}" "$@"
`;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;

describe.skipIf(process.platform === "win32")("library skills", () => {
  let root: string;
  let home: string;
  let v1: string;
  let v2: string;

  const configDir = () => join(home, ".config", "agent-skill-manager");
  const libraryLock = () => join(configDir(), "library", "library-lock.json");
  const log = () => join(root, "git.log");

  const asm = async (args: string[], env: Record<string, string> = {}) => {
    await rm(log(), { force: true });
    const r = await runCliInProcess(args, {
      cwd: root,
      env: {
        ...process.env,
        HOME: home,
        PATH: `${join(root, "bin")}:/usr/bin:/bin`,
        GIT_STUB_LOG: log(),
        ...env,
      },
    });
    const calls = existsSync(log())
      ? (await readFile(log(), "utf8")).split("\n").filter(Boolean)
      : [];
    return {
      ...r,
      https: calls.filter((c) => c.includes("https://github.com/")).length,
      ssh: calls.filter((c) => c.includes("git@github.com:")).length,
      calls,
    };
  };

  const libEntry = (name: string, over: Record<string, unknown> = {}) => ({
    name,
    version: "1.0.0",
    source: "github:acme/priv",
    sourceType: "github",
    commitHash: v1,
    ref: "main",
    skillPath: `skills/${name}`,
    libraryPath: join(configDir(), "library", "skills", name),
    installedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  });
  const instEntry = (name: string, over: Record<string, unknown> = {}) => ({
    source: "github:acme/priv",
    sourceType: "github",
    commitHash: v1,
    ref: "main",
    installedAt: "2026-01-01T00:00:00.000Z",
    provider: "claude",
    scope: "global",
    skillPath: `skills/${name}`,
    ...over,
  });

  async function setLibrary(skills: Record<string, unknown>) {
    for (const name of Object.keys(skills)) {
      const dir = join(configDir(), "library", "skills", name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "SKILL.md"), "old\n");
    }
    await writeFile(libraryLock(), JSON.stringify({ version: 1, skills }));
  }
  async function setInstalled(skills: Record<string, unknown>) {
    for (const name of Object.keys(skills)) {
      const dir = join(home, ".claude", "skills", name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "SKILL.md"), "old\n");
    }
    await writeFile(
      join(configDir(), ".skill-lock.json"),
      JSON.stringify({ version: 1, skills }),
    );
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "asm-1117-"));
    home = join(root, "home");
    const work = join(root, "work");
    const bare = join(root, "bare.git");
    await mkdir(join(configDir(), "library"), { recursive: true });
    await mkdir(join(root, "bin"));
    await writeFile(join(root, "bin", "git"), STUB);
    await chmod(join(root, "bin", "git"), 0o755);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 404 })),
    );

    const git = (cwd: string, ...args: string[]) =>
      execFileSync(
        REAL_GIT,
        ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
        { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      ).trim();
    const skill = async (name: string, version: string) => {
      await mkdir(join(work, "skills", name), { recursive: true });
      await writeFile(
        join(work, "skills", name, "SKILL.md"),
        `---\nname: ${name}\ndescription: d\nmetadata:\n  version: ${version}\n---\n`,
      );
    };
    const commit = (message: string) => {
      git(work, "add", "-A");
      git(work, "commit", "-qm", message);
      return git(work, "rev-parse", "HEAD");
    };
    for (const name of ["foo", "two", "same", "gone"])
      await skill(name, "1.0.0");
    git(work, "init", "-q", "-b", "main");
    v1 = commit("v1");
    await skill("foo", "2.0.0");
    await skill("two", "2.0.0");
    await rm(join(work, "skills", "gone"), { recursive: true });
    v2 = commit("v2");
    git(root, "clone", "-q", "--bare", work, bare);
    git(bare, "config", "uploadpack.allowAnySHA1InWant", "true");
    git(bare, "config", "uploadpack.allowFilter", "true");
    await writeFile(
      join(home, ".gitconfig"),
      `[url "file://${bare}"]\n\tinsteadOf = https://github.com/acme/priv.git\n\tinsteadOf = git@github.com:acme/priv.git\n`,
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
  });

  describe("asm outdated (#1117)", () => {
    test("reports library skills by the installed skills' rules", async () => {
      await setLibrary({
        foo: libEntry("foo"),
        same: libEntry("same"),
        gone: libEntry("gone"),
        two: libEntry("two", { commitHash: v2 }),
        lost: libEntry("lost", { source: "file:///nonexistent/r.git" }),
        here: libEntry("here", {
          source: "local:/x",
          sourceType: "local",
          commitHash: "c".repeat(64),
        }),
      });
      const r = await asm(["outdated", "--json"]);
      const out = JSON.parse(r.stdout);
      expect(out.skills).toEqual([]);
      const by = Object.fromEntries(
        out.librarySkills.map((s: { name: string }) => [s.name, s]),
      );
      expect(by.foo).toEqual({
        name: "foo",
        installed: v1.slice(0, 7),
        latest: v2.slice(0, 7),
        source: "github",
        status: "outdated",
        installedVersion: "1.0.0",
        latestVersion: "2.0.0",
      });
      expect(by.same.status).toBe("up-to-date");
      expect(by.gone.status).toBe("removed-upstream");
      expect(by.two.status).toBe("up-to-date");
      expect(by.lost).toMatchObject({
        status: "error",
        error: "Failed to fetch remote commit",
      });
      expect(by.here).toMatchObject({
        status: "up-to-date",
        installed: "ccccccc",
      });
      expect(out.librarySummary).toEqual({
        outdated: 1,
        removedUpstream: 1,
        upToDate: 3,
        untracked: 0,
        errors: 1,
      });
      // Read-only: nothing is updated.
      expect(
        JSON.parse(await readFile(libraryLock(), "utf8")).skills.foo,
      ).toMatchObject({ commitHash: v1 });
    });

    test("shows a name in both locks twice, at its own version", async () => {
      await setInstalled({ foo: instEntry("foo", { commitHash: v2 }) });
      await setLibrary({ foo: libEntry("foo") });

      const human = await asm(["outdated"]);
      const rows = human.stdout.split("\n").filter((l) => /^foo /.test(l));
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatch(/2\.0\.0 +\(up to date\)$/);
      expect(rows[1]).toMatch(/1\.0\.0 → 2\.0\.0 +library github$/);
      expect(human.stdout).toContain("asm library update <name>");
      // Only the library copy is behind, and that is enough for exit 1.
      expect(human.exitCode).toBe(1);

      const machine = await asm(["outdated", "--machine"]);
      const { data } = JSON.parse(machine.stdout);
      expect(data).toHaveLength(2);
      expect(data[0]).not.toHaveProperty("library");
      expect(data[0].status).toBe("up-to-date");
      expect(data[1]).toMatchObject({ library: true, status: "outdated" });
    });

    test("a library commit gone upstream costs no installed skill its check", async () => {
      await setInstalled({ same: instEntry("same") });
      await setLibrary({
        foo: libEntry("foo", { commitHash: "a".repeat(40) }),
      });
      const out = JSON.parse((await asm(["outdated", "--json"])).stdout);
      expect(out.skills[0]).toMatchObject({
        status: "up-to-date",
        installedVersion: "1.0.0",
      });
      expect(out.skills[0]).not.toHaveProperty("inspectionError");
      expect(out.librarySkills[0]).toMatchObject({ status: "outdated" });
    });

    test("a missing or empty library lock adds only the empty keys", async () => {
      await setInstalled({ same: instEntry("same") });
      for (const raw of [null, '{"version":1,"skills":{}}']) {
        if (raw) await writeFile(libraryLock(), raw);
        const r = await asm(["outdated", "--json"]);
        const out = JSON.parse(r.stdout);
        expect(Object.keys(out)).toEqual([
          "skills",
          "summary",
          "librarySkills",
          "librarySummary",
        ]);
        expect(out.skills).toHaveLength(1);
        expect(out.librarySkills).toEqual([]);
        expect((await asm(["outdated"])).stdout).not.toContain("ibrary");
        const machine = JSON.parse(
          (await asm(["outdated", "--machine"])).stdout,
        );
        expect(machine).not.toHaveProperty("warnings");
        expect(machine.data).toHaveLength(1);
      }
    });

    test.each([
      ["corrupt", async () => writeFile(libraryLock(), "{nope")],
      ["unreadable", async () => mkdir(libraryLock())],
    ])("a %s library lock is reported and breaks nothing", async (_l, make) => {
      await setInstalled({ same: instEntry("same") });
      await make();
      const human = await asm(["outdated"]);
      expect(human.stdout).toContain("1 up to date");
      expect(human.stderr).toContain("library skills were not checked");
      expect(human.exitCode).toBe(1);
      const out = JSON.parse((await asm(["outdated", "--json"])).stdout);
      expect(out.skills[0].status).toBe("up-to-date");
      expect(out.libraryError).toContain("library skills were not checked");
      const machine = JSON.parse((await asm(["outdated", "--machine"])).stdout);
      expect(machine.warnings).toEqual([out.libraryError]);
      const update = await asm(["update"]);
      expect(update.exitCode).toBe(0);
      expect(update.stderr).toContain("library skills were not checked");
      expect(existsSync(`${libraryLock()}.bak`)).toBe(false);
    });

    test("malformed library entries are error rows", async () => {
      await setInstalled({ same: instEntry("same") });
      await writeFile(
        libraryLock(),
        '{"version":1,"skills":{"x":null,"y":{"source":5},"z":{"source":"github:acme/priv","commitHash":7}}}',
      );
      const out = JSON.parse((await asm(["outdated", "--json"])).stdout);
      expect(out.skills[0].status).toBe("up-to-date");
      expect(out.librarySummary.errors).toBe(3);
    });

    test("says that asm library update cannot move a commit-pinned skill", async () => {
      await setLibrary({ foo: libEntry("foo", { ref: v1 }) });
      const r = await asm(["outdated"]);
      expect(r.stdout).toContain("Pinned to a commit");
      expect(r.stdout).toContain("--library --force");
      const out = JSON.parse((await asm(["outdated", "--json"])).stdout);
      // ls-remote cannot look up a commit id: an error, as for an installed
      // skill recorded with one.
      expect(out.librarySkills[0]).toMatchObject({
        pinned: true,
        status: "error",
        error: "Failed to fetch remote commit",
      });
    });

    test("prints no control byte from a library skill name", async () => {
      const name = "ev\x1b[31mil\x07\nx forged";
      await setLibrary({ foo: libEntry("foo") });
      const lock = { version: 1, skills: { [name]: libEntry("foo") } };
      await writeFile(libraryLock(), JSON.stringify(lock));
      for (const args of [["outdated"], ["update", name], ["update"]]) {
        const r = await asm(args);
        expect(r.stdout + r.stderr).not.toMatch(CONTROL);
        expect(r.stdout + r.stderr).not.toMatch(/^x forged/m);
      }
    });
  });

  describe("asm update names the library command (#1117)", () => {
    test("for a library-only name", async () => {
      await setLibrary({ foo: libEntry("foo") });
      for (const name of ["foo", "FOO"]) {
        const r = await asm(["update", name]);
        expect(r.stderr).toContain("asm library update foo");
        expect(r.stderr).not.toContain("not found in lock file");
        expect(r.stdout).not.toContain("up to date");
        expect(r.calls).toEqual([]);
      }
      const both = await asm(["update", "foo", "nope"]);
      expect(both.stderr).toContain('"nope" not found in lock file');
      expect(both.stderr).not.toContain('"foo" not found');
      const rollback = await asm(["update", "foo", "--rollback"]);
      expect(rollback.stderr).toContain("asm library update foo");
      expect(rollback.exitCode).toBe(1);
    });

    test("with no names, without another git call", async () => {
      await setInstalled({ same: instEntry("same") });
      const before = await asm(["update"]);
      expect(before.stdout).toBe("All skills are up to date.\n");
      await setLibrary({ foo: libEntry("foo"), two: libEntry("two") });
      const after = await asm(["update"]);
      expect(after.stdout).toBe(
        'All skills are up to date.\n2 library skills are not covered by "asm update". Run: asm library update --all\n',
      );
      expect(after.calls).toHaveLength(before.calls.length);

      const json = JSON.parse((await asm(["update", "--json"])).stdout);
      expect(json).toEqual({
        results: [],
        summary: { updated: 0, skipped: 0, failed: 0 },
        libraryNotCovered: {
          skills: ["foo", "two"],
          command: "asm library update --all",
        },
      });
      const machine = JSON.parse((await asm(["update", "--machine"])).stdout);
      expect(machine.data).toEqual([]);
      expect(machine.warnings).toHaveLength(1);
    });
  });

  describe("transport (#1118)", () => {
    // Every command, the setup it needs, and whether it reports success.
    const COMMANDS: Record<string, { args: string[]; ok: RegExp }> = {
      "library update": { args: ["library", "update", "foo"], ok: /✓ foo/ },
      outdated: { args: ["outdated"], ok: /1\.0\.0 → 2\.0\.0/ },
      update: { args: ["update", "foo", "-y"], ok: /✓ foo/ },
      "update --rollback": {
        args: ["update", "foo", "--rollback", "-y"],
        ok: /rolled back/,
      },
    };
    const names = Object.keys(COMMANDS);

    async function setUp(command: string) {
      if (command === "library update") {
        await setLibrary({ foo: libEntry("foo") });
      } else if (command === "update --rollback") {
        await setInstalled({
          foo: instEntry("foo", { commitHash: v2, previousCommitHash: v1 }),
        });
      } else await setInstalled({ foo: instEntry("foo") });
    }

    test.each(names)("%s: falls back to SSH after one HTTPS try", async (c) => {
      await setUp(c);
      const r = await asm(COMMANDS[c].args, { STUB_HTTPS: "auth" });
      expect(r.stdout).toMatch(COMMANDS[c].ok);
      expect(r.https).toBe(1);
      expect(r.ssh).toBeGreaterThan(0);
    });

    test.each(names)("%s: no SSH try when HTTPS is unreachable", async (c) => {
      await setUp(c);
      const r = await asm(COMMANDS[c].args, { STUB_HTTPS: "net" });
      expect(r.stdout).not.toMatch(COMMANDS[c].ok);
      expect(r.exitCode).toBe(1);
      expect([r.https, r.ssh]).toEqual([1, 0]);
    });

    test.each(names)("%s: shows both reasons when both fail", async (c) => {
      await setUp(c);
      const r = await asm(COMMANDS[c].args, {
        STUB_HTTPS: "auth",
        STUB_SSH: "fail",
      });
      expect(r.exitCode).toBe(1);
      expect(r.stdout).toContain("could not read Username");
      expect(r.stdout).toContain("Permission denied (publickey)");
      expect([r.https, r.ssh]).toEqual([1, 1]);
    });

    test.each(names)("%s: -t ssh and -t https use one URL", async (c) => {
      await setUp(c);
      const https = await asm([...COMMANDS[c].args, "-t", "https"], {
        STUB_HTTPS: "auth",
      });
      expect(https.stdout).not.toMatch(COMMANDS[c].ok);
      expect([https.https, https.ssh]).toEqual([1, 0]);
      const ssh = await asm([...COMMANDS[c].args, "-t", "ssh"], {
        STUB_HTTPS: "auth",
      });
      expect(ssh.stdout).toMatch(COMMANDS[c].ok);
      expect(ssh.https).toBe(0);
      expect(
        ssh.calls.some((l) => l.includes("-- git@github.com:acme/priv.git")),
      ).toBe(true);
    });

    test.each(names)("%s: no SSH call when HTTPS works", async (c) => {
      await setUp(c);
      const r = await asm(COMMANDS[c].args);
      expect(r.stdout).toMatch(COMMANDS[c].ok);
      expect(r.ssh).toBe(0);
    });

    test("outdated never asks for a login in the terminal, except with -t https", async () => {
      await setLibrary({ foo: libEntry("foo") });
      const env = { STUB_HTTPS: "prompt" };
      vi.stubEnv("GIT_TERMINAL_PROMPT", undefined);
      const auto = await asm(["outdated"], env);
      expect(auto.stdout).toMatch(/1\.0\.0 → 2\.0\.0/);
      expect(auto.https).toBe(1);
      expect(auto.ssh).toBeGreaterThan(0);
      expect(auto.calls).not.toContain("asked");
      expect(process.env.GIT_TERMINAL_PROMPT).toBeUndefined();
      const https = await asm(["outdated", "-t", "https"], env);
      expect(https.stdout).toContain("Failed to fetch remote commit");
      expect([https.https, https.ssh]).toEqual([1, 0]);
      expect(https.calls).toContain("asked");
      vi.unstubAllEnvs();
    });

    test("an invalid transport exits 2", async () => {
      for (const c of names) {
        const r = await asm([...COMMANDS[c].args, "-t", "bogus"]);
        expect(r.exitCode).toBe(2);
        expect(r.calls).toEqual([]);
      }
    });

    test("two skills of one private repository cost one HTTPS try", async () => {
      await setLibrary({ foo: libEntry("foo"), two: libEntry("two") });
      await setInstalled({ foo: instEntry("foo"), two: instEntry("two") });
      for (const args of [
        ["outdated"],
        ["update", "-y"],
        ["library", "update", "--all"],
      ]) {
        const r = await asm(args, { STUB_HTTPS: "auth" });
        expect(r.https, args.join(" ")).toBe(1);
        expect(r.stdout).toContain("two");
      }
      // No lock file records the transport.
      for (const lock of [libraryLock(), join(configDir(), ".skill-lock.json")])
        expect(await readFile(lock, "utf8")).not.toMatch(/transport|git@/);
    });

    test("a hostile lock source never reaches git", async () => {
      for (const source of [
        "github:-oProxyCommand=x/y",
        "github:a/b;c",
        "github:a/b@evil.com",
        "github:../x",
        "github:a/b\nc",
      ]) {
        await setLibrary({ foo: libEntry("foo", { source }) });
        await setInstalled({ foo: instEntry("foo", { source }) });
        for (const c of ["outdated", "update", "library update"]) {
          const r = await asm([...COMMANDS[c].args, "-t", "ssh"]);
          expect(r.stdout).toContain("Cannot determine remote URL");
          expect(r.calls).toEqual([]);
        }
      }
    });

    test("a git error keeps its lines, indented and without control bytes", async () => {
      await setLibrary({ foo: libEntry("foo") });
      const r = await asm(["library", "update", "foo"], { STUB_HTTPS: "ctl" });
      expect(r.stdout).toBe(
        [
          "x foo: Clone failed: Cloning into x",
          "    fatal: ?[31mred? ? cr?over",
          "    x forged: Clone failed",
          "0 updated, 0 skipped, 1 failed",
          "",
        ].join("\n"),
      );
    });

    test("help documents -t on every command", async () => {
      for (const c of [["outdated"], ["update"], ["library"]]) {
        const r = await asm([...c, "--help"]);
        expect(r.stdout).toContain("-t, --transport <mode>");
        expect(r.stdout).toContain("asm library update");
        const login =
          /only https may\s+ask for a GitHub login in the terminal\n/.test(
            r.stdout,
          );
        expect(login).toBe(c[0] === "outdated");
      }
    });
  });
});
