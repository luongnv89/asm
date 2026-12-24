import { createDirSymlink } from "./utils/fs";
import type { Dirent } from "fs";
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";

const scanFsControl = vi.hoisted(() => ({
  blockedReadPaths: new Set<string>(),
  readWaiters: new Map<string, () => void>(),
  completedReadPaths: [] as string[],
  completedReaddirPaths: new Set<string>(),
  realpathCalls: [] as string[],
  unknownDirentEntries: new Map<string, Set<string>>(),
  failingStatPaths: new Set<string>(),
  failingLstatPaths: new Set<string>(),
  afterReaddir: new Map<string, () => Promise<void>>(),
  afterRealpath: new Map<string, () => Promise<void>>(),
  afterLstat: new Map<string, () => Promise<void>>(),
  failingReadlinkPaths: new Set<string>(),
  failingRealpathPaths: new Set<string>(),
  invalidReadPaths: new Set<string>(),
  activeReads: 0,
  maxActiveReads: 0,
  startedReads: 0,
}));

vi.mock("fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs/promises")>();
  return {
    ...actual,
    readdir: async (...args: Parameters<typeof actual.readdir>) => {
      const entries = await actual.readdir(...args);
      const parent = String(args[0]);
      scanFsControl.completedReaddirPaths.add(parent);
      const hook = scanFsControl.afterReaddir.get(parent);
      if (hook) {
        scanFsControl.afterReaddir.delete(parent);
        await hook();
      }
      const unknownNames = scanFsControl.unknownDirentEntries.get(parent);
      if (!unknownNames?.size) return entries;
      return entries.map((entry) => {
        if (typeof entry !== "object" || !("name" in entry)) return entry;
        const dirent = entry as unknown as Dirent;
        if (!unknownNames.has(dirent.name)) return entry;
        return {
          name: dirent.name,
          isFile: () => false,
          isDirectory: () => false,
          isBlockDevice: () => false,
          isCharacterDevice: () => false,
          isSymbolicLink: () => false,
          isFIFO: () => false,
          isSocket: () => false,
        } as unknown as Dirent;
      });
    },
    stat: async (...args: Parameters<typeof actual.stat>) => {
      const path = String(args[0]);
      if (scanFsControl.failingStatPaths.has(path)) {
        throw new Error("injected stat failure");
      }
      return actual.stat(...args);
    },
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      if (scanFsControl.failingLstatPaths.has(String(args[0]))) {
        throw new Error("injected lstat failure");
      }
      const result = await actual.lstat(...args);
      const hook = scanFsControl.afterLstat.get(String(args[0]));
      if (hook) {
        scanFsControl.afterLstat.delete(String(args[0]));
        await hook();
      }
      return result;
    },
    readlink: async (...args: Parameters<typeof actual.readlink>) => {
      if (scanFsControl.failingReadlinkPaths.has(String(args[0]))) {
        throw new Error("injected readlink failure");
      }
      return actual.readlink(...args);
    },
    realpath: async (...args: Parameters<typeof actual.realpath>) => {
      scanFsControl.realpathCalls.push(String(args[0]));
      if (scanFsControl.failingRealpathPaths.has(String(args[0]))) {
        throw new Error("injected realpath failure");
      }
      const resolved = await actual.realpath(...args);
      const hook = scanFsControl.afterRealpath.get(String(args[0]));
      if (hook) {
        scanFsControl.afterRealpath.delete(String(args[0]));
        await hook();
      }
      return resolved;
    },
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      const path = String(args[0]);
      if (scanFsControl.invalidReadPaths.has(path)) {
        return undefined as never;
      }
      if (scanFsControl.blockedReadPaths.has(path)) {
        scanFsControl.startedReads++;
        scanFsControl.activeReads++;
        scanFsControl.maxActiveReads = Math.max(
          scanFsControl.maxActiveReads,
          scanFsControl.activeReads,
        );
        await new Promise<void>((resolve) => {
          scanFsControl.readWaiters.set(path, resolve);
        });
        scanFsControl.activeReads--;
        scanFsControl.completedReadPaths.push(path);
      }
      return actual.readFile(...args);
    },
  };
});

import {
  mkdtemp,
  writeFile,
  mkdir,
  rm,
  symlink,
  realpath,
  readdir,
  readFile,
} from "fs/promises";
import { spawnSync } from "child_process";
import { join, resolve } from "path";
import { homedir, tmpdir } from "os";
import {
  searchSkills,
  sortSkills,
  scanAllSkills,
  scanDanglingLinks,
  probeDanglingLink,
  scanPluginMarketplaces,
  scanCodexPluginCache,
  readCodexMarketplaceFiles,
  compareSemver,
  countFiles,
  scanDirectory,
  createScanEntryScheduler,
  skillFieldsFromSkillMd,
} from "./scanner";
import { setVerbose } from "./logger";
import { checkHealth } from "./health";
import { getDefaultConfig } from "./config";
import type { AppConfig, SkillInfo } from "./utils/types";

function resetScanFsControl(): void {
  for (const release of scanFsControl.readWaiters.values()) release();
  scanFsControl.blockedReadPaths.clear();
  scanFsControl.readWaiters.clear();
  scanFsControl.completedReadPaths.length = 0;
  scanFsControl.completedReaddirPaths.clear();
  scanFsControl.realpathCalls.length = 0;
  scanFsControl.unknownDirentEntries.clear();
  scanFsControl.failingStatPaths.clear();
  scanFsControl.failingLstatPaths.clear();
  scanFsControl.afterReaddir.clear();
  scanFsControl.afterRealpath.clear();
  scanFsControl.afterLstat.clear();
  scanFsControl.failingReadlinkPaths.clear();
  scanFsControl.failingRealpathPaths.clear();
  scanFsControl.invalidReadPaths.clear();
  scanFsControl.activeReads = 0;
  scanFsControl.maxActiveReads = 0;
  scanFsControl.startedReads = 0;
}

function releaseBlockedReads(): void {
  scanFsControl.blockedReadPaths.clear();
  for (const release of scanFsControl.readWaiters.values()) release();
  scanFsControl.readWaiters.clear();
}

async function createSkills(
  dir: string,
  names: string[],
  batchSize = names.length,
): Promise<void> {
  for (let start = 0; start < names.length; start += batchSize) {
    await Promise.all(
      names.slice(start, start + batchSize).map(async (name) => {
        const skillDir = join(dir, name);
        await mkdir(skillDir, { recursive: true });
        await writeFile(
          join(skillDir, "SKILL.md"),
          `---\nname: ${name}\nversion: 1.0.0\n---\n`,
        );
      }),
    );
  }
}

function makeScanConfig(
  dirs: string[],
  scope: "global" | "project" = "project",
): AppConfig {
  return {
    ...getDefaultConfig(),
    providers: dirs.map((dir, index) => ({
      name: `test-${index}`,
      label: `Test ${index}`,
      global: scope === "global" ? dir : "/tmp/nonexistent-scanner-global",
      project: scope === "project" ? dir : "/tmp/nonexistent-scanner-project",
      enabled: true,
    })),
    customPaths: [],
  };
}

function makeSkill(overrides: Partial<SkillInfo> = {}): SkillInfo {
  return {
    name: "test-skill",
    version: "1.0.0",
    description: "A test skill",
    creator: "",
    license: "",
    compatibility: "",
    allowedTools: [],
    dirName: "test-skill",
    path: "/home/user/.claude/skills/test-skill",
    originalPath: "/home/user/.claude/skills/test-skill",
    location: "global-claude",
    scope: "global",
    provider: "claude",
    providerLabel: "Claude Code",
    isSymlink: false,
    symlinkTarget: null,
    realPath: "/home/user/.claude/skills/test-skill",
    fileCount: 3,
    effort: undefined,
    ...overrides,
  };
}

describe("searchSkills", () => {
  const skills = [
    makeSkill({ name: "code-review", description: "Reviews code quality" }),
    makeSkill({
      name: "test-runner",
      description: "Runs unit tests",
      providerLabel: "Codex",
    }),
    makeSkill({
      name: "deploy-helper",
      description: "Helps deploy apps",
      location: "project-agents",
    }),
  ];

  it("returns all skills for empty query", () => {
    expect(searchSkills(skills, "")).toHaveLength(3);
  });

  it("returns all skills for whitespace-only query", () => {
    expect(searchSkills(skills, "   ")).toHaveLength(3);
  });

  it("filters by skill name", () => {
    const result = searchSkills(skills, "code-review");
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("code-review");
  });

  it("filters by description", () => {
    const result = searchSkills(skills, "unit tests");
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("test-runner");
  });

  it("filters by provider label", () => {
    const result = searchSkills(skills, "codex");
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("test-runner");
  });

  it("filters by location", () => {
    const result = searchSkills(skills, "project-agents");
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("deploy-helper");
  });

  it("is case insensitive", () => {
    const result = searchSkills(skills, "CODE-REVIEW");
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("code-review");
  });

  it("returns empty array when nothing matches", () => {
    expect(searchSkills(skills, "nonexistent")).toHaveLength(0);
  });

  it("matches partial strings", () => {
    const result = searchSkills(skills, "deploy");
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("deploy-helper");
  });

  it("can match multiple skills", () => {
    const result = searchSkills(skills, "l"); // all three: review/deploy/heaper all contain "l" via labels or fields
    // "code-review" has "Claude Code" label, "test-runner" has "Codex", "deploy-helper" has "deploy" and "Helps"
    expect(result.length).toBeGreaterThanOrEqual(2);
  });

  it("filters by effort field", () => {
    const skillsWithEffort = [
      makeSkill({ name: "easy-task", effort: "low" }),
      makeSkill({ name: "hard-task", effort: "high" }),
      makeSkill({ name: "no-effort", effort: undefined }),
    ];
    const result = searchSkills(skillsWithEffort, "low");
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("easy-task");
  });
});

describe("sortSkills", () => {
  const skills = [
    makeSkill({ name: "zeta", version: "3.0.0", location: "project-claude" }),
    makeSkill({ name: "alpha", version: "1.0.0", location: "global-agents" }),
    makeSkill({ name: "mid", version: "2.0.0", location: "global-claude" }),
  ];

  it("sorts by name", () => {
    const result = sortSkills(skills, "name");
    expect(result.map((s) => s.name)).toEqual(["alpha", "mid", "zeta"]);
  });

  it("sorts by version", () => {
    const result = sortSkills(skills, "version");
    expect(result.map((s) => s.version)).toEqual(["1.0.0", "2.0.0", "3.0.0"]);
  });

  it("sorts by location", () => {
    const result = sortSkills(skills, "location");
    expect(result.map((s) => s.location)).toEqual([
      "global-agents",
      "global-claude",
      "project-claude",
    ]);
  });

  it("does not mutate the original array", () => {
    const original = [...skills];
    sortSkills(skills, "name");
    expect(skills[0].name).toBe(original[0].name);
  });

  it("handles empty array", () => {
    expect(sortSkills([], "name")).toEqual([]);
  });

  it("handles single element array", () => {
    const single = [makeSkill({ name: "only" })];
    const result = sortSkills(single, "name");
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("only");
  });
});

