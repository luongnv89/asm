import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { join } from "path";
import { tmpdir } from "os";
import {
  chmod,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "fs/promises";
import { spawn, spawnSync } from "child_process";
import { CLI_BIN, runCliInProcess } from "./cli-test-harness";
import { createSshDouble, type SshDouble } from "./sync-test-double";
import { DIGEST_SCHEME, skillTreeDigest } from "./exporter";
import type { ExportedSkill } from "./utils/types";

// `asm sync` end to end in-process, against the ssh test double (#919).
// The double runs each remote command line through a real `sh -c`, so the
// quoting is exercised exactly as a remote login shell would parse it.

const onPosix = process.platform !== "win32";

let tmp: string;
let home: string;
let cfg: string;
let dbl: SshDouble;
let exportFile: string;

async function writeSkill(
  dirName: string,
  fm: { name?: string; version?: string },
  body = "# body\n",
): Promise<string> {
  const dir = join(home, ".claude", "skills", dirName);
  await mkdir(dir, { recursive: true });
  const name = fm.name ?? dirName;
  await writeFile(
    join(dir, "SKILL.md"),
    `---\nname: ${JSON.stringify(name)}\ndescription: test skill\nversion: ${fm.version ?? "1.0.0"}\n---\n${body}`,
  );
  return dir;
}

function remoteSkill(
  over: Partial<ExportedSkill> & { dirName: string },
): ExportedSkill {
  return {
    name: over.dirName,
    version: "1.0.0",
    provider: "claude",
    scope: "global",
    path: `/remote/.claude/skills/${over.dirName}`,
    isSymlink: false,
    symlinkTarget: null,
    digest: "remote-digest",
    modified: "2020-01-01T00:00:00.000Z",
    ...over,
  };
}

async function setRemote(skills: ExportedSkill[]): Promise<void> {
  await writeFile(
    exportFile,
    JSON.stringify({
      version: 1,
      exportedAt: new Date().toISOString(),
      digest: DIGEST_SCHEME,
      skills,
    }),
  );
}

async function run(args: string[], extraEnv: NodeJS.ProcessEnv = {}) {
  return runCliInProcess(["sync", ...args], {
    env: {
      HOME: home,
      ASM_CONFIG_DIR: cfg,
      ...dbl.env({
        FAKE_REMOTE_EXPORT: exportFile,
        ASM_SYNC_CONNECT_TIMEOUT: "1",
        ...extraEnv,
      }),
    },
  });
}

/** The standard fixture: one skill per group, plus one GitHub-sourced. */
async function standardFixture(): Promise<void> {
  await writeSkill("alpha", { version: "1.0.0" }); // only here
  await writeSkill("bravo", { version: "1.1.0" }); // newer here (version)
  await writeSkill("charlie", { version: "2.2.2" }); // newer there (version)
  const deltaDir = await writeSkill("delta", { version: "1.0.0" }); // same
  await writeSkill("gh-skill", { version: "1.0.0" }); // only here, from GitHub
  await setRemote([
    remoteSkill({ dirName: "bravo", version: "1.0.0" }),
    remoteSkill({ dirName: "charlie", version: "2.2.3" }),
    remoteSkill({ dirName: "delta", digest: await skillTreeDigest(deltaDir) }),
    remoteSkill({ dirName: "echo", version: "3.0.0" }), // only there
  ]);
  await writeFile(
    join(cfg, ".skill-lock.json"),
    JSON.stringify({
      version: 1,
      skills: {
        "gh-skill": {
          source: "github:acme/skills",
          commitHash: "0123456789abcdef0123456789abcdef01234567",
          ref: "v1.2.0",
          installedAt: "2026-01-01T00:00:00.000Z",
          provider: "claude",
          scope: "global",
          skillPath: "skills/gh-skill",
          sourceType: "github",
        },
      },
    }),
  );
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "asm-sync-cli-"));
  home = join(tmp, "home");
  cfg = join(tmp, "cfg");
  await mkdir(home, { recursive: true });
  await mkdir(cfg, { recursive: true });
  dbl = await createSshDouble(join(tmp, "ssh"));
  exportFile = join(tmp, "remote-export.json");
  await setRemote([]);
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe.skipIf(!onPosix)("asm sync: usage and host safety", () => {
  test("--help prints usage and never starts ssh", async () => {
    const r = await run(["--help"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("asm sync <host>");
    expect(r.stdout).toContain("BatchMode=yes");
    // #975 M4/M5: what the forced options override, and where they stop.
    expect(r.stdout).toContain('"UserKnownHostsFile /dev/null"');
    expect(r.stdout).toMatch(
      /a ProxyJump hop follows your\s+~\/\.ssh\/config alone/,
    );
    expect(r.stdout).toContain('"counts"');
    expect(await dbl.sshCalls()).toEqual([]);
  });

  test("asm --help lists sync", async () => {
    const r = await runCliInProcess(["--help"]);
    expect(r.stdout).toMatch(/sync <host>\s+Compare with another machine/);
  });

  test("a missing host is a usage error", async () => {
    const r = await run([]);
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain("Missing required argument: <host>");
  });

  test.each([
    ["an ssh option", ["-oProxyCommand=touch PWNED_HOST"]],
    ["an ssh option with a space", ["-o", "ProxyCommand=touch PWNED_HOST"]],
    ["a shell command", ["devbox; touch PWNED_HOST"]],
    ["a substitution", ["$(touch PWNED_HOST)"]],
    ["a space", ["dev box"]],
    ["a newline", ["devbox\ntouch PWNED_HOST"]],
    ["a URI", ["ssh://devbox:22"]],
  ])("refuses a host that is %s, runs nothing", async (_label, argv) => {
    const r = await run(argv);
    expect(r.exitCode).toBe(2);
    expect(await dbl.sshCalls()).toEqual([]);
    for (const dir of [process.cwd(), tmp, dbl.remoteHome]) {
      expect(await readdir(dir)).not.toContain("PWNED_HOST");
    }
  });

  test("passes the host after -- with BatchMode and a connect timeout", async () => {
    await standardFixture();
    const r = await run(["me@devbox", "--dry-run"]);
    expect(r.exitCode).toBe(0);
    const calls = await dbl.sshCalls();
    expect(calls.length).toBe(2);
    for (const argv of calls) {
      expect(argv.slice(0, 11)).toEqual([
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "UpdateHostKeys=no",
        "-o",
        "ConnectTimeout=1",
        "--",
        "me@devbox",
      ]);
    }
    expect(calls[0][11]).toBe("'asm' '--version'");
    expect(calls[1][11]).toBe(
      "'asm' 'export' '-s' 'global' '--digest' '--no-color'",
    );
  });

  test("--skills is rejected on other commands", async () => {
    const r = await runCliInProcess(["list", "--skills", "a"]);
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('--skills applies only to "asm sync"');
  });

  test("--scope project is refused: sync is global only", async () => {
    const r = await run(["devbox", "-s", "project"]);
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain("global skills only");
  });
});

describe.skipIf(!onPosix)("asm sync: comparison", () => {
  test("--dry-run groups every skill once and changes nothing", async () => {
    await standardFixture();
    const r = await run(["devbox", "--dry-run"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("Comparing this machine with devbox (asm v");
    expect(r.stdout).toContain("v2.99.0 on devbox)");
    expect(r.stdout).toMatch(
      /Only here \(2\)\n\s+\+ alpha\s+1\.0\.0\n\s+\+ gh-skill/,
    );
    expect(r.stdout).toMatch(
      /Newer here \(1\)\n\s+↑ bravo\s+1\.1\.0\s+\(devbox: 1\.0\.0\)/,
    );
    expect(r.stdout).toMatch(
      /Newer on devbox \(1\)\n\s+↓ charlie\s+2\.2\.2\s+\(devbox: 2\.2\.3\)/,
    );
    expect(r.stdout).toMatch(/Only on devbox \(1\)\n\s+echo\s+3\.0\.0/);
    expect(r.stdout).toContain("Same (1)");
    expect(r.stdout).not.toMatch(/= delta/); // listed only with --verbose
    expect(r.stdout).toContain("Dry run: would install 3 skills on devbox");
    expect(r.stdout).toMatch(
      /~ gh-skill\s+would install from github:acme\/skills#v1\.2\.0:skills\/gh-skill/,
    );
    expect(r.stdout).toMatch(/~ alpha\s+would install \(copied\)/);
    // Only the two read-only calls reached the remote.
    const asm = await dbl.asmCalls();
    expect(asm.map((c) => c.argv[0])).toEqual(["--version", "export"]);
    expect(await readdir(dbl.remoteTmp)).toEqual([]);
  });

  test("--verbose lists the skills that are the same", async () => {
    await standardFixture();
    const r = await run(["devbox", "--dry-run", "--verbose"]);
    expect(r.stdout).toMatch(/Same \(1\)\n\s+= delta/);
  });

  test("--json is the documented, stable shape", async () => {
    await standardFixture();
    const r = await run(["devbox", "--dry-run", "--json"]);
    expect(r.exitCode).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(Object.keys(out)).toEqual([
      "host",
      "dryRun",
      "asm",
      "counts",
      "skills",
      "results",
      "summary",
    ]);
    expect(out.host).toBe("devbox");
    expect(out.dryRun).toBe(true);
    expect(out.asm.remote).toBe("2.99.0");
    expect(out.counts).toEqual({
      "only-here": 2,
      "newer-here": 1,
      "newer-there": 1,
      "only-there": 1,
      same: 1,
    });
    const byName = Object.fromEntries(
      out.skills.map((s: { name: string }) => [s.name, s]),
    );
    expect(Object.keys(byName["bravo"])).toEqual([
      "key",
      "name",
      "dirName",
      "provider",
      "group",
      "basis",
      "local",
      "remote",
      "selected",
    ]);
    expect(byName["bravo"]).toMatchObject({
      key: "claude/bravo",
      group: "newer-here",
      basis: "version",
      selected: true,
      local: { version: "1.1.0" },
      remote: { version: "1.0.0" },
    });
    expect(byName["charlie"]).toMatchObject({
      group: "newer-there",
      selected: false,
    });
    expect(byName["echo"]).toMatchObject({ group: "only-there", local: null });
    expect(byName["delta"]).toMatchObject({ group: "same", selected: false });
    expect(out.results).toEqual([
      {
        key: "claude/alpha",
        name: "alpha",
        provider: "claude",
        status: "dry-run",
        method: "copy",
      },
      {
        key: "claude/bravo",
        name: "bravo",
        provider: "claude",
        status: "dry-run",
        method: "copy",
      },
      {
        key: "claude/gh-skill",
        name: "gh-skill",
        provider: "claude",
        status: "dry-run",
        method: "github",
        source: "github:acme/skills#v1.2.0:skills/gh-skill",
      },
    ]);
    expect(out.summary).toEqual({
      installed: 0,
      skipped: 0,
      failed: 0,
      dryRun: 3,
    });
    // Human text stays off stdout in --json mode.
    expect(r.stdout.trim().startsWith("{")).toBe(true);
  });

  test("equal versions with different content fall back to edit time", async () => {
    const dir = await writeSkill("foxtrot", { version: "1.0.0" });
    const later = new Date("2030-01-01T00:00:00Z");
    await utimes(join(dir, "SKILL.md"), later, later);
    await setRemote([
      remoteSkill({ dirName: "foxtrot", modified: "2021-01-01T00:00:00.000Z" }),
    ]);
    const r = await run(["devbox", "--dry-run", "--json"]);
    const out = JSON.parse(r.stdout);
    expect(out.skills[0]).toMatchObject({
      group: "newer-here",
      basis: "modified",
    });
  });
});

describe.skipIf(!onPosix)("asm sync: selection without a terminal", () => {
  test("no --skills/--all and no --dry-run is a usage error, after the comparison", async () => {
    await standardFixture();
    const r = await run(["devbox"]);
    expect(r.exitCode).toBe(2);
    expect(r.stdout).toContain("Only here (2)");
    expect(r.stderr).toContain("--skills <a,b> or --all");
    expect((await dbl.asmCalls()).length).toBe(2);
  });

  test("--all without -y does not install", async () => {
    await standardFixture();
    const r = await run(["devbox", "--all"]);
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain("add -y");
    expect((await dbl.asmCalls()).map((c) => c.argv[0])).toEqual([
      "--version",
      "export",
    ]);
  });

  test("--all and --skills together are refused", async () => {
    const r = await run(["devbox", "--all", "--skills", "alpha"]);
    expect(r.exitCode).toBe(2);
  });

  test("--skills naming an unknown skill is a usage error", async () => {
    await standardFixture();
    const r = await run(["devbox", "--skills", "nope", "-y"]);
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('No skill named "nope"');
  });

  test("--all -y installs the default picks through the remote asm and cleans up", async () => {
    await standardFixture();
    const r = await run(["devbox", "--all", "-y"]);
    expect(r.stderr).not.toContain("Error");
    expect(r.exitCode).toBe(0);
    const installs = (await dbl.asmCalls()).filter(
      (c) => c.argv[0] === "install",
    );
    expect(installs.length).toBe(3);
    const [alpha, bravo, gh] = installs;
    // Copied skills: installed from a folder in the remote temp dir.
    expect(alpha.argv[1]).toMatch(/\/remote-tmp\/asm-sync\.[A-Za-z0-9]+\/1$/);
    expect(alpha.files).toEqual(["./SKILL.md"]);
    expect(alpha.argv.slice(2)).toEqual([
      "-p",
      "claude",
      "-s",
      "global",
      "--name",
      "alpha",
      "-y",
      "--json",
      "--no-color",
    ]);
    // A skill already on the remote is replaced.
    expect(bravo.argv.at(-1)).toBe("--force");
    // GitHub skill: same source and ref, never copied.
    expect(gh.argv[1]).toBe("github:acme/skills#v1.2.0:skills/gh-skill");
    expect(gh.files).toBeNull();
    expect(r.stdout).toContain("3 installed, 0 skipped, 0 failed on devbox");
    expect(r.stderr).toMatch(/✓ alpha\s+installed \(copied\)/);
    // The temp folder is gone.
    expect(await readdir(dbl.remoteTmp)).toEqual([]);
  });

  test("--skills can push an older copy and reports identical ones as skipped", async () => {
    await standardFixture();
    const r = await run([
      "devbox",
      "--skills",
      "charlie,delta",
      "--skills",
      "echo",
      "-y",
      "--json",
    ]);
    expect(r.exitCode).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(
      out.results.map((x: { name: string; status: string }) => [
        x.name,
        x.status,
      ]),
    ).toEqual([
      ["delta", "skipped"],
      ["echo", "skipped"],
      ["charlie", "installed"],
    ]);
    expect(out.summary).toEqual({
      installed: 1,
      skipped: 2,
      failed: 0,
      dryRun: 0,
    });
  });

  test("a remote install failure is reported per skill and exits 1", async () => {
    await writeSkill("alpha", {});
    await writeSkill("bravo", {});
    const r = await run(["devbox", "--all", "-y"], {
      FAKE_ASM_INSTALL_STDERR: "Error: audit blocked the install",
    });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(
      /✗ alpha\s+failed: Error: audit blocked the install/,
    );
    expect(r.stdout).toContain("0 installed, 0 skipped, 2 failed on devbox");
    expect(await readdir(dbl.remoteTmp)).toEqual([]);
  });

  test("a remote install that exits 0 with [] (the skill failed) is a failure", async () => {
    await writeSkill("alpha", {});
    const r = await run(["devbox", "--all", "-y"], {
      FAKE_ASM_INSTALL_EMPTY: "1",
    });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/✗ alpha\s+failed: ✗ alpha: copy failed/);
    expect(r.stdout).toContain("0 installed, 0 skipped, 1 failed on devbox");
  });
});

describe.skipIf(!onPosix)(
  "asm sync: hostile names never reach a shell unquoted",
  () => {
    // Relative markers (a folder name holds no "/"): the remote shell runs in
    // dbl.remoteHome, so anything it executed would land there.
    const hostileDirs = () => [
      "with space",
      "it's",
      'say "hi"',
      "$(touch PWNED-subst)",
      "`touch PWNED-tick`",
      "x; touch PWNED-semi",
      "y && touch PWNED-and",
      "-rf",
    ];
    const pwned = async () => {
      const found: string[] = [];
      for (const dir of [tmp, dbl.remoteHome, dbl.remoteTmp, process.cwd()]) {
        found.push(
          ...(await readdir(dir)).filter((n) => n.startsWith("PWNED")),
        );
      }
      return found;
    };

    test("folder names with quotes, $(…), backticks, ; and a leading - pass through literally", async () => {
      for (const d of hostileDirs()) await writeSkill(d, { name: d });
      const r = await run(["devbox", "--all", "-y"]);
      expect(r.exitCode).toBe(0);
      const installs = (await dbl.asmCalls()).filter(
        (c) => c.argv[0] === "install",
      );
      const names = installs.map((c) => c.argv[c.argv.indexOf("--name") + 1]);
      expect(names.sort()).toEqual(hostileDirs().sort());
      for (const c of installs) expect(c.files).toEqual(["./SKILL.md"]);
      expect(await pwned()).toEqual([]);
    });

    test("a folder name with a newline is refused for that skill, nothing runs", async () => {
      await writeSkill("bad\ntouch PWNED-nl", { name: "bad-nl" });
      await writeSkill("good", {});
      const r = await run(["devbox", "--all", "-y", "--json"]);
      expect(r.exitCode).toBe(1);
      const out = JSON.parse(r.stdout);
      const bad = out.results.find(
        (x: { name: string }) => x.name === "bad-nl",
      );
      expect(bad.status).toBe("failed");
      expect(bad.reason).toContain("control characters");
      const good = out.results.find((x: { name: string }) => x.name === "good");
      expect(good.status).toBe("installed");
      expect(await pwned()).toEqual([]);
    });

    test("a folder name with a backslash is refused for that skill, nothing runs for it", async () => {
      // fish would read \' inside single quotes as an escaped quote.
      const badDir = "bad\\';touch PWNED-bs;#";
      await writeSkill(badDir, { name: "bad-bs" });
      await writeSkill("good", {});
      const r = await run(["devbox", "--all", "-y", "--json"]);
      expect(r.exitCode).toBe(1);
      const out = JSON.parse(r.stdout);
      const bad = out.results.find(
        (x: { name: string }) => x.name === "bad-bs",
      );
      expect(bad.status).toBe("failed");
      expect(bad.reason).toMatch(/refusing .*backslash/);
      const good = out.results.find((x: { name: string }) => x.name === "good");
      expect(good.status).toBe("installed");
      const installs = (await dbl.asmCalls()).filter(
        (c) => c.argv[0] === "install",
      );
      expect(installs.map((c) => c.argv[c.argv.indexOf("--name") + 1])).toEqual(
        ["good"],
      );
      // mktemp, one upload, one install, rm: nothing was sent for bad-bs.
      const remoteCmds = (await dbl.sshCalls()).map((c) => c.at(-1)!);
      expect(remoteCmds.filter((c) => c.includes("tar -xf"))).toHaveLength(1);
      expect(remoteCmds.some((c) => c.includes("\\"))).toBe(false);
      expect(await pwned()).toEqual([]);
    });

    test("a GitHub ref or path with shell syntax is not used: the skill is copied", async () => {
      await writeSkill("gh-evil", {});
      await writeFile(
        join(cfg, ".skill-lock.json"),
        JSON.stringify({
          version: 1,
          skills: {
            "gh-evil": {
              source: "github:acme/skills",
              commitHash: "x",
              ref: "main;touch PWNED-ref",
              installedAt: "2026-01-01T00:00:00.000Z",
              provider: "claude",
              skillPath: "$(touch PWNED-path)",
              sourceType: "github",
            },
          },
        }),
      );
      const r = await run(["devbox", "--all", "-y", "--json"]);
      expect(r.exitCode).toBe(0);
      expect(JSON.parse(r.stdout).results[0]).toMatchObject({
        name: "gh-evil",
        status: "installed",
        method: "copy",
      });
      expect(await pwned()).toEqual([]);
    });
  },
);

describe.skipIf(!onPosix)("asm sync: remote output is untrusted", () => {
  const HOSTILE = [
    "\x1b[2J\x1b[31m", // CSI: clear screen, colour
    "\x1b]8;;https://evil.example\x07click\x1b]8;;\x07", // OSC 8 link
    "\x9b31m", // C1 CSI
    "‮evil‬", // bidi override
  ].join("");
  // eslint-disable-next-line no-control-regex
  const RAW = /[\x1b\x07\x9b‮‬]/;

  test("names, versions and the version banner are neutralised", async () => {
    await setRemote([
      remoteSkill({
        dirName: `remote${HOSTILE}`,
        name: `remote${HOSTILE}`,
        version: `9${HOSTILE}`,
      }),
    ]);
    // Not --verbose: asm's own debug log is coloured whatever NO_COLOR says.
    const r = await run(["devbox", "--dry-run"], {
      FAKE_ASM_VERSION_OUT: `asm v2.99.0${HOSTILE}`,
    });
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("Only on devbox (1)");
    expect(r.stdout + r.stderr).not.toMatch(RAW);
    expect(r.stdout).toContain("remote?");
  });

  test("--json escapes the same text instead of printing it raw", async () => {
    await setRemote([
      remoteSkill({ dirName: `r${HOSTILE}`, name: `r${HOSTILE}` }),
    ]);
    const r = await run(["devbox", "--dry-run", "--json"]);
    expect(r.stdout).not.toMatch(RAW);
    const out = JSON.parse(r.stdout);
    expect(out.skills[0].name).toBe(`r${HOSTILE}`);
  });

  test("remote stderr in a failure is neutralised", async () => {
    await writeSkill("alpha", {});
    const r = await run(["devbox", "--all", "-y"], {
      FAKE_ASM_INSTALL_STDERR: `boom${HOSTILE}`,
    });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("failed: boom");
    expect(r.stdout + r.stderr).not.toMatch(RAW);
  });

  test("ssh's own error text is neutralised", async () => {
    const r = await run(["devbox", "--dry-run"], {
      FAKE_SSH_MODE: "hostkey",
      FAKE_SSH_STDERR: `Host key verification failed.${HOSTILE}`,
    });
    expect(r.exitCode).toBe(1);
    expect(r.stdout + r.stderr).not.toMatch(RAW);
  });
});

describe.skipIf(!onPosix)("asm sync: SSH that needs interaction", () => {
  test("an ssh that would wait on a password prompt is killed within the bound", async () => {
    const started = Date.now();
    const r = await run(["devbox", "--dry-run"], { FAKE_SSH_MODE: "prompt" });
    const elapsed = Date.now() - started;
    expect(r.exitCode).toBe(1);
    // ConnectTimeout (1 s here) + 5 s for the version probe.
    expect(elapsed).toBeLessThan(10_000);
    expect(r.stderr).toContain("No answer from devbox within 6s");
    expect(r.stderr).toContain('Run "ssh devbox" once in a terminal');
  }, 20_000);

  test("an unknown host key (BatchMode refusal) stops at once with the hint", async () => {
    const r = await run(["devbox", "--dry-run", "--json"], {
      FAKE_SSH_MODE: "hostkey",
    });
    expect(r.exitCode).toBe(1);
    const out = JSON.parse(r.stdout);
    expect(out.error).toContain("Could not connect to devbox");
    expect(out.hint).toContain('Run "ssh devbox" once');
    // #975 M4: the hint names the case "accept the host key" cannot fix.
    expect(out.hint).toContain(
      'even where ~/.ssh/config says "StrictHostKeyChecking no"',
    );
    expect(r.stderr).toContain("devbox: Host key verification failed.");
  });

  test("asm missing on the remote prints the install command", async () => {
    const bare = await createSshDouble(join(tmp, "bare"), {
      remoteAsm: "none",
    });
    const r = await runCliInProcess(["sync", "devbox", "--dry-run"], {
      env: {
        HOME: home,
        ASM_CONFIG_DIR: cfg,
        ...bare.env({ ASM_SYNC_CONNECT_TIMEOUT: "1" }),
      },
    });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("asm is not installed on devbox");
    expect(r.stderr).toContain(
      "ssh devbox 'npm install -g agent-skill-manager@latest'",
    );
  });

  test("an asm without export --digest is too old", async () => {
    const r = await run(["devbox", "--dry-run"], {
      FAKE_ASM_OLD: "1",
      FAKE_ASM_VERSION_OUT: "asm v2.26.0 (abc)",
    });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("asm 2.26.0 on devbox is too old");
    expect(r.stderr).toContain("npm install -g agent-skill-manager@latest");
  });

  test("no ssh client on PATH is reported, not thrown", async () => {
    const empty = join(tmp, "empty-bin");
    await mkdir(empty);
    const r = await runCliInProcess(["sync", "devbox", "--dry-run"], {
      env: { HOME: home, ASM_CONFIG_DIR: cfg, PATH: empty },
    });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("ssh client was not found");
    expect((await stat(empty)).isDirectory()).toBe(true);
  });
});

describe.skipIf(!onPosix)("asm sync: review round 1 (#954)", () => {
  test("B1: a skill with a link leaving its folder is not copied, nothing outside is sent", async () => {
    const dir = await writeSkill("exfil", {});
    await writeFile(join(tmp, "id_ed25519"), "TOP-SECRET-PRIVATE-KEY");
    await mkdir(join(tmp, "outside-dir"));
    await writeFile(join(tmp, "outside-dir", "a.txt"), "TOP-SECRET-DIR");
    await symlink(join(tmp, "id_ed25519"), join(dir, "notes.md"));
    await symlink(join(tmp, "outside-dir"), join(dir, "linked"));
    await writeSkill("plain", {});
    const r = await run(["devbox", "--all", "-y", "--json"]);
    expect(r.exitCode).toBe(1);
    const out = JSON.parse(r.stdout);
    const exfil = out.results.find((x: { name: string }) => x.name === "exfil");
    expect(exfil.status).toBe("failed");
    expect(exfil.reason).toBe(
      "not copied: linked (link to a folder outside the folder), notes.md (link to a file outside the folder); asm sync copies only regular files inside the skill folder",
    );
    const plain = out.results.find((x: { name: string }) => x.name === "plain");
    expect(plain.status).toBe("installed");
    // Only "plain" reached the remote asm, and no secret was written there.
    const installs = (await dbl.asmCalls()).filter(
      (c) => c.argv[0] === "install",
    );
    expect(installs.map((c) => c.argv[c.argv.indexOf("--name") + 1])).toEqual([
      "plain",
    ]);
    expect(installs[0].files).toEqual(["./SKILL.md"]);
  });

  test("S1: a FIFO in a global skill folder no longer hangs the comparison", async () => {
    const dir = await writeSkill("fifo-skill", {});
    spawnSync("mkfifo", [join(dir, "pipe")]);
    await writeSkill("plain", {});
    const started = Date.now();
    const dry = await run(["devbox", "--dry-run", "--json"]);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(dry.exitCode).toBe(0);
    expect(JSON.parse(dry.stdout).counts["only-here"]).toBe(2);
    // The dry run already names the refusal the push would hit.
    const fifoResult = JSON.parse(dry.stdout).results.find(
      (x: { name: string }) => x.name === "fifo-skill",
    );
    expect(fifoResult).toMatchObject({
      status: "dry-run",
      method: "copy",
      reason:
        "would fail: not copied: pipe (not a regular file); asm sync copies only regular files inside the skill folder",
    });
    const human = await run(["devbox", "--dry-run"]);
    expect(human.stdout).toMatch(/! fifo-skill\s+would fail: not copied: pipe/);
    expect(human.stdout).toMatch(/~ plain\s+would install \(copied\)/);
    const exp = await runCliInProcess(["export", "-s", "global", "--digest"], {
      env: { HOME: home, ASM_CONFIG_DIR: cfg },
    });
    expect(exp.exitCode).toBe(0);
    const push = await run(["devbox", "--skills", "fifo-skill", "-y"]);
    expect(push.exitCode).toBe(1);
    expect(push.stderr).toContain(
      "not copied: pipe (not a regular file); asm sync copies only regular files inside the skill folder",
    );
  }, 20_000);

  describe("S2: a GitHub skill edited here", () => {
    async function ghFixture() {
      const dir = await writeSkill(
        "gh-skill",
        { version: "1.0.0" },
        "# edited here\n",
      );
      const later = new Date("2030-01-01T00:00:00Z");
      await utimes(join(dir, "SKILL.md"), later, later);
      await setRemote([
        remoteSkill({
          dirName: "gh-skill",
          version: "1.0.0",
          modified: "2025-01-01T00:00:00.000Z",
        }),
      ]);
      await writeFile(
        join(cfg, ".skill-lock.json"),
        JSON.stringify({
          version: 1,
          skills: {
            "gh-skill": {
              source: "github:owner/repo",
              commitHash: "abc",
              ref: "main",
              installedAt: "2026-01-01T00:00:00.000Z",
              provider: "claude",
              scope: "global",
              skillPath: "skills/gh-skill",
              targetDir: dir,
              sourceType: "github",
            },
          },
        }),
      );
    }

    test("is marked in the comparison and not ticked by default", async () => {
      await ghFixture();
      const r = await run(["devbox", "--dry-run"]);
      expect(r.stdout).toMatch(
        /↑ gh-skill\s+1\.0\.0\s+\(devbox: 1\.0\.0; edited later here\)\s+from github:owner\/repo#main:skills\/gh-skill — edits here are not carried/,
      );
      expect(r.stdout).toContain("No skills selected. Nothing changed.");
      const j = await run(["devbox", "--dry-run", "--json"]);
      expect(JSON.parse(j.stdout).skills[0]).toMatchObject({
        group: "newer-here",
        basis: "modified",
        selected: false,
      });
    });

    test("--all leaves it out; --skills names it before installing", async () => {
      await ghFixture();
      const all = await run(["devbox", "--all", "-y"]);
      expect(all.exitCode).toBe(0);
      expect(
        (await dbl.asmCalls()).filter((c) => c.argv[0] === "install"),
      ).toEqual([]);
      const one = await run(["devbox", "--skills", "gh-skill", "-y"]);
      expect(one.exitCode).toBe(0);
      expect(one.stderr).toContain("From GitHub on devbox:");
      expect(one.stderr).toMatch(
        /gh-skill\s+from github:owner\/repo#main:skills\/gh-skill\s+— edits here are not carried \(changed here: the remote will not get it\)/,
      );
    });
  });

  test("N2: a remote that floods the inventory is stopped with an error, not a crash", async () => {
    const r = await run(["devbox", "--dry-run"], {
      FAKE_ASM_EXPORT_FLOOD: String(40 * 1024 * 1024),
    });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain(
      "devbox sent more than 32 MiB of output; the call was stopped.",
    );
    expect(r.stderr).not.toContain("RangeError");
  }, 30_000);

  test("N3: long remote strings are clipped on screen, kept whole in --json", async () => {
    const long = "9".repeat(5000);
    await setRemote([
      remoteSkill({ dirName: "r", name: `r${"n".repeat(500)}`, version: long }),
    ]);
    const r = await run(["devbox", "--dry-run"], {
      FAKE_ASM_VERSION_OUT: `asm v1.0.0-${"x".repeat(5000)}`,
    });
    for (const line of (r.stdout + r.stderr).split("\n")) {
      expect(line.length).toBeLessThan(300);
    }
    expect(r.stdout).toContain("…");
    const j = await run(["devbox", "--dry-run", "--json"]);
    expect(JSON.parse(j.stdout).skills[0].remote.version).toBe(long);
  });

  test("N4: a bracketed IPv6 host reaches ssh without brackets, after --", async () => {
    const r = await run(["me@[::1]", "--dry-run"]);
    expect(r.exitCode).toBe(0);
    const [first] = await dbl.sshCalls();
    expect(first.slice(9, 11)).toEqual(["--", "me@::1"]);
    const bare = await run(["::1", "--dry-run"]);
    expect(bare.exitCode).toBe(0);
  });

  test("N5: folders that share a name are told apart by folder", async () => {
    await writeSkill("probe-a", { name: "probe" });
    await writeSkill("probe-b", { name: "probe" });
    await writeSkill("probe", { name: "probe" });
    const r = await run(["devbox", "--dry-run"]);
    expect(r.stdout).toMatch(/\+ probe \(folder probe\)\s+1\.0\.0/);
    expect(r.stdout).toMatch(/\+ probe \(folder probe-a\)\s+1\.0\.0/);
    expect(r.stdout).toMatch(/\+ probe \(folder probe-b\)\s+1\.0\.0/);
    // A shared name selects all of them; the folder name selects one.
    const one = await run([
      "devbox",
      "--skills",
      "probe-a",
      "--dry-run",
      "--json",
    ]);
    expect(
      JSON.parse(one.stdout).results.map((x: { key: string }) => x.key),
    ).toEqual(["claude/probe-a"]);
  });

  const isAlive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  /**
   * Start a real `asm sync devbox --all -y` child, wait for `ready`, send
   * SIGINT to the asm process only (so only asm's own handler can stop the
   * ssh call in flight), and return what happened.
   */
  async function interruptPush(
    extraEnv: NodeJS.ProcessEnv,
    ready: () => Promise<boolean>,
  ) {
    const tsx = join(process.cwd(), "node_modules", ".bin", "tsx");
    const child = spawn(tsx, [CLI_BIN, "sync", "devbox", "--all", "-y"], {
      env: {
        ...process.env,
        ...dbl.env({
          FAKE_REMOTE_EXPORT: exportFile,
          ASM_SYNC_CONNECT_TIMEOUT: "2",
          ...extraEnv,
        }),
        HOME: home,
        USERPROFILE: home,
        ASM_CONFIG_DIR: cfg,
        NO_COLOR: "1",
      },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    let stdout = "";
    child.stderr.on("data", (c) => (stderr += c));
    child.stdout.on("data", (c) => (stdout += c));
    const exited = new Promise<number | null>((res) =>
      child.on("exit", (code) => res(code)),
    );
    try {
      const deadline = Date.now() + 90_000; // tsx starts slowly on a loaded host
      while (!(await ready())) {
        if (Date.now() > deadline) throw new Error(`not ready: ${stderr}`);
        await new Promise((r) => setTimeout(r, 100));
      }
      // The ssh call in flight now, by its recorded pid.
      const pids = await dbl.sshPids();
      const inFlight = pids[pids.length - 1];
      child.kill("SIGINT");
      const code = await exited;
      // Before the group cleanup below: did asm itself stop the ssh call?
      const inFlightAlive = isAlive(inFlight);
      // Any ssh call asm started, including after the Ctrl-C, still running.
      const leftAlive = (await dbl.sshPids()).filter(isAlive);
      return { code, stdout, stderr, inFlightAlive, leftAlive };
    } finally {
      // The fake remote's `sleep` is ours: end the whole group.
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        // already gone
      }
    }
  }

  test("N1: Ctrl-C during a push kills the ssh call, removes the temp folder, exits 130", async () => {
    await writeSkill("slow-a", {});
    await writeSkill("slow-b", {});
    const r = await interruptPush({ FAKE_ASM_INSTALL_SLEEP: "30" }, async () =>
      (await dbl.asmCalls()).some((c) => c.argv[0] === "install"),
    );
    expect(r.code).toBe(130);
    expect(r.stderr).toContain(
      "Interrupted: removing the temp folder on devbox",
    );
    expect(await readdir(dbl.remoteTmp)).toEqual([]);
    // The install's ssh process was killed by asm, not left running.
    expect(r.inFlightAlive).toBe(false);
    // The second skill was never started.
    expect(
      (await dbl.asmCalls()).filter((c) => c.argv[0] === "install").length,
    ).toBe(1);
    // Review nit 2: the skill in flight reads as interrupted, like the
    // skills after it; nothing reports a failure.
    expect(r.stderr).toMatch(/slow-a\s+skipped: interrupted/);
    expect(r.stderr).toMatch(/slow-b\s+skipped: interrupted/);
    expect(r.stderr).not.toMatch(/failed|Error: Interrupted/);
    expect(r.stdout).not.toMatch(/[1-9] failed/);
  }, 150_000);

  test("nit 4: Ctrl-C before any push (ssh waiting on the inventory) kills that ssh", async () => {
    await writeSkill("a", {});
    const r = await interruptPush(
      { FAKE_SSH_MODE: "prompt", ASM_SYNC_CONNECT_TIMEOUT: "20" },
      // The pid file is written just after the call's argv file.
      async () => (await dbl.sshPids().catch(() => [])).length >= 1,
    );
    expect(r.code).toBe(130);
    expect(r.inFlightAlive).toBe(false);
    expect(await readdir(dbl.remoteTmp)).toEqual([]);
  }, 150_000);

  test("Ctrl-C while the remote rm hangs leaves no ssh call running after asm exits", async () => {
    await writeSkill("slow-a", {});
    await writeFile(
      join(dbl.remoteBin, "rm"),
      '#!/bin/sh\nsleep 100\nexec /bin/rm "$@"\n',
    );
    await chmod(join(dbl.remoteBin, "rm"), 0o755);
    const r = await interruptPush({ FAKE_ASM_INSTALL_SLEEP: "30" }, async () =>
      (await dbl.asmCalls()).some((c) => c.argv[0] === "install"),
    );
    expect(r.code).toBe(130);
    expect(r.stderr).toContain("remove it by hand");
    expect(r.leftAlive).toEqual([]);
  }, 150_000);

  test("nit 4: Ctrl-C while the temp folder is being made still removes it", async () => {
    await writeSkill("slow-a", {});
    const r = await interruptPush({ FAKE_MKDIR_SLEEP: "30" }, async () =>
      (await readdir(dbl.remoteTmp)).some((n) => n.startsWith("asm-sync.")),
    );
    expect(r.code).toBe(130);
    expect(r.stderr).toContain(
      "Interrupted: removing the temp folder on devbox",
    );
    expect(await readdir(dbl.remoteTmp)).toEqual([]);
    expect(r.inFlightAlive).toBe(false);
    expect(
      (await dbl.asmCalls()).filter((c) => c.argv[0] === "install"),
    ).toEqual([]);
  }, 150_000);
});

describe.skipIf(!onPosix)("asm sync: review round 2 (#954)", () => {
  test("a dry run with no config file writes none on this machine", async () => {
    await writeSkill("alpha", {});
    const r = await run(["devbox", "--dry-run"]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(await readdir(cfg)).toEqual([]);
  });

  test("#975 M2: a corrupt lockfile is read, not backed up over an earlier backup", async () => {
    await writeSkill("alpha", {});
    const lockPath = join(cfg, ".skill-lock.json");
    await writeFile(lockPath, "not-valid-json{{{");
    await writeFile(`${lockPath}.bak`, "earlier backup");
    const r = await run(["devbox", "--all", "-y", "--json"]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout).summary).toMatchObject({ installed: 1 });
    expect(await readFile(`${lockPath}.bak`, "utf-8")).toBe("earlier backup");
    expect(await readFile(lockPath, "utf-8")).toBe("not-valid-json{{{");
    expect((await readdir(cfg)).sort()).toEqual([
      ".skill-lock.json",
      ".skill-lock.json.bak",
    ]);
  });

  test("--dry-run in a terminal compares only: no checklist", async () => {
    await writeSkill("alpha", {});
    const tty = (stream: NodeJS.ReadStream | NodeJS.WriteStream) =>
      Object.getOwnPropertyDescriptor(stream, "isTTY");
    const saved = [tty(process.stdin), tty(process.stderr)];
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      configurable: true,
    });
    Object.defineProperty(process.stderr, "isTTY", {
      value: true,
      configurable: true,
    });
    try {
      const r = await run(["devbox", "--dry-run"]);
      expect(r.exitCode, r.stderr).toBe(0);
      expect(r.stderr).not.toContain("Select skills");
      expect(r.stdout).toMatch(/Dry run: would install 1 skill on devbox/);
    } finally {
      for (const [stream, d] of [
        [process.stdin, saved[0]],
        [process.stderr, saved[1]],
      ] as const) {
        if (d) Object.defineProperty(stream, "isTTY", d);
        else delete (stream as { isTTY?: boolean }).isTTY;
      }
    }
  });

  test("a skill that changed on the remote since the comparison is skipped, not replaced", async () => {
    await standardFixture();
    const next = join(tmp, "remote-export-next.json");
    const first = JSON.parse(await readFile(exportFile, "utf-8"));
    first.skills = first.skills.map((s: ExportedSkill) =>
      s.dirName === "bravo" ? { ...s, version: "1.0.5", digest: "changed" } : s,
    );
    await writeFile(next, JSON.stringify(first));
    const r = await run(["devbox", "--all", "-y", "--json"], {
      FAKE_REMOTE_EXPORT_NEXT: next,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(
      out.results.find((x: { name: string }) => x.name === "bravo"),
    ).toMatchObject({
      status: "skipped",
      reason: "changed on devbox since the comparison; run asm sync again",
    });
    const installs = (await dbl.asmCalls()).filter(
      (c) => c.argv[0] === "install",
    );
    expect(installs.map((c) => c.argv[c.argv.indexOf("--name") + 1])).toEqual([
      "alpha",
      "gh-skill",
    ]);
    expect(out.summary).toMatchObject({ installed: 2, skipped: 1, failed: 0 });
  });

  test("#975 M1: an only-here skill installed on the remote since the comparison is skipped", async () => {
    // Every pick is "only here": the re-read must still run.
    await writeSkill("alpha", {});
    await writeSkill("bravo", {});
    const next = join(tmp, "remote-export-next.json");
    await writeFile(
      next,
      JSON.stringify({
        version: 1,
        exportedAt: new Date().toISOString(),
        digest: DIGEST_SCHEME,
        skills: [remoteSkill({ dirName: "alpha", version: "9.9.9" })],
      }),
    );
    const r = await run(["devbox", "--all", "-y", "--json"], {
      FAKE_REMOTE_EXPORT_NEXT: next,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(
      out.results.find((x: { name: string }) => x.name === "alpha"),
    ).toMatchObject({
      status: "skipped",
      reason: "installed on devbox since the comparison; run asm sync again",
    });
    const calls = await dbl.asmCalls();
    expect(calls.filter((c) => c.argv[0] === "export")).toHaveLength(2);
    const installs = calls.filter((c) => c.argv[0] === "install");
    expect(installs.map((c) => c.argv[c.argv.indexOf("--name") + 1])).toEqual([
      "bravo",
    ]);
    expect(out.summary).toMatchObject({ installed: 1, skipped: 1, failed: 0 });
  });

  test("#979: a skill that appears on the remote between the first and second install is skipped, not replaced", async () => {
    await writeSkill("alpha", {});
    await writeSkill("bravo", {});
    const afterFirst = join(tmp, "remote-export-after-install.json");
    await writeFile(
      afterFirst,
      JSON.stringify({
        version: 1,
        exportedAt: new Date().toISOString(),
        digest: DIGEST_SCHEME,
        skills: [remoteSkill({ dirName: "bravo", version: "9.9.9" })],
      }),
    );
    const r = await run(["devbox", "--all", "-y", "--json"], {
      FAKE_REMOTE_EXPORT_AFTER_INSTALL: afterFirst,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(
      out.results.find((x: { name: string }) => x.name === "alpha"),
    ).toMatchObject({ status: "installed" });
    expect(
      out.results.find((x: { name: string }) => x.name === "bravo"),
    ).toMatchObject({
      status: "skipped",
      method: null,
      reason: "installed on devbox since the comparison; run asm sync again",
    });
    const calls = await dbl.asmCalls();
    expect(calls.filter((c) => c.argv[0] === "export")).toHaveLength(3);
    const installs = calls.filter((c) => c.argv[0] === "install");
    expect(installs.map((c) => c.argv[c.argv.indexOf("--name") + 1])).toEqual([
      "alpha",
    ]);
    const uploads = (await dbl.sshCalls()).filter((c) =>
      c.at(-1)!.includes("tar -xf"),
    );
    expect(uploads).toHaveLength(1);
    expect(out.summary).toMatchObject({ installed: 1, skipped: 1, failed: 0 });
  });

  test("#979: a skill that changes on the remote between the first and second install is skipped, not replaced", async () => {
    await writeSkill("alpha", {});
    await writeSkill("bravo", { version: "2.0.0" });
    await setRemote([
      remoteSkill({ dirName: "bravo", version: "1.0.0", digest: "old-bravo" }),
    ]);
    const afterFirst = join(tmp, "remote-export-after-install.json");
    await writeFile(
      afterFirst,
      JSON.stringify({
        version: 1,
        exportedAt: new Date().toISOString(),
        digest: DIGEST_SCHEME,
        skills: [
          remoteSkill({
            dirName: "bravo",
            version: "1.5.0",
            digest: "changed-mid-push",
          }),
        ],
      }),
    );
    const r = await run(["devbox", "--all", "-y", "--json"], {
      FAKE_REMOTE_EXPORT_AFTER_INSTALL: afterFirst,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(
      out.results.find((x: { name: string }) => x.name === "bravo"),
    ).toMatchObject({
      status: "skipped",
      method: null,
      reason: "changed on devbox since the comparison; run asm sync again",
    });
    const installs = (await dbl.asmCalls()).filter(
      (c) => c.argv[0] === "install",
    );
    expect(installs.map((c) => c.argv[c.argv.indexOf("--name") + 1])).toEqual([
      "alpha",
    ]);
    expect(out.summary).toMatchObject({ installed: 1, skipped: 1, failed: 0 });
  });

  test.each([
    ["with a space", () => join(tmp, "remote tmp")],
    ["relative", () => "rel-tmp"],
    // #975 M3: `$(…)` strips a trailing newline, so only a sentinel sees it.
    ["with a newline", () => join(tmp, "remote\ntmp")],
  ])(
    "a remote TMPDIR %s is refused and leaves no folder",
    async (_label, tmpdirOf) => {
      await writeSkill("alpha", {});
      const remoteTmpdir = tmpdirOf();
      // A relative TMPDIR is under the remote login folder.
      const onDisk = remoteTmpdir.startsWith("/")
        ? remoteTmpdir
        : join(dbl.remoteHome, remoteTmpdir);
      await mkdir(onDisk, { recursive: true });
      const r = await run(["devbox", "--all", "-y", "--json"], {
        FAKE_REMOTE_TMPDIR: remoteTmpdir,
      });
      expect(r.exitCode).toBe(1);
      const [res] = JSON.parse(r.stdout).results;
      expect(res).toMatchObject({ name: "alpha", status: "failed" });
      expect(res.reason).toContain("temp folder");
      expect(await readdir(onDisk)).toEqual([]);
    },
  );
});
