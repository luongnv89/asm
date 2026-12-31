import { afterEach, describe, expect, test, vi } from "vitest";
import { realpathSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "fs/promises";
import { execFile } from "child_process";
import { promisify } from "util";

import {
  checkGitAvailable,
  checkGitVersion,
  checkGhAvailable,
  checkGhAuthenticated,
  checkNodeVersion,
  checkConfigValid,
  checkLockFileIntegrity,
  checkRegistryReachable,
  checkDiskSpace,
  checkAgentDirsWritable,
  checkAgentsDetected,
  checkInstalledSkillsIntact,
  checkNoOrphanedSkills,
  checkNoPathShadowing,
  checkLegacySkillFolders,
  checkPiAgentDir,
  formatDoctorReport,
  formatDoctorJSON,
  formatDoctorMachine,
} from "./doctor";
import * as pathShadowing from "./utils/path-shadowing";
import type { DoctorReport, CheckResult, _DoctorExecOverrides } from "./doctor";
import type { LockFile } from "./utils/types";
import { getDefaultConfig } from "./config";

function makeReport(overrides: Partial<DoctorReport> = {}): DoctorReport {
  return {
    checks: [
      { name: "Git available", status: "pass", message: "2.43.0" },
      {
        name: "Config file valid",
        status: "warn",
        message: "missing fields",
        fix: "Run: asm init",
      },
      {
        name: "Registry reachable",
        status: "fail",
        message: "Network error",
        fix: "Check network",
      },
    ],
    passed: 1,
    warnings: 1,
    failures: 1,
    ...overrides,
  };
}

// ─── Individual checks ──────────────────────────────────────────────────────

describe("checkGitAvailable", () => {
  test("returns pass when git is installed", async () => {
    const result = await checkGitAvailable();
    expect(result.status).toBe("pass");
    expect(result.name).toBe("Git available");
    expect(result.message).toBeTruthy();
  });
});

describe("checkGitVersion", () => {
  test("returns pass or warn for the local git (>= 2.20)", async () => {
    const result = await checkGitVersion();
    expect(["pass", "warn"]).toContain(result.status);
    expect(result.name).toBe("Git version");
  });
});

describe("checkGhAvailable", () => {
  test("returns pass when gh is installed", async () => {
    const result = await checkGhAvailable();
    expect(result.status).toBe("pass");
    expect(result.name).toBe("GitHub CLI available");
  });
});

describe("checkGhAuthenticated", () => {
  test("returns pass or fail (environment-dependent)", async () => {
    const result = await checkGhAuthenticated();
    expect(["pass", "fail"]).toContain(result.status);
    expect(result.name).toBe("GitHub CLI authenticated");
  });

  test("includes fix suggestion on failure", async () => {
    const result = await checkGhAuthenticated();
    if (result.status === "fail") {
      expect(result.fix).toBeDefined();
      expect(result.fix).toContain("gh auth login");
    }
  });

  test("returns a non-empty message", async () => {
    const result = await checkGhAuthenticated();
    expect(typeof result.message).toBe("string");
    expect(result.message.length).toBeGreaterThan(0);
  });
});

describe("checkNodeVersion", () => {
  test("returns pass for node >= 22", async () => {
    const result = await checkNodeVersion();
    expect(result.status).toBe("pass");
    expect(result.name).toBe("Node.js version");
  });
});

describe("checkDiskSpace", () => {
  test("returns pass or warn (never throws)", async () => {
    const result = await checkDiskSpace();
    expect(["pass", "warn", "fail"]).toContain(result.status);
    expect(result.name).toBe("Disk space");
  });
});

describe("checkNoPathShadowing", () => {
  test("returns pass or warn (environment-dependent)", async () => {
    const result = await checkNoPathShadowing();
    expect(["pass", "warn"]).toContain(result.status);
    expect(result.name).toBe("No PATH shadowing");
    expect(typeof result.message).toBe("string");
  });

  test("includes fix suggestion when shadowing detected", async () => {
    const result = await checkNoPathShadowing();
    if (result.status === "warn" && result.message.includes("shadowed")) {
      expect(result.fix).toBeDefined();
      expect(result.fix!.length).toBeGreaterThan(0);
    }
  });

  test("fix message names the shadowed and resolved binaries when shadowing", async () => {
    const resolved = {
      path: "/opt/real/bin/asm",
      realPath: "/opt/real/bin/asm",
    };
    const shadowed = [
      {
        path: "/home/user/.local/share/mise/shims/asm",
        realPath: "/home/user/.local/share/mise/shims/asm",
      },
    ];
    vi.spyOn(pathShadowing, "buildShadowingReport").mockResolvedValue({
      resolved,
      shadowed,
    });
    const result = await checkNoPathShadowing();
    expect(result.status).toBe("warn");
    expect(result.message).toContain("/opt/real/bin/asm");
    expect(result.message).toContain("/home/user/.local/share/mise/shims/asm");
    expect(result.fix).toContain("/home/user/.local/share/mise/shims/asm");
    expect(result.fix).toContain("/opt/real/bin/asm");
    expect(result.fix).toContain("npm uninstall -g agent-skill-manager");
  });
});

describe("checkConfigValid", () => {
  test("returns pass or fail for current environment", async () => {
    const result = await checkConfigValid();
    expect(["pass", "fail"]).toContain(result.status);
    expect(result.name).toBe("Config file valid");
  });
});

describe("checkLockFileIntegrity", () => {
  test("returns pass or warn for current environment", async () => {
    const result = await checkLockFileIntegrity();
    expect(["pass", "warn"]).toContain(result.status);
    expect(result.name).toBe("Lock file integrity");
  });
});

describe("checkRegistryReachable", () => {
  test("returns pass or fail (network-dependent)", async () => {
    const result = await checkRegistryReachable();
    expect(["pass", "fail"]).toContain(result.status);
    expect(result.name).toBe("Registry reachable");
  });
});

describe("checkAgentDirsWritable", () => {
  test("returns pass for default config", async () => {
    const config = getDefaultConfig();
    const result = await checkAgentDirsWritable(config);
    expect(["pass", "warn"]).toContain(result.status);
    expect(result.name).toBe("Agent directories writable");
  });
});

describe("checkAgentsDetected (#908)", () => {
  const home = (name: string) => join(homedir(), `.asm908-doc-${name}`);
  const provider = (name: string, enabled = true) => ({
    name,
    label: name,
    global: `~/.asm908-doc-${name}/skills`,
    project: `.asm908-doc-${name}/skills`,
    enabled,
  });
  const configOf = (providers: ReturnType<typeof provider>[]) => ({
    ...getDefaultConfig(),
    providers,
  });

  afterEach(async () => {
    for (const n of ["a", "b", "c"]) {
      await rm(home(n), { recursive: true, force: true });
    }
  });

  test("passes and lists every provider when all agents are detected", async () => {
    await mkdir(home("a"), { recursive: true });
    const result = await checkAgentsDetected(configOf([provider("a")]));
    expect(result.name).toBe("Agents detected");
    expect(result.status).toBe("pass");
    expect(result.message).toBe(
      "1/1 enabled providers detected: a; absent: none",
    );
  });

  test("warns, lists detected and absent, and suggests asm config edit", async () => {
    await mkdir(home("a"), { recursive: true });
    const result = await checkAgentsDetected(
      configOf([provider("a"), provider("b"), provider("c", false)]),
    );
    expect(result.status).toBe("warn");
    expect(result.message).toBe("1/2 enabled providers detected: a; absent: b");
    const text = formatDoctorReport({
      checks: [result],
      passed: 0,
      warnings: 1,
      failures: 0,
    });
    expect(text).toContain("detected: a; absent: b");
    expect(text).toContain("Run: asm config edit");
  });
});

describe("checkInstalledSkillsIntact", () => {
  test("returns pass when lock is empty", async () => {
    const config = getDefaultConfig();
    const lock: LockFile = { version: 1, skills: {} };
    const result = await checkInstalledSkillsIntact(config, lock);
    expect(result.status).toBe("pass");
    expect(result.message).toBe("No skills in lock file");
  });

  test("returns fail when locked skill directory is missing", async () => {
    const config = getDefaultConfig();
    const lock: LockFile = {
      version: 1,
      skills: {
        "nonexistent-skill": {
          source: "https://github.com/test/test",
          commitHash: "abc123",
          ref: null,
          installedAt: new Date().toISOString(),
          provider: "claude",
        },
      },
    };
    const result = await checkInstalledSkillsIntact(config, lock);
    expect(result.status).toBe("fail");
    expect(result.message).toContain("nonexistent-skill");
  });
});

describe("checkNoOrphanedSkills", () => {
  test("returns pass when no orphaned skills", async () => {
    const config = getDefaultConfig();
    const lock: LockFile = { version: 1, skills: {} };
    const result = await checkNoOrphanedSkills(config, lock);
    // Could be pass or warn depending on what's on disk
    expect(["pass", "warn"]).toContain(result.status);
    expect(result.name).toBe("No orphaned skills");
  });
});

// ─── CheckResult shape ──────────────────────────────────────────────────────

describe("CheckResult shape", () => {
  test("all checks return required fields", async () => {
    const checks: CheckResult[] = [
      await checkGitAvailable(),
      await checkGitVersion(),
      await checkNodeVersion(),
      await checkDiskSpace(),
      await checkConfigValid(),
      await checkLockFileIntegrity(),
    ];

    for (const check of checks) {
      expect(typeof check.name).toBe("string");
      expect(check.name.length).toBeGreaterThan(0);
      expect(["pass", "warn", "fail"]).toContain(check.status);
      expect(typeof check.message).toBe("string");
      if (check.status !== "pass" && check.fix) {
        expect(typeof check.fix).toBe("string");
      }
    }
  });
});

// ─── Formatters ─────────────────────────────────────────────────────────────

describe("formatDoctorReport", () => {
  test("includes header and summary line", () => {
    const report = makeReport();
    const output = formatDoctorReport(report);
    expect(output).toContain("Checking your environment...");
    expect(output).toContain("1 passed");
    expect(output).toContain("1 warning");
    expect(output).toContain("1 error");
  });

  test("includes fix suggestions for non-pass checks", () => {
    const report = makeReport();
    const output = formatDoctorReport(report);
    expect(output).toContain("Run: asm init");
    expect(output).toContain("Fix: Check network");
  });

  test("does not double-prefix 'Run: ' when fix already starts with it", () => {
    const report = makeReport({
      checks: [
        {
          name: "Config file valid",
          status: "warn",
          message: "missing fields",
          fix: "Run: asm init",
        },
      ],
      passed: 0,
      warnings: 1,
      failures: 0,
    });
    const output = formatDoctorReport(report);
    expect(output).toContain("Run: asm init");
    expect(output).not.toContain("Run: Run:");
  });

  test("prepends 'Fix: ' for non-command fix suggestions", () => {
    const report = makeReport({
      checks: [
        {
          name: "Registry reachable",
          status: "fail",
          message: "Network error",
          fix: "Check network",
        },
      ],
      passed: 0,
      warnings: 0,
      failures: 1,
    });
    const output = formatDoctorReport(report);
    expect(output).toContain("Fix: Check network");
    expect(output).not.toContain("Run: Check network");
  });

  test("prepends 'Run: ' when fix starts with a command (lowercase)", () => {
    const report = makeReport({
      checks: [
        {
          name: "GitHub CLI authenticated",
          status: "fail",
          message: "Not authenticated",
          fix: "gh auth login",
        },
      ],
      passed: 0,
      warnings: 0,
      failures: 1,
    });
    const output = formatDoctorReport(report);
    expect(output).toContain("Run: gh auth login");
  });

  test("prepends 'Run: ' when fix starts with a path (/ or ~)", () => {
    const report = makeReport({
      checks: [
        {
          name: "Test",
          status: "fail",
          message: "broken",
          fix: "/usr/local/bin/fixme",
        },
      ],
      passed: 0,
      warnings: 0,
      failures: 1,
    });
    const output = formatDoctorReport(report);
    expect(output).toContain("Run: /usr/local/bin/fixme");
  });

  test("does not include fix for passing checks", () => {
    const report = makeReport({
      checks: [{ name: "Test", status: "pass", message: "OK", fix: "nope" }],
      passed: 1,
      warnings: 0,
      failures: 0,
    });
    const output = formatDoctorReport(report);
    expect(output).not.toContain("nope");
  });
});

describe("formatDoctorJSON", () => {
  test("produces valid JSON with checks and summary", () => {
    const report = makeReport();
    const parsed = JSON.parse(formatDoctorJSON(report));
    expect(parsed.checks).toHaveLength(3);
    expect(parsed.summary.passed).toBe(1);
    expect(parsed.summary.warnings).toBe(1);
    expect(parsed.summary.failures).toBe(1);
  });

  test("includes fix only when present", () => {
    const report = makeReport();
    const parsed = JSON.parse(formatDoctorJSON(report));
    // First check (pass) has no fix field
    expect(parsed.checks[0].fix).toBeUndefined();
    // Second check (warn) has a fix
    expect(parsed.checks[1].fix).toBe("Run: asm init");
  });
});

describe("formatDoctorMachine", () => {
  test("produces v1 envelope format", () => {
    const report = makeReport();
    const parsed = JSON.parse(formatDoctorMachine(report));
    expect(parsed.v).toBe(1);
    expect(parsed.type).toBe("doctor");
    expect(parsed.data.checks).toHaveLength(3);
    expect(parsed.data.passed).toBe(1);
    expect(parsed.data.warnings).toBe(1);
    expect(parsed.data.failures).toBe(1);
  });

  test("is single-line JSON (no pretty print)", () => {
    const report = makeReport();
    const output = formatDoctorMachine(report);
    expect(output.includes("\n")).toBe(false);
  });
});

// ─── Unit tests for failure/warning paths (with injectable _overrides) ─────
//
// These tests use the injectable `_overrides.execFn` pattern so the actual
// check functions are called (not tautological inline constructions).

/** Helper: create a mock execFn that resolves with given stdout. */
function mockExec(stdout: string): any {
  return async () => ({ stdout, stderr: "" });
}

/** Helper: create a mock execFn that rejects with given error. */
function mockExecFail(message = "command not found", stderr = ""): any {
  return async () => {
    const err: any = new Error(message);
    err.stderr = stderr;
    throw err;
  };
}

describe("checkGitAvailable — failure path (mocked)", () => {
  test("returns fail when git is not found", async () => {
    const result = await checkGitAvailable({
      execFn: mockExecFail("ENOENT"),
    });
    expect(result.status).toBe("fail");
    expect(result.message).toBe("git not found");
    expect(result.fix).toContain("git-scm.com");
  });

  test("returns pass with version string when git is available", async () => {
    const result = await checkGitAvailable({
      execFn: mockExec("git version 2.43.0\n"),
    });
    expect(result.status).toBe("pass");
    expect(result.message).toBe("2.43.0");
  });
});

describe("checkGitVersion — mocked paths", () => {
  test("returns pass with skip message when git is absent", async () => {
    const result = await checkGitVersion({
      execFn: mockExecFail("ENOENT"),
    });
    expect(result.status).toBe("pass");
    expect(result.message).toContain("Skipped");
    expect(result.fix).toBeUndefined();
  });

  test("returns fail when git version is too old", async () => {
    const result = await checkGitVersion({
      execFn: mockExec("git version 2.10.3\n"),
    });
    expect(result.status).toBe("fail");
    expect(result.message).toContain("2.10");
    expect(result.message).toContain("requires");
  });

  test("returns warn when version string is unparseable", async () => {
    const result = await checkGitVersion({
      execFn: mockExec("git version unknown\n"),
    });
    expect(result.status).toBe("warn");
    expect(result.message).toContain("Could not parse");
  });

  test("returns pass for git >= 2.28", async () => {
    const result = await checkGitVersion({
      execFn: mockExec("git version 2.40.1\n"),
    });
    expect(result.status).toBe("pass");
    expect(result.message).toContain("2.40");
  });

  test("returns pass at exactly git 2.28", async () => {
    const result = await checkGitVersion({
      execFn: mockExec("git version 2.28.0\n"),
    });
    expect(result.status).toBe("pass");
    expect(result.fix).toBeUndefined();
  });

  test("returns pass for git 3.x", async () => {
    const result = await checkGitVersion({
      execFn: mockExec("git version 3.0.0\n"),
    });
    expect(result.status).toBe("pass");
  });

  test.each(["2.20.1", "2.25.1", "2.27.0"])(
    "warns (not fails) for git %s with the folder-check reason",
    async (version) => {
      const result = await checkGitVersion({
        execFn: mockExec(`git version ${version}\n`),
      });
      expect(result.status).toBe("warn");
      expect(result.message).toContain(
        version.split(".").slice(0, 2).join("."),
      );
      expect(result.message).toContain("2.28");
      expect(result.message).toContain("folder-level outdated checks");
      expect(result.message).toContain("commit comparison");
      expect(result.fix).toContain("2.28");
    },
  );

  test("still fails just below the 2.20 hard minimum", async () => {
    const result = await checkGitVersion({
      execFn: mockExec("git version 2.19.6\n"),
    });
    expect(result.status).toBe("fail");
    expect(result.message).toContain("requires >= 2.20");
  });
});

describe("checkNodeVersion — mocked paths", () => {
  test("returns fail when node is not found", async () => {
    const result = await checkNodeVersion({
      execFn: mockExecFail("ENOENT"),
    });
    expect(result.status).toBe("fail");
    expect(result.message).toBe("node not found");
    expect(result.fix).toContain("nodejs.org");
  });

  test("returns fail when node version is too old", async () => {
    const result = await checkNodeVersion({
      execFn: mockExec("v16.20.0\n"),
    });
    expect(result.status).toBe("fail");
    expect(result.message).toContain("16.20.0");
    expect(result.message).toContain("requires");
  });

  test("returns fail for node 20 (below the raised >= 22 floor)", async () => {
    const result = await checkNodeVersion({
      execFn: mockExec("v20.11.1\n"),
    });
    expect(result.status).toBe("fail");
    expect(result.message).toContain("20.11.1");
    expect(result.message).toContain("requires");
  });

  test("returns pass for node >= 22", async () => {
    const result = await checkNodeVersion({
      execFn: mockExec("v22.11.0\n"),
    });
    expect(result.status).toBe("pass");
    expect(result.message).toBe("22.11.0");
  });
});

describe("checkDiskSpace — mocked paths", () => {
  test("returns fail when disk space is low", async () => {
    const dfOutput = [
      "Filesystem 1024-blocks Used Available Capacity Mounted",
      "/dev/sda1 100000000 99948800 51200 100% /home",
    ].join("\n");
    const result = await checkDiskSpace({ execFn: mockExec(dfOutput) });
    expect(result.status).toBe("fail");
    expect(result.message).toContain("50 MB free");
    expect(result.fix).toBeDefined();
  });

  test("returns pass with GB display when space is sufficient", async () => {
    const dfOutput = [
      "Filesystem 1024-blocks Used Available Capacity Mounted",
      "/dev/sda1 100000000 89524224 10485760 90% /home",
    ].join("\n");
    const result = await checkDiskSpace({ execFn: mockExec(dfOutput) });
    expect(result.status).toBe("pass");
    expect(result.message).toContain("10.0 GB free");
  });

  test("returns pass with MB display for 100MB-1GB range", async () => {
    // 500 MB = 512000 KB
    const dfOutput = [
      "Filesystem 1024-blocks Used Available Capacity Mounted",
      "/dev/sda1 100000000 99488000 512000 99% /home",
    ].join("\n");
    const result = await checkDiskSpace({ execFn: mockExec(dfOutput) });
    expect(result.status).toBe("pass");
    expect(result.message).toContain("500 MB free");
  });

  test("returns warn when df output is unparseable", async () => {
    const result = await checkDiskSpace({
      execFn: mockExec("unexpected output"),
    });
    expect(result.status).toBe("warn");
  });

  test("returns warn when df command fails", async () => {
    const result = await checkDiskSpace({
      execFn: mockExecFail("df not found"),
    });
    expect(result.status).toBe("warn");
    expect(result.message).toContain("Could not check");
  });
});

describe("checkGhAuthenticated — mocked paths", () => {
  test("returns pass when gh auth status succeeds", async () => {
    const result = await checkGhAuthenticated({
      execFn: mockExec(
        "github.com\n  Logged in to github.com account testuser (keyring)\n",
      ),
    });
    expect(result.status).toBe("pass");
    expect(result.message).toBe("testuser");
  });

  test("returns pass when auth info is in stderr", async () => {
    const result = await checkGhAuthenticated({
      execFn: mockExecFail(
        "exit status 1",
        "github.com\n  Logged in to github.com account ghuser (token)\n",
      ),
    });
    expect(result.status).toBe("pass");
    expect(result.message).toBe("ghuser");
  });

  test("returns fail when not authenticated", async () => {
    const result = await checkGhAuthenticated({
      execFn: mockExecFail("not logged in", "You are not logged in"),
    });
    expect(result.status).toBe("fail");
    expect(result.message).toBe("Not authenticated");
    expect(result.fix).toContain("gh auth login");
  });
});

// ─── Legacy provider folders (#770) ─────────────────────────────────────────

describe("checkLegacySkillFolders (#770)", () => {
  const legacy = () => join(homedir(), ".pi", "skills");
  const current = () => join(homedir(), ".pi", "agent", "skills");
  // doctor prints a link's resolved target, and on macOS the temp home is
  // itself under a link (/var -> /private/var).
  const target = (dir: string, name: string) => realpathSync(join(dir, name));
  const skill = async (dir: string, name: string) => {
    await mkdir(join(dir, name), { recursive: true });
    await writeFile(join(dir, name, "SKILL.md"), `---\nname: ${name}\n---\n`);
  };
  afterEach(async () => {
    await rm(join(homedir(), ".pi"), { recursive: true, force: true });
    await rm(join(homedir(), ".agents"), { recursive: true, force: true });
  });
  // Review N14: the printed POSIX commands need `sh`, which Windows lacks.
  const skipWithoutSh = (ctx: { skip: (note?: string) => void }) => {
    if (process.platform !== "win32") return;
    const why = "the POSIX commands need sh, which Windows lacks; test skipped";
    console.log(why);
    ctx.skip(why);
  };

  test("passes when the legacy folder is absent or empty", async () => {
    const config = getDefaultConfig();
    expect((await checkLegacySkillFolders(config)).status).toBe("pass");
    await mkdir(legacy(), { recursive: true });
    expect((await checkLegacySkillFolders(config)).status).toBe("pass");
  });

  test("passes when the pi global is overridden to the legacy folder", async () => {
    const config = getDefaultConfig();
    config.providers.find((p) => p.name === "pi")!.global = legacy();
    await skill(legacy(), "kept");
    expect((await checkLegacySkillFolders(config)).status).toBe("pass");
  });

  test("warns with commands and notes apart, and the commands move them safely", async () => {
    // A real folder, a relative link out of any folder Pi reads, a broken
    // link, and a name already in Pi's folder.
    await skill(legacy(), "plain");
    const outside = join(homedir(), "R-770", "skills");
    await skill(outside, "linked");
    await symlink(
      join("..", "..", "R-770", "skills", "linked"),
      join(legacy(), "linked"),
    );
    await symlink(join(legacy(), "nowhere"), join(legacy(), "broken"));
    await skill(legacy(), "both");
    await skill(current(), "both");

    try {
      const result = await checkLegacySkillFolders(getDefaultConfig(), "linux");
      expect(result.status).toBe("warn");
      expect(result.message).toBe(
        "Pi does not read ~/.pi/skills as its global folder: 4 skill folders there (both, broken, linked, plain)",
      );
      const commands = result.commands!;
      expect(commands).toEqual([
        `rm '${join(legacy(), "broken")}'`,
        `ln -s '${target(outside, "linked")}' '${join(current(), "linked")}' && rm '${join(legacy(), "linked")}'`,
        `mv -n '${join(legacy(), "plain")}' '${current()}/'`,
      ]);
      // Prose only: no entry of `notes` is a command.
      expect(result.notes).toEqual([
        `both: already in ${current()}; compare the two, then delete ${join(legacy(), "both")}`,
        "broken: a broken link; only the link is removed",
      ]);

      // Run every command in a real shell.
      const run = promisify(execFile);
      for (const cmd of commands) await run("sh", ["-c", cmd]);
      expect(
        await readFile(join(current(), "plain", "SKILL.md"), "utf-8"),
      ).toContain("name: plain");
      expect(
        await readFile(join(current(), "linked", "SKILL.md"), "utf-8"),
      ).toContain("name: linked");
      expect(await readlink(join(current(), "linked"))).toBe(
        target(outside, "linked"),
      );
      // The linked skill's source is untouched; the old entries are gone.
      expect((await lstat(join(outside, "linked"))).isDirectory()).toBe(true);
      await expect(lstat(join(legacy(), "plain"))).rejects.toThrow();
      await expect(lstat(join(legacy(), "linked"))).rejects.toThrow();
      await expect(lstat(join(legacy(), "broken"))).rejects.toThrow();
      // The duplicate was not touched.
      expect((await lstat(join(legacy(), "both"))).isDirectory()).toBe(true);
    } finally {
      await rm(join(homedir(), "R-770"), { recursive: true, force: true });
    }
  });

  // Review B1: the same folder under both names is not a duplicate, and
  // "delete the old one" would delete the only copy.
  describe("the two Pi folders linked together", () => {
    test("~/.pi/agent/skills -> ../skills: nothing to move", async () => {
      await skill(legacy(), "only-copy");
      await mkdir(join(homedir(), ".pi", "agent"), { recursive: true });
      await symlink(join("..", "skills"), current());

      const result = await checkLegacySkillFolders(getDefaultConfig(), "linux");
      expect(result).toEqual({
        name: "Legacy skill folders",
        status: "pass",
        message: "OK",
      });
    });

    test("~/.pi/skills -> agent/skills: nothing to move", async () => {
      await skill(current(), "only-copy");
      await symlink(join("agent", "skills"), legacy());

      const result = await checkLegacySkillFolders(getDefaultConfig(), "linux");
      expect(result.status).toBe("pass");
      expect(result.commands).toBeUndefined();
      expect(result.notes).toBeUndefined();
    });

    test("one skill linked from Pi's folder to the old one is left alone, a real duplicate is still reported", async () => {
      await skill(legacy(), "one");
      await mkdir(current(), { recursive: true });
      await symlink(join("..", "..", "skills", "one"), join(current(), "one"));
      expect(
        (await checkLegacySkillFolders(getDefaultConfig(), "linux")).status,
      ).toBe("pass");

      // Two separate folders with one name are still a duplicate.
      await skill(legacy(), "dup");
      await skill(current(), "dup");
      const result = await checkLegacySkillFolders(getDefaultConfig(), "linux");
      expect(result.status).toBe("warn");
      expect(result.message).toBe(
        "Pi does not read ~/.pi/skills as its global folder: 1 skill folder there (dup)",
      );
      expect(result.fix).toBe("Nothing to move; see the notes below");
      expect(result.commands).toBeUndefined();
      expect(result.notes).toEqual([
        `dup: already in ${current()}; compare the two, then delete ${join(legacy(), "dup")}`,
      ]);
    });
  });

  // Review S6: Pi's entry is a link that leads nowhere, so the old folder
  // may hold the only copy and is never called a duplicate to delete.
  test("a name behind a broken link in Pi's folder is not a duplicate to delete", async () => {
    await skill(legacy(), "x");
    await mkdir(current(), { recursive: true });
    await symlink(join(homedir(), "gone-770", "x"), join(current(), "x"));

    const result = await checkLegacySkillFolders(getDefaultConfig(), "linux");
    expect(result.status).toBe("warn");
    expect(result.fix).toBe("Nothing to move; see the notes below");
    expect(result.commands).toBeUndefined();
    expect(result.notes).toEqual([
      `x: ${join(current(), "x")} is a broken link, so Pi does not load it; remove that link, then run asm doctor again`,
    ]);
    expect(result.notes!.join("\n")).not.toContain("delete");

    // Following the note leads to the plain move.
    await rm(join(current(), "x"));
    expect(
      (await checkLegacySkillFolders(getDefaultConfig(), "linux")).commands,
    ).toEqual([`mv -n '${join(legacy(), "x")}' '${current()}/'`]);
  });

  // Review N8: a link to a sibling that is itself moved must follow it.
  test("a link to a sibling in the old folder still resolves after the commands run", async (ctx) => {
    skipWithoutSh(ctx);
    await skill(legacy(), "real");
    await symlink("real", join(legacy(), "alias"));
    // A link listed before its target, and one to a sibling that stays.
    await symlink("zreal", join(legacy(), "early"));
    await skill(legacy(), "zreal");
    await skill(legacy(), "both");
    await skill(current(), "both");
    await symlink("both", join(legacy(), "to-both"));

    const result = await checkLegacySkillFolders(getDefaultConfig(), "linux");
    expect(result.commands).toEqual([
      `mv -n '${join(legacy(), "real")}' '${current()}/'`,
      `ln -s '${join(current(), "both")}' '${join(current(), "to-both")}' && rm '${join(legacy(), "to-both")}'`,
      `mv -n '${join(legacy(), "zreal")}' '${current()}/'`,
      `ln -s '${join(current(), "real")}' '${join(current(), "alias")}' && rm '${join(legacy(), "alias")}'`,
      `ln -s '${join(current(), "zreal")}' '${join(current(), "early")}' && rm '${join(legacy(), "early")}'`,
    ]);

    const run = promisify(execFile);
    for (const cmd of result.commands!) await run("sh", ["-c", cmd]);
    for (const [link, name] of [
      ["alias", "real"],
      ["early", "zreal"],
      ["to-both", "both"],
    ]) {
      expect(
        await readFile(join(current(), link, "SKILL.md"), "utf-8"),
      ).toContain(`name: ${name}`);
      await expect(lstat(join(legacy(), link))).rejects.toThrow();
    }
    // Only the duplicate is left to compare.
    const after = await checkLegacySkillFolders(getDefaultConfig(), "linux");
    expect(after.commands).toBeUndefined();
    expect(after.message).toContain("1 skill folder there (both)");
  });

  // Review N12: the same for a link to a folder inside a moved sibling; it
  // keeps its path below that sibling.
  test("a link into a moved sibling's subfolder still resolves after the commands run", async (ctx) => {
    skipWithoutSh(ctx);
    await skill(legacy(), "real");
    await skill(join(legacy(), "real"), "sub");
    await symlink(join("real", "sub"), join(legacy(), "alias"));

    // PowerShell: the same order, the move before the link.
    const win = await checkLegacySkillFolders(getDefaultConfig(), "win32");
    expect(win.commands).toEqual([
      `New-Item -ItemType Directory -Force -Path '${current()}'`,
      `Move-Item -LiteralPath '${join(legacy(), "real")}' -Destination '${join(current(), "real")}'`,
      `New-Item -ItemType Junction -Path '${join(current(), "alias")}' -Target '${join(current(), "real", "sub")}'; ` +
        `if ($?) { (Get-Item -LiteralPath '${join(legacy(), "alias")}').Delete() }`,
    ]);

    const result = await checkLegacySkillFolders(getDefaultConfig(), "linux");
    expect(result.commands).toEqual([
      `mkdir -p '${current()}'`,
      `mv -n '${join(legacy(), "real")}' '${current()}/'`,
      `ln -s '${join(current(), "real", "sub")}' '${join(current(), "alias")}' && rm '${join(legacy(), "alias")}'`,
    ]);

    const run = promisify(execFile);
    for (const cmd of result.commands!) await run("sh", ["-c", cmd]);
    expect(
      await readFile(join(current(), "alias", "SKILL.md"), "utf-8"),
    ).toContain("name: sub");
    await expect(lstat(join(legacy(), "alias"))).rejects.toThrow();
    expect(
      (await checkLegacySkillFolders(getDefaultConfig(), "linux")).status,
    ).toBe("pass");
  });

  // #1083: a link into a sibling that stays in the old folder for now.
  describe("a link into a sibling that is not moved yet", () => {
    /**
     * Does what doctor prints, commands first and then each note, until it
     * reports OK. With `oneNote`, runs doctor again after the first note that
     * asks for a change, as most notes say. Returns the result of each run.
     */
    const followAdvice = async (oneNote = false): Promise<CheckResult[]> => {
      const run = promisify(execFile);
      const results: CheckResult[] = [];
      while (results.length < 20) {
        const result = await checkLegacySkillFolders(
          getDefaultConfig(),
          "linux",
        );
        results.push(result);
        if (result.status === "pass") return results;
        for (const cmd of result.commands ?? []) await run("sh", ["-c", cmd]);
        for (const note of result.notes ?? []) {
          const [name] = note.split(": ");
          const old = /; compare the two, then delete (.+)$/.exec(note)?.[1];
          const blocker = /^[^ ]+: [^ ]+ is .*; remove that /.test(note)
            ? join(current(), name)
            : /, but (.+) is a .*; (?:remove that link|move that away), /.exec(
                note,
              )?.[1];
          const copy = /; copy (.+) to (.+), then run /.exec(note);
          const relink = /; make this link again to (.+), then run /.exec(note);
          const swap =
            /; replace this link with a copy of (.+), then run /.exec(note);
          if (relink) {
            await rm(name);
            await symlink(relink[1], name);
          } else if (swap) {
            await rm(name);
            await run("cp", ["-r", swap[1], name]);
          } else if (old) await rm(old, { recursive: true });
          else if (blocker) await rm(blocker);
          else if (copy) await run("cp", ["-r", copy[1], copy[2]]);
          else continue;
          if (oneNote) break;
        }
      }
      throw new Error(`no end: ${JSON.stringify(results.at(-1))}`);
    };
    /** The names in Pi's folder, each checked to lead to a skill. */
    const piSkills = async () => {
      const names = (await readdir(current())).sort();
      for (const name of names) {
        expect(
          (await stat(join(current(), name, "SKILL.md"))).isFile(),
          `${name} leads to a skill`,
        ).toBe(true);
      }
      return names;
    };

    for (const [what, blockX] of [
      ["a broken link", () => symlink("gone", join(current(), "x"))],
      ["a plain file", () => writeFile(join(current(), "x"), "")],
    ] as const) {
      test(`waits while Pi's entry of that sibling is ${what}`, async (ctx) => {
        skipWithoutSh(ctx);
        await skill(legacy(), "x");
        await skill(join(legacy(), "x"), "sub");
        await mkdir(current(), { recursive: true });
        await blockX();
        await symlink(join("x", "sub"), join(legacy(), "alias"));
        await symlink("x", join(legacy(), "zalias"));

        const [first, second] = await followAdvice();
        expect(await piSkills()).toEqual(["alias", "x", "zalias"]);
        const wait = (name: string) =>
          `${name}: links into x, which is not moved yet; follow the note for x, then run asm doctor again`;
        expect(first.commands).toBeUndefined();
        expect(first.notes).toEqual([
          wait("alias"),
          expect.stringMatching(/^x: .*; remove that (link|file), then run/),
          wait("zalias"),
        ]);
        expect(second.commands).toEqual([
          `mv -n '${join(legacy(), "x")}' '${current()}/'`,
          `ln -s '${join(current(), "x", "sub")}' '${join(current(), "alias")}' && rm '${join(legacy(), "alias")}'`,
          `ln -s '${join(current(), "x")}' '${join(current(), "zalias")}' && rm '${join(legacy(), "zalias")}'`,
        ]);
      });
    }

    test("is made again to Pi's copy of a duplicate", async (ctx) => {
      skipWithoutSh(ctx);
      for (const dir of [legacy(), current()]) {
        await skill(dir, "dup");
        await skill(join(dir, "dup"), "sub");
      }
      await symlink("dup", join(legacy(), "alias"));
      await symlink(join("dup", "sub"), join(legacy(), "alias-sub"));

      const [first] = await followAdvice();
      expect(await piSkills()).toEqual(["alias", "alias-sub", "dup"]);
      expect(first.commands).toEqual([
        `ln -s '${join(current(), "dup")}' '${join(current(), "alias")}' && rm '${join(legacy(), "alias")}'`,
        `ln -s '${join(current(), "dup", "sub")}' '${join(current(), "alias-sub")}' && rm '${join(legacy(), "alias-sub")}'`,
      ]);
      expect(first.notes).toEqual([
        `dup: already in ${current()}; compare the two, then delete ${join(legacy(), "dup")}`,
      ]);
    });

    for (const oneNote of [false, true]) {
      test(`keeps the old duplicate until Pi's copy has what the link leads to, ${oneNote ? "one note" : "all notes"} per run`, async (ctx) => {
        skipWithoutSh(ctx);
        const [old, mine] = [join(legacy(), "dup"), join(current(), "dup")];
        await skill(legacy(), "dup");
        await skill(current(), "dup");
        const oldReal = target(legacy(), "dup");
        const cases = {
          back: `but ${join(mine, "back")} is a link into the old folder; follow the note for ${join(mine, "back")}`,
          broken: `but ${join(mine, "broken")} is a broken link; remove that link`,
          file: `but ${join(mine, "file")} is a file; move that away`,
          // The whole missing folder, not only the part this link leads to.
          none: `which ${mine} lacks; copy ${join(oldReal, "none")} to ${join(mine, "none")}`,
        };
        const names = Object.keys(cases);
        for (const name of names) {
          await skill(join(old, name), "sub");
          await skill(old, name);
          await symlink(join("dup", name), join(legacy(), `to-${name}`));
          await symlink(
            join("dup", name, "sub"),
            join(legacy(), `${name}-sub`),
          );
        }
        await symlink(join(old, "back"), join(mine, "back"));
        await symlink("gone", join(mine, "broken"));
        await writeFile(join(mine, "file"), "");

        const [first] = await followAdvice(oneNote);
        const links = names.flatMap((n) => [`${n}-sub`, `to-${n}`]).sort();
        expect(await piSkills()).toEqual(["dup", ...links].sort());
        for (const name of names) {
          expect(
            await readFile(join(mine, name, "SKILL.md"), "utf-8"),
          ).toContain(`name: ${name}`);
          // Copied once, not a second time into the first copy.
          expect((await readdir(join(mine, name))).sort()).toEqual([
            "SKILL.md",
            "sub",
          ]);
        }

        expect(first.commands).toBeUndefined();
        expect(first.notes).toEqual([
          ...[
            ...Object.entries(cases).flatMap(([name, what]) => [
              `${name}-sub: links to ${join(oldReal, name, "sub")}, ${what}, then run asm doctor again`,
              `to-${name}: links to ${join(oldReal, name)}, ${what.split("; ")[0]}; follow the note for ${name === "back" ? join(mine, name) : `${name}-sub`}, then run asm doctor again`,
            ]),
            `dup: already in ${current()}; compare the two, but keep ${old} for now, since ${[join(mine, "back"), ...links].join(", ")} lead into it`,
          ].sort(),
          // Another link can lead through this one, so it is not removed.
          `${join(mine, "back")}: links to ${join(oldReal, "back")}; replace this link with a copy of ${join(oldReal, "back")}, then run asm doctor again`,
        ]);
      });
    }

    // #1101: the old link's name is taken in Pi's folder, so it is made again
    // only by a later run, which still needs what the link leads to.
    describe.for([
      ["a broken link", () => symlink("gone", join(current(), "alias"))],
      ["a plain file", () => writeFile(join(current(), "alias"), "")],
    ] as const)("when the link's name is taken by %s", ([, block]) => {
      describe.for([
        ["all notes", false],
        ["one note", true],
      ] as const)("%s per run", ([, oneNote]) => {
        const keep = () =>
          `dup: already in ${current()}; compare the two, but keep ${join(legacy(), "dup")} for now, since alias leads into it`;

        test.for([
          ["lacks what the link leads to", false],
          ["has what the link leads to", true],
        ] as const)(
          "keeps a duplicate when Pi's copy %s",
          async ([, hasSub], ctx) => {
            skipWithoutSh(ctx);
            await skill(legacy(), "dup");
            await skill(join(legacy(), "dup"), "sub");
            await skill(current(), "dup");
            if (hasSub) await skill(join(current(), "dup"), "sub");
            await symlink(join("dup", "sub"), join(legacy(), "alias"));
            await block();

            const [first] = await followAdvice(oneNote);
            expect(first.notes).toEqual([
              expect.stringMatching(
                /^alias: .*; remove that (link|file), then/,
              ),
              keep(),
            ]);
            expect(await piSkills()).toEqual(["alias", "dup"]);
            for (const path of ["alias", join("dup", "sub")]) {
              expect(
                await readFile(join(current(), path, "SKILL.md"), "utf-8"),
              ).toContain("name: sub");
            }
          },
        );

        test("makes the link again when what it leads to was moved first", async (ctx) => {
          skipWithoutSh(ctx);
          // Its note comes first, so with one note per run the link is
          // looked at again while its name is still taken.
          await skill(legacy(), "aaa");
          await mkdir(current(), { recursive: true });
          await symlink("gone", join(current(), "aaa"));
          await skill(legacy(), "real");
          await skill(join(legacy(), "real"), "sub");
          await symlink(join("real", "sub"), join(legacy(), "alias"));
          await block();

          await followAdvice(oneNote);
          expect(await piSkills()).toEqual(["aaa", "alias", "real"]);
          expect(
            await readFile(join(current(), "alias", "SKILL.md"), "utf-8"),
          ).toContain("name: sub");
        });

        test("makes the link again when it led through another old link", async (ctx) => {
          skipWithoutSh(ctx);
          const outside = join(homedir(), ".pi", "elsewhere");
          await skill(outside, "ext");
          await mkdir(legacy(), { recursive: true });
          await symlink(join(outside, "ext"), join(legacy(), "via"));
          // An absolute link, as asm makes for one provider.
          await symlink(join(legacy(), "via"), join(legacy(), "alias"));
          await mkdir(current(), { recursive: true });
          await block();

          await followAdvice(oneNote);
          expect(await piSkills()).toEqual(["alias", "via"]);
        });
      });
    });

    // The path of a link that stays leads through other old links: none of
    // them may be made again and removed before it, or it leads nowhere.
    describe.for([
      ["all notes", false],
      ["one note", true],
    ] as const)("a chain of old links, %s per run", ([, oneNote]) => {
      const subName = (...path: string[]) =>
        readFile(join(current(), ...path, "SKILL.md"), "utf-8");

      test("keeps the only copy when the last link's name is taken", async (ctx) => {
        skipWithoutSh(ctx);
        await skill(legacy(), "dup");
        await skill(join(legacy(), "dup"), "sub");
        await skill(current(), "dup");
        await symlink("dup", join(legacy(), "a"));
        // An absolute link, as asm makes for one provider.
        await symlink(join(legacy(), "a", "sub"), join(legacy(), "z"));
        await symlink("gone", join(current(), "z"));

        const [first] = await followAdvice(oneNote);
        expect(first.commands).toBeUndefined();
        expect(first.notes).toEqual([
          "a: z leads into it; follow the note for z, then run asm doctor again",
          `dup: already in ${current()}; compare the two, but keep ${join(legacy(), "dup")} for now, since z leads into it`,
          `z: ${join(current(), "z")} is a broken link, so Pi does not load it; remove that link, then run asm doctor again`,
        ]);
        expect(await piSkills()).toEqual(["a", "dup", "z"]);
        expect(await subName("z")).toContain("name: sub");
      });

      test("makes both links again when both names are taken", async (ctx) => {
        skipWithoutSh(ctx);
        await skill(legacy(), "dup");
        await skill(join(legacy(), "dup"), "sub");
        await symlink(join("dup", "sub"), join(legacy(), "a"));
        await symlink("a", join(legacy(), "z"));
        await mkdir(current(), { recursive: true });
        for (const name of ["a", "z"]) {
          await symlink("gone", join(current(), name));
        }

        await followAdvice(oneNote);
        expect(await piSkills()).toEqual(["a", "dup", "z"]);
        expect(await subName("a")).toContain("name: sub");
        expect(await subName("z")).toContain("name: sub");
      });

      test("keeps the only copy when the last link waits for a copy", async (ctx) => {
        skipWithoutSh(ctx);
        await skill(legacy(), "dup");
        await skill(join(legacy(), "dup"), "sub");
        await skill(current(), "dup");
        await symlink("dup", join(legacy(), "a"));
        await symlink(join("..", "skills", "a", "sub"), join(legacy(), "z"));

        await followAdvice(oneNote);
        expect(await piSkills()).toEqual(["a", "dup", "z"]);
        expect(await subName("z")).toContain("name: sub");
      });
    });

    test("a link into a folder that a later link still needs waits too", async (ctx) => {
      skipWithoutSh(ctx);
      await skill(legacy(), "dup");
      await skill(join(legacy(), "dup"), "sub");
      await skill(current(), "dup");
      await skill(legacy(), "f");
      await symlink(join("..", "dup"), join(legacy(), "f", "in"));
      await symlink("f", join(legacy(), "a"));
      await symlink(join("f", "in", "sub"), join(legacy(), "z"));

      const [first] = await followAdvice();
      expect(first.commands).toBeUndefined();
      expect(first.notes).toContain(
        "a: links into f, which is not moved yet; follow the note for f, then run asm doctor again",
      );
      expect(await piSkills()).toEqual(["a", "dup", "f", "z"]);
    });

    test("reaches OK when a link leads through an old link to compare", async (ctx) => {
      skipWithoutSh(ctx);
      await skill(legacy(), "d");
      await symlink("d", join(legacy(), "e"));
      await symlink("e", join(legacy(), "c"));
      await skill(current(), "e");

      await followAdvice();
      expect(await piSkills()).toEqual(["c", "d", "e"]);
    });

    test("ends when old links lead to each other and Pi has the name", async () => {
      await mkdir(legacy(), { recursive: true });
      await symlink("b", join(legacy(), "a"));
      await symlink("a", join(legacy(), "b"));
      await skill(current(), "a");

      const result = await checkLegacySkillFolders(getDefaultConfig(), "linux");
      expect(result.commands).toEqual([`rm '${join(legacy(), "b")}'`]);
      expect(result.notes).toEqual([
        `a: already in ${current()}; compare the two, then delete ${join(legacy(), "a")}`,
        "b: a broken link; only the link is removed",
      ]);
    });

    test("keeps a duplicate while an old link to compare leads into it", async (ctx) => {
      skipWithoutSh(ctx);
      await skill(legacy(), "dup");
      await skill(join(legacy(), "dup"), "sub");
      await skill(current(), "dup");
      await symlink(join("dup", "sub"), join(legacy(), "alias"));
      await skill(current(), "alias");

      const [first, second] = await followAdvice(true);
      expect(first.notes).toEqual([
        `alias: already in ${current()}; compare the two, then delete ${join(legacy(), "alias")}`,
        `dup: already in ${current()}; compare the two, but keep ${join(legacy(), "dup")} for now, since alias leads into it`,
      ]);
      expect(second.notes).toEqual([
        `dup: already in ${current()}; compare the two, then delete ${join(legacy(), "dup")}`,
      ]);
    });

    test("keeps a duplicate while a link whose name leads to another old entry leads into it", async (ctx) => {
      skipWithoutSh(ctx);
      await skill(legacy(), "dup");
      await skill(join(legacy(), "dup"), "sub");
      await skill(current(), "dup");
      await skill(legacy(), "other");
      await symlink(join("dup", "sub"), join(legacy(), "alias"));
      await symlink(join(legacy(), "other"), join(current(), "alias"));

      const [first] = await followAdvice();
      expect(first.notes).toContain(
        `dup: already in ${current()}; compare the two, but keep ${join(legacy(), "dup")} for now, since alias leads into it`,
      );
      expect(await piSkills()).toEqual(["alias", "dup", "other"]);
      expect(
        await readFile(join(current(), "alias", "SKILL.md"), "utf-8"),
      ).toContain("name: sub");
    });

    // No command makes these links again, so doctor says how to.
    describe.for([
      ["all notes", false],
      ["one note", true],
    ] as const)(
      "a link that is not an old entry, %s per run",
      ([, oneNote]) => {
        const nameAt = async (...path: string[]) =>
          /name: (.+)/.exec(
            await readFile(join(current(), ...path, "SKILL.md"), "utf-8"),
          )?.[1];
        const [mine, inner] = [
          () => join(current(), "mine"),
          () => join(legacy(), "f", "in"),
        ];
        const keepDup = (path: string) =>
          `dup: already in ${current()}; compare the two, but keep ${join(legacy(), "dup")} for now, since ${path} leads into it`;
        // Resolved, and still so once the old duplicate is gone.
        const oldSub = () =>
          join(target(homedir(), ".pi"), "skills", "dup", "sub");
        const copySub = (path: string) =>
          `${path}: links to ${oldSub()}, which ${join(current(), "dup")} lacks; ` +
          `copy ${oldSub()} to ${join(current(), "dup", "sub")}, then run asm doctor again`;
        /** A duplicate with a skill `sub` that Pi's copy lacks. */
        const dupWithSub = async () => {
          await skill(legacy(), "dup");
          await skill(join(legacy(), "dup"), "sub");
          await skill(current(), "dup");
        };

        test("in Pi's folder keeps the duplicate it leads into", async (ctx) => {
          skipWithoutSh(ctx);
          await dupWithSub();
          await symlink(join(legacy(), "dup", "sub"), mine());

          const [first, second, third] = await followAdvice(oneNote);
          expect(first.message).toContain("1 skill folder there (dup)");
          expect(first.commands).toBeUndefined();
          expect(first.notes).toEqual([keepDup(mine()), copySub(mine())]);
          expect(second.notes).toEqual([
            keepDup(mine()),
            `${mine()}: links to ${oldSub()}; make this link again to ${join(current(), "dup", "sub")}, then run asm doctor again`,
          ]);
          expect(third.notes).toEqual([
            `dup: already in ${current()}; compare the two, then delete ${join(legacy(), "dup")}`,
          ]);
          expect(await piSkills()).toEqual(["dup", "mine"]);
          expect(await nameAt("mine")).toBe("sub");
          expect(await nameAt("dup", "sub")).toBe("sub");
        });

        test("in Pi's folder keeps an old link it leads through", async (ctx) => {
          skipWithoutSh(ctx);
          await dupWithSub();
          await symlink("dup", join(legacy(), "a"));
          await symlink(join(legacy(), "a", "sub"), mine());

          const [first] = await followAdvice(oneNote);
          expect(first.commands).toBeUndefined();
          expect(first.notes).toContain(
            `a: ${mine()} leads into it; follow the note for ${mine()}, then run asm doctor again`,
          );
          expect(await piSkills()).toEqual(["a", "dup", "mine"]);
          expect(await nameAt("mine")).toBe("sub");
        });

        test("in Pi's folder is not to be removed before the skill has a copy", async (ctx) => {
          skipWithoutSh(ctx);
          await dupWithSub();
          await skill(legacy(), "mine");
          await symlink(join(legacy(), "dup", "sub"), mine());

          const [first] = await followAdvice(oneNote);
          expect(first.notes).toContain(
            `mine: ${mine()} leads into dup; follow the note for ${mine()}, then run asm doctor again`,
          );
          expect(await piSkills()).toEqual(["dup", "mine"]);
          expect(await nameAt("mine")).toBe("mine");
          expect(await nameAt("dup", "sub")).toBe("sub");
        });

        // "zalias" sorts after the duplicate, "alias" before it.
        test.for([
          ["Pi's link alias", current, "alias"],
          ["Pi's link zalias", current, "zalias"],
          ["the old link alias", legacy, "alias"],
          ["the old link zalias", legacy, "zalias"],
        ] as const)(
          "in Pi's copy is not removed while %s leads through it",
          async ([, folder, name], ctx) => {
            skipWithoutSh(ctx);
            await dupWithSub();
            const link = join(current(), "dup", "sub");
            await symlink(join(legacy(), "dup", "sub"), link);
            await symlink(link, join(folder(), name));

            const [first] = await followAdvice(oneNote);
            expect(first.commands).toBeUndefined();
            expect(first.notes).toContain(
              `${link}: links to ${oldSub()}; replace this link with a copy of ${oldSub()}, then run asm doctor again`,
            );
            expect(first.notes!.join()).not.toContain("remove that link");
            expect(await piSkills()).toEqual([name, "dup"].sort());
            expect(await nameAt("dup", "sub")).toBe("sub");
            expect(await nameAt(name)).toBe("sub");
          },
        );

        test("in an old skill is not made again before one that leads through it has a copy", async (ctx) => {
          skipWithoutSh(ctx);
          await dupWithSub();
          await skill(legacy(), "f");
          await symlink(join(legacy(), "dup"), inner());
          await symlink(join(inner(), "sub"), mine());

          await followAdvice(oneNote);
          expect(await piSkills()).toEqual(["dup", "f", "mine"]);
          expect(await nameAt("dup", "sub")).toBe("sub");
          expect(await nameAt("mine")).toBe("sub");
        });

        test("in an old skill is not made again while Pi's entry of that skill leads through it", async (ctx) => {
          skipWithoutSh(ctx);
          await skill(legacy(), "b");
          await skill(current(), "b");
          await skill(legacy(), "a");
          await symlink(join(legacy(), "b"), join(legacy(), "a", "s"));
          await symlink(join(legacy(), "a", "s"), join(current(), "a"));

          const [first] = await followAdvice(oneNote);
          expect(first.notes).toContain(
            `a: ${join(current(), "a")} is a link to ${join(target(homedir(), ".pi"), "skills", "b")}; remove that link, then run asm doctor again`,
          );
          expect(await piSkills()).toEqual(["a", "b"]);
          expect(await nameAt("a")).toBe("a");
        });

        test("in Pi's folder to another skill there is no copy of the old one", async (ctx) => {
          skipWithoutSh(ctx);
          await dupWithSub();
          await skill(legacy(), "a");
          await symlink("dup", join(current(), "a"));

          const [first] = await followAdvice(oneNote);
          expect(first.notes).toContain(
            `a: ${join(current(), "a")} is a link to ${join(realpathSync(current()), "dup")}; remove that link, then run asm doctor again`,
          );
          expect(await piSkills()).toEqual(["a", "dup"]);
          expect(await nameAt("a")).toBe("a");
        });

        // No later run would put these old links under the name again.
        test.for([
          ["a broken link", "dup"],
          [
            "a link to a skill Pi already reads",
            join("..", "..", ".agents", "skills", "other"),
          ],
        ] as const)(
          "in Pi's folder to another skill there stays when the old entry is %s",
          async ([, to], ctx) => {
            skipWithoutSh(ctx);
            await skill(join(homedir(), ".agents", "skills"), "other");
            await skill(current(), "dup");
            await symlink("dup", join(current(), "alias"));
            await mkdir(legacy(), { recursive: true });
            await symlink(to, join(legacy(), "alias"));

            const [first] = await followAdvice(oneNote);
            expect(first.commands).toBeUndefined();
            expect(first.notes).toEqual([
              `alias: already in ${current()}; compare the two, then delete ${join(legacy(), "alias")}`,
            ]);
            expect(await piSkills()).toEqual(["alias", "dup"]);
            expect(await nameAt("alias")).toBe("dup");
          },
        );

        // The old entry's own note is only about that entry (#1106).
        describe.for([
          ["a broken link", "gone"],
          [
            "a link to a skill Pi already reads",
            join("..", "..", ".agents", "skills", "other"),
          ],
        ] as const)("when the old entry of its name is %s", ([, to]) => {
          test.for([
            ["a skill that is moved", "moved"],
            ["a duplicate that has more", "lacking"],
            ["a duplicate Pi has in full", "complete"],
          ] as const)("still leads to %s", async ([, state], ctx) => {
            skipWithoutSh(ctx);
            await skill(join(homedir(), ".agents", "skills"), "other");
            await skill(legacy(), "c");
            await skill(join(legacy(), "c"), "sub");
            await mkdir(current(), { recursive: true });
            if (state !== "moved") await skill(current(), "c");
            if (state === "complete") {
              await skill(join(current(), "c"), "sub");
            }
            await symlink(to, join(legacy(), "d"));
            const link = join(current(), "d");
            await symlink(join(legacy(), "c", "sub"), link);

            const [first] = await followAdvice(oneNote);
            expect(first.notes!.join("\n")).toContain(`${link}: links to `);
            expect(await piSkills()).toEqual(["c", "d"]);
            expect(await nameAt("d")).toBe("sub");
            expect(await nameAt("c", "sub")).toBe("sub");
          });
        });

        // "y" is not in the place of an old skill, unlike "s" in Pi's copy.
        describe.for([
          ["a broken link", "gone"],
          [
            "a link to a skill Pi already reads",
            join("..", "..", ".agents", "skills", "other"),
          ],
        ] as const)("through a link to remove, old entry %s", ([, to]) => {
          /** Old "c" with "s" and "t"; Pi's "c" with a link for "s". */
          const setUp = async (names: string[]) => {
            await skill(join(homedir(), ".agents", "skills"), "other");
            await skill(legacy(), "c");
            await skill(join(legacy(), "c"), "s");
            await skill(join(legacy(), "c"), "t");
            await skill(current(), "c");
            await symlink(join(legacy(), "c", "t"), join(current(), "c", "s"));
            for (const name of names) {
              await skill(legacy(), `z${name}`);
              await symlink(to, join(legacy(), `y${name}`));
            }
          };

          test.for([
            ["the skill", ["c"], ["z", "t"]],
            ["a skill in it", ["c", "t"], ["z"]],
          ] as const)(
            "keeps that one while it leads to %s",
            async ([, zTo, yTo], ctx) => {
              skipWithoutSh(ctx);
              await setUp([""]);
              await skill(join(current(), "c"), "t");
              await symlink(join(legacy(), ...zTo), join(current(), "z"));
              await symlink(join(current(), ...yTo), join(current(), "y"));

              const [first] = await followAdvice(oneNote);
              expect(first.notes!.join("\n")).not.toContain("remove that link");
              expect(await piSkills()).toEqual(["c", "y", "z"]);
              expect(await nameAt("y")).toBe("t");
              expect(await nameAt("z")).toBe("z");
              expect(await nameAt("c", "s")).toBe("s");
            },
          );

          // Nothing can go first but "y1" and "y2", whose copies are not there.
          test("goes first when all others wait for it", async (ctx) => {
            skipWithoutSh(ctx);
            await setUp(["1", "2"]);
            await symlink(join(legacy(), "c", "s"), join(current(), "c", "t"));
            for (const [name, at] of [
              ["1", "s"],
              ["2", "t"],
            ]) {
              const z = join(current(), `z${name}`);
              await symlink(join(current(), "c", at), z);
              await symlink(z, join(current(), `y${name}`));
            }

            await followAdvice(oneNote);
            expect(await piSkills()).toEqual(["c", "y1", "y2", "z1", "z2"]);
            expect(await nameAt("y1")).toBe("t");
            expect(await nameAt("y2")).toBe("s");
            expect(await nameAt("c", "s")).toBe("s");
            expect(await nameAt("c", "t")).toBe("t");
          });
        });

        test("waits while its copy's place has a link that leads elsewhere", async (ctx) => {
          skipWithoutSh(ctx);
          await skill(legacy(), "dup");
          await skill(join(legacy(), "dup"), "s");
          await skill(join(legacy(), "dup", "s"), "t");
          const outside = join(homedir(), ".pi", "elsewhere");
          await skill(outside, "ext");
          await symlink(join(outside, "ext"), join(legacy(), "b"));
          await skill(current(), "dup");
          // It sorts after "in", and leads to a file outside the old folder.
          const s = join(current(), "dup", "s");
          await symlink(join(legacy(), "b", "SKILL.md"), s);
          const link = join(current(), "dup", "in");
          const oldT = join(target(legacy(), "dup"), "s", "t");
          await symlink(oldT, link);

          const [first] = await followAdvice(oneNote);
          expect(first.notes).toContain(
            `${link}: links to ${oldT}; follow the note for ${s}, then run asm doctor again`,
          );
          expect(await piSkills()).toEqual(["b", "dup"]);
          expect(await nameAt("dup", "in")).toBe("t");
          expect(await nameAt("dup", "s")).toBe("s");
          expect(await nameAt("dup", "s", "t")).toBe("t");
        });

        test("is named once as what still needs an old skill", async (ctx) => {
          skipWithoutSh(ctx);
          await skill(legacy(), "c");
          await skill(join(legacy(), "c"), "s");
          await skill(current(), "c");
          await symlink("c", join(legacy(), "d"));
          await symlink(join(legacy(), "d", "s"), join(current(), "d"));

          const [first] = await followAdvice(oneNote);
          expect(first.notes).toContain(
            `c: already in ${current()}; compare the two, but keep ${join(legacy(), "c")} for now, since ${join(current(), "d")}, d lead into it`,
          );
          expect(await piSkills()).toEqual(["c", "d"]);
        });

        // Not duplicates: the commands move the skill, or make the link again.
        test.for([
          ["a skill that is moved", "b"],
          ["an old link that is made again", "ext"],
        ] as const)("in Pi's folder still leads to %s", async ([, to], ctx) => {
          skipWithoutSh(ctx);
          await skill(legacy(), "b");
          const outside = join(homedir(), ".pi", "elsewhere");
          await skill(outside, "ext");
          await symlink(join(outside, "ext"), join(legacy(), "ext"));
          await skill(current(), "own");
          await symlink(join(legacy(), to), mine());
          await symlink(join(legacy(), to), join(current(), "own", "in"));

          await followAdvice(oneNote);
          expect(await piSkills()).toEqual(["b", "ext", "mine", "own"]);
          expect(await nameAt("mine")).toBe(to);
          expect(await nameAt("own", "in")).toBe(to);
        });

        test("in Pi's copy gives way to what the old copy has there", async (ctx) => {
          skipWithoutSh(ctx);
          await dupWithSub();
          await skill(join(legacy(), "dup"), "other");
          // Each stands where the copy of the other's target would go.
          for (const [at, to] of [
            ["sub", "other"],
            ["other", "sub"],
          ]) {
            await symlink(
              join(legacy(), "dup", to),
              join(current(), "dup", at),
            );
          }

          await followAdvice(oneNote);
          expect(await nameAt("dup", "sub")).toBe("sub");
          expect(await nameAt("dup", "other")).toBe("other");
        });

        describe.for([
          ["relative", () => join("..", "dup", "sub")],
          ["absolute", () => join(legacy(), "dup", "sub")],
        ] as const)("%s, in an old skill", ([kind, to]) => {
          test.for([
            ["to move", false],
            ["to compare", true],
          ] as const)("%s keeps both", async ([, alsoInPi], ctx) => {
            skipWithoutSh(ctx);
            await dupWithSub();
            await skill(legacy(), "f");
            await symlink(to(), inner());
            if (alsoInPi) await skill(current(), "f");

            const [first] = await followAdvice(oneNote);
            expect(first.commands).toBeUndefined();
            expect(first.notes).toEqual([
              keepDup(inner()),
              `f: ${inner()} leads into dup; follow the note for ${inner()}, then run asm doctor again`,
              copySub(inner()),
            ]);
            expect(await piSkills()).toEqual(["dup", "f"]);
            expect(await nameAt("dup", "sub")).toBe("sub");
            if (!alsoInPi) expect(await nameAt("f", "in")).toBe("sub");
          });

          test("is moved with it when that leads to Pi's copy", async (ctx) => {
            skipWithoutSh(ctx);
            await dupWithSub();
            await skill(join(current(), "dup"), "sub");
            await skill(legacy(), "f");
            await symlink(to(), inner());

            const [first] = await followAdvice(oneNote);
            const move = [`mv -n '${join(legacy(), "f")}' '${current()}/'`];
            expect(first.commands).toEqual(
              kind === "relative" ? move : undefined,
            );
            expect(await piSkills()).toEqual(["dup", "f"]);
            expect(await nameAt("f", "in")).toBe("sub");
          });
        });
      },
    );

    // Pi's entry is a link into the old folder: deleting the "duplicate"
    // there, or moving what the link leads to, would lose a skill.
    for (const [where, linkTo] of [
      ["inside the same old entry", join("dup", "nested")],
      ["at another old entry", "other"],
    ]) {
      test(`does not call an entry a duplicate when Pi's is a link ${where}`, async (ctx) => {
        skipWithoutSh(ctx);
        await skill(legacy(), "dup");
        await skill(join(legacy(), "dup"), "nested");
        await skill(legacy(), "other");
        await mkdir(current(), { recursive: true });
        const to = join(legacy(), linkTo);
        await symlink(to, join(current(), "dup"));

        const [first] = await followAdvice();
        expect(first.notes).toEqual([
          `dup: ${join(current(), "dup")} is a link to ${join(realpathSync(current()), "..", "..", "skills", linkTo)}; remove that link, then run asm doctor again`,
        ]);
        expect(await piSkills()).toEqual(["dup", "other"]);
        expect(
          await readFile(join(current(), "dup", "nested", "SKILL.md"), "utf-8"),
        ).toContain("name: nested");
      });
    }
  });

  // Review N13: Pi's entry of the name is a plain file, so the old folder
  // may hold the only copy and is never called a duplicate to delete.
  test("a name behind a plain file in Pi's folder is not a duplicate to delete", async () => {
    await skill(legacy(), "x");
    await mkdir(current(), { recursive: true });
    await writeFile(join(current(), "x"), "");

    const result = await checkLegacySkillFolders(getDefaultConfig(), "linux");
    expect(result.status).toBe("warn");
    expect(result.fix).toBe("Nothing to move; see the notes below");
    expect(result.commands).toBeUndefined();
    expect(result.notes).toEqual([
      `x: ${join(current(), "x")} is a file, not a skill folder, so Pi does not load it; remove that file, then run asm doctor again`,
    ]);
    expect(result.notes!.join("\n")).not.toContain("delete");

    // Following the note leads to the plain move.
    await rm(join(current(), "x"));
    expect(
      (await checkLegacySkillFolders(getDefaultConfig(), "linux")).commands,
    ).toEqual([`mv -n '${join(legacy(), "x")}' '${current()}/'`]);
  });

  // #1083: the note names what Pi's entry is, and removing a link to a file
  // is not called removing the file.
  test("names a link to a file, a FIFO and a link to a FIFO in Pi's folder", async (ctx) => {
    skipWithoutSh(ctx);
    await mkdir(current(), { recursive: true });
    const elsewhere = join(homedir(), ".pi", "elsewhere");
    await writeFile(elsewhere, "kept");
    for (const name of ["fifo", "to-device", "to-fifo", "to-file"]) {
      await skill(legacy(), name);
    }
    await symlink(elsewhere, join(current(), "to-file"));
    await promisify(execFile)("mkfifo", [join(current(), "fifo")]);
    await symlink("fifo", join(current(), "to-fifo"));
    await symlink("/dev/null", join(current(), "to-device"));

    const result = await checkLegacySkillFolders(getDefaultConfig(), "linux");
    expect(result.commands).toBeUndefined();
    const note = (name: string, is: string, remove: string) =>
      `${name}: ${join(current(), name)} is ${is}, not a skill folder, so Pi does not load it; remove that ${remove}, then run asm doctor again`;
    expect(result.notes).toEqual([
      note("fifo", "a FIFO", "FIFO"),
      note("to-device", "a link to a special file", "link"),
      note("to-fifo", "a link to a FIFO", "link"),
      note("to-file", "a link to a file", "link"),
    ]);
  });

  // Review N11: a folder that exists and cannot be read is not "nothing
  // left there".
  test("warns, naming the folder and the error code, when the old folder cannot be read", async (ctx) => {
    if (process.platform === "win32" || process.getuid?.() === 0) {
      const why =
        "chmod 000 does not block reads on Windows or as root; test skipped";
      console.log(why);
      ctx.skip(why);
    }
    await skill(legacy(), "hidden");
    await chmod(legacy(), 0o000);
    try {
      const result = await checkLegacySkillFolders(getDefaultConfig(), "linux");
      expect(result).toEqual({
        name: "Legacy skill folders",
        status: "warn",
        message:
          "~/.pi/skills cannot be read (EACCES), so asm cannot tell whether Pi skills are left there",
        fix: "Make the folder readable, then run asm doctor again",
      });

      // Listable, but its entries cannot be examined.
      await chmod(legacy(), 0o444);
      const noSearch = await checkLegacySkillFolders(
        getDefaultConfig(),
        "linux",
      );
      expect(noSearch.status).toBe("warn");
      expect(noSearch.message).toContain(
        "~/.pi/skills cannot be read (EACCES)",
      );
    } finally {
      await chmod(legacy(), 0o755);
    }
    // An old "folder" that is a file is still nothing to report.
    await rm(legacy(), { recursive: true, force: true });
    await writeFile(legacy(), "");
    expect(
      (await checkLegacySkillFolders(getDefaultConfig(), "linux")).status,
    ).toBe("pass");
  });

  // Review N3: Pi reads ~/.agents/skills too, so a link into it (as
  // `-p all` makes) is not made again in Pi's folder.
  test("a link whose target is in ~/.agents/skills is only removed", async () => {
    const agents = join(homedir(), ".agents", "skills");
    await skill(agents, "shared");
    await mkdir(legacy(), { recursive: true });
    await symlink(
      join("..", "..", ".agents", "skills", "shared"),
      join(legacy(), "shared"),
    );

    const result = await checkLegacySkillFolders(getDefaultConfig(), "linux");
    expect(result.commands).toEqual([`rm '${join(legacy(), "shared")}'`]);
    expect(result.notes).toEqual([
      `shared: links to ${target(agents, "shared")}, which Pi already reads from ~/.agents/skills; only the old link is removed`,
    ]);
    // No folder is made for a removal alone.
    expect(result.commands!.join("\n")).not.toContain("mkdir");

    await promisify(execFile)("sh", ["-c", result.commands![0]]);
    await expect(lstat(join(legacy(), "shared"))).rejects.toThrow();
    expect((await lstat(join(agents, "shared"))).isDirectory()).toBe(true);

    await symlink(join(agents, "shared"), join(legacy(), "shared"));
    const win = await checkLegacySkillFolders(getDefaultConfig(), "win32");
    expect(win.commands).toEqual([
      `(Get-Item -LiteralPath '${join(legacy(), "shared")}').Delete()`,
    ]);
  });

  test("creates Pi's folder first when it does not exist", async () => {
    await skill(legacy(), "plain");
    const result = await checkLegacySkillFolders(getDefaultConfig(), "darwin");
    expect(result.commands).toEqual([
      `mkdir -p '${current()}'`,
      `mv -n '${join(legacy(), "plain")}' '${current()}/'`,
    ]);
  });

  test("quotes a name with a quote so the command stays one word", async () => {
    await mkdir(current(), { recursive: true });
    const name = "it's; touch pwned";
    await skill(legacy(), name);
    const result = await checkLegacySkillFolders(getDefaultConfig(), "linux");
    const [cmd] = result.commands!;
    const run = promisify(execFile);
    const cwd = await mkdtemp(join(homedir(), "q-770-"));
    try {
      await run("sh", ["-c", cmd], { cwd });
      await expect(lstat(join(cwd, "pwned"))).rejects.toThrow();
      expect((await lstat(join(current(), name))).isDirectory()).toBe(true);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test("gives PowerShell commands on Windows", async () => {
    await mkdir(current(), { recursive: true });
    await skill(legacy(), "o'k");
    const result = await checkLegacySkillFolders(getDefaultConfig(), "win32");
    expect(result.commands).toEqual([
      `Move-Item -LiteralPath '${join(legacy(), "o''k")}' -Destination '${join(current(), "o''k")}'`,
    ]);
  });

  // Review S4: a junction (what asm itself makes on Windows, no admin
  // rights needed), and the old link goes only if the new one was made.
  test("on Windows a link is made again as a junction before the old one is removed", async () => {
    await mkdir(current(), { recursive: true });
    const outside = join(homedir(), "R-770", "skills");
    await skill(outside, "linked");
    await mkdir(legacy(), { recursive: true });
    await symlink(join(outside, "linked"), join(legacy(), "linked"));
    try {
      const result = await checkLegacySkillFolders(getDefaultConfig(), "win32");
      expect(result.commands).toEqual([
        `New-Item -ItemType Junction -Path '${join(current(), "linked")}' -Target '${target(outside, "linked")}'; ` +
          `if ($?) { (Get-Item -LiteralPath '${join(legacy(), "linked")}').Delete() }`,
      ]);
    } finally {
      await rm(join(homedir(), "R-770"), { recursive: true, force: true });
    }
  });

  test("renders the commands under the fix and in JSON", async () => {
    await skill(legacy(), "plain");
    const check = await checkLegacySkillFolders(getDefaultConfig(), "linux");
    const report: DoctorReport = {
      checks: [check],
      passed: 0,
      warnings: 1,
      failures: 0,
    };
    const text = formatDoctorReport(report);
    expect(text).toContain("Fix: Move them where the agent reads them");
    expect(text).toContain(`        mv -n '${join(legacy(), "plain")}'`);
    expect(JSON.parse(formatDoctorJSON(report)).checks[0].commands).toEqual(
      check.commands,
    );
  });

  test("text, --json and the machine envelope carry commands and notes apart", async () => {
    await skill(legacy(), "plain");
    await skill(legacy(), "both");
    await skill(current(), "both");
    const check = await checkLegacySkillFolders(getDefaultConfig(), "linux");
    const report: DoctorReport = {
      checks: [check],
      passed: 0,
      warnings: 1,
      failures: 0,
    };
    const commands = [`mv -n '${join(legacy(), "plain")}' '${current()}/'`];
    const notes = [
      `both: already in ${current()}; compare the two, then delete ${join(legacy(), "both")}`,
    ];
    expect(check.commands).toEqual(commands);
    expect(check.notes).toEqual(notes);

    const json = JSON.parse(formatDoctorJSON(report)).checks[0];
    expect(json.commands).toEqual(commands);
    expect(json.notes).toEqual(notes);
    expect(json.details).toBeUndefined();

    const machine = JSON.parse(formatDoctorMachine(report)).data.checks[0];
    expect(machine.commands).toEqual(commands);
    expect(machine.notes).toEqual(notes);

    // Text: the commands, then the notes, under the fix.
    const lines = formatDoctorReport(report).split("\n");
    const at = lines.findIndex((l) => l.includes("Fix: Move them"));
    expect(lines.slice(at + 1, at + 3)).toEqual([
      `        ${commands[0]}`,
      `        ${notes[0]}`,
    ]);

    // A check without advice prints neither key.
    const plain = makeReport();
    for (const c of JSON.parse(formatDoctorJSON(plain)).checks) {
      expect(c).not.toHaveProperty("commands");
      expect(c).not.toHaveProperty("notes");
    }
    for (const c of JSON.parse(formatDoctorMachine(plain)).data.checks) {
      expect(c).not.toHaveProperty("commands");
      expect(c).not.toHaveProperty("notes");
    }
  });

  test("a locked skill still in the legacy folder counts as installed", async () => {
    await skill(legacy(), "old");
    const lock: LockFile = {
      version: 1,
      skills: {
        old: {
          source: "github:o/r",
          commitHash: "abc",
          ref: null,
          installedAt: "2026-01-01T00:00:00.000Z",
          provider: "pi",
        },
      },
    };
    const result = await checkInstalledSkillsIntact(getDefaultConfig(), lock);
    expect(result.status).toBe("pass");
  });
});

describe("checkPiAgentDir (#770)", () => {
  test("passes when PI_CODING_AGENT_DIR is not set", async () => {
    const result = await checkPiAgentDir(getDefaultConfig(), {});
    expect(result.status).toBe("pass");
  });

  test("passes when the pi global is the variable's skills folder", async () => {
    const config = getDefaultConfig();
    config.providers.find((p) => p.name === "pi")!.global = "/opt/pi/skills";
    const result = await checkPiAgentDir(config, {
      PI_CODING_AGENT_DIR: "/opt/pi",
    });
    expect(result.status).toBe("pass");
  });

  test("warns when Pi reads another folder than asm uses", async () => {
    const result = await checkPiAgentDir(getDefaultConfig(), {
      PI_CODING_AGENT_DIR: "~/work-pi",
    });
    expect(result.status).toBe("warn");
    expect(result.message).toBe(
      `PI_CODING_AGENT_DIR is set: Pi reads ${join(homedir(), "work-pi", "skills")}, asm uses ~/.pi/agent/skills`,
    );
    expect(result.fix).toContain("asm config edit");
  });
});