describe("compareSemver", () => {
  it("sorts 0.9.0 before 0.10.0", () => {
    expect(compareSemver("0.9.0", "0.10.0")).toBeLessThan(0);
  });

  it("sorts 1.2.3 before 1.2.10", () => {
    expect(compareSemver("1.2.3", "1.2.10")).toBeLessThan(0);
  });

  it("treats 1.0 as equal to 1.0.0", () => {
    expect(compareSemver("1.0", "1.0.0")).toBe(0);
  });

  it("falls back to localeCompare for non-numeric segments", () => {
    const result = compareSemver("1.0.0", "unknown");
    expect(typeof result).toBe("number");
  });

  it("ranks a prerelease below its release and a newer release", () => {
    expect(compareSemver("1.0.0-beta", "1.0.0")).toBeLessThan(0);
    expect(compareSemver("1.0.0-beta", "2.0.0")).toBeLessThan(0);
    expect(compareSemver("2.0.0", "1.0.0-beta")).toBeGreaterThan(0);
  });

  it("ignores build metadata for precedence", () => {
    expect(compareSemver("1.0.0-alpha.1+build", "1.0.0-alpha.2")).toBeLessThan(
      0,
    );
    expect(compareSemver("1.0.0+build", "1.0.1")).toBeLessThan(0);
    expect(compareSemver("1.0.0-beta+x", "1.0.0")).toBeLessThan(0);
    expect(compareSemver("1.0.0", "1.0.0-beta+x")).toBeGreaterThan(0);
    // Build text only breaks ties, consistently in both directions.
    expect(compareSemver("1.0.0+a", "1.0.0+b")).toBeLessThan(0);
    expect(compareSemver("1.0.0+b", "1.0.0+a")).toBeGreaterThan(0);
  });

  it("orders prerelease identifiers by SemVer precedence", () => {
    expect(compareSemver("1.0.0-beta.9", "1.0.0-beta.10")).toBeLessThan(0);
    expect(compareSemver("1.0.0-beta.10", "1.0.0-beta.9")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0-alpha", "1.0.0-beta")).toBeLessThan(0);
    expect(compareSemver("1.0.0-beta", "1.0.0-beta.1")).toBeLessThan(0);
    expect(compareSemver("1.0.0-1", "1.0.0-alpha")).toBeLessThan(0);
    expect(compareSemver("1.0.0-beta.1", "1.0.0")).toBeLessThan(0);
  });

  it("sorts 0.0.0 before 1.0.0", () => {
    expect(compareSemver("0.0.0", "1.0.0")).toBeLessThan(0);
  });

  it("stable sort for equal versions via sortSkills", () => {
    const skills = [
      makeSkill({ name: "aaa", version: "1.0.0" }),
      makeSkill({ name: "bbb", version: "1.0.0" }),
    ];
    const result = sortSkills(skills, "version");
    expect(result.map((s) => s.name)).toEqual(["aaa", "bbb"]);
  });

  it("sorts version list with two-digit segments correctly", () => {
    const skills = [
      makeSkill({ name: "b", version: "0.10.0" }),
      makeSkill({ name: "a", version: "0.9.0" }),
      makeSkill({ name: "c", version: "0.2.0" }),
    ];
    const result = sortSkills(skills, "version");
    expect(result.map((s) => s.version)).toEqual(["0.2.0", "0.9.0", "0.10.0"]);
  });
});

describe("scanner verbose output", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    setVerbose(false);
    stderrSpy.mockRestore();
  });

  it("emits debug lines when verbose is enabled", async () => {
    setVerbose(true);
    const config = getDefaultConfig();
    await scanAllSkills(config, "global");
    const output = stderrSpy.mock.calls
      .map((c: unknown[]) => c[0] as string)
      .join("\n");
    expect(output).toContain("[verbose]");
    expect(output).toContain("scanning:");
  });

  it("emits no debug lines when verbose is disabled", async () => {
    setVerbose(false);
    const config = getDefaultConfig();
    await scanAllSkills(config, "global");
    const output = stderrSpy.mock.calls
      .map((c: unknown[]) => c[0] as string)
      .join("\n");
    expect(output).not.toContain("[verbose]");
  });
});

// ─── countFiles ─────────────────────────────────────────────────────────────

describe("countFiles", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "scanner-count-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("counts files in a flat directory", async () => {
    await writeFile(join(tempDir, "a.txt"), "a");
    await writeFile(join(tempDir, "b.txt"), "b");
    const count = await countFiles(tempDir);
    expect(count).toBe(2);
  });

  it("counts files recursively; folders add 0 (#826)", async () => {
    await writeFile(join(tempDir, "a.txt"), "a");
    await mkdir(join(tempDir, "sub"));
    await writeFile(join(tempDir, "sub", "b.txt"), "b");
    await writeFile(join(tempDir, "sub", "c.txt"), "c");
    expect(await countFiles(tempDir)).toBe(3);
  });

  it("nested and empty folders add 0 (#826)", async () => {
    await writeFile(join(tempDir, "SKILL.md"), "x");
    await mkdir(join(tempDir, "a", "b", "c"), { recursive: true });
    await mkdir(join(tempDir, "empty"));
    expect(await countFiles(tempDir)).toBe(1);
  });

  it("counts the issue repro as 2: SKILL.md + a/b/f.txt (#826)", async () => {
    await mkdir(join(tempDir, "a", "b"), { recursive: true });
    await writeFile(join(tempDir, "SKILL.md"), "---\nname: fc-probe\n---\n");
    await writeFile(join(tempDir, "a", "b", "f.txt"), "x\n");
    expect(await countFiles(tempDir)).toBe(2);
  });

  it("counts an agent-profile-shaped skill as 4 (#826)", async () => {
    await mkdir(join(tempDir, "references"));
    await mkdir(join(tempDir, "scripts"));
    await writeFile(join(tempDir, "SKILL.md"), "x");
    await writeFile(join(tempDir, "references", "harnesses.md"), "x");
    await writeFile(join(tempDir, "references", "profile-format.md"), "x");
    await writeFile(join(tempDir, "scripts", "agent_profile.py"), "x");
    expect(await countFiles(tempDir)).toBe(4);
  });

  it.skipIf(process.platform === "win32")(
    "never follows a symlink out of the skill folder (#791, #826)",
    async () => {
      const skill = join(tempDir, "skill");
      const outside = join(tempDir, "outside");
      await mkdir(skill);
      await mkdir(outside);
      await writeFile(join(outside, "one.txt"), "1");
      await writeFile(join(outside, "two.txt"), "2");
      await writeFile(join(skill, "SKILL.md"), "x");
      await symlink(join(outside, "one.txt"), join(skill, "file-link"));
      await symlink(outside, join(skill, "dir-link"), "dir");
      await symlink("../outside", join(skill, "relative-dir-link"), "dir");
      expect(await countFiles(skill)).toBe(1);
    },
  );

  it.skipIf(process.platform === "win32")(
    "counts in-folder links as their target, each real folder once",
    async () => {
      await mkdir(join(tempDir, "sub"));
      await writeFile(join(tempDir, "SKILL.md"), "x");
      await writeFile(join(tempDir, "sub", "f.txt"), "x");
      // File link inside the folder counts as a file.
      await symlink("SKILL.md", join(tempDir, "alias.md"));
      // Folder link to an already-counted folder adds nothing more.
      await symlink("sub", join(tempDir, "sub-link"), "dir");
      // Link back to the root (a loop) is not followed.
      await symlink("..", join(tempDir, "sub", "up"), "dir");
      expect(await countFiles(tempDir)).toBe(3);
    },
  );

  it.skipIf(process.platform === "win32")(
    "dangling and self-looping links add 0",
    async () => {
      await writeFile(join(tempDir, "SKILL.md"), "x");
      await symlink(join(tempDir, "missing"), join(tempDir, "dangling"));
      await symlink("self", join(tempDir, "self"));
      expect(await countFiles(tempDir)).toBe(1);
    },
  );

  it.skipIf(process.platform !== "linux")(
    "confines loops, links through outside links, system paths and FIFOs",
    async () => {
      const skill = join(tempDir, "skill");
      const outside = join(tempDir, "outside");
      await mkdir(skill);
      await mkdir(outside);
      await writeFile(join(outside, "one.txt"), "1");
      await writeFile(join(skill, "SKILL.md"), "x");
      // Two-link loop.
      await symlink("B", join(skill, "A"));
      await symlink("A", join(skill, "B"));
      // A link out, and a link through that link to a file outside.
      await symlink(outside, join(skill, "outlink"), "dir");
      await symlink("outlink/one.txt", join(skill, "via"));
      // System paths: a device, the root, and a /proc self-link.
      await symlink("/dev/zero", join(skill, "zero"));
      await symlink("/", join(skill, "root"), "dir");
      await symlink("/proc/self", join(skill, "self"), "dir");
      // A FIFO is not a regular file and must not block the walk.
      expect(spawnSync("mkfifo", [join(skill, "fifo")]).status).toBe(0);
      expect(await countFiles(skill)).toBe(1);
    },
  );

  it("counts a symlinked skill folder at its target", async () => {
    const real = join(tempDir, "real");
    await mkdir(join(real, "sub"), { recursive: true });
    await writeFile(join(real, "SKILL.md"), "x");
    await writeFile(join(real, "sub", "f.txt"), "x");
    const link = join(tempDir, "linked");
    await createDirSymlink(real, link);
    expect(await countFiles(link)).toBe(2);
  });

  it("returns 0 for non-existent directory", async () => {
    const count = await countFiles("/tmp/nonexistent-scanner-dir-xyz");
    expect(count).toBe(0);
  });

  it("returns 0 for empty directory", async () => {
    const emptyDir = join(tempDir, "empty");
    await mkdir(emptyDir);
    const count = await countFiles(emptyDir);
    expect(count).toBe(0);
  });
});

// ─── scanAllSkills with custom paths ────────────────────────────────────────

