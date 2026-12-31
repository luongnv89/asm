import { createDirSymlink } from "./utils/fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ─── Module mocks for EXDEV cp fallback test (issue #283) ────────────────────
// `vi.mock` is hoisted and file-level, so route through `vi.hoisted` so we can
// swap rename/cp behaviour per test. All other tests fall through to the real
// implementations.
const fspMocks = vi.hoisted(() => ({
  renameOverride: null as null | ((...args: any[]) => Promise<void>),
  cpOverride: null as null | ((...args: any[]) => Promise<void>),
  unlinkFailsFor: null as null | string,
}));
vi.mock("fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs/promises")>();
  return {
    ...actual,
    rename: (...args: Parameters<typeof actual.rename>) =>
      fspMocks.renameOverride
        ? fspMocks.renameOverride(...args)
        : actual.rename(...args),
    cp: (...args: Parameters<typeof actual.cp>) =>
      fspMocks.cpOverride ? fspMocks.cpOverride(...args) : actual.cp(...args),
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      if (fspMocks.unlinkFailsFor === args[0])
        throw Object.assign(new Error("permission denied"), { code: "EACCES" });
      return actual.unlink(...args);
    },
  };
});

import {
  buildRemovalPlan,
  buildFullRemovalPlan,
  executeRemoval,
  getExistingTargets,
  findRelocationTarget,
  buildRelocationInfo,
  cleanEmptyParentDirs,
  findRemovalRefusals,
} from "./uninstaller";
import type {
  SkillInfo,
  AppConfig,
  RemovalPlan,
  RelocationInfo,
} from "./utils/types";
import { homedir, tmpdir } from "os";
import { resolve, join, relative, dirname } from "path";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readlink,
  lstat,
  realpath,
  rm,
  readdir,
  rename,
  symlink,
} from "fs/promises";

const HOME = homedir();

function makeConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    version: 1,
    providers: [
      {
        name: "claude",
        label: "Claude Code",
        global: "~/.claude/skills",
        project: ".claude/skills",
        enabled: true,
      },
      {
        name: "codex",
        label: "Codex",
        global: "~/.codex/skills",
        project: ".codex/skills",
        enabled: true,
      },
    ],
    customPaths: [],
    preferences: { defaultScope: "both", defaultSort: "name" },
    ...overrides,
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
    path: `${HOME}/.claude/skills/test-skill`,
    originalPath: `${HOME}/.claude/skills/test-skill`,
    location: "global-claude",
    scope: "global",
    provider: "claude",
    providerLabel: "Claude Code",
    isSymlink: false,
    symlinkTarget: null,
    realPath: `${HOME}/.claude/skills/test-skill`,
    fileCount: 3,
    effort: undefined,
    ...overrides,
  };
}

describe("buildRemovalPlan", () => {
  it("includes the skill directory for global skill", () => {
    const skill = makeSkill();
    const config = makeConfig();
    const plan = buildRemovalPlan(skill, config);

    expect(plan.directories).toHaveLength(1);
    expect(plan.directories[0].path).toBe(skill.originalPath);
    expect(plan.directories[0].isSymlink).toBe(false);
  });

  it("marks symlink directory correctly", () => {
    const skill = makeSkill({ isSymlink: true });
    const config = makeConfig();
    const plan = buildRemovalPlan(skill, config);

    expect(plan.directories[0].isSymlink).toBe(true);
  });

  it("generates rule files for project-scoped skill", () => {
    const skill = makeSkill({
      scope: "project",
      dirName: "my-skill",
      originalPath: ".claude/skills/my-skill",
    });
    const config = makeConfig();
    const plan = buildRemovalPlan(skill, config);

    expect(plan.ruleFiles).toHaveLength(3);
    expect(plan.ruleFiles).toContain(
      resolve(".cursor", "rules", "my-skill.mdc"),
    );
    expect(plan.ruleFiles).toContain(
      resolve(".windsurf", "rules", "my-skill.md"),
    );
    expect(plan.ruleFiles).toContain(
      resolve(".github", "instructions", "my-skill.instructions.md"),
    );
  });

  it("does not generate rule files for global-scoped skill", () => {
    const skill = makeSkill({ scope: "global" });
    const config = makeConfig();
    const plan = buildRemovalPlan(skill, config);
    expect(plan.ruleFiles).toHaveLength(0);
  });

  it("adds AGENTS.md blocks for project-scoped skill", () => {
    const skill = makeSkill({
      scope: "project",
      dirName: "test-skill",
      originalPath: ".claude/skills/test-skill",
    });
    const config = makeConfig();
    const plan = buildRemovalPlan(skill, config);

    expect(plan.agentsBlocks).toHaveLength(1);
    expect(plan.agentsBlocks[0].file).toBe(resolve("AGENTS.md"));
    expect(plan.agentsBlocks[0].skillName).toBe("test-skill");
  });

  it("adds AGENTS.md blocks for all enabled providers on global skill", () => {
    const skill = makeSkill({ scope: "global" });
    const config = makeConfig();
    const plan = buildRemovalPlan(skill, config);

    // 2 enabled providers + possibly codex AGENTS.md dedup
    expect(plan.agentsBlocks.length).toBeGreaterThanOrEqual(2);
  });

  it("skips disabled providers in global AGENTS.md blocks", () => {
    const skill = makeSkill({ scope: "global" });
    const config = makeConfig({
      providers: [
        {
          name: "claude",
          label: "Claude Code",
          global: "~/.claude/skills",
          project: ".claude/skills",
          enabled: true,
        },
        {
          name: "codex",
          label: "Codex",
          global: "~/.codex/skills",
          project: ".codex/skills",
          enabled: false,
        },
      ],
    });
    const plan = buildRemovalPlan(skill, config);

    // Only claude provider enabled + codex AGENTS.md fallback
    const claudeBlock = plan.agentsBlocks.find((b) =>
      b.file.includes(".claude"),
    );
    expect(claudeBlock).toBeDefined();
  });

  it("avoids duplicate codex AGENTS.md entry", () => {
    const skill = makeSkill({ scope: "global" });
    const config = makeConfig();
    const plan = buildRemovalPlan(skill, config);

    const codexBlocks = plan.agentsBlocks.filter((b) =>
      b.file.includes(".codex"),
    );
    // Should not have duplicates for the same file+skillName
    const unique = new Set(codexBlocks.map((b) => b.file));
    expect(codexBlocks.length).toBe(unique.size);
  });
});

describe("buildFullRemovalPlan", () => {
  it("returns empty plan when no matching skills", () => {
    const config = makeConfig();
    const plan = buildFullRemovalPlan("nonexistent", [], config);
    expect(plan.directories).toHaveLength(0);
    expect(plan.ruleFiles).toHaveLength(0);
    expect(plan.agentsBlocks).toHaveLength(0);
  });

  it("combines plans for multiple matching skills (same dirName)", () => {
    const config = makeConfig();
    const skills = [
      makeSkill({
        dirName: "shared-skill",
        scope: "global",
        originalPath: `${HOME}/.claude/skills/shared-skill`,
      }),
      makeSkill({
        dirName: "shared-skill",
        scope: "project",
        originalPath: ".codex/skills/shared-skill",
      }),
    ];

    const plan = buildFullRemovalPlan("shared-skill", skills, config);
    expect(plan.directories).toHaveLength(2);
  });

  it("deduplicates directories with the same path", () => {
    const config = makeConfig();
    const samePath = `${HOME}/.claude/skills/dup-skill`;
    const skills = [
      makeSkill({
        dirName: "dup-skill",
        originalPath: samePath,
        scope: "global",
      }),
      makeSkill({
        dirName: "dup-skill",
        originalPath: samePath,
        scope: "global",
      }),
    ];

    const plan = buildFullRemovalPlan("dup-skill", skills, config);
    expect(plan.directories).toHaveLength(1);
  });

  it("deduplicates rule files", () => {
    const config = makeConfig();
    const skills = [
      makeSkill({
        dirName: "dup-skill",
        scope: "project",
        originalPath: ".claude/skills/dup-skill",
      }),
      makeSkill({
        dirName: "dup-skill",
        scope: "project",
        originalPath: ".codex/skills/dup-skill",
      }),
    ];

    const plan = buildFullRemovalPlan("dup-skill", skills, config);
    // Rule files are resolved identically for project skills with same dirName
    const uniqueRules = new Set(plan.ruleFiles);
    expect(plan.ruleFiles.length).toBe(uniqueRules.size);
  });

  it("deduplicates AGENTS.md blocks with same file+skillName", () => {
    const config = makeConfig();
    const skills = [
      makeSkill({
        dirName: "dup-skill",
        scope: "project",
        originalPath: ".claude/skills/dup-skill",
      }),
      makeSkill({
        dirName: "dup-skill",
        scope: "project",
        originalPath: ".codex/skills/dup-skill",
      }),
    ];

    const plan = buildFullRemovalPlan("dup-skill", skills, config);
    const blockKeys = plan.agentsBlocks.map((b) => `${b.file}::${b.skillName}`);
    const uniqueKeys = new Set(blockKeys);
    expect(blockKeys.length).toBe(uniqueKeys.size);
  });

  it("ignores skills with different dirName", () => {
    const config = makeConfig();
    const skills = [
      makeSkill({ dirName: "target-skill", scope: "global" }),
      makeSkill({ dirName: "other-skill", scope: "global" }),
    ];

    const plan = buildFullRemovalPlan("target-skill", skills, config);
    expect(plan.directories).toHaveLength(1);
    expect(plan.directories[0].path).toContain("test-skill"); // from makeSkill default originalPath
  });
});