describe("scanAllSkills", () => {
  let tempDir: string;

  beforeEach(async () => {
    resetScanFsControl();
    // Real, as on macOS tmpdir() is a link: the hooks match the resolved paths
    // the scanner reads through.
    tempDir = await realpath(await mkdtemp(join(tmpdir(), "scanner-scan-")));
  });

  afterEach(async () => {
    resetScanFsControl();
    await rm(tempDir, { recursive: true, force: true });
  });

  it("discovers skills with SKILL.md in provider directory", async () => {
    // Create a fake skill directory
    const skillDir = join(tempDir, "my-skill");
    await mkdir(skillDir, { recursive: true });
    const skillMdContent =
      "---\nname: My Skill\nversion: 1.0.0\ndescription: A test\ntags: [CLI, testing]\ndependencies:\n  - code-review\n  - test-coverage\n---\nBody";
    await writeFile(join(skillDir, "SKILL.md"), skillMdContent);

    const config = {
      ...getDefaultConfig(),
      providers: [
        {
          name: "test",
          label: "Test Provider",
          global: tempDir,
          project: "/tmp/nonexistent-project",
          enabled: true,
        },
      ],
      customPaths: [],
    };

    const skills = await scanAllSkills(config, "global");
    const found = skills.find((s) => s.name === "My Skill");
    expect(found).toBeDefined();
    expect(found!.version).toBe("1.0.0");
    expect(found!.scope).toBe("global");
    expect(found!.provider).toBe("test");
    expect(found!.tags).toEqual(["cli", "testing"]);
    expect(found!.dependencies).toEqual(["code-review", "test-coverage"]);
    expect(found!.isSymlink).toBe(false);
    expect(found!._skillMdContent).toBe(skillMdContent);
    expect(JSON.stringify(found)).not.toContain("_skillMdContent");
    // Issue #188: scanner populates tokenCount for installed skills.
    expect(typeof found!.tokenCount).toBe("number");
    expect(found!.tokenCount!).toBeGreaterThan(0);
  });

  it("skips entries without SKILL.md", async () => {
    const noSkillDir = join(tempDir, "not-a-skill");
    await mkdir(noSkillDir);
    await writeFile(join(noSkillDir, "README.md"), "Just a readme");

    const config = {
      ...getDefaultConfig(),
      providers: [
        {
          name: "test",
          label: "Test",
          global: tempDir,
          project: "/tmp/nonexistent-proj",
          enabled: true,
        },
      ],
      customPaths: [],
    };

    const skills = await scanAllSkills(config, "global");
    expect(skills.find((s) => s.dirName === "not-a-skill")).toBeUndefined();
  });

  it("skips files (non-directories) in scan location", async () => {
    await writeFile(join(tempDir, "just-a-file.txt"), "text");

    const config = {
      ...getDefaultConfig(),
      providers: [
        {
          name: "test",
          label: "Test",
          global: tempDir,
          project: "/tmp/nonexistent-proj",
          enabled: true,
        },
      ],
      customPaths: [],
    };

    const skills = await scanAllSkills(config, "global");
    expect(skills.find((s) => s.dirName === "just-a-file.txt")).toBeUndefined();
  });

  it("handles non-existent provider directory gracefully", async () => {
    const config = {
      ...getDefaultConfig(),
      providers: [
        {
          name: "test",
          label: "Test",
          global: "/tmp/nonexistent-scanner-global-xyz",
          project: "/tmp/nonexistent-scanner-project-xyz",
          enabled: true,
        },
      ],
      customPaths: [],
    };

    const skills = await scanAllSkills(config, "global");
    expect(Array.isArray(skills)).toBe(true);
  });

  it("skips disabled providers", async () => {
    const skillDir = join(tempDir, "a-skill");
    await mkdir(skillDir);
    await writeFile(join(skillDir, "SKILL.md"), "---\nname: Disabled\n---\n");

    const config = {
      ...getDefaultConfig(),
      providers: [
        {
          name: "disabled",
          label: "Disabled",
          global: tempDir,
          project: "/tmp/nonexistent-proj",
          enabled: false,
        },
      ],
      customPaths: [],
    };

    const skills = await scanAllSkills(config, "global");
    expect(skills.find((s) => s.provider === "disabled")).toBeUndefined();
  });

  it("detects symlink skills", async () => {
    // Create real skill dir
    const realDir = join(tempDir, "real-skill");
    await mkdir(realDir);
    await writeFile(
      join(realDir, "SKILL.md"),
      "---\nname: Linked Skill\nversion: 2.0.0\n---\n",
    );

    // Create a separate scan dir with symlink
    const scanDir = join(tempDir, "scan");
    await mkdir(scanDir);
    await createDirSymlink(realDir, join(scanDir, "linked-skill"));

    const config = {
      ...getDefaultConfig(),
      providers: [
        {
          name: "test",
          label: "Test",
          global: scanDir,
          project: "/tmp/nonexistent-proj",
          enabled: true,
        },
      ],
      customPaths: [],
    };

    const skills = await scanAllSkills(config, "global");
    const found = skills.find((s) => s.dirName === "linked-skill");
    expect(found).toBeDefined();
    expect(found!.isSymlink).toBe(true);
    expect(found!.symlinkTarget).toBeTruthy();
  });

  it("scans custom paths", async () => {
    const customDir = join(tempDir, "custom");
    await mkdir(customDir);
    const skillDir = join(customDir, "custom-skill");
    await mkdir(skillDir);
    await writeFile(
      join(skillDir, "SKILL.md"),
      "---\nname: Custom Skill\n---\n",
    );

    const config = {
      ...getDefaultConfig(),
      providers: [],
      customPaths: [
        { path: customDir, label: "My Custom", scope: "global" as const },
      ],
    };

    const skills = await scanAllSkills(config, "global");
    const found = skills.find((s) => s.name === "Custom Skill");
    expect(found).toBeDefined();
    expect(found!.provider).toBe("custom");
    expect(found!.providerLabel).toBe("My Custom");
  });

  it("scans multiple entries in parallel", async () => {
    const names = ["one", "two", "three", "four"];
    await createSkills(tempDir, names);
    for (const name of names) {
      scanFsControl.blockedReadPaths.add(join(tempDir, name, "SKILL.md"));
    }

    const scanPromise = scanAllSkills(makeScanConfig([tempDir]), "project");
    let skills: SkillInfo[];
    try {
      await vi.waitFor(() => expect(scanFsControl.startedReads).toBe(4));
      expect(scanFsControl.activeReads).toBe(4);
      expect(scanFsControl.maxActiveReads).toBe(4);
    } finally {
      releaseBlockedReads();
      skills = await scanPromise;
    }

    expect(skills).toHaveLength(4);
  });

  it("keeps a stalled scan bounded and lets a later scan make progress", async () => {
    const stalledRoots = [
      join(tempDir, "stalled-a"),
      join(tempDir, "stalled-b"),
    ];
    const laterRoot = join(tempDir, "later");
    const stalledNames = Array.from(
      { length: 32 },
      (_, index) => `skill-${index}`,
    );
    for (const root of stalledRoots) {
      await createSkills(root, stalledNames);
      for (const name of stalledNames) {
        scanFsControl.blockedReadPaths.add(join(root, name, "SKILL.md"));
      }
    }
    await createSkills(laterRoot, ["responsive"]);

    const stalledScan = scanAllSkills(makeScanConfig(stalledRoots), "project");
    let laterScan: Promise<SkillInfo[]> | undefined;
    let laterFinished = false;

    try {
      await vi.waitFor(() => expect(scanFsControl.startedReads).toBe(15));

      laterScan = scanAllSkills(makeScanConfig([laterRoot]), "project");
      void laterScan.then(() => {
        laterFinished = true;
      });

      await vi.waitFor(() => expect(laterFinished).toBe(true));
      await expect(laterScan).resolves.toMatchObject([
        { dirName: "responsive" },
      ]);
      expect(scanFsControl.startedReads).toBe(15);
    } finally {
      releaseBlockedReads();
      await Promise.all([stalledScan, laterScan]);
    }
  });

  it("shares one concurrency cap across overlapping scans and locations", async () => {
    const roots = ["a", "b", "c", "d"].map((name) => join(tempDir, name));
    const names = Array.from({ length: 12 }, (_, index) => `skill-${index}`);
    for (const root of roots) {
      await createSkills(root, names);
      for (const name of names) {
        scanFsControl.blockedReadPaths.add(join(root, name, "SKILL.md"));
      }
    }

    const firstScan = scanAllSkills(
      makeScanConfig(roots.slice(0, 2)),
      "project",
    );
    const secondScan = scanAllSkills(makeScanConfig(roots.slice(2)), "project");
    try {
      await vi.waitFor(() =>
        expect(
          roots.every((root) => scanFsControl.completedReaddirPaths.has(root)),
        ).toBe(true),
      );
      await vi.waitFor(() =>
        expect(scanFsControl.startedReads).toBeGreaterThanOrEqual(16),
      );
      expect(scanFsControl.startedReads).toBe(16);
      expect(scanFsControl.activeReads).toBe(16);
      expect(scanFsControl.maxActiveReads).toBe(16);

      const [firstBlockedPath, releaseFirst] = scanFsControl.readWaiters
        .entries()
        .next().value!;
      scanFsControl.blockedReadPaths.delete(firstBlockedPath);
      scanFsControl.readWaiters.delete(firstBlockedPath);
      releaseFirst();
      await vi.waitFor(() => expect(scanFsControl.startedReads).toBe(17));
      expect(scanFsControl.activeReads).toBe(16);
      expect(scanFsControl.maxActiveReads).toBe(16);
    } finally {
      releaseBlockedReads();
      await Promise.all([firstScan, secondScan]);
    }
    expect(scanFsControl.maxActiveReads).toBe(16);
  });

  it("preserves readdir and provider order despite out-of-order completion", async () => {
    const firstRoot = join(tempDir, "first");
    const secondRoot = join(tempDir, "second");
    await createSkills(firstRoot, ["zeta", "alpha"]);
    await createSkills(secondRoot, ["delta", "beta"]);
    const expectedFirst = await readdir(firstRoot);
    const expectedSecond = await readdir(secondRoot);

    const pluginBase = join(tempDir, "plugins");
    const duplicateDir = join(pluginBase, "market", "skills", "duplicate");
    await mkdir(duplicateDir, { recursive: true });
    await writeFile(
      join(duplicateDir, "SKILL.md"),
      `---\nname: ${expectedFirst[0]}\n---\n`,
    );

    const providerPaths = [firstRoot, secondRoot].flatMap((root) =>
      root === firstRoot
        ? expectedFirst.map((entry) => join(root, entry, "SKILL.md"))
        : expectedSecond.map((entry) => join(root, entry, "SKILL.md")),
    );
    for (const path of providerPaths) {
      scanFsControl.blockedReadPaths.add(path);
    }

    const scanPromise = scanAllSkills(
      makeScanConfig([firstRoot, secondRoot], "global"),
      "global",
      pluginBase,
      join(tempDir, "missing-codex-cache"),
    );
    let skills: SkillInfo[];
    try {
      await vi.waitFor(() => expect(scanFsControl.startedReads).toBe(4));
      for (const path of [...providerPaths].reverse()) {
        scanFsControl.blockedReadPaths.delete(path);
        const release = scanFsControl.readWaiters.get(path);
        expect(release).toBeDefined();
        scanFsControl.readWaiters.delete(path);
        release!();
        await vi.waitFor(() =>
          expect(scanFsControl.completedReadPaths).toContain(path),
        );
      }
    } finally {
      releaseBlockedReads();
      skills = await scanPromise;
    }

    expect(skills.map((skill) => skill.dirName)).toEqual([
      ...expectedFirst,
      ...expectedSecond,
    ]);
    expect(skills.map((skill) => skill.provider)).toEqual([
      "test-0",
      "test-0",
      "test-1",
      "test-1",
    ]);
    expect(skills.filter((skill) => skill.provider === "plugin")).toEqual([]);
  });

  it("isolates entry failures and preserves filesystem fallbacks", async () => {
    const scanRoot = join(tempDir, "inventory");
    await createSkills(scanRoot, ["good", "lstat-fails", "invalid-content"]);
    await mkdir(join(scanRoot, "no-skill"));
    await writeFile(join(scanRoot, "not-a-directory"), "ignored");

    const symlinkTarget = join(tempDir, "symlink-target");
    await createSkills(symlinkTarget, ["target"]);
    for (const name of ["stat-fails", "realpath-fails", "readlink-fails"]) {
      await symlink(join(symlinkTarget, "target"), join(scanRoot, name), "dir");
    }

    // A DT_UNKNOWN entry still exercises the complete lstat fallback, while
    // typed symlinks exercise the symlink stat/readlink/realpath branches.
    scanFsControl.unknownDirentEntries.set(scanRoot, new Set(["lstat-fails"]));
    const lstatFailurePath = join(scanRoot, "lstat-fails");
    const realpathFailurePath = join(scanRoot, "realpath-fails");
    const linkedPath = join(scanRoot, "readlink-fails");
    scanFsControl.failingLstatPaths.add(lstatFailurePath);
    scanFsControl.failingRealpathPaths.add(realpathFailurePath);
    scanFsControl.failingStatPaths.add(join(scanRoot, "stat-fails"));
    scanFsControl.failingReadlinkPaths.add(linkedPath);
    scanFsControl.invalidReadPaths.add(
      join(scanRoot, "invalid-content", "SKILL.md"),
    );
    const expectedOrder = (await readdir(scanRoot)).filter((entry) =>
      ["good", "lstat-fails", "readlink-fails", "realpath-fails"].includes(
        entry,
      ),
    );

    const skills = await scanAllSkills(makeScanConfig([scanRoot]), "project");

    expect(skills.map((skill) => skill.dirName)).toEqual(expectedOrder);
    expect(
      skills.find((skill) => skill.dirName === "lstat-fails"),
    ).toMatchObject({
      isSymlink: false,
      symlinkTarget: null,
    });
    expect(
      skills.find((skill) => skill.dirName === "readlink-fails"),
    ).toMatchObject({ isSymlink: true, symlinkTarget: null });
    expect(
      skills.find((skill) => skill.dirName === "realpath-fails")?.realPath,
    ).toBe(resolve(realpathFailurePath));
  });

  it("reports symlink metadata for a directory swapped for a symlink after readdir", async () => {
    const scanRoot = join(tempDir, "swap");
    const original = join(scanRoot, "swapped");
    await mkdir(original, { recursive: true });
    await writeFile(
      join(original, "SKILL.md"),
      "---\nname: original\ndescription: d\n---\n",
    );
    const target = join(tempDir, "swap-target");
    await mkdir(target, { recursive: true });
    await writeFile(
      join(target, "SKILL.md"),
      "---\nname: linked\ndescription: d\n---\n",
    );
    // The Dirent still says "directory" while the entry is now a symlink.
    scanFsControl.afterReaddir.set(scanRoot, async () => {
      await rm(original, { recursive: true, force: true });
      await symlink(target, original, "dir");
    });

    const skills = await scanAllSkills(makeScanConfig([scanRoot]), "project");

    expect(skills).toHaveLength(1);
    expect(skills[0]).toMatchObject({
      name: "linked",
      isSymlink: true,
      symlinkTarget: target,
      realPath: await realpath(target),
    });
  });

  it("reports the target that was read for a symlink retargeted mid-scan", async () => {
    const scanRoot = join(tempDir, "retarget");
    await mkdir(scanRoot, { recursive: true });
    const targetA = join(tempDir, "retarget-a");
    const targetB = join(tempDir, "retarget-b");
    for (const [dir, name] of [
      [targetA, "a"],
      [targetB, "b"],
    ]) {
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "SKILL.md"),
        `---\nname: ${name}\ndescription: d\n---\n`,
      );
    }
    const link = join(scanRoot, "linked");
    await symlink(targetA, link, "dir");
    // Retarget A -> B after the SKILL.md confinement check, before the read.
    scanFsControl.afterLstat.set(join(link, "SKILL.md"), async () => {
      await rm(link, { force: true });
      await symlink(targetB, link, "dir");
    });

    const skills = await scanAllSkills(makeScanConfig([scanRoot]), "project");

    expect(skills).toHaveLength(1);
    expect(skills[0].name).toBe("b");
    expect(skills[0]).toMatchObject({
      isSymlink: true,
      symlinkTarget: targetB,
      realPath: await realpath(targetB),
    });
  });

  describe("a scanned folder that is a link", () => {
    let scanned: string;
    let realA: string;
    let realB: string;

    /** Parents A and B hold the same entries; each SKILL.md names its parent. */
    beforeEach(async () => {
      const dirA = join(tempDir, "parent-a");
      const dirB = join(tempDir, "parent-b");
      for (const [dir, parent] of [
        [dirA, "a"],
        [dirB, "b"],
      ]) {
        for (const folder of [
          join(dir, "fast"),
          join(dir, "slow"),
          join(tempDir, `linked-${parent}`),
        ]) {
          await mkdir(folder, { recursive: true });
          await writeFile(
            join(folder, "SKILL.md"),
            `---\nname: ${parent}\ndescription: d\n---\n`,
          );
        }
        await symlink(
          join(tempDir, `linked-${parent}`),
          join(dir, "linked"),
          "dir",
        );
      }
      realA = await realpath(dirA);
      realB = await realpath(dirB);
      scanned = join(tempDir, "parent-link");
      await symlink(dirA, scanned, "dir");
      scanFsControl.realpathCalls.length = 0;
    });

    async function pointAt(dir: string): Promise<void> {
      await rm(scanned, { force: true });
      await symlink(dir, scanned, "dir");
    }

    function scanLinked(
      scheduler = createScanEntryScheduler(),
    ): Promise<SkillInfo[]> {
      return scanDirectory(
        {
          dir: scanned,
          location: "test",
          scope: "global",
          providerName: "test",
          providerLabel: "Test",
        },
        scheduler,
      );
    }

    /** Every row is parent A's, and its content is what its realPath holds. */
    async function expectRealPathsMatchContent(
      skills: SkillInfo[],
    ): Promise<void> {
      expect(
        Object.fromEntries(
          skills.map((skill) => [skill.dirName, [skill.name, skill.realPath]]),
        ),
      ).toEqual({
        fast: ["a", join(realA, "fast")],
        slow: ["a", join(realA, "slow")],
        linked: ["a", join(tempDir, "linked-a")],
      });
      const onDisk = await Promise.all(
        skills.map((skill) =>
          readFile(join(skill.realPath, "SKILL.md"), "utf-8"),
        ),
      );
      expect(skills.map((skill) => skill._skillMdContent)).toEqual(onDisk);
    }

    /**
     * Scan while `retarget` runs after the "fast" worker has finished and
     * before the "slow" one has read its SKILL.md.
     */
    async function scanWithRetarget(
      retarget: () => Promise<void>,
      afterSlow: () => Promise<void> = async () => {},
    ): Promise<SkillInfo[]> {
      for (const parent of [scanned, realA]) {
        scanFsControl.blockedReadPaths.add(join(parent, "slow", "SKILL.md"));
      }
      const inner = createScanEntryScheduler();
      return scanLinked({
        run: (items, worker) =>
          inner.run(items, async (item, index) => {
            const { name } = item as unknown as Dirent;
            const result = await worker(item, index);
            if (name === "fast") {
              await vi.waitFor(() =>
                expect(scanFsControl.startedReads).toBe(1),
              );
              await retarget();
              releaseBlockedReads();
            } else if (name === "slow") {
              await afterSlow();
            }
            return result;
          }),
      });
    }

    it("keeps realPath on the content read when retargeted between two workers (#1012)", async () => {
      const skills = await scanWithRetarget(() => pointAt(realB));

      await expectRealPathsMatchContent(skills);
      expect(skills.map((skill) => skill.path).sort()).toEqual(
        ["fast", "linked", "slow"].map((name) => join(scanned, name)),
      );
    });

    it("keeps realPath on the content read when retargeted and put back (#1012)", async () => {
      const skills = await scanWithRetarget(
        () => pointAt(realB),
        () => pointAt(realA),
      );

      await expectRealPathsMatchContent(skills);
    });

    it("keeps a linked entry's realPath on the content read when the parent is retargeted (#1012)", async () => {
      // Runs after the entry's SKILL.md is read, before its link is resolved.
      for (const parent of [scanned, realA]) {
        scanFsControl.afterLstat.set(join(parent, "linked"), () =>
          pointAt(realB),
        );
      }

      const skills = await scanLinked();

      await expectRealPathsMatchContent(skills);
    });

    it("keeps realPath on the content read when retargeted before the first read", async () => {
      scanFsControl.afterRealpath.set(scanned, () => pointAt(realB));

      const skills = await scanLinked();

      await expectRealPathsMatchContent(skills);
    });

    it("resolves each entry when the parent's real path cannot be read (#1012)", async () => {
      scanFsControl.failingRealpathPaths.add(scanned);

      const skills = await scanLinked();

      await expectRealPathsMatchContent(skills);
    });

    it("resolves the parent once and no typed directory, retargeted or not (#1012)", async () => {
      await scanLinked();
      const unchanged = [...scanFsControl.realpathCalls];
      scanFsControl.realpathCalls.length = 0;

      await scanWithRetarget(() => pointAt(realB));

      for (const calls of [unchanged, scanFsControl.realpathCalls]) {
        expect(calls.sort()).toEqual([join(realA, "linked"), scanned].sort());
      }
    });
  });

  it("scans a very large inventory without descriptor exhaustion", async () => {
    const inventory = join(tempDir, "large");
    const names = Array.from(
      { length: 2048 },
      (_, index) => `skill-${index.toString().padStart(4, "0")}`,
    );
    await createSkills(inventory, names, 64);
    const expectedOrder = await readdir(inventory);

    const skills = await scanAllSkills(makeScanConfig([inventory]), "project");

    expect(skills).toHaveLength(2048);
    expect(skills.map((skill) => skill.dirName)).toEqual(expectedOrder);
  });
});

// ─── scanPluginMarketplaces ──────────────────────────────────────────────────

describe("scanPluginMarketplaces", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "scanner-plugins-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("returns empty array when marketplaces dir does not exist", async () => {
    const skills = await scanPluginMarketplaces(
      "/tmp/nonexistent-marketplaces-xyz",
    );
    expect(skills).toEqual([]);
  });

  it("discovers user-installed marketplace skills (flat skills/ layout)", async () => {
    // ~/.claude/plugins/marketplaces/my-marketplace/skills/my-skill/SKILL.md
    const skillDir = join(tempDir, "my-marketplace", "skills", "my-skill");
    await mkdir(skillDir, { recursive: true });
    const skillMdContent =
      "---\nname: My Skill\nversion: 1.2.0\ndescription: A user-installed skill\n---\nBody";
    await writeFile(join(skillDir, "SKILL.md"), skillMdContent);

    const skills = await scanPluginMarketplaces(tempDir);
    expect(skills).toHaveLength(1);
    const skill = skills[0];
    expect(skill.name).toBe("My Skill");
    expect(skill.version).toBe("1.2.0");
    expect(skill.marketplace).toBe("my-marketplace");
    expect(skill.provider).toBe("plugin");
    expect(skill.providerLabel).toBe("Plugin (my-marketplace)");
    expect(skill.scope).toBe("global");
    expect(skill.location).toBe("global-plugin-my-marketplace");
    expect(skill.dirName).toBe("my-skill");
    expect(skill._skillMdContent).toBe(skillMdContent);
    expect(JSON.stringify(skill)).not.toContain("_skillMdContent");
    // Issue #188: scanPluginMarketplaces populates tokenCount for plugin
    // marketplace skills, matching the parallel scanDirectory codepath so
    // users with Claude plugin-marketplace skills also see Est. Tokens.
    expect(typeof skill.tokenCount).toBe("number");
    expect(skill.tokenCount!).toBeGreaterThan(0);
  });

  it("discovers official bundled plugin skills (plugins/.../skills/ layout)", async () => {
    // ~/.claude/plugins/marketplaces/claude-plugins-official/plugins/my-plugin/skills/my-skill/SKILL.md
    const skillDir = join(
      tempDir,
      "claude-plugins-official",
      "plugins",
      "my-plugin",
      "skills",
      "my-skill",
    );
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      "---\nname: Bundled Skill\nversion: 2.0.0\ndescription: An official bundled skill\n---\nBody",
    );

    const skills = await scanPluginMarketplaces(tempDir);
    expect(skills).toHaveLength(1);
    const skill = skills[0];
    expect(skill.name).toBe("Bundled Skill");
    expect(skill.marketplace).toBe("claude-plugins-official");
    expect(skill.provider).toBe("plugin");
    expect(skill.dirName).toBe("my-skill");
  });

  it("discovers skills from multiple marketplaces", async () => {
    // Marketplace A with flat layout
    const skillA = join(tempDir, "marketplace-a", "skills", "skill-a");
    await mkdir(skillA, { recursive: true });
    await writeFile(join(skillA, "SKILL.md"), "---\nname: Skill A\n---\n");

    // Marketplace B with nested plugin layout
    const skillB = join(
      tempDir,
      "marketplace-b",
      "plugins",
      "plugin-b",
      "skills",
      "skill-b",
    );
    await mkdir(skillB, { recursive: true });
    await writeFile(join(skillB, "SKILL.md"), "---\nname: Skill B\n---\n");

    const skills = await scanPluginMarketplaces(tempDir);
    expect(skills).toHaveLength(2);

    const marketplaces = skills.map((s) => s.marketplace).sort();
    expect(marketplaces).toEqual(["marketplace-a", "marketplace-b"]);

    const names = skills.map((s) => s.name).sort();
    expect(names).toEqual(["Skill A", "Skill B"]);
  });

  it("skips directories without SKILL.md", async () => {
    // A directory that is not a skill (no SKILL.md at any depth)
    const notASkill = join(tempDir, "some-marketplace", "just-a-dir");
    await mkdir(notASkill, { recursive: true });
    await writeFile(join(notASkill, "README.md"), "Not a skill");

    const skills = await scanPluginMarketplaces(tempDir);
    expect(skills).toHaveLength(0);
  });

  it("scanPluginMarketplaces returns correct metadata for a skill", async () => {
    // Verify the function itself returns the right fields for a basic skill
    const skillDir = join(
      tempDir,
      "test-marketplace",
      "skills",
      "plugin-skill",
    );
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      "---\nname: Plugin Skill\nversion: 0.1.0\n---\n",
    );

    const skills = await scanPluginMarketplaces(tempDir);
    const found = skills.find((s) => s.name === "Plugin Skill");
    expect(found).toBeDefined();
    expect(found!.marketplace).toBe("test-marketplace");
    expect(found!.provider).toBe("plugin");
  });

  it("scanAllSkills includes plugin skills for global scope via pluginBaseDir", async () => {
    // Verify the scanAllSkills integration path with an injected plugin base dir
    const skillDir = join(
      tempDir,
      "injected-marketplace",
      "skills",
      "injected-skill",
    );
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      "---\nname: Injected Skill\nversion: 1.0.0\n---\n",
    );

    const config = { ...getDefaultConfig(), providers: [], customPaths: [] };
    const skills = await scanAllSkills(config, "global", tempDir);
    const found = skills.find((s) => s.name === "Injected Skill");
    expect(found).toBeDefined();
    expect(found!.provider).toBe("plugin");
    expect(found!.marketplace).toBe("injected-marketplace");
    expect(found!.scope).toBe("global");
  });

  it("scanAllSkills excludes plugin skills for project-only scope", async () => {
    // Plugin skills are always global; they should not appear in project-scope scans
    const config = {
      ...getDefaultConfig(),
      providers: [],
      customPaths: [],
    };
    // pluginBaseDir is passed but scope=project means plugin scan is skipped entirely
    const skills = await scanAllSkills(config, "project", tempDir);
    const pluginSkills = skills.filter((s) => s.provider === "plugin");
    expect(pluginSkills).toHaveLength(0);
  });

  it("scanAllSkills deduplicates skills that appear in both provider and plugin paths", async () => {
    // Layout: pluginDir/mkt/skills/shared-skill/SKILL.md
    // - scanPluginMarketplaces(pluginDir) finds it as marketplace "mkt"
    // - a customPath pointing at pluginDir/mkt/skills also scans into
    //   shared-skill/ and resolves the same realPath
    // Both should resolve to the same realPath, so scanAllSkills must emit only one entry.
    const pluginDir = join(tempDir, "plugin-base");
    const skillsParent = join(pluginDir, "mkt", "skills");
    const sharedSkillDir = join(skillsParent, "shared-skill");
    await mkdir(sharedSkillDir, { recursive: true });
    await writeFile(
      join(sharedSkillDir, "SKILL.md"),
      "---\nname: Shared Skill\nversion: 1.0.0\n---\n",
    );

    // customPaths entry that scans skillsParent — scanDirectory finds shared-skill inside it
    const config = {
      ...getDefaultConfig(),
      providers: [],
      customPaths: [
        {
          path: skillsParent,
          label: "Custom",
          scope: "global" as const,
        },
      ],
    };

    const skills = await scanAllSkills(config, "global", pluginDir);

    // Exactly one entry for the shared skill — no duplicates
    const shared = skills.filter((s) => s.name === "Shared Skill");
    expect(shared).toHaveLength(1);
    // Provider (customPaths) entry wins — processed before plugin results
    expect(shared[0].provider).not.toBe("plugin");
  });

  // ── findSkillDirs safety ─────────────────────────────────────────────────

  it("skips symlinked directories inside a marketplace (cycle-safety fix)", async () => {
    // A symlink inside the marketplace dir must not be followed, even if it
    // points to a directory that contains a SKILL.md — this prevents infinite
    // recursion from symlink cycles created by malformed plugin installers.
    const realSkillDir = join(tempDir, "real-skill");
    await mkdir(realSkillDir, { recursive: true });
    await writeFile(
      join(realSkillDir, "SKILL.md"),
      "---\nname: Real Skill\n---\n",
    );

    const marketplaceDir = join(tempDir, "mkt");
    await mkdir(marketplaceDir, { recursive: true });

    // Symlink inside the marketplace pointing at the real skill dir
    const symlinkPath = join(marketplaceDir, "linked-skill");
    await createDirSymlink(realSkillDir, symlinkPath);

    const skills = await scanPluginMarketplaces(tempDir);
    // The symlinked entry is skipped — result must be empty
    expect(skills).toHaveLength(0);
  });

  it("skips non-directory entries at the marketplace level", async () => {
    // Files sitting directly in the marketplaces dir must not cause errors
    const marketplacesDir = tempDir;
    await writeFile(join(marketplacesDir, "not-a-dir.txt"), "stray file");

    // Also add a real marketplace so we know the scan ran
    const skillDir = join(marketplacesDir, "real-mkt", "skills", "skill-a");
    await mkdir(skillDir, { recursive: true });
    await writeFile(join(skillDir, "SKILL.md"), "---\nname: Skill A\n---\n");

    const skills = await scanPluginMarketplaces(tempDir);
    expect(skills).toHaveLength(1);
    expect(skills[0].marketplace).toBe("real-mkt");
  });

  it("discovers multiple skills in the same marketplace", async () => {
    const mkt = join(tempDir, "my-mkt", "skills");
    for (const name of ["alpha", "beta", "gamma"]) {
      const d = join(mkt, name);
      await mkdir(d, { recursive: true });
      await writeFile(
        join(d, "SKILL.md"),
        `---\nname: ${name}\nversion: 0.1.0\n---\n`,
      );
    }

    const skills = await scanPluginMarketplaces(tempDir);
    expect(skills).toHaveLength(3);
    expect(skills.every((s) => s.marketplace === "my-mkt")).toBe(true);
    expect(skills.map((s) => s.name).sort()).toEqual([
      "alpha",
      "beta",
      "gamma",
    ]);
  });

  it("falls back to dirName when SKILL.md has no name field", async () => {
    const skillDir = join(tempDir, "mkt", "skills", "my-unnamed-skill");
    await mkdir(skillDir, { recursive: true });
    // Frontmatter omits 'name' entirely
    await writeFile(join(skillDir, "SKILL.md"), "---\nversion: 1.0.0\n---\n");

    const skills = await scanPluginMarketplaces(tempDir);
    expect(skills).toHaveLength(1);
    expect(skills[0].name).toBe("my-unnamed-skill");
    expect(skills[0].dirName).toBe("my-unnamed-skill");
  });

  it("parses rich frontmatter fields from SKILL.md", async () => {
    const skillDir = join(tempDir, "mkt", "skills", "rich-skill");
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      [
        "---",
        "name: Rich Skill",
        "version: 3.1.4",
        "description: Does many things",
        "metadata:",
        "  creator: Test Author",
        "license: MIT",
        "compatibility: Claude 3+",
        "effort: medium",
        "allowed-tools: Bash, Read",
        "tags: Frontend, accessibility, frontend",
        "disable-model-invocation: true",
        "user-invocable: true",
        "---",
        "Body content",
      ].join("\n"),
    );

    const skills = await scanPluginMarketplaces(tempDir);
    expect(skills).toHaveLength(1);
    const s = skills[0];
    expect(s.version).toBe("3.1.4");
    expect(s.description).toBe("Does many things");
    expect(s.creator).toBe("Test Author");
    expect(s.license).toBe("MIT");
    expect(s.compatibility).toBe("Claude 3+");
    expect(s.effort).toBe("medium");
    expect(s.allowedTools).toContain("Bash");
    expect(s.allowedTools).toContain("Read");
    expect(s.tags).toEqual(["frontend", "accessibility"]);
    expect(s.modelInvocable).toBe(false);
    expect(s.userInvocable).toBe(true);
  });

  it("sets isSymlink=false and symlinkTarget=null for all marketplace skills", async () => {
    const skillDir = join(tempDir, "mkt", "skills", "plain-skill");
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      "---\nname: Plain Skill\n---\n",
    );

    const skills = await scanPluginMarketplaces(tempDir);
    expect(skills).toHaveLength(1);
    expect(skills[0].isSymlink).toBe(false);
    expect(skills[0].symlinkTarget).toBeNull();
  });

  it("returns empty array for an empty marketplace directory", async () => {
    // Marketplace dir exists but has no skill subdirectories at any depth
    await mkdir(join(tempDir, "empty-mkt"), { recursive: true });

    const skills = await scanPluginMarketplaces(tempDir);
    expect(skills).toHaveLength(0);
  });

  it("scanAllSkills includes plugin skills for both scope", async () => {
    const skillDir = join(tempDir, "mkt", "skills", "both-scope-skill");
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      "---\nname: Both Scope Skill\nversion: 1.0.0\n---\n",
    );

    const config = { ...getDefaultConfig(), providers: [], customPaths: [] };
    const skills = await scanAllSkills(config, "both", tempDir);
    const found = skills.find((s) => s.name === "Both Scope Skill");
    expect(found).toBeDefined();
    expect(found!.provider).toBe("plugin");
    expect(found!.scope).toBe("global");
  });

  it("path and originalPath are set correctly for a marketplace skill", async () => {
    const skillDir = join(tempDir, "mkt", "skills", "path-skill");
    await mkdir(skillDir, { recursive: true });
    await writeFile(join(skillDir, "SKILL.md"), "---\nname: Path Skill\n---\n");

    // On macOS /tmp is a symlink to /private/tmp — resolve via realpath
    const canonicalSkillDir = await realpath(skillDir);

    const skills = await scanPluginMarketplaces(tempDir);
    expect(skills).toHaveLength(1);
    const s = skills[0];
    // originalPath is the raw path as walked (not resolved)
    expect(s.originalPath).toBe(skillDir);
    // realPath is the canonical filesystem path (resolves /tmp symlinks on macOS)
    expect(s.realPath).toBe(canonicalSkillDir);
    // path uses resolve() which normalises but does not follow OS-level symlinks
    expect(s.path).toBe(skillDir);
  });
});