describe("executeRemoval with symlinkTo", () => {
  it("creates symlink to kept instance after removing directory", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-test-"));
    try {
      const keptDir = join(base, "provider-a", "my-skill");
      const dupDir = join(base, "provider-b", "my-skill");
      await mkdir(keptDir, { recursive: true });
      await mkdir(dupDir, { recursive: true });
      await writeFile(join(keptDir, "SKILL.md"), "kept");
      await writeFile(join(dupDir, "SKILL.md"), "dup");

      const plan: RemovalPlan = {
        directories: [{ path: dupDir, isSymlink: false }],
        ruleFiles: [],
        agentsBlocks: [],
      };

      const log = await executeRemoval(plan, keptDir);

      // dupDir should now be a symlink
      const stats = await lstat(dupDir);
      expect(stats.isSymbolicLink()).toBe(true);

      // Should point to the kept directory. POSIX stores a relative target;
      // Windows uses a junction, whose target is always absolute (see
      // createDirSymlink), so only the resolved location is comparable there.
      const target = await readlink(dupDir);
      const linkDir = join(base, "provider-b");
      expect(resolve(linkDir, target)).toBe(resolve(keptDir));
      if (process.platform !== "win32") {
        expect(target).toBe(relative(linkDir, keptDir));
      }

      // Should resolve to the kept directory
      const resolved = await realpath(dupDir);
      const expectedReal = await realpath(keptDir);
      expect(resolved).toBe(expectedReal);

      expect(log).toContain(`Removed directory: ${dupDir}`);
      expect(log.some((l) => l.startsWith("Created symlink:"))).toBe(true);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("re-points existing symlink to kept instance", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-test-"));
    try {
      const keptDir = join(base, "kept");
      const oldTarget = join(base, "old");
      const dupLink = join(base, "dup-link");
      await mkdir(keptDir, { recursive: true });
      await mkdir(oldTarget, { recursive: true });
      await createDirSymlink(oldTarget, dupLink);

      const plan: RemovalPlan = {
        directories: [{ path: dupLink, isSymlink: true }],
        ruleFiles: [],
        agentsBlocks: [],
      };

      await executeRemoval(plan, keptDir);

      const stats = await lstat(dupLink);
      expect(stats.isSymbolicLink()).toBe(true);
      const resolved = await realpath(dupLink);
      const expectedReal = await realpath(keptDir);
      expect(resolved).toBe(expectedReal);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("does NOT create symlink when symlinkTo is not provided", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-test-"));
    try {
      const dupDir = join(base, "my-skill");
      await mkdir(dupDir, { recursive: true });

      const plan: RemovalPlan = {
        directories: [{ path: dupDir, isSymlink: false }],
        ruleFiles: [],
        agentsBlocks: [],
      };

      await executeRemoval(plan);

      // dupDir should not exist at all
      try {
        await lstat(dupDir);
        throw new Error("should not exist");
      } catch (err: any) {
        expect(err.code).toBe("ENOENT");
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("does not delete a directory whose resolved path matches symlinkTo", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-test-samepath-"));
    try {
      const keptDir = join(base, "skill");
      await mkdir(keptDir, { recursive: true });
      await writeFile(join(keptDir, "SKILL.md"), "kept");

      const plan: RemovalPlan = {
        directories: [{ path: keptDir, isSymlink: false }],
        ruleFiles: [],
        agentsBlocks: [],
      };

      const log = await executeRemoval(plan, keptDir);

      const stats = await lstat(keptDir);
      expect(stats.isDirectory()).toBe(true);
      const content = await readFile(join(keptDir, "SKILL.md"), "utf-8");
      expect(content).toBe("kept");
      expect(log.some((l) => /skipped same-path/i.test(l))).toBe(true);
      expect(log.some((l) => l.startsWith("Removed directory:"))).toBe(false);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("does not delete when symlinkTo is the same path via a different string", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-test-samepath-resolve-"));
    try {
      const keptDir = join(base, "skill");
      await mkdir(keptDir, { recursive: true });
      await writeFile(join(keptDir, "SKILL.md"), "kept");

      const aliased = join(base, ".", "skill");
      const plan: RemovalPlan = {
        directories: [{ path: aliased, isSymlink: false }],
        ruleFiles: [],
        agentsBlocks: [],
      };

      const log = await executeRemoval(plan, keptDir);

      const stats = await lstat(keptDir);
      expect(stats.isDirectory()).toBe(true);
      expect(log.some((l) => /skipped same-path/i.test(l))).toBe(true);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

// ─── executeRemoval with rule files and AGENTS.md ────────────────────────────

describe("executeRemoval with rule files", () => {
  it("removes existing rule files", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-uninstall-rules-"));
    try {
      const ruleFile = join(base, "my-skill.mdc");
      await writeFile(ruleFile, "rule content");

      const plan: RemovalPlan = {
        directories: [],
        ruleFiles: [ruleFile],
        agentsBlocks: [],
      };

      const log = await executeRemoval(plan);
      expect(log.some((l) => l.includes("Removed rule file"))).toBe(true);

      try {
        await lstat(ruleFile);
        throw new Error("should not exist");
      } catch (err: any) {
        expect(err.code).toBe("ENOENT");
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("skips non-existent rule files without error", async () => {
    const plan: RemovalPlan = {
      directories: [],
      ruleFiles: ["/tmp/nonexistent-rule-xyz.mdc"],
      agentsBlocks: [],
    };

    const log = await executeRemoval(plan);
    // No "Removed rule file" entry since file doesn't exist
    expect(log.every((l) => !l.includes("Removed rule file"))).toBe(true);
  });
});

describe("executeRemoval with AGENTS.md blocks", () => {
  it("removes a skill block from AGENTS.md", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-agents-md-"));
    try {
      const agentsMdPath = join(base, "AGENTS.md");
      const content = [
        "# Agents",
        "",
        "<!-- agent-skill-manager: my-skill -->",
        "Some skill content here",
        "<!-- /agent-skill-manager: my-skill -->",
        "",
        "Other content",
      ].join("\n");
      await writeFile(agentsMdPath, content, "utf-8");

      const plan: RemovalPlan = {
        directories: [],
        ruleFiles: [],
        agentsBlocks: [{ file: agentsMdPath, skillName: "my-skill" }],
      };

      await executeRemoval(plan);

      const { readFile } = await import("fs/promises");
      const updated = await readFile(agentsMdPath, "utf-8");
      expect(updated).not.toContain("agent-skill-manager: my-skill");
      expect(updated).toContain("Other content");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("removes old marker format (pskills) blocks", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-agents-md-old-"));
    try {
      const agentsMdPath = join(base, "AGENTS.md");
      const content = [
        "# Agents",
        "",
        "<!-- pskills: old-skill -->",
        "Old skill content",
        "<!-- /pskills: old-skill -->",
        "",
        "Keep this",
      ].join("\n");
      await writeFile(agentsMdPath, content, "utf-8");

      const plan: RemovalPlan = {
        directories: [],
        ruleFiles: [],
        agentsBlocks: [{ file: agentsMdPath, skillName: "old-skill" }],
      };

      await executeRemoval(plan);

      const { readFile } = await import("fs/promises");
      const updated = await readFile(agentsMdPath, "utf-8");
      expect(updated).not.toContain("pskills: old-skill");
      expect(updated).toContain("Keep this");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("handles non-existent AGENTS.md gracefully", async () => {
    const plan: RemovalPlan = {
      directories: [],
      ruleFiles: [],
      agentsBlocks: [
        {
          file: "/tmp/nonexistent-agents-md-xyz/AGENTS.md",
          skillName: "test",
        },
      ],
    };

    const log = await executeRemoval(plan);
    // Should not throw; nothing was cleaned, so nothing is logged (#1061)
    expect(log).toEqual([]);
  });

  it("logs a cleaned block only for the file that held it (#1061)", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-agents-md-log-"));
    try {
      const withBlock = join(base, "with", "AGENTS.md");
      const withoutBlock = join(base, "without", "AGENTS.md");
      const missing = join(base, "missing", "AGENTS.md");
      await mkdir(dirname(withBlock));
      await mkdir(dirname(withoutBlock));
      await writeFile(
        withBlock,
        "# Agents\n<!-- agent-skill-manager: x -->\nBlock\n<!-- /agent-skill-manager: x -->\n",
      );
      await writeFile(withoutBlock, "# Agents\n");

      const log = await executeRemoval({
        directories: [],
        ruleFiles: [],
        agentsBlocks: [missing, withoutBlock, withBlock].map((file) => ({
          file,
          skillName: "x",
        })),
      });

      expect(log).toEqual([`Cleaned AGENTS.md block in: ${withBlock}`]);
      expect(await readFile(withBlock, "utf-8")).not.toContain("Block");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("does not rewrite AGENTS.md when no marker for the skill is present", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-agents-md-mtime-"));
    try {
      const agentsMdPath = join(base, "AGENTS.md");
      const content = [
        "# Agents",
        "",
        "<!-- agent-skill-manager: other-skill -->",
        "Block for a different skill",
        "<!-- /agent-skill-manager: other-skill -->",
        "",
      ].join("\n");
      await writeFile(agentsMdPath, content, "utf-8");
      const beforeMtime = (await lstat(agentsMdPath)).mtimeMs;

      // Wait briefly so any rewrite would produce a measurably newer mtime
      await new Promise((r) => setTimeout(r, 20));

      const plan: RemovalPlan = {
        directories: [],
        ruleFiles: [],
        agentsBlocks: [{ file: agentsMdPath, skillName: "missing-skill" }],
      };

      await executeRemoval(plan);

      const afterMtime = (await lstat(agentsMdPath)).mtimeMs;
      expect(afterMtime).toBe(beforeMtime);

      // Content is byte-for-byte unchanged
      const { readFile } = await import("fs/promises");
      const after = await readFile(agentsMdPath, "utf-8");
      expect(after).toBe(content);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

// ─── getExistingTargets ─────────────────────────────────────────────────────

describe("getExistingTargets", () => {
  it("returns existing directories with type label", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-existing-"));
    try {
      const dir = join(base, "my-skill");
      await mkdir(dir);

      const plan: RemovalPlan = {
        directories: [{ path: dir, isSymlink: false }],
        ruleFiles: [],
        agentsBlocks: [],
      };

      const targets = await getExistingTargets(plan);
      expect(
        targets.some((t) => t.includes(dir) && t.includes("directory")),
      ).toBe(true);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("identifies symlinks with type label", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-existing-sym-"));
    try {
      const realDir = join(base, "real");
      const linkDir = join(base, "link");
      await mkdir(realDir);
      await createDirSymlink(realDir, linkDir);

      const plan: RemovalPlan = {
        directories: [{ path: linkDir, isSymlink: true }],
        ruleFiles: [],
        agentsBlocks: [],
      };

      const targets = await getExistingTargets(plan);
      expect(
        targets.some((t) => t.includes(linkDir) && t.includes("symlink")),
      ).toBe(true);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("returns existing rule files", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-existing-rules-"));
    try {
      const ruleFile = join(base, "skill.mdc");
      await writeFile(ruleFile, "content");

      const plan: RemovalPlan = {
        directories: [],
        ruleFiles: [ruleFile],
        agentsBlocks: [],
      };

      const targets = await getExistingTargets(plan);
      expect(targets).toContain(ruleFile);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("skips non-existent directories and files", async () => {
    const plan: RemovalPlan = {
      directories: [{ path: "/tmp/nonexistent-dir-xyz", isSymlink: false }],
      ruleFiles: ["/tmp/nonexistent-rule-xyz.mdc"],
      agentsBlocks: [],
    };

    const targets = await getExistingTargets(plan);
    expect(targets).toHaveLength(0);
  });

  it("detects AGENTS.md blocks with agent-skill-manager markers", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-targets-agents-"));
    try {
      const agentsMd = join(base, "AGENTS.md");
      await writeFile(
        agentsMd,
        "# Agents\n<!-- agent-skill-manager: my-skill -->\nContent\n<!-- /agent-skill-manager: my-skill -->\n",
      );

      const plan: RemovalPlan = {
        directories: [],
        ruleFiles: [],
        agentsBlocks: [{ file: agentsMd, skillName: "my-skill" }],
      };

      const targets = await getExistingTargets(plan);
      expect(targets.some((t) => t.includes("AGENTS.md block"))).toBe(true);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("detects AGENTS.md blocks with old pskills markers", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-targets-pskills-"));
    try {
      const agentsMd = join(base, "AGENTS.md");
      await writeFile(
        agentsMd,
        "# Agents\n<!-- pskills: old-skill -->\nOld\n<!-- /pskills: old-skill -->\n",
      );

      const plan: RemovalPlan = {
        directories: [],
        ruleFiles: [],
        agentsBlocks: [{ file: agentsMd, skillName: "old-skill" }],
      };

      const targets = await getExistingTargets(plan);
      expect(targets.some((t) => t.includes("AGENTS.md block"))).toBe(true);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

// ─── buildFullRemovalPlan with filtering ──────────────────────────────────────

describe("buildFullRemovalPlan with options", () => {
  it("filters by provider when providerFilter is set", () => {
    const config = makeConfig();
    const skills: SkillInfo[] = [
      makeSkill({
        dirName: "my-skill",
        provider: "claude",
        originalPath: `${HOME}/.claude/skills/my-skill`,
      }),
      makeSkill({
        dirName: "my-skill",
        provider: "codex",
        originalPath: `${HOME}/.codex/skills/my-skill`,
      }),
    ];

    const plan = buildFullRemovalPlan("my-skill", skills, config, {
      providerFilter: "claude",
    });
    expect(plan.directories).toHaveLength(1);
    expect(plan.directories[0].path).toContain(".claude");
  });

  it("filters by scope when scopeFilter is set", () => {
    const config = makeConfig();
    const skills: SkillInfo[] = [
      makeSkill({
        dirName: "my-skill",
        scope: "global",
        originalPath: `${HOME}/.claude/skills/my-skill`,
      }),
      makeSkill({
        dirName: "my-skill",
        scope: "project",
        originalPath: ".claude/skills/my-skill",
      }),
    ];

    const plan = buildFullRemovalPlan("my-skill", skills, config, {
      scopeFilter: "global",
    });
    expect(plan.directories).toHaveLength(1);
    expect(plan.directories[0].path).toContain(HOME);
  });

  it("returns empty plan when no skills match filters", () => {
    const config = makeConfig();
    const skills: SkillInfo[] = [
      makeSkill({
        dirName: "my-skill",
        provider: "claude",
      }),
    ];

    const plan = buildFullRemovalPlan("my-skill", skills, config, {
      providerFilter: "codex",
    });
    expect(plan.directories).toHaveLength(0);
  });
});

// ─── findRelocationTarget ─────────────────────────────────────────────────

describe("findRelocationTarget", () => {
  it("returns null when no remaining instances", () => {
    const instances = [makeSkill({ provider: "claude" })];
    expect(findRelocationTarget(instances, "claude")).toBeNull();
  });

  it("prefers a real folder over symlinks", () => {
    const instances: SkillInfo[] = [
      makeSkill({
        provider: "claude",
        isSymlink: false,
        originalPath: `${HOME}/.claude/skills/my-skill`,
      }),
      makeSkill({
        provider: "codex",
        isSymlink: true,
        originalPath: `${HOME}/.codex/skills/my-skill`,
      }),
    ];

    const result = findRelocationTarget(instances, "claude");
    expect(result).not.toBeNull();
    expect(result!.path).toBe(`${HOME}/.codex/skills/my-skill`);
  });

  it("falls back to symlink when no real folder remains", () => {
    const instances: SkillInfo[] = [
      makeSkill({
        provider: "claude",
        isSymlink: true,
        originalPath: `${HOME}/.claude/skills/my-skill`,
      }),
      makeSkill({
        provider: "codex",
        isSymlink: true,
        originalPath: `${HOME}/.codex/skills/my-skill`,
      }),
    ];

    const result = findRelocationTarget(instances, "claude");
    expect(result).not.toBeNull();
    expect(result!.path).toBe(`${HOME}/.codex/skills/my-skill`);
  });
});

// ─── buildRelocationInfo ──────────────────────────────────────────────────

describe("buildRelocationInfo", () => {
  it("returns null when no real folder in plan", () => {
    const plan: RemovalPlan = {
      directories: [{ path: "/some/symlink", isSymlink: true }],
      ruleFiles: [],
      agentsBlocks: [],
    };
    const instances = [makeSkill({ provider: "claude" })];

    expect(buildRelocationInfo(plan, instances, "claude")).toBeNull();
  });

  it("returns RelocationInfo when real folder is being removed", () => {
    const plan: RemovalPlan = {
      directories: [
        { path: `${HOME}/.claude/skills/my-skill`, isSymlink: false },
      ],
      ruleFiles: [],
      agentsBlocks: [],
    };
    const instances: SkillInfo[] = [
      makeSkill({
        provider: "claude",
        isSymlink: false,
        originalPath: `${HOME}/.claude/skills/my-skill`,
      }),
      makeSkill({
        provider: "codex",
        isSymlink: true,
        originalPath: `${HOME}/.codex/skills/my-skill`,
      }),
    ];

    const info = buildRelocationInfo(plan, instances, "claude");
    expect(info).not.toBeNull();
    expect(info!.needed).toBe(true);
    expect(info!.fromProvider).toBe("claude");
    expect(info!.toProvider).toBe("codex");
  });

  it("returns null when no remaining providers", () => {
    const plan: RemovalPlan = {
      directories: [
        { path: `${HOME}/.claude/skills/my-skill`, isSymlink: false },
      ],
      ruleFiles: [],
      agentsBlocks: [],
    };
    const instances = [
      makeSkill({
        provider: "claude",
        isSymlink: false,
      }),
    ];

    expect(buildRelocationInfo(plan, instances, "claude")).toBeNull();
  });

  it("returns null when the relocation target is itself a real folder and no symlinks survive", () => {
    // Two-real-folders topology with no other symlinks. No relocation
    // needed and no symlinks to repoint — the standard removal path
    // safely handles this.
    const plan: RemovalPlan = {
      directories: [
        { path: `${HOME}/.claude/skills/my-skill`, isSymlink: false },
      ],
      ruleFiles: [],
      agentsBlocks: [],
    };
    const instances: SkillInfo[] = [
      makeSkill({
        provider: "claude",
        isSymlink: false,
        originalPath: `${HOME}/.claude/skills/my-skill`,
      }),
      makeSkill({
        provider: "codex",
        isSymlink: false,
        originalPath: `${HOME}/.codex/skills/my-skill`,
      }),
    ];

    expect(buildRelocationInfo(plan, instances, "claude")).toBeNull();
  });

  it("returns repoint-only RelocationInfo when target is a real folder but symlinks survive", () => {
    // Three providers: claude (real, being removed) + codex (real, kept)
    // + agents (symlink pointing at claude's folder). Without repointing,
    // the agents symlink would dangle after claude's folder is deleted.
    const plan: RemovalPlan = {
      directories: [
        { path: `${HOME}/.claude/skills/my-skill`, isSymlink: false },
      ],
      ruleFiles: [],
      agentsBlocks: [],
    };
    const instances: SkillInfo[] = [
      makeSkill({
        provider: "claude",
        isSymlink: false,
        originalPath: `${HOME}/.claude/skills/my-skill`,
      }),
      makeSkill({
        provider: "codex",
        isSymlink: false,
        originalPath: `${HOME}/.codex/skills/my-skill`,
      }),
      makeSkill({
        provider: "agents",
        isSymlink: true,
        originalPath: `${HOME}/.agents/skills/my-skill`,
      }),
    ];

    const info = buildRelocationInfo(plan, instances, "claude");
    expect(info).not.toBeNull();
    expect(info!.repointOnly).toBe(true);
    expect(info!.toPath).toBe(`${HOME}/.codex/skills/my-skill`);
    expect(info!.repointPaths).toEqual([`${HOME}/.agents/skills/my-skill`]);
  });

  it("returns null for three independent real copies (#1049)", () => {
    const plan: RemovalPlan = {
      directories: [
        { path: `${HOME}/.claude/skills/my-skill`, isSymlink: false },
      ],
      ruleFiles: [],
      agentsBlocks: [],
    };
    const instances: SkillInfo[] = ["claude", "codex", "agents"].map(
      (provider) =>
        makeSkill({
          provider,
          isSymlink: false,
          originalPath: `${HOME}/.${provider}/skills/my-skill`,
        }),
    );

    expect(buildRelocationInfo(plan, instances, "claude")).toBeNull();
  });

  it("never lists a surviving real folder in repointPaths (#1049)", () => {
    // claude (real, removed) + codex and agents (real, kept) + cursor (link).
    const plan: RemovalPlan = {
      directories: [
        { path: `${HOME}/.claude/skills/my-skill`, isSymlink: false },
      ],
      ruleFiles: [],
      agentsBlocks: [],
    };
    const instances: SkillInfo[] = [
      ...["claude", "codex", "agents"].map((provider) =>
        makeSkill({
          provider,
          isSymlink: false,
          originalPath: `${HOME}/.${provider}/skills/my-skill`,
        }),
      ),
      makeSkill({
        provider: "cursor",
        isSymlink: true,
        originalPath: `${HOME}/.cursor/skills/my-skill`,
        symlinkTarget: `${HOME}/.claude/skills/my-skill`,
      }),
    ];

    const info = buildRelocationInfo(plan, instances, "claude");
    expect(info!.repointOnly).toBe(true);
    expect(info!.toPath).toBe(`${HOME}/.codex/skills/my-skill`);
    expect(info!.repointPaths).toEqual([`${HOME}/.cursor/skills/my-skill`]);
  });
});

// ─── cleanEmptyParentDirs ────────────────────────────────────────────────

describe("cleanEmptyParentDirs", () => {
  it("removes empty parent directories", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-cleanup-"));
    try {
      const skillDir = join(base, "skills", "my-skill");
      await mkdir(skillDir, { recursive: true });

      // Simulate: the skill dir was already removed
      await rm(skillDir, { recursive: true, force: true });

      const cleaned = await cleanEmptyParentDirs([skillDir]);
      expect(cleaned).toContain(join(base, "skills"));

      const exists = await readdir(join(base, "skills")).then(
        () => true,
        () => false,
      );
      expect(exists).toBe(false);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("does not remove directories with other entries", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-cleanup-"));
    try {
      const skillDir = join(base, "skills", "my-skill");
      const otherFile = join(base, "skills", "other-skill");
      await mkdir(skillDir, { recursive: true });
      await mkdir(otherFile, { recursive: true });

      await rm(skillDir, { recursive: true, force: true });

      const cleaned = await cleanEmptyParentDirs([skillDir]);
      expect(cleaned).not.toContain(join(base, "skills"));
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("skips .DS_Store entries when checking emptiness", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-cleanup-"));
    try {
      const skillDir = join(base, "skills", "my-skill");
      await mkdir(skillDir, { recursive: true });
      await writeFile(join(base, "skills", ".DS_Store"), "");

      // Simulate: the skill dir was already removed
      await rm(skillDir, { recursive: true, force: true });

      const cleaned = await cleanEmptyParentDirs([skillDir]);
      expect(cleaned).toContain(join(base, "skills"));
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("preserves directories containing .gitkeep", async () => {
    // A checked-in .gitkeep is a deliberate placeholder — removing the
    // last skill must not silently wipe it.
    const base = await mkdtemp(join(tmpdir(), "asm-cleanup-gitkeep-"));
    try {
      const skillDir = join(base, "skills", "my-skill");
      const gitkeep = join(base, "skills", ".gitkeep");
      await mkdir(skillDir, { recursive: true });
      await writeFile(gitkeep, "");

      await rm(skillDir, { recursive: true, force: true });

      const cleaned = await cleanEmptyParentDirs([skillDir]);
      expect(cleaned).not.toContain(join(base, "skills"));

      // The .gitkeep itself must still exist
      const stats = await lstat(gitkeep);
      expect(stats.isFile()).toBe(true);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("handles non-existent directories gracefully", async () => {
    const cleaned = await cleanEmptyParentDirs(["/tmp/nonexistent-xyz"]);
    expect(cleaned).toHaveLength(0);
  });
});

// ─── executeRemoval with real-folder relocation (real install topology) ─────

describe("executeRemoval with relocation", () => {
  it("renames real folder to kept slot and preserves content", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-reloc-"));
    try {
      // Real install topology: one real folder + one symlink pointing to it
      const realDir = join(base, "claude", "skills", "my-skill");
      const linkDir = join(base, "codex", "skills", "my-skill");
      await mkdir(realDir, { recursive: true });
      await mkdir(dirname(linkDir), { recursive: true });
      await writeFile(join(realDir, "SKILL.md"), "real content");
      await createDirSymlink(realDir, linkDir);

      // Sanity: the symlink resolves to the real content
      const preResolve = await realpath(linkDir);
      expect(preResolve).toBe(await realpath(realDir));

      const plan: RemovalPlan = {
        directories: [{ path: realDir, isSymlink: false }],
        ruleFiles: [],
        agentsBlocks: [],
      };

      const relocation: RelocationInfo = {
        needed: true,
        fromProvider: "claude",
        fromPath: realDir,
        toProvider: "codex",
        toPath: linkDir,
        repointPaths: [],
      };

      const log = await executeRemoval(plan, undefined, relocation);

      // The kept slot is now a real directory with the original content
      const targetStats = await lstat(linkDir);
      expect(targetStats.isSymbolicLink()).toBe(false);
      expect(targetStats.isDirectory()).toBe(true);
      const { readFile } = await import("fs/promises");
      const skillContent = await readFile(join(linkDir, "SKILL.md"), "utf-8");
      expect(skillContent).toBe("real content");

      // The original real-folder path is gone (no cycle, no leftover entry)
      try {
        await lstat(realDir);
        throw new Error("realDir should not exist");
      } catch (err: any) {
        expect(err.code).toBe("ENOENT");
      }

      // Log mentions the relocation
      expect(log.some((l) => l.includes("Relocated real folder"))).toBe(true);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("repoints surviving symlinks at the new canonical path", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-reloc-multi-"));
    try {
      // Three providers: claude (real), codex (symlink), agents (symlink)
      const realDir = join(base, "claude", "skills", "my-skill");
      const linkA = join(base, "codex", "skills", "my-skill");
      const linkB = join(base, "agents", "skills", "my-skill");
      await mkdir(realDir, { recursive: true });
      await mkdir(dirname(linkA), { recursive: true });
      await mkdir(dirname(linkB), { recursive: true });
      await writeFile(join(realDir, "SKILL.md"), "shared content");
      await createDirSymlink(realDir, linkA);
      await createDirSymlink(realDir, linkB);

      const plan: RemovalPlan = {
        directories: [{ path: realDir, isSymlink: false }],
        ruleFiles: [],
        agentsBlocks: [],
      };

      const relocation: RelocationInfo = {
        needed: true,
        fromProvider: "claude",
        fromPath: realDir,
        toProvider: "codex",
        toPath: linkA,
        repointPaths: [linkB],
      };

      await executeRemoval(plan, undefined, relocation);

      // linkA becomes the real folder
      const aStats = await lstat(linkA);
      expect(aStats.isSymbolicLink()).toBe(false);
      expect(aStats.isDirectory()).toBe(true);

      // linkB is still a symlink, now pointing at linkA — no cycle
      const bStats = await lstat(linkB);
      expect(bStats.isSymbolicLink()).toBe(true);
      const bResolved = await realpath(linkB);
      expect(bResolved).toBe(await realpath(linkA));

      // Content is intact and reachable from both surviving paths
      const { readFile } = await import("fs/promises");
      const fromA = await readFile(join(linkA, "SKILL.md"), "utf-8");
      const fromB = await readFile(join(linkB, "SKILL.md"), "utf-8");
      expect(fromA).toBe("shared content");
      expect(fromB).toBe("shared content");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("repoints surviving symlinks in repoint-only mode (two real folders + symlink)", async () => {
    // Two real folders (claude being removed, codex kept) + a third
    // symlink at agents/ pointing at claude's folder. Without repoint
    // the agents symlink would dangle when claude's folder is deleted.
    const base = await mkdtemp(join(tmpdir(), "asm-reloc-repoint-only-"));
    try {
      const claudeReal = join(base, "claude", "skills", "my-skill");
      const codexReal = join(base, "codex", "skills", "my-skill");
      const agentsLink = join(base, "agents", "skills", "my-skill");
      await mkdir(claudeReal, { recursive: true });
      await mkdir(codexReal, { recursive: true });
      await mkdir(dirname(agentsLink), { recursive: true });
      await writeFile(join(claudeReal, "SKILL.md"), "claude content");
      await writeFile(join(codexReal, "SKILL.md"), "codex content");
      await createDirSymlink(claudeReal, agentsLink);

      const plan: RemovalPlan = {
        directories: [{ path: claudeReal, isSymlink: false }],
        ruleFiles: [],
        agentsBlocks: [],
      };

      const relocation: RelocationInfo = {
        needed: true,
        fromProvider: "claude",
        fromPath: claudeReal,
        toProvider: "codex",
        toPath: codexReal,
        repointPaths: [agentsLink],
        repointOnly: true,
      };

      await executeRemoval(plan, undefined, relocation);

      // codex real folder is untouched — relocation did NOT rename over it
      const codexStats = await lstat(codexReal);
      expect(codexStats.isDirectory()).toBe(true);
      const { readFile } = await import("fs/promises");
      const codexContent = await readFile(join(codexReal, "SKILL.md"), "utf-8");
      expect(codexContent).toBe("codex content");

      // claude's real folder is gone (standard removal still runs)
      try {
        await lstat(claudeReal);
        throw new Error("claudeReal should not exist");
      } catch (err: any) {
        expect(err.code).toBe("ENOENT");
      }

      // agents symlink no longer dangles — resolves to codex's real folder
      const agentsStats = await lstat(agentsLink);
      expect(agentsStats.isSymbolicLink()).toBe(true);
      const agentsResolved = await realpath(agentsLink);
      expect(agentsResolved).toBe(await realpath(codexReal));
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("never replaces a real folder listed in repointPaths (#1049)", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-reloc-real-repoint-"));
    try {
      const claudeReal = join(base, "claude", "skills", "my-skill");
      const codexReal = join(base, "codex", "skills", "my-skill");
      const agentsReal = join(base, "agents", "skills", "my-skill");
      for (const [dir, content] of [
        [claudeReal, "claude content"],
        [codexReal, "codex content"],
        [agentsReal, "agents content"],
      ]) {
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "SKILL.md"), content);
      }

      const log = await executeRemoval(
        {
          directories: [{ path: claudeReal, isSymlink: false }],
          ruleFiles: [],
          agentsBlocks: [],
        },
        undefined,
        {
          needed: true,
          fromProvider: "claude",
          fromPath: claudeReal,
          toProvider: "codex",
          toPath: codexReal,
          repointPaths: [agentsReal],
          repointOnly: true,
        },
      );

      expect((await lstat(agentsReal)).isSymbolicLink()).toBe(false);
      expect(await readFile(join(agentsReal, "SKILL.md"), "utf-8")).toBe(
        "agents content",
      );
      expect(await readFile(join(codexReal, "SKILL.md"), "utf-8")).toBe(
        "codex content",
      );
      await expect(lstat(claudeReal)).rejects.toMatchObject({ code: "ENOENT" });
      expect(log).toContain(`Skipped repoint, not a symlink: ${agentsReal}`);
      expect(log.some((l) => l.startsWith("Repointed symlink"))).toBe(false);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("links a repoint slot that is missing on disk (#1062)", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-reloc-missing-slot-"));
    try {
      const claudeReal = join(base, "claude", "skills", "my-skill");
      const codexLink = join(base, "codex", "skills", "my-skill");
      const agentsSlot = join(base, "agents", "skills", "my-skill");
      await mkdir(claudeReal, { recursive: true });
      await writeFile(join(claudeReal, "SKILL.md"), "content");
      await mkdir(dirname(codexLink), { recursive: true });
      await createDirSymlink(claudeReal, codexLink);

      const log = await executeRemoval(
        {
          directories: [{ path: claudeReal, isSymlink: false }],
          ruleFiles: [],
          agentsBlocks: [],
        },
        undefined,
        {
          needed: true,
          fromProvider: "claude",
          fromPath: claudeReal,
          toProvider: "codex",
          toPath: codexLink,
          repointPaths: [agentsSlot],
        },
      );

      expect((await lstat(agentsSlot)).isSymbolicLink()).toBe(true);
      expect(await realpath(agentsSlot)).toBe(await realpath(codexLink));
      expect(log).toContain(
        `Repointed symlink: ${agentsSlot} -> ${relative(dirname(agentsSlot), codexLink)}`,
      );
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("reports and keeps a link that cannot be removed (#1062)", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-reloc-unlink-fail-"));
    try {
      const claudeReal = join(base, "claude", "skills", "my-skill");
      const codexReal = join(base, "codex", "skills", "my-skill");
      const agentsLink = join(base, "agents", "skills", "my-skill");
      await mkdir(claudeReal, { recursive: true });
      await mkdir(codexReal, { recursive: true });
      await mkdir(dirname(agentsLink), { recursive: true });
      await createDirSymlink(claudeReal, agentsLink);
      const targetBefore = await readlink(agentsLink);
      fspMocks.unlinkFailsFor = agentsLink;

      const log = await executeRemoval(
        {
          directories: [{ path: claudeReal, isSymlink: false }],
          ruleFiles: [],
          agentsBlocks: [],
        },
        undefined,
        {
          needed: true,
          fromProvider: "claude",
          fromPath: claudeReal,
          toProvider: "codex",
          toPath: codexReal,
          repointPaths: [agentsLink],
          repointOnly: true,
        },
      );

      expect((await lstat(agentsLink)).isSymbolicLink()).toBe(true);
      expect(await readlink(agentsLink)).toBe(targetBefore);
      expect(
        log.filter((l) =>
          l.startsWith(`Failed to repoint symlink ${agentsLink}`),
        ),
      ).toEqual([expect.stringContaining("permission denied")]);
      expect(log.some((l) => l.startsWith("Repointed symlink"))).toBe(false);
    } finally {
      fspMocks.unlinkFailsFor = null;
      await rm(base, { recursive: true, force: true });
    }
  });

  it("isolates per-symlink repoint failures and logs a rollback hint", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-reloc-partial-"));
    try {
      const realDir = join(base, "claude", "skills", "my-skill");
      const goodLink = join(base, "codex", "skills", "my-skill");
      // Place a regular file where the second symlink's PARENT should be,
      // so mkdir+symlink on its child will fail (ENOTDIR), simulating a
      // mid-loop repoint failure.
      const blockedParent = join(base, "agents", "skills");
      const blockedLink = join(blockedParent, "my-skill");
      await mkdir(realDir, { recursive: true });
      await mkdir(dirname(goodLink), { recursive: true });
      await mkdir(dirname(blockedParent), { recursive: true });
      await writeFile(blockedParent, "not a directory");
      await writeFile(join(realDir, "SKILL.md"), "content");
      await createDirSymlink(realDir, goodLink);

      const plan: RemovalPlan = {
        directories: [{ path: realDir, isSymlink: false }],
        ruleFiles: [],
        agentsBlocks: [],
      };

      const relocation: RelocationInfo = {
        needed: true,
        fromProvider: "claude",
        fromPath: realDir,
        toProvider: "codex",
        toPath: goodLink,
        repointPaths: [blockedLink],
      };

      const log = await executeRemoval(plan, undefined, relocation);

      // The good slot was relocated even though the other repoint failed
      const goodStats = await lstat(goodLink);
      expect(goodStats.isSymbolicLink()).toBe(false);
      expect(goodStats.isDirectory()).toBe(true);

      // Log mentions the failure and includes a manual-fix hint
      const failEntry = log.find((l) =>
        l.includes("Failed to repoint symlink"),
      );
      expect(failEntry).toBeDefined();
      expect(failEntry).toContain(blockedLink);
      expect(failEntry).toContain("ln -sfn");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("throws (with log attached) when relocation rename fails so cmdUninstall exits non-zero", async () => {
    // Regression for issue #282: a real-folder relocation failure was
    // silently logged and the CLI still printed "Done." with exit 0.
    // executeRemoval must propagate the failure so cmdUninstall can
    // surface a non-zero exit, while keeping the log entry visible.
    const base = await mkdtemp(join(tmpdir(), "asm-reloc-fail-"));
    try {
      const realDir = join(base, "claude", "skills", "my-skill");
      const linkDir = join(base, "codex", "skills", "my-skill");
      await mkdir(realDir, { recursive: true });
      await mkdir(dirname(linkDir), { recursive: true });
      await createDirSymlink(realDir, linkDir);

      const plan: RemovalPlan = {
        directories: [{ path: realDir, isSymlink: false }],
        ruleFiles: [],
        agentsBlocks: [],
      };

      // fromPath does not exist on disk — rename will fail with ENOENT,
      // which is NOT EXDEV, so it hits the `throw err` branch in the
      // rename try/catch and triggers the outer relocation catch block.
      const relocation: RelocationInfo = {
        needed: true,
        fromProvider: "claude",
        fromPath: join(base, "does", "not", "exist"),
        toProvider: "codex",
        toPath: linkDir,
        repointPaths: [],
      };

      await expect(
        executeRemoval(plan, undefined, relocation),
      ).rejects.toMatchObject({
        message: expect.stringContaining("Failed to relocate real folder"),
        log: expect.arrayContaining([
          expect.stringContaining("Failed to relocate real folder"),
        ]),
      });
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it.each(["folder", "file"])(
    "fails and removes nothing when the relocation slot holds a real %s (#1059)",
    async (kind) => {
      const base = await mkdtemp(join(tmpdir(), "asm-reloc-real-slot-"));
      try {
        const claudeReal = join(base, "claude", "skills", "my-skill");
        const codexSlot = join(base, "codex", "skills", "my-skill");
        const kept = kind === "folder" ? join(codexSlot, "own.md") : codexSlot;
        await mkdir(claudeReal, { recursive: true });
        await writeFile(join(claudeReal, "SKILL.md"), "claude content");
        await mkdir(dirname(kept), { recursive: true });
        await writeFile(kept, "codex content");

        await expect(
          executeRemoval(
            {
              directories: [{ path: claudeReal, isSymlink: false }],
              ruleFiles: [],
              agentsBlocks: [],
            },
            undefined,
            {
              needed: true,
              fromProvider: "claude",
              fromPath: claudeReal,
              toProvider: "codex",
              toPath: codexSlot,
              repointPaths: [],
            },
          ),
        ).rejects.toMatchObject({
          message: `Failed to relocate real folder: ${codexSlot} is not a symlink, so it was not replaced`,
          log: [expect.stringContaining("Failed to relocate real folder")],
        });

        expect(await readFile(kept, "utf-8")).toBe("codex content");
        expect(await readFile(join(claudeReal, "SKILL.md"), "utf-8")).toBe(
          "claude content",
        );
      } finally {
        await rm(base, { recursive: true, force: true });
      }
    },
  );

  it("cleans up partial copy at toPath when EXDEV cp fallback fails mid-copy", async () => {
    // Regression for issue #283: when rename returns EXDEV and the cp
    // fallback throws partway through (e.g. ENOSPC), the partial copy at
    // toPath was left behind, the source at fromPath was untouched, and
    // the failure was swallowed by the outer catch as a generic log line —
    // leaving a half-migrated skill with no surfaced error. executeRemoval
    // must clean up toPath before re-raising so re-running uninstall starts
    // from a clean slate.
    const base = await mkdtemp(join(tmpdir(), "asm-reloc-exdev-"));
    let cpCalls = 0;
    let renameCalls = 0;
    try {
      const realDir = join(base, "claude", "skills", "my-skill");
      const linkDir = join(base, "codex", "skills", "my-skill");
      await mkdir(realDir, { recursive: true });
      await writeFile(join(realDir, "SKILL.md"), "source content");
      await mkdir(dirname(linkDir), { recursive: true });
      await createDirSymlink(realDir, linkDir);

      // Force rename to report EXDEV so the cp fallback is exercised, then
      // have cp create a partial copy at toPath before throwing — this
      // mirrors a real mid-copy failure (e.g. disk full after some files
      // have already been written).
      fspMocks.renameOverride = async () => {
        renameCalls += 1;
        throw Object.assign(new Error("cross-device link"), { code: "EXDEV" });
      };
      fspMocks.cpOverride = async (_src: string, dest: string) => {
        cpCalls += 1;
        await mkdir(dest, { recursive: true });
        await writeFile(join(dest, "SKILL.md"), "partial");
        throw Object.assign(new Error("no space left on device"), {
          code: "ENOSPC",
        });
      };

      const plan: RemovalPlan = {
        directories: [{ path: realDir, isSymlink: false }],
        ruleFiles: [],
        agentsBlocks: [],
      };
      const relocation: RelocationInfo = {
        needed: true,
        fromProvider: "claude",
        fromPath: realDir,
        toProvider: "codex",
        toPath: linkDir,
        repointPaths: [],
      };

      await expect(
        executeRemoval(plan, undefined, relocation),
      ).rejects.toMatchObject({
        message: expect.stringContaining("no space left on device"),
        log: expect.arrayContaining([
          expect.stringContaining("Failed to relocate real folder"),
        ]),
      });

      // Partial copy at toPath was cleaned up.
      await expect(lstat(linkDir)).rejects.toMatchObject({ code: "ENOENT" });
      // Source at fromPath is intact so the user can re-run uninstall.
      const sourceStats = await lstat(realDir);
      expect(sourceStats.isDirectory()).toBe(true);
      const sourceFile = await lstat(join(realDir, "SKILL.md"));
      expect(sourceFile.isFile()).toBe(true);

      expect(cpCalls).toBe(1);
      expect(renameCalls).toBe(1);
    } finally {
      fspMocks.renameOverride = null;
      fspMocks.cpOverride = null;
      await rm(base, { recursive: true, force: true });
    }
  });
});

// ─── buildFullRemovalPlan: AGENTS.md filter regression ─────────────────────

describe("buildFullRemovalPlan AGENTS.md filtering", () => {
  it("does not strip codex AGENTS.md when --tool=claude and codex still has the skill", () => {
    const config = makeConfig();
    const skills: SkillInfo[] = [
      makeSkill({
        dirName: "my-skill",
        provider: "claude",
        scope: "global",
        originalPath: `${HOME}/.claude/skills/my-skill`,
      }),
      makeSkill({
        dirName: "my-skill",
        provider: "codex",
        scope: "global",
        originalPath: `${HOME}/.codex/skills/my-skill`,
      }),
    ];

    const plan = buildFullRemovalPlan("my-skill", skills, config, {
      providerFilter: "claude",
    });

    // The codex AGENTS.md path must NOT appear — codex still has the skill
    const codexBlock = plan.agentsBlocks.find((b) => b.file.includes(".codex"));
    expect(codexBlock).toBeUndefined();

    // The claude AGENTS.md path SHOULD appear (claude is being uninstalled)
    const claudeBlock = plan.agentsBlocks.find((b) =>
      b.file.includes(".claude"),
    );
    expect(claudeBlock).toBeDefined();
  });

  it("strips all global AGENTS.md when no providerFilter (full removal)", () => {
    const config = makeConfig();
    const skills: SkillInfo[] = [
      makeSkill({
        dirName: "my-skill",
        provider: "claude",
        scope: "global",
        originalPath: `${HOME}/.claude/skills/my-skill`,
      }),
      makeSkill({
        dirName: "my-skill",
        provider: "codex",
        scope: "global",
        originalPath: `${HOME}/.codex/skills/my-skill`,
      }),
    ];

    const plan = buildFullRemovalPlan("my-skill", skills, config);

    // Both providers are being uninstalled — both AGENTS.md blocks should appear
    expect(plan.agentsBlocks.some((b) => b.file.includes(".claude"))).toBe(
      true,
    );
    expect(plan.agentsBlocks.some((b) => b.file.includes(".codex"))).toBe(true);
  });

  it("never includes ghost skills in removal plans to protect library copies", () => {
    const config = makeConfig();
    const ghostSkill = makeSkill({
      dirName: "ghost-skill",
      originalPath: "/library/ghost-skill",
      isGhost: true,
    });

    const singlePlan = buildRemovalPlan(ghostSkill, config);
    expect(singlePlan.directories).toHaveLength(0);
    expect(singlePlan.ruleFiles).toHaveLength(0);
    expect(singlePlan.agentsBlocks).toHaveLength(0);

    const fullPlan = buildFullRemovalPlan("ghost-skill", [ghostSkill], config);
    expect(fullPlan.directories).toHaveLength(0);
    expect(fullPlan.ruleFiles).toHaveLength(0);
    expect(fullPlan.agentsBlocks).toHaveLength(0);
  });
});

// ─── executeRemoval never removes through a linked folder (#1021) ──────────
//
// The TUI and `asm audit -y` call executeRemoval without `asm uninstall`'s
// pre-check, so the guard inside it must hold on its own.

describe.skipIf(process.platform === "win32")(
  "executeRemoval never removes a real folder reached through a link (#1021)",
  () => {
    async function linkedLayout() {
      const base = await realpath(
        await mkdtemp(join(tmpdir(), "asm-1021-ex-")),
      );
      const real = join(base, "coll", "w4");
      await mkdir(real, { recursive: true });
      await writeFile(join(real, "SKILL.md"), "---\nname: w4\n---\n");
      await symlink(join(base, "coll"), join(base, "provider"));
      const plan: RemovalPlan = {
        directories: [{ path: join(base, "provider", "w4"), isSymlink: false }],
        ruleFiles: [],
        agentsBlocks: [],
      };
      return { base, real, plan };
    }

    it("returns the refusal and removes nothing, the folder link included", async () => {
      const { base, real, plan } = await linkedLayout();
      try {
        const log = await executeRemoval(plan);
        expect(log.join("\n")).toMatch(
          /Refused to remove: .*is reached through the linked folder .*provider -> .*coll: it really lives at .*coll\/w4/,
        );
        expect(await readFile(join(real, "SKILL.md"), "utf-8")).toContain("w4");
        expect(await readlink(join(base, "provider"))).toBe(join(base, "coll"));
        expect(await findRemovalRefusals(plan)).toHaveLength(1);
      } finally {
        await rm(base, { recursive: true, force: true });
      }
    });

    it("unlinks a link inside a linked folder, and keeps the folder", async () => {
      const { base, real, plan } = await linkedLayout();
      try {
        await mkdir(join(base, "elsewhere"));
        await symlink(join(base, "elsewhere"), join(base, "coll", "l5"));
        const linkPlan: RemovalPlan = {
          ...plan,
          directories: [
            { path: join(base, "provider", "l5"), isSymlink: true },
          ],
        };
        expect(await findRemovalRefusals(linkPlan)).toEqual([]);
        await executeRemoval(linkPlan);
        await expect(lstat(join(base, "coll", "l5"))).rejects.toMatchObject({
          code: "ENOENT",
        });
        expect((await lstat(join(base, "elsewhere"))).isDirectory()).toBe(true);
        expect((await lstat(real)).isDirectory()).toBe(true);
      } finally {
        await rm(base, { recursive: true, force: true });
      }
    });

    it("cleanEmptyParentDirs never removes an emptied folder reached through a link", async () => {
      const base = await realpath(
        await mkdtemp(join(tmpdir(), "asm-1021-ex-")),
      );
      try {
        await mkdir(join(base, "coll", "skills"), { recursive: true });
        await symlink(join(base, "coll"), join(base, "provider"));
        expect(
          await cleanEmptyParentDirs([join(base, "provider", "skills", "w4")]),
        ).toEqual([]);
        expect((await lstat(join(base, "coll", "skills"))).isDirectory()).toBe(
          true,
        );
      } finally {
        await rm(base, { recursive: true, force: true });
      }
    });

    // On Windows the current folder keeps the junction it was entered
    // through; POSIX getcwd is the real path, so the logical one is faked.
    it("a link holding the current folder still counts for a global entry, and only a project one skips it", async () => {
      const { base, real, plan } = await linkedLayout();
      const cwd = vi
        .spyOn(process, "cwd")
        .mockReturnValue(join(base, "provider"));
      try {
        expect(await findRemovalRefusals(plan)).toHaveLength(1);
        const global: RemovalPlan = {
          ...plan,
          directories: [{ ...plan.directories[0], scope: "global" }],
        };
        expect(await findRemovalRefusals(global)).toHaveLength(1);
        const log = await executeRemoval(global);
        expect(log.join("\n")).toContain("Refused to remove");
        expect((await lstat(real)).isDirectory()).toBe(true);
        const project: RemovalPlan = {
          ...plan,
          directories: [{ ...plan.directories[0], scope: "project" }],
        };
        expect(await findRemovalRefusals(project)).toEqual([]);
      } finally {
        cwd.mockRestore();
        await rm(base, { recursive: true, force: true });
      }
    });

    it("cleanEmptyParentDirs keeps an emptied linked folder holding the current folder for a global entry", async () => {
      const base = await realpath(
        await mkdtemp(join(tmpdir(), "asm-1021-ex-")),
      );
      const cwd = vi
        .spyOn(process, "cwd")
        .mockReturnValue(join(base, "provider", "skills"));
      try {
        await mkdir(join(base, "coll", "skills"), { recursive: true });
        await symlink(join(base, "coll"), join(base, "provider"));
        const w4 = join(base, "provider", "skills", "w4");
        expect(await cleanEmptyParentDirs([w4])).toEqual([]);
        expect(
          await cleanEmptyParentDirs([{ path: w4, scope: "global" }]),
        ).toEqual([]);
        expect((await lstat(join(base, "coll", "skills"))).isDirectory()).toBe(
          true,
        );
        // A project entry: the link is how the project was entered.
        expect(
          await cleanEmptyParentDirs([{ path: w4, scope: "project" }]),
        ).toEqual([join(base, "provider", "skills")]);
      } finally {
        cwd.mockRestore();
        await rm(base, { recursive: true, force: true });
      }
    });

    it("a removal plan records each folder's install scope", () => {
      const config = makeConfig();
      for (const scope of ["global", "project"] as const) {
        const skill = makeSkill({ dirName: "w4", scope });
        expect(buildRemovalPlan(skill, config).directories[0].scope).toBe(
          scope,
        );
        expect(
          buildFullRemovalPlan("w4", [skill], config).directories[0].scope,
        ).toBe(scope);
      }
    });

    it("getExistingTargets reports a dangling symlink and executeRemoval with linkOnly never runs rm on a real dir (#1025)", async () => {
      const base = await realpath(
        await mkdtemp(join(tmpdir(), "asm-1025-unit-")),
      );
      try {
        const skillsDir = join(base, "skills");
        await mkdir(skillsDir);
        const linkPath = join(skillsDir, "dangling-w4");
        await symlink(join(base, "gone-target"), linkPath);
        const plan: RemovalPlan = {
          directories: [
            {
              path: linkPath,
              isSymlink: true,
              scope: "global",
              linkOnly: true,
            },
          ],
          ruleFiles: [],
          agentsBlocks: [],
        };
        expect(await getExistingTargets(plan)).toEqual([
          `${linkPath} (dangling symlink)`,
        ]);

        const log = await executeRemoval(plan);
        expect(log).toContain(`Removed symlink: ${linkPath}`);
        await expect(lstat(linkPath)).rejects.toMatchObject({ code: "ENOENT" });

        // If the path was swapped for a real folder before executeRemoval runs,
        // linkOnly refuses recursive rm and leaves the folder intact.
        const realDir = join(base, "real-folder");
        await mkdir(realDir, { recursive: true });
        await writeFile(join(realDir, "keep.txt"), "keep");
        const realPlan: RemovalPlan = {
          directories: [
            { path: realDir, isSymlink: true, scope: "global", linkOnly: true },
          ],
          ruleFiles: [],
          agentsBlocks: [],
        };
        const skippedLog = await executeRemoval(realPlan);
        expect(skippedLog).toContain(`Skipped non-symlink path: ${realDir}`);
        expect((await lstat(join(realDir, "keep.txt"))).isFile()).toBe(true);
      } finally {
        await rm(base, { recursive: true, force: true });
      }
    });
  },
);

// ─── A real folder another tool reaches through a link (#1104) ─────────────
//
// The TUI calls executeRemoval without `asm uninstall`'s pre-check, so the
// plan itself carries the other tools' folders.

describe.skipIf(process.platform === "win32")(
  "executeRemoval keeps a skill another tool reaches through a linked skills folder (#1104)",
  () => {
    let base: string;
    let config: AppConfig;
    const skillOf = (tool: string) => join(base, tool, "skills", "x");
    const instance = (provider: string, label: string) =>
      makeSkill({
        dirName: "x",
        provider,
        providerLabel: label,
        originalPath: skillOf(provider),
      });

    beforeEach(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "asm-1104-ex-")));
      await mkdir(skillOf("claude"), { recursive: true });
      await writeFile(join(skillOf("claude"), "SKILL.md"), "claude's copy");
      await mkdir(join(base, "codex"));
      await symlink("../claude/skills", join(base, "codex", "skills"));
      config = makeConfig({
        providers: makeConfig().providers.map((p) => ({
          ...p,
          global: join(base, p.name, "skills"),
          project: join(base, "proj", p.name, "skills"),
        })),
      });
    });

    afterEach(async () => {
      await rm(base, { recursive: true, force: true });
    });

    const expectKept = async (plan: RemovalPlan, symlinkTo?: string) => {
      const log = await executeRemoval(plan, symlinkTo);
      expect(log).toEqual([
        expect.stringMatching(
          /^Refused to remove: .*claude\/skills\/x is also used by Codex through the linked folder .*codex\/skills -> \.\.\/claude\/skills/,
        ),
      ]);
      expect(await readFile(join(skillOf("codex"), "SKILL.md"), "utf-8")).toBe(
        "claude's copy",
      );
    };

    it("returns the refusal and removes nothing when the scan saw only one tool", async () => {
      await expectKept(
        buildFullRemovalPlan("x", [instance("claude", "Claude Code")], config),
      );
    });

    it("counts a tool that is disabled in asm", async () => {
      config.providers[1].enabled = false;
      await expectKept(
        buildRemovalPlan(instance("claude", "Claude Code"), config),
      );
    });

    it("counts a custom path", async () => {
      config.providers.pop();
      config.customPaths = [
        {
          path: join(base, "codex", "skills"),
          label: "Codex",
          scope: "global",
        },
      ];
      await expectKept(
        buildRemovalPlan(instance("claude", "Claude Code"), config),
      );
    });

    describe("an entry that is a link leaves its folder empty", () => {
      const skills = () => join(base, "claude", "skills");
      const removeEntry = () =>
        executeRemoval(
          buildRemovalPlan(
            { ...instance("claude", "Claude Code"), isSymlink: true },
            config,
          ),
        );

      beforeEach(async () => {
        await rename(skillOf("claude"), join(base, "source"));
        await symlink(join(base, "source"), skillOf("claude"));
      });

      it.each<[string, () => Promise<void> | void]>([
        ["a global folder", () => {}],
        [
          "a tool disabled in asm",
          () => {
            config.providers[1].enabled = false;
          },
        ],
        [
          "a custom path",
          () => {
            config.providers.pop();
            config.customPaths = [
              {
                path: join(base, "codex", "skills"),
                label: "Mine",
                scope: "global",
              },
            ];
          },
        ],
        [
          "a project folder",
          async () => {
            await rm(join(base, "codex"), { recursive: true });
            await mkdir(join(base, "proj", "codex"), { recursive: true });
            await symlink(skills(), join(base, "proj", "codex", "skills"));
          },
        ],
      ])("keeps it when %s links to it", async (_name, arrange) => {
        await arrange();
        expect(await removeEntry()).toEqual([
          `Removed symlink: ${skillOf("claude")}`,
        ]);
        expect(await readdir(skills())).toEqual([]);
      });

      it("removes it when another tool uses the same path without a link", async () => {
        await rm(join(base, "codex"), { recursive: true });
        config.customPaths = [
          { path: skills(), label: "Mine", scope: "global" },
        ];
        expect(await removeEntry()).toContain(
          `Removed empty parent directory: ${skills()}`,
        );
        await expect(lstat(skills())).rejects.toMatchObject({ code: "ENOENT" });
      });
    });

    it("repoints a link behind a linked folder at another depth on Windows too", async () => {
      const viaLink = join(base, "config", "opencode", "skills");
      await mkdir(dirname(viaLink), { recursive: true });
      await symlink(join(base, "claude", "skills"), viaLink);
      await mkdir(skillOf("hermes"), { recursive: true });
      await mkdir(skillOf("agents"), { recursive: true });
      await rm(skillOf("claude"), { recursive: true });
      await symlink(skillOf("agents"), skillOf("claude"));

      // The junction branch of createDirSymlink makes the target absolute.
      const original = Object.getOwnPropertyDescriptor(process, "platform")!;
      Object.defineProperty(process, "platform", {
        ...original,
        value: "win32",
      });
      let log: string[];
      try {
        log = await executeRemoval(
          {
            directories: [{ path: skillOf("agents"), isSymlink: false }],
            ruleFiles: [],
            agentsBlocks: [],
          },
          undefined,
          {
            needed: true,
            fromProvider: "agents",
            fromPath: skillOf("agents"),
            toProvider: "hermes",
            toPath: skillOf("hermes"),
            repointPaths: [skillOf("claude"), join(viaLink, "x")],
            repointOnly: true,
          },
        );
      } finally {
        Object.defineProperty(process, "platform", original);
      }

      expect(log).toContain(
        `Repointed symlink: ${join(viaLink, "x")} -> ../../hermes/skills/x`,
      );
      expect(await readlink(skillOf("claude"))).toBe(skillOf("hermes"));
      expect(await realpath(join(viaLink, "x"))).toBe(skillOf("hermes"));
    });

    it("does not count the skill's own custom path, only the others", async () => {
      config.providers = [];
      config.customPaths = ["claude", "codex"].map((name) => ({
        path: join(base, name, "skills"),
        label: name === "codex" ? "Codex" : "Mine",
        scope: "global" as const,
      }));
      const skill = {
        ...instance("custom", "Mine"),
        originalPath: skillOf("claude"),
      };
      const plan = buildRemovalPlan(skill, config);
      expect(plan.directories[0].otherFolders?.map((f) => f.toolLabel)).toEqual(
        ["Codex"],
      );
      await expectKept(plan);
    });

    it("counts Pi's legacy global folder, which asm still scans (#770)", () => {
      const pi = {
        name: "pi",
        label: "Pi",
        global: "~/.pi/agent/skills",
        project: ".pi/skills",
        enabled: true,
      };
      const plan = buildRemovalPlan(
        makeSkill(),
        makeConfig({ providers: [pi] }),
      );
      expect(plan.directories[0].otherFolders?.map((f) => f.dir)).toContain(
        join(homedir(), ".pi", "skills"),
      );
    });

    it("refuses a replacement that is the same folder under its linked name", async () => {
      await expectKept(
        buildRemovalPlan(instance("claude", "Claude Code"), config),
        skillOf("codex"),
      );
    });

    it("removes the folder when a copy elsewhere takes its place", async () => {
      await mkdir(skillOf("agents"), { recursive: true });
      await writeFile(join(skillOf("agents"), "SKILL.md"), "agents' copy");
      await executeRemoval(
        buildRemovalPlan(instance("claude", "Claude Code"), config),
        skillOf("agents"),
      );
      expect(await readFile(join(skillOf("codex"), "SKILL.md"), "utf-8")).toBe(
        "agents' copy",
      );
    });

    it("ignores the same tool's project folder that links to its global one (#806)", async () => {
      await rm(join(base, "codex"), { recursive: true });
      await mkdir(join(base, "proj", "claude"), { recursive: true });
      await symlink(
        join(base, "claude", "skills"),
        join(base, "proj", "claude", "skills"),
      );
      expect(
        await findRemovalRefusals(
          buildRemovalPlan(instance("claude", "Claude Code"), config),
        ),
      ).toEqual([]);
    });

    it("ignores a folder that is the same one only through a linked home", async () => {
      await rm(join(base, "codex"), { recursive: true });
      await symlink(base, `${base}-home`);
      vi.stubEnv("HOME", `${base}-home`);
      try {
        config.customPaths = [
          {
            path: join(`${base}-home`, "claude", "skills"),
            label: "Mine",
            scope: "global",
          },
        ];
        expect(
          await findRemovalRefusals(
            buildRemovalPlan(instance("claude", "Claude Code"), config),
          ),
        ).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
        await rm(`${base}-home`);
      }
    });

    it("gives one reason when the plan names both tools' entries", async () => {
      const refusals = await findRemovalRefusals(
        buildFullRemovalPlan(
          "x",
          [instance("claude", "Claude Code"), instance("codex", "Codex")],
          config,
        ),
      );
      expect(refusals.map((r) => r.path)).toEqual([skillOf("codex")]);
    });
  },
);