// ─── scanCodexPluginCache ───────────────────────────────────────────────────

describe("scanCodexPluginCache", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "scanner-codex-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  async function makeCodexPlugin(
    cacheDir: string,
    marketplace: string,
    pluginName: string,
    version: string,
    manifest: object,
  ): Promise<string> {
    const pluginDir = join(
      cacheDir,
      marketplace,
      pluginName,
      version,
      ".codex-plugin",
    );
    await mkdir(pluginDir, { recursive: true });
    await writeFile(
      join(pluginDir, "plugin.json"),
      JSON.stringify(manifest),
      "utf-8",
    );
    return join(cacheDir, marketplace, pluginName, version);
  }

  it("returns empty array when cache dir does not exist", async () => {
    const skills = await scanCodexPluginCache(
      "/tmp/nonexistent-codex-cache-xyz",
    );
    expect(skills).toEqual([]);
  });

  it("picks a newer prerelease over an older one with build metadata", async () => {
    for (const version of ["1.0.0-alpha.1+build", "1.0.0-alpha.2"]) {
      await makeCodexPlugin(tempDir, "official", "my-plugin", version, {
        name: "my-plugin",
        version,
        description: version,
      });
    }

    const skills = await scanCodexPluginCache(tempDir);
    expect(skills).toHaveLength(1);
    expect(skills[0].version).toBe("1.0.0-alpha.2");
  });

  it("picks the numerically newer prerelease", async () => {
    for (const version of ["1.0.0-beta.9", "1.0.0-beta.10"]) {
      await makeCodexPlugin(tempDir, "official", "my-plugin", version, {
        name: "my-plugin",
        version,
        description: version,
      });
    }

    const skills = await scanCodexPluginCache(tempDir);
    expect(skills).toHaveLength(1);
    expect(skills[0].version).toBe("1.0.0-beta.10");
  });

  it("picks a newer release over an older prerelease", async () => {
    await makeCodexPlugin(tempDir, "official", "my-plugin", "1.0.0-beta", {
      name: "my-plugin",
      version: "1.0.0-beta",
      description: "beta",
    });
    await makeCodexPlugin(tempDir, "official", "my-plugin", "2.0.0", {
      name: "my-plugin",
      version: "2.0.0",
      description: "release",
    });

    const skills = await scanCodexPluginCache(tempDir);
    expect(skills).toHaveLength(1);
    expect(skills[0].version).toBe("2.0.0");
  });

  it("discovers a basic Codex plugin from cache", async () => {
    await makeCodexPlugin(tempDir, "official", "my-plugin", "1.0.0", {
      name: "my-plugin",
      version: "1.0.0",
      description: "A test plugin",
    });

    const skills = await scanCodexPluginCache(tempDir);
    expect(skills).toHaveLength(1);
    const s = skills[0];
    expect(s.name).toBe("my-plugin");
    expect(s.version).toBe("1.0.0");
    expect(s.description).toBe("A test plugin");
    expect(s.provider).toBe("codex-plugin");
    expect(s.providerLabel).toBe("Codex Plugin (official)");
    expect(s.scope).toBe("global");
    expect(s.marketplace).toBe("official");
    expect(s.dirName).toBe("my-plugin");
    expect(s.isSymlink).toBe(false);
    expect(s.symlinkTarget).toBeNull();
  });

  it("uses displayName from interface when available", async () => {
    await makeCodexPlugin(tempDir, "official", "my-plugin", "1.0.0", {
      name: "my-plugin",
      version: "1.0.0",
      interface: { displayName: "My Pretty Plugin", category: "utilities" },
    });

    const skills = await scanCodexPluginCache(tempDir);
    expect(skills).toHaveLength(1);
    expect(skills[0].name).toBe("My Pretty Plugin");
    expect(skills[0].codexPlugin?.category).toBe("utilities");
  });

  it("uses dirName as fallback when plugin.json has no name", async () => {
    await makeCodexPlugin(tempDir, "official", "unnamed-plugin", "0.1.0", {});

    const skills = await scanCodexPluginCache(tempDir);
    expect(skills).toHaveLength(1);
    expect(skills[0].name).toBe("unnamed-plugin");
  });

  it("picks the highest version when multiple versions are present", async () => {
    await makeCodexPlugin(tempDir, "official", "versioned", "1.0.0", {
      name: "versioned",
      version: "1.0.0",
      description: "old",
    });
    await makeCodexPlugin(tempDir, "official", "versioned", "2.0.0", {
      name: "versioned",
      version: "2.0.0",
      description: "new",
    });

    const skills = await scanCodexPluginCache(tempDir);
    expect(skills).toHaveLength(1);
    expect(skills[0].version).toBe("2.0.0");
    expect(skills[0].description).toBe("new");
  });

  it("picks highest version by semver (not lexicographic) when versions like 2.0.0 and 10.0.0 exist", async () => {
    await makeCodexPlugin(tempDir, "official", "semver-plugin", "1.0.0", {
      name: "semver-plugin",
      version: "1.0.0",
      description: "v1",
    });
    await makeCodexPlugin(tempDir, "official", "semver-plugin", "2.0.0", {
      name: "semver-plugin",
      version: "2.0.0",
      description: "v2",
    });
    await makeCodexPlugin(tempDir, "official", "semver-plugin", "10.0.0", {
      name: "semver-plugin",
      version: "10.0.0",
      description: "v10",
    });

    const skills = await scanCodexPluginCache(tempDir);
    expect(skills).toHaveLength(1);
    expect(skills[0].version).toBe("10.0.0");
    expect(skills[0].description).toBe("v10");
  });

  it("discovers plugins from multiple marketplaces", async () => {
    await makeCodexPlugin(tempDir, "official", "plugin-a", "1.0.0", {
      name: "plugin-a",
    });
    await makeCodexPlugin(tempDir, "community", "plugin-b", "1.0.0", {
      name: "plugin-b",
    });

    const skills = await scanCodexPluginCache(tempDir);
    expect(skills).toHaveLength(2);
    const names = skills.map((s) => s.name).sort();
    expect(names).toEqual(["plugin-a", "plugin-b"]);
    const marketplaces = skills.map((s) => s.marketplace).sort();
    expect(marketplaces).toEqual(["community", "official"]);
  });

  it("skips plugin directories without .codex-plugin/plugin.json", async () => {
    const pluginDir = join(tempDir, "official", "bad-plugin", "1.0.0");
    await mkdir(pluginDir, { recursive: true });
    await writeFile(join(pluginDir, "README.md"), "no manifest");

    const skills = await scanCodexPluginCache(tempDir);
    expect(skills).toHaveLength(0);
  });

  it("skips plugin directories with invalid JSON in plugin.json", async () => {
    const manifestDir = join(
      tempDir,
      "official",
      "broken-plugin",
      "1.0.0",
      ".codex-plugin",
    );
    await mkdir(manifestDir, { recursive: true });
    await writeFile(join(manifestDir, "plugin.json"), "not valid json");

    const skills = await scanCodexPluginCache(tempDir);
    expect(skills).toHaveLength(0);
  });

  it("sets location to global-codex-plugin-{marketplace}", async () => {
    await makeCodexPlugin(tempDir, "my-mkt", "p", "1.0.0", { name: "p" });
    const skills = await scanCodexPluginCache(tempDir);
    expect(skills[0].location).toBe("global-codex-plugin-my-mkt");
  });

  it("detects hasMcpConfig when mcp field is present", async () => {
    await makeCodexPlugin(tempDir, "official", "mcp-plugin", "1.0.0", {
      name: "mcp-plugin",
      mcp: { servers: { myServer: { command: "npx", args: ["mcp-server"] } } },
    });

    const skills = await scanCodexPluginCache(tempDir);
    expect(skills[0].codexPlugin?.hasMcpConfig).toBe(true);
  });

  it("sets hasMcpConfig=false when mcp field is absent", async () => {
    await makeCodexPlugin(tempDir, "official", "no-mcp", "1.0.0", {
      name: "no-mcp",
    });

    const skills = await scanCodexPluginCache(tempDir);
    expect(skills[0].codexPlugin?.hasMcpConfig).toBe(false);
  });

  it("sets hasMcpConfig=false when mcp field is null", async () => {
    await makeCodexPlugin(tempDir, "official", "null-mcp", "1.0.0", {
      name: "null-mcp",
      mcp: null,
    });

    const skills = await scanCodexPluginCache(tempDir);
    expect(skills).toHaveLength(1);
    expect(skills[0].codexPlugin?.hasMcpConfig).toBe(false);
  });

  it("reads enabled status from config.toml", async () => {
    await makeCodexPlugin(tempDir, "official", "disabled-plugin", "1.0.0", {
      name: "disabled-plugin",
    });

    const configPath = join(tempDir, "config.toml");
    await writeFile(
      configPath,
      [
        "[plugins.disabled-plugin]",
        "enabled = false",
        "",
        "[plugins.other-plugin]",
        "enabled = true",
      ].join("\n"),
    );

    const skills = await scanCodexPluginCache(tempDir, configPath);
    expect(skills[0].codexPlugin?.enabled).toBe(false);
  });

  it("reads enabled status from config.toml with quoted plugin names", async () => {
    await makeCodexPlugin(tempDir, "official", "quoted-plugin", "1.0.0", {
      name: "quoted-plugin",
    });

    const configPath = join(tempDir, "config.toml");
    await writeFile(
      configPath,
      ['[plugins."quoted-plugin"]', "enabled = false"].join("\n"),
    );

    const skills = await scanCodexPluginCache(tempDir, configPath);
    expect(skills[0].codexPlugin?.enabled).toBe(false);
  });

  it("reads enabled status from config.toml with single-quoted plugin names", async () => {
    await makeCodexPlugin(tempDir, "official", "sq-plugin", "1.0.0", {
      name: "sq-plugin",
    });

    const configPath = join(tempDir, "config.toml");
    await writeFile(configPath, "[plugins.'sq-plugin']\nenabled = false\n");

    const skills = await scanCodexPluginCache(tempDir, configPath);
    expect(skills[0].codexPlugin?.enabled).toBe(false);
  });

  it("defaults to enabled=true when plugin not in config.toml", async () => {
    await makeCodexPlugin(tempDir, "official", "unknown-plugin", "1.0.0", {
      name: "unknown-plugin",
    });

    const configPath = join(tempDir, "config.toml");
    await writeFile(configPath, "[plugins.other]\nenabled = true\n");

    const skills = await scanCodexPluginCache(tempDir, configPath);
    expect(skills[0].codexPlugin?.enabled).toBe(true);
  });

  it("defaults to enabled=true when config.toml does not exist", async () => {
    await makeCodexPlugin(tempDir, "official", "some-plugin", "1.0.0", {
      name: "some-plugin",
    });

    const skills = await scanCodexPluginCache(
      tempDir,
      "/tmp/nonexistent-codex-config.toml",
    );
    expect(skills[0].codexPlugin?.enabled).toBe(true);
  });

  it("scanAllSkills includes Codex plugin skills for global scope", async () => {
    await makeCodexPlugin(tempDir, "official", "codex-p", "1.0.0", {
      name: "codex-p",
      version: "1.0.0",
      description: "A Codex plugin",
    });

    const config = { ...getDefaultConfig(), providers: [], customPaths: [] };
    const skills = await scanAllSkills(config, "global", undefined, tempDir);
    const found = skills.find((s) => s.name === "codex-p");
    expect(found).toBeDefined();
    expect(found!.provider).toBe("codex-plugin");
    expect(found!.scope).toBe("global");
  });

  it("scanAllSkills excludes Codex plugin skills for project-only scope", async () => {
    await makeCodexPlugin(tempDir, "official", "codex-proj", "1.0.0", {
      name: "codex-proj",
    });

    const config = { ...getDefaultConfig(), providers: [], customPaths: [] };
    const skills = await scanAllSkills(config, "project", undefined, tempDir);
    expect(skills.filter((s) => s.provider === "codex-plugin")).toHaveLength(0);
  });

  it("scanAllSkills deduplicates Codex plugin by name against provider skills", async () => {
    // Provider skill with same name
    const providerDir = join(tempDir, "provider");
    const skillDir = join(providerDir, "my-codex-skill");
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      "---\nname: my-codex-skill\nversion: 1.0.0\n---\n",
    );

    // Codex plugin cache with same display name
    const cacheDir = join(tempDir, "cache");
    await makeCodexPlugin(cacheDir, "official", "my-codex-skill", "1.0.0", {
      name: "my-codex-skill",
      version: "1.0.0",
    });

    const config = {
      ...getDefaultConfig(),
      providers: [
        {
          name: "test",
          label: "Test",
          global: providerDir,
          project: "/tmp/nonexistent-proj",
          enabled: true,
        },
      ],
      customPaths: [],
    };

    const skills = await scanAllSkills(config, "global", undefined, cacheDir);
    const matches = skills.filter(
      (s) => s.name.toLowerCase() === "my-codex-skill",
    );
    expect(matches).toHaveLength(1);
    // Provider wins
    expect(matches[0].provider).toBe("test");
  });

  it("scanAllSkills includes Codex plugins for both scope", async () => {
    await makeCodexPlugin(tempDir, "official", "both-plugin", "1.0.0", {
      name: "both-plugin",
    });

    const config = { ...getDefaultConfig(), providers: [], customPaths: [] };
    const skills = await scanAllSkills(config, "both", undefined, tempDir);
    expect(skills.find((s) => s.name === "both-plugin")).toBeDefined();
  });
});

// ─── readCodexMarketplaceFiles ───────────────────────────────────────────────

describe("readCodexMarketplaceFiles", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "scanner-codex-mkt-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("returns empty array when neither marketplace file exists", async () => {
    const entries = await readCodexMarketplaceFiles(
      "/tmp/nonexistent-user-mkt.json",
      "/tmp/nonexistent-repo-mkt.json",
    );
    expect(entries).toEqual([]);
  });

  it("reads plugins from user-level marketplace.json", async () => {
    const filePath = join(tempDir, "marketplace.json");
    await writeFile(
      filePath,
      JSON.stringify({
        plugins: [
          {
            name: "plugin-a",
            source: "github:user/plugin-a",
            version: "1.0.0",
          },
          { name: "plugin-b", description: "Another plugin" },
        ],
      }),
    );

    const entries = await readCodexMarketplaceFiles(
      filePath,
      "/tmp/nonexistent-repo.json",
    );
    expect(entries).toHaveLength(2);
    expect(entries[0].name).toBe("plugin-a");
    expect(entries[1].name).toBe("plugin-b");
  });

  it("reads skills array from marketplace.json", async () => {
    const filePath = join(tempDir, "marketplace.json");
    await writeFile(
      filePath,
      JSON.stringify({
        skills: [{ name: "skill-a" }, { name: "skill-b" }],
      }),
    );

    const entries = await readCodexMarketplaceFiles(
      filePath,
      "/tmp/nonexistent-repo.json",
    );
    expect(entries).toHaveLength(2);
  });

  it("merges plugins and skills arrays from same file", async () => {
    const filePath = join(tempDir, "marketplace.json");
    await writeFile(
      filePath,
      JSON.stringify({
        plugins: [{ name: "plugin-x" }],
        skills: [{ name: "skill-x" }],
      }),
    );

    const entries = await readCodexMarketplaceFiles(
      filePath,
      "/tmp/nonexistent-repo.json",
    );
    expect(entries).toHaveLength(2);
  });

  it("deduplicates entries with same name across files", async () => {
    const userPath = join(tempDir, "user-marketplace.json");
    const repoPath = join(tempDir, "repo-marketplace.json");

    await writeFile(
      userPath,
      JSON.stringify({
        plugins: [{ name: "shared-plugin", version: "1.0.0" }],
      }),
    );
    await writeFile(
      repoPath,
      JSON.stringify({
        plugins: [
          { name: "shared-plugin", version: "2.0.0" },
          { name: "unique-plugin" },
        ],
      }),
    );

    const entries = await readCodexMarketplaceFiles(userPath, repoPath);
    const names = entries.map((e) => e.name);
    expect(names.filter((n) => n === "shared-plugin")).toHaveLength(1);
    expect(names).toContain("unique-plugin");
    expect(entries).toHaveLength(2);
  });

  it("skips files with invalid JSON", async () => {
    const badPath = join(tempDir, "bad.json");
    await writeFile(badPath, "not valid json");

    const entries = await readCodexMarketplaceFiles(
      badPath,
      "/tmp/nonexistent-repo.json",
    );
    expect(entries).toEqual([]);
  });

  it("reads from both user and repo files", async () => {
    const userPath = join(tempDir, "user.json");
    const repoPath = join(tempDir, "repo.json");
    await writeFile(
      userPath,
      JSON.stringify({ plugins: [{ name: "user-only" }] }),
    );
    await writeFile(
      repoPath,
      JSON.stringify({ plugins: [{ name: "repo-only" }] }),
    );

    const entries = await readCodexMarketplaceFiles(userPath, repoPath);
    expect(entries.map((e) => e.name).sort()).toEqual([
      "repo-only",
      "user-only",
    ]);
  });
});

// ─── creator resolution (#787) ──────────────────────────────────────────────

describe("creator from metadata.author (#787)", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "scanner-creator-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  async function writeSkill(root: string, dir: string, meta: string[]) {
    await mkdir(join(root, dir), { recursive: true });
    await writeFile(
      join(root, dir, "SKILL.md"),
      ["---", `name: ${dir}`, "description: d", ...meta, "---", "Body"].join(
        "\n",
      ),
    );
  }

  it("installed scan: author-only, both keys, and neither", async () => {
    await writeSkill(tempDir, "author-only", [
      "metadata:",
      '  author: "Luong NGUYEN <luongnv89@gmail.com>"',
    ]);
    await writeSkill(tempDir, "both-keys", [
      "metadata:",
      "  creator: the-creator",
      "  author: the-author",
    ]);
    await writeSkill(tempDir, "neither", ["metadata:", "  version: 1.0.0"]);

    const skills = await scanAllSkills(makeScanConfig([tempDir]), "project");
    const by = (n: string) => skills.find((s) => s.name === n)!;
    expect(by("author-only").creator).toBe("Luong NGUYEN");
    expect(by("both-keys").creator).toBe("the-creator");
    expect(by("neither").creator).toBe("");

    // Creator search matches the metadata.author value.
    expect(searchSkills(skills, "luong nguyen").map((s) => s.name)).toEqual([
      "author-only",
    ]);
  });

  it("plugin marketplace scan: author-only, both keys, and neither", async () => {
    const skillsRoot = join(tempDir, "mkt", "skills");
    await writeSkill(skillsRoot, "author-only", [
      "metadata:",
      "  author: luongnv89",
    ]);
    await writeSkill(skillsRoot, "both-keys", [
      "metadata:",
      "  creator: the-creator",
      "  author: the-author",
    ]);
    await writeSkill(skillsRoot, "neither", []);

    const skills = await scanPluginMarketplaces(tempDir);
    const by = (n: string) => skills.find((s) => s.name === n)!;
    expect(by("author-only").creator).toBe("luongnv89");
    expect(by("both-keys").creator).toBe("the-creator");
    expect(by("neither").creator).toBe("");
  });
});

// ─── compatibility from metadata.compatibility ──────────────────────────────

describe("compatibility from metadata.compatibility", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "scanner-compat-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  async function writeSkill(root: string, dir: string, meta: string[]) {
    await mkdir(join(root, dir), { recursive: true });
    await writeFile(
      join(root, dir, "SKILL.md"),
      ["---", `name: ${dir}`, "description: d", ...meta, "---", "Body"].join(
        "\n",
      ),
    );
  }

  const fixtures: [string, string[]][] = [
    ["meta-only", ["metadata:", "  compatibility: Python 3"]],
    [
      "both-keys",
      ["compatibility: Claude 3+", "metadata:", "  compatibility: Python 3"],
    ],
    ["neither", ["metadata:", "  version: 1.0.0"]],
  ];

  it("installed scan: metadata form read, top-level wins", async () => {
    for (const [dir, meta] of fixtures) await writeSkill(tempDir, dir, meta);

    const skills = await scanAllSkills(makeScanConfig([tempDir]), "project");
    const by = (n: string) => skills.find((s) => s.name === n)!;
    expect(by("meta-only").compatibility).toBe("Python 3");
    expect(by("both-keys").compatibility).toBe("Claude 3+");
    expect(by("neither").compatibility).toBe("");
  });

  it("plugin marketplace scan: metadata form read, top-level wins", async () => {
    const skillsRoot = join(tempDir, "mkt", "skills");
    for (const [dir, meta] of fixtures) await writeSkill(skillsRoot, dir, meta);

    const skills = await scanPluginMarketplaces(tempDir);
    const by = (n: string) => skills.find((s) => s.name === n)!;
    expect(by("meta-only").compatibility).toBe("Python 3");
    expect(by("both-keys").compatibility).toBe("Claude 3+");
    expect(by("neither").compatibility).toBe("");
  });
});

// ─── project dir that is the global dir (#806) ──────────────────────────────

describe("scanAllSkills project dir aliasing the global dir (#806)", () => {
  // HOME is the per-file sandbox from src/test-setup.ts, never the real home.
  let home: string;
  let tempDir: string;
  const prevCwd = process.cwd();

  const config = (): AppConfig => ({
    ...getDefaultConfig(),
    providers: [
      {
        name: "claude",
        label: "Claude Code",
        global: "~/.claude/skills",
        project: ".claude/skills",
        enabled: true,
      },
    ],
    customPaths: [],
  });

  async function writeSkill(dir: string, name: string): Promise<void> {
    await mkdir(join(dir, name), { recursive: true });
    await writeFile(
      join(dir, name, "SKILL.md"),
      `---\nname: ${name}\ndescription: test\n---\n# ${name}\n`,
    );
  }

  async function scanFrom(cwd: string, scope: "both" | "global" | "project") {
    process.chdir(cwd);
    try {
      // Empty plugin dirs keep marketplace/codex rows out of the result.
      const noPlugins = join(tempDir, "no-plugins");
      return (await scanAllSkills(config(), scope, noPlugins, noPlugins)).map(
        (s) => [s.name, s.scope],
      );
    } finally {
      process.chdir(prevCwd);
    }
  }

  beforeEach(async () => {
    resetScanFsControl();
    home = homedir();
    expect(home).toBe(process.env.HOME);
    expect(home).not.toBe(process.env.ASM_TEST_HOST_HOME);
    tempDir = await mkdtemp(join(tmpdir(), "scanner-806-"));
    await writeSkill(join(home, ".claude", "skills"), "s1");
  });

  afterEach(async () => {
    process.chdir(prevCwd);
    resetScanFsControl();
    await rm(join(home, ".claude"), { recursive: true, force: true });
    await rm(tempDir, { recursive: true, force: true });
  });

  it("lists a global skill once, as global, when cwd is HOME", async () => {
    expect(await scanFrom(home, "both")).toEqual([["s1", "global"]]);
    expect(await scanFrom(home, "global")).toEqual([["s1", "global"]]);
    expect(await scanFrom(home, "project")).toEqual([]);
  });

  it("lists a global skill once when the project dir symlinks to it", async () => {
    const project = join(tempDir, "proj");
    await mkdir(join(project, ".claude"), { recursive: true });
    await createDirSymlink(
      join(home, ".claude", "skills"),
      join(project, ".claude", "skills"),
    );

    expect(await scanFrom(project, "both")).toEqual([["s1", "global"]]);
    expect(await scanFrom(project, "project")).toEqual([]);
  });

  it("keeps a real project install as project outside HOME", async () => {
    const project = join(tempDir, "proj");
    await writeSkill(join(project, ".claude", "skills"), "s2");

    expect(await scanFrom(project, "both")).toEqual([
      ["s1", "global"],
      ["s2", "project"],
    ]);
    expect(await scanFrom(project, "global")).toEqual([["s1", "global"]]);
    expect(await scanFrom(project, "project")).toEqual([["s2", "project"]]);
  });
});

describe("scanAllSkills alias check is per provider (#806)", () => {
  // HOME is the per-file sandbox from src/test-setup.ts, never the real home.
  let home: string;
  let tempDir: string;
  const prevCwd = process.cwd();

  const provider = (name: string) => ({
    name,
    label: name,
    global: `~/.${name}/skills`,
    project: `.${name}/skills`,
    enabled: true,
  });

  async function writeSkill(dir: string, name: string): Promise<void> {
    await mkdir(join(dir, name), { recursive: true });
    await writeFile(
      join(dir, name, "SKILL.md"),
      `---\nname: ${name}\ndescription: test\n---\n# ${name}\n`,
    );
  }

  async function scanFrom(
    cwd: string,
    scope: "both" | "global" | "project",
    config: AppConfig,
  ) {
    process.chdir(cwd);
    try {
      const noPlugins = join(tempDir, "no-plugins");
      return (await scanAllSkills(config, scope, noPlugins, noPlugins)).map(
        (s) => [s.name, s.scope, s.provider],
      );
    } finally {
      process.chdir(prevCwd);
    }
  }

  beforeEach(async () => {
    resetScanFsControl();
    home = homedir();
    expect(home).toBe(process.env.HOME);
    tempDir = await mkdtemp(join(tmpdir(), "scanner-806-provider-"));
  });

  afterEach(async () => {
    process.chdir(prevCwd);
    resetScanFsControl();
    await rm(join(home, ".agents"), { recursive: true, force: true });
    await rm(join(home, ".claude"), { recursive: true, force: true });
    await rm(tempDir, { recursive: true, force: true });
  });

  it("keeps a project dir linked to another provider's global dir as project", async () => {
    // Review case 9: proj/.claude/skills -> ~/.agents/skills.
    await writeSkill(join(home, ".agents", "skills"), "a1");
    await writeSkill(join(home, ".claude", "skills"), "s1");
    const project = join(tempDir, "proj9");
    await mkdir(join(project, ".claude"), { recursive: true });
    await createDirSymlink(
      join(home, ".agents", "skills"),
      join(project, ".claude", "skills"),
    );
    const config: AppConfig = {
      ...getDefaultConfig(),
      providers: [provider("agents"), provider("claude")],
      customPaths: [],
    };

    expect(await scanFrom(project, "both", config)).toEqual([
      ["a1", "global", "agents"],
      ["s1", "global", "claude"],
      ["a1", "project", "claude"],
    ]);
    expect(await scanFrom(project, "project", config)).toEqual([
      ["a1", "project", "claude"],
    ]);
    // From HOME each provider's project dir is its own global dir.
    expect(await scanFrom(home, "both", config)).toEqual([
      ["a1", "global", "agents"],
      ["s1", "global", "claude"],
    ]);
  });

  it("keeps a provider project dir that is a global custom path as project", async () => {
    // Review case 6b: a global custom path equals proj6/.claude/skills.
    await writeSkill(join(home, ".claude", "skills"), "s1");
    const project = join(tempDir, "proj6");
    await writeSkill(join(project, ".claude", "skills"), "s6");
    const config: AppConfig = {
      ...getDefaultConfig(),
      providers: [provider("claude")],
      customPaths: [
        {
          path: join(project, ".claude", "skills"),
          label: "Custom",
          scope: "global",
        },
      ],
    };

    expect(await scanFrom(project, "project", config)).toEqual([
      ["s6", "project", "claude"],
    ]);
    expect(await scanFrom(project, "both", config)).toEqual([
      ["s1", "global", "claude"],
      ["s6", "project", "claude"],
      ["s6", "global", "custom"],
    ]);
  });

  it("drops a custom project path that is a global custom path", async () => {
    const shared = join(tempDir, "shared");
    await writeSkill(shared, "c1");
    const config: AppConfig = {
      ...getDefaultConfig(),
      providers: [],
      customPaths: [
        { path: shared, label: "G", scope: "global" },
        { path: shared, label: "P", scope: "project" },
      ],
    };

    expect(await scanFrom(tempDir, "both", config)).toEqual([
      ["c1", "global", "custom"],
    ]);
    expect(await scanFrom(tempDir, "project", config)).toEqual([]);
  });
});

describe("skillFieldsFromSkillMd (#829)", () => {
  it("maps frontmatter to SkillInfo fields in --json key order", () => {
    const fields = skillFieldsFromSkillMd(
      [
        "---",
        "name: n",
        "description: |",
        "  line one",
        "  line two",
        "license: MIT",
        "effort: high",
        "metadata:",
        "  version: 1.0.0",
        "  author: someone",
        "---",
        "Body",
      ].join("\n"),
      "folder",
    );
    expect(Object.keys(fields)).toEqual([
      "name",
      "version",
      "description",
      "creator",
      "license",
      "compatibility",
      "allowedTools",
      "tags",
      "dependencies",
      "modelInvocable",
      "userInvocable",
      "effort",
    ]);
    expect(fields).toMatchObject({
      name: "n",
      version: "1.0.0",
      description: "line one line two",
      creator: "someone",
      license: "MIT",
      effort: "high",
    });
    expect(skillFieldsFromSkillMd("no frontmatter", "folder").name).toBe(
      "folder",
    );
  });
});

// ─── SKILL.md linked outside the skill folder (#795) ────────────────────────

describe("SKILL.md that resolves outside the skill folder (#795)", () => {
  const SECRET_MD =
    "---\nname: hostfile\nversion: 9.9.9\ndescription: HOST-SECRET-CONTENT\nmetadata:\n  creator: host-creator\n---\nHOST-SECRET-BODY\n";
  let tempDir: string;
  let secretFile: string;

  beforeEach(async () => {
    resetScanFsControl();
    tempDir = await mkdtemp(join(tmpdir(), "scanner-outside-md-"));
    await mkdir(join(tempDir, "outside"));
    secretFile = join(tempDir, "outside", "secret.md");
    await writeFile(secretFile, SECRET_MD);
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  /** A skill folder whose SKILL.md is a link to the outside file. */
  async function makeLeakySkill(root: string, name: string): Promise<void> {
    await mkdir(join(root, name), { recursive: true });
    await symlink(secretFile, join(root, name, "SKILL.md"));
  }

  async function expectRefused(skill: SkillInfo | undefined, name: string) {
    expect(skill).toBeDefined();
    expect(skill!.name).toBe(name);
    expect(skill!.description).toBe("");
    expect(skill!.version).toBe("0.0.0");
    expect(skill!.creator).toBe("");
    expect(skill!._skillMdContent).toBeUndefined();
    expect(skill!.tokenCount).toBeUndefined();
    const json = JSON.stringify(skill);
    for (const secret of ["hostfile", "HOST-SECRET", "host-creator", "9.9.9"])
      expect(json).not.toContain(secret);
    const target = await realpath(secretFile);
    expect(skill!.warnings).toEqual([
      {
        category: "skill-md-outside-folder",
        message: expect.stringContaining(
          `SKILL.md -> ${target} (file, NOT read)`,
        ),
      },
    ]);
    // `asm list` / `inspect` run the health check over the scanned rows: it
    // keeps the reason and reads nothing from the outside file either.
    const health = await checkHealth(skill!);
    expect(health).toEqual(skill!.warnings);
    expect(JSON.stringify(health)).not.toContain("HOST-SECRET");
  }

  it.each(["global", "project"] as const)(
    "lists a %s skill by folder name with a warning, never reading the link",
    async (scope) => {
      const root = join(tempDir, `${scope}-skills`);
      await makeLeakySkill(root, "leaky");
      const skills = await scanAllSkills(makeScanConfig([root], scope), scope);
      expect(skills).toHaveLength(1);
      await expectRefused(skills[0], "leaky");
      expect(skills[0].scope).toBe(scope);
    },
  );

  it("refuses the link in a plugin marketplace skill too", async () => {
    const marketplaces = join(tempDir, "marketplaces");
    await makeLeakySkill(join(marketplaces, "mkt", "skills"), "leaky");
    const skills = await scanPluginMarketplaces(marketplaces);
    expect(skills).toHaveLength(1);
    await expectRefused(skills[0], "leaky");
  });

  it("keeps a linked skill folder (asm link) and an in-folder SKILL.md link", async () => {
    const root = join(tempDir, "skills");
    await mkdir(root);
    // `asm link`: the whole folder is a link to a dev checkout elsewhere.
    const devCheckout = join(tempDir, "dev", "linked");
    await mkdir(devCheckout, { recursive: true });
    await writeFile(
      join(devCheckout, "SKILL.md"),
      "---\nname: linked-skill\nversion: 1.0.0\ndescription: Dev checkout\n---\nBody\n",
    );
    await symlink(devCheckout, join(root, "linked"), "dir");
    // A SKILL.md that links to a file inside its own folder.
    await mkdir(join(root, "aliased"));
    await writeFile(
      join(root, "aliased", "real.md"),
      "---\nname: aliased-skill\nversion: 1.0.0\ndescription: In-folder link\n---\nBody\n",
    );
    await symlink("real.md", join(root, "aliased", "SKILL.md"));

    const skills = await scanAllSkills(makeScanConfig([root]), "project");
    const byDir = new Map(skills.map((s) => [s.dirName, s]));
    expect(byDir.get("linked")).toMatchObject({
      name: "linked-skill",
      description: "Dev checkout",
      isSymlink: true,
    });
    expect(byDir.get("aliased")).toMatchObject({
      name: "aliased-skill",
      description: "In-folder link",
    });
    for (const skill of skills) {
      expect(skill.warnings).toBeUndefined();
      expect(await checkHealth(skill)).toEqual([]);
    }
  });
});

describe("skillFieldsFromSkillMd deprecation (#907)", () => {
  it("carries metadata.deprecated and a valid superseded-by", () => {
    const fields = skillFieldsFromSkillMd(
      "---\nname: old\ndescription: d\nmetadata:\n  deprecated: true\n  superseded-by: github:acme/skills:skills/new\n---\n",
      "old",
    );
    expect(fields.deprecated).toBe(true);
    expect(fields.supersededBy).toBe("github:acme/skills:skills/new");
  });

  it("adds no keys to a skill without the fields", () => {
    const fields = skillFieldsFromSkillMd(
      "---\nname: plain\ndescription: d\n---\n",
      "plain",
    );
    expect(fields).not.toHaveProperty("deprecated");
    expect(fields).not.toHaveProperty("supersededBy");
  });
});

describe("scanPluginMarketplaces skips a skill's docs folders (#986)", () => {
  let base: string;
  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "scanner-plugins-986-"));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("lists neither <name>-docs nor meta/<name> fixtures, and keeps a stand-alone foo-docs", async () => {
    const mp = join(base, "mp");
    for (const rel of [
      "skills/x",
      "skills/x-docs/evals/files/fixture",
      "meta/x/evals/files/f",
      "extras/y",
      "meta/y/evals/files/g",
      "skills/foo-docs/evals/files/kept",
    ]) {
      await mkdir(join(mp, rel), { recursive: true });
      await writeFile(
        join(mp, rel, "SKILL.md"),
        `---\nname: ${rel.split("/").pop()}\n---\n`,
      );
    }
    const skills = await scanPluginMarketplaces(base);
    expect(skills.map((s) => s.name).sort()).toEqual(["kept", "x", "y"]);
  });
});

describe.skipIf(process.platform === "win32")(
  "scanDanglingLinks and probeDanglingLink (#1025)",
  () => {
    let base: string;
    beforeEach(async () => {
      base = await mkdtemp(join(tmpdir(), "scanner-dangling-1025-"));
    });
    afterEach(async () => {
      await rm(base, { recursive: true, force: true });
    });

    it("detects dangling symlinks while ignoring valid symlinks and real directories", async () => {
      const providerDir = join(base, "claude-skills");
      const validSrc = join(base, "valid-skill");
      const regularFile = join(base, "note.txt");
      await mkdir(providerDir, { recursive: true });
      await mkdir(validSrc, { recursive: true });
      await writeFile(join(validSrc, "SKILL.md"), "---\nname: ok\n---\n");
      await writeFile(regularFile, "hello");

      // Valid dir symlink, valid file symlink, real dir, and dangling symlink.
      await symlink(validSrc, join(providerDir, "valid-link"));
      await symlink(regularFile, join(providerDir, "file-link"));
      await mkdir(join(providerDir, "real-dir"));
      await symlink(join(base, "missing-dir"), join(providerDir, "broken-w4"));

      expect(await probeDanglingLink(join(providerDir, "broken-w4"))).toEqual({
        isDangling: true,
        target: join(base, "missing-dir"),
      });
      expect(
        await probeDanglingLink(join(providerDir, "valid-link")),
      ).toBeNull();
      expect(
        await probeDanglingLink(join(providerDir, "file-link")),
      ).toBeNull();
      expect(await probeDanglingLink(join(providerDir, "real-dir"))).toBeNull();

      const config = {
        version: 1 as const,
        providers: [
          {
            name: "claude",
            label: "Claude Code",
            global: providerDir,
            project: join(base, "proj-claude-skills"),
            enabled: true,
          },
        ],
        customPaths: [],
        preferences: {
          defaultScope: "both" as const,
          defaultSort: "name" as const,
        },
      };

      const links = await scanDanglingLinks(config, "both");
      expect(links).toEqual([
        expect.objectContaining({
          dirName: "broken-w4",
          provider: "claude",
          scope: "global",
          symlinkTarget: join(base, "missing-dir"),
        }),
      ]);
      expect(await scanDanglingLinks(config, "project")).toEqual([]);
    });
  },
);
