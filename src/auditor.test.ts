import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdir, mkdtemp, writeFile, rm, symlink } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
  detectDuplicates,
  sortInstancesForKeep,
  reasonLabel,
  formatAuditReport,
  formatAuditReportJSON,
  normalizeSkillKey,
  compareVersions,
  distinctVersions,
  extractSkillMdBody,
  skillContentFingerprint,
  ensureSkillMdContent,
} from "./auditor";
import type { DanglingSkillLink, SkillInfo } from "./utils/types";

function makeSkill(overrides: Partial<SkillInfo> = {}): SkillInfo {
  const path = overrides.path ?? "/home/user/.claude/skills/test-skill";
  return {
    name: "test-skill",
    version: "1.0.0",
    description: "A test skill",
    creator: "",
    license: "",
    compatibility: "",
    allowedTools: [],
    dirName: "test-skill",
    path,
    originalPath: path,
    location: "global-claude",
    scope: "global",
    provider: "claude",
    providerLabel: "Claude Code",
    isSymlink: false,
    symlinkTarget: null,
    realPath: path,
    fileCount: 3,
    effort: undefined,
    ...overrides,
  };
}

describe("detectDuplicates", () => {
  it("returns empty report for empty input", () => {
    const report = detectDuplicates([]);
    expect(report.totalSkills).toBe(0);
    expect(report.duplicateGroups).toHaveLength(0);
    expect(report.totalDuplicateInstances).toBe(0);
    expect(report.scannedAt).toBeTruthy();
  });

  it("returns no duplicates for unique skills", () => {
    const skills = [
      makeSkill({ dirName: "skill-a", name: "Skill A", path: "/a" }),
      makeSkill({ dirName: "skill-b", name: "Skill B", path: "/b" }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(0);
    expect(report.totalSkills).toBe(2);
  });

  it("returns no duplicates for single skill", () => {
    const report = detectDuplicates([makeSkill()]);
    expect(report.duplicateGroups).toHaveLength(0);
  });

  it("detects same dirName at different locations", () => {
    const skills = [
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/home/user/.claude/skills/code-review",
        location: "global-claude",
        provider: "claude",
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/home/user/.codex/skills/code-review",
        location: "global-codex",
        provider: "codex",
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].key).toBe("code-review");
    expect(report.duplicateGroups[0].reason).toBe("same-dirName");
    expect(report.duplicateGroups[0].instances).toHaveLength(2);
    expect(report.totalDuplicateInstances).toBe(2);
  });

  it("does not flag same dirName at same location as duplicate", () => {
    const skills = [
      makeSkill({
        dirName: "code-review",
        path: "/home/user/.claude/skills/code-review",
        location: "global-claude",
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(0);
  });

  it("detects same frontmatter name with different dirName", () => {
    const skills = [
      makeSkill({
        dirName: "code-review-v1",
        name: "Code Review",
        path: "/home/user/.claude/skills/code-review-v1",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "code-review-v2",
        name: "Code Review",
        path: "/home/user/.claude/skills/code-review-v2",
        location: "global-claude",
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].key).toBe("Code Review");
    expect(report.duplicateGroups[0].reason).toBe("same-frontmatterName");
    expect(report.duplicateGroups[0].instances).toHaveLength(2);
  });

  it("detects three copies of same dirName", () => {
    const skills = [
      makeSkill({
        dirName: "deploy",
        path: "/home/user/.claude/skills/deploy",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "deploy",
        path: "/home/user/.codex/skills/deploy",
        location: "global-codex",
      }),
      makeSkill({
        dirName: "deploy",
        path: "/project/.claude/skills/deploy",
        location: "project-claude",
        scope: "project",
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].instances).toHaveLength(3);
    expect(report.totalDuplicateInstances).toBe(3);
  });

  it("does not double-report skills covered by dirName rule under name rule", () => {
    // Same dirName AND same name — should only appear once as same-dirName
    const skills = [
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/home/user/.claude/skills/code-review",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/home/user/.codex/skills/code-review",
        location: "global-codex",
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].reason).toBe("same-dirName");
  });

  it("sorts groups: same-dirName before same-frontmatterName", () => {
    const skills = [
      // same-frontmatterName group
      makeSkill({
        dirName: "review-a",
        name: "Review Tool",
        path: "/a",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "review-b",
        name: "Review Tool",
        path: "/b",
        location: "global-claude",
      }),
      // same-dirName group
      makeSkill({
        dirName: "deploy",
        name: "deploy",
        path: "/c",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "deploy",
        name: "deploy",
        path: "/d",
        location: "global-codex",
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(2);
    expect(report.duplicateGroups[0].reason).toBe("same-dirName");
    expect(report.duplicateGroups[1].reason).toBe("same-frontmatterName");
  });

  it("handles mixed duplicates correctly", () => {
    const skills = [
      // dirName group
      makeSkill({
        dirName: "lint",
        name: "Linter",
        path: "/claude/lint",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "lint",
        name: "Linter",
        path: "/codex/lint",
        location: "global-codex",
      }),
      // name group (different dirNames, same name)
      makeSkill({
        dirName: "format-v1",
        name: "Formatter",
        path: "/claude/format-v1",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "format-v2",
        name: "Formatter",
        path: "/claude/format-v2",
        location: "global-claude",
      }),
      // unique skill
      makeSkill({
        dirName: "unique",
        name: "Unique",
        path: "/claude/unique",
        location: "global-claude",
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(2);
    expect(report.totalSkills).toBe(5);
    expect(report.totalDuplicateInstances).toBe(4);
  });

  it("produces valid scannedAt timestamp", () => {
    const report = detectDuplicates([]);
    const date = new Date(report.scannedAt);
    expect(date.getTime()).not.toBeNaN();
  });

  it("does not flag symlink and its target as duplicates", () => {
    const skills = [
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/home/user/.agents/skills/code-review",
        realPath: "/home/user/.agents/skills/code-review",
        location: "global-custom",
        provider: "custom",
        isSymlink: false,
        symlinkTarget: null,
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/home/user/.claude/skills/code-review",
        realPath: "/home/user/.agents/skills/code-review",
        location: "global-claude",
        provider: "claude",
        isSymlink: true,
        symlinkTarget: "../../.agents/skills/code-review",
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(0);
  });

  it("keeps the non-symlink entry when deduplicating by realPath", () => {
    const skills = [
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/home/user/.claude/skills/code-review",
        realPath: "/home/user/.agents/skills/code-review",
        location: "global-claude",
        provider: "claude",
        isSymlink: true,
        symlinkTarget: "../../.agents/skills/code-review",
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/home/user/.agents/skills/code-review",
        realPath: "/home/user/.agents/skills/code-review",
        location: "global-custom",
        provider: "custom",
        isSymlink: false,
        symlinkTarget: null,
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(0);
    expect(report.totalSkills).toBe(2);
  });

  it("still detects true duplicates when symlinks are present", () => {
    const skills = [
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/home/user/.agents/skills/code-review",
        realPath: "/home/user/.agents/skills/code-review",
        location: "global-custom",
        provider: "custom",
        isSymlink: false,
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/home/user/.claude/skills/code-review",
        realPath: "/home/user/.agents/skills/code-review",
        location: "global-claude",
        provider: "claude",
        isSymlink: true,
        symlinkTarget: "../../.agents/skills/code-review",
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/home/user/.codex/skills/code-review",
        realPath: "/home/user/.codex/skills/code-review",
        location: "global-codex",
        provider: "codex",
        isSymlink: false,
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].reason).toBe("same-dirName");
    expect(report.duplicateGroups[0].instances).toHaveLength(2);
  });

  it("treats two non-symlink rows with the same realPath as one installation", () => {
    const shared = "/home/user/.agents/skills/code-review";
    const skills = [
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: shared,
        originalPath: shared,
        realPath: shared,
        location: "global-agents",
        scope: "global",
        provider: "agents",
        isSymlink: false,
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: shared,
        originalPath: shared,
        realPath: shared,
        location: "project-agents",
        scope: "project",
        provider: "agents",
        isSymlink: false,
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(0);
    expect(report.totalSkills).toBe(2);
  });

  it("does not report the same .agents/skills dir as global and project when cwd is home", () => {
    const home = "/home/user";
    const realPath = `${home}/.agents/skills/code-review`;
    const skills = [
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: `${home}/.agents/skills/code-review`,
        originalPath: `${home}/.agents/skills/code-review`,
        realPath,
        location: "global-agents",
        scope: "global",
        provider: "agents",
        isSymlink: false,
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: `${home}/.agents/skills/code-review`,
        originalPath: "./.agents/skills/code-review",
        realPath,
        location: "project-agents",
        scope: "project",
        provider: "agents",
        isSymlink: false,
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(0);
    expect(report.totalDuplicateInstances).toBe(0);
  });

  it("keeps the preferred winner at the first-seen slot across ≥3 same-realPath entries", () => {
    // Regression guard for the O(1) dedupe map (#680): three skills share one
    // realPath, interleaved with unique entries. The last preference-winner
    // (global-scope, non-symlink) must win and stay at the first-seen slot.
    const shared = "/home/user/.agents/skills/code-review";
    const skills = [
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/home/user/.claude/skills/code-review",
        realPath: shared,
        location: "global-claude",
        provider: "claude",
        isSymlink: true,
        symlinkTarget: "../../.agents/skills/code-review",
      }),
      makeSkill({
        dirName: "uniq-one",
        name: "uniq-one",
        path: "/home/user/.agents/skills/uniq-one",
        realPath: "/home/user/.agents/skills/uniq-one",
        location: "global-agents",
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/home/user/.agents/skills/code-review",
        realPath: shared,
        location: "project-agents",
        scope: "project",
        provider: "agents",
        isSymlink: false,
      }),
      makeSkill({
        dirName: "uniq-two",
        name: "uniq-two",
        path: "/home/user/.agents/skills/uniq-two",
        realPath: "/home/user/.agents/skills/uniq-two",
        location: "global-agents",
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: shared,
        originalPath: shared,
        realPath: shared,
        location: "global-agents",
        scope: "global",
        provider: "agents",
        isSymlink: false,
      }),
      // Same dirName but a different realPath — forces a Rule-1 group so the
      // dedupe winner is observable in `instances`.
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/work/repo/.agents/skills/code-review",
        realPath: "/work/repo/.agents/skills/code-review",
        location: "project-agents",
        scope: "project",
        provider: "agents",
        isSymlink: false,
      }),
    ];
    const report = detectDuplicates(skills);
    const group = report.duplicateGroups.find(
      (g) => g.key === "code-review" && g.reason === "same-dirName",
    );
    expect(group).toBeDefined();
    // Winner is the global-scope non-symlink, holding the first-seen slot.
    expect(group!.instances.map((i) => i.path)).toEqual([
      "/home/user/.agents/skills/code-review",
      "/work/repo/.agents/skills/code-review",
    ]);
    // The three same-realPath rows collapsed into one instance.
    expect(group!.instances.filter((i) => i.realPath === shared)).toHaveLength(
      1,
    );
  });

  it("still groups genuinely separate global and project copies", () => {
    const skills = [
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/home/user/.agents/skills/code-review",
        realPath: "/home/user/.agents/skills/code-review",
        location: "global-agents",
        scope: "global",
        provider: "agents",
        isSymlink: false,
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/project/.agents/skills/code-review",
        realPath: "/project/.agents/skills/code-review",
        location: "project-agents",
        scope: "project",
        provider: "agents",
        isSymlink: false,
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].reason).toBe("same-dirName");
    expect(report.duplicateGroups[0].instances).toHaveLength(2);
  });

  it("prefers the global instance when collapsing same-realPath non-symlinks", () => {
    const shared = "/home/user/.agents/skills/code-review";
    const other = "/home/user/.codex/skills/code-review";
    const skills = [
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: shared,
        realPath: shared,
        location: "project-agents",
        scope: "project",
        provider: "agents",
        isSymlink: false,
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: shared,
        realPath: shared,
        location: "global-agents",
        scope: "global",
        provider: "agents",
        isSymlink: false,
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: other,
        realPath: other,
        location: "global-codex",
        scope: "global",
        provider: "codex",
        isSymlink: false,
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].instances).toHaveLength(2);
    const scopes = report.duplicateGroups[0].instances.map((i) => i.location);
    expect(scopes).toContain("global-agents");
    expect(scopes).not.toContain("project-agents");
    expect(scopes).toContain("global-codex");
  });
});

describe("sortInstancesForKeep", () => {
  it("sorts global before project", () => {
    const instances = [
      makeSkill({ scope: "project", path: "/project/a" }),
      makeSkill({ scope: "global", path: "/global/a" }),
    ];
    const sorted = sortInstancesForKeep(instances);
    expect(sorted[0].scope).toBe("global");
    expect(sorted[1].scope).toBe("project");
  });

  it("sorts by provider label within same scope", () => {
    const instances = [
      makeSkill({ providerLabel: "Codex", path: "/codex/a" }),
      makeSkill({ providerLabel: "Claude Code", path: "/claude/a" }),
    ];
    const sorted = sortInstancesForKeep(instances);
    expect(sorted[0].providerLabel).toBe("Claude Code");
    expect(sorted[1].providerLabel).toBe("Codex");
  });

  it("sorts by path as tiebreaker", () => {
    const instances = [
      makeSkill({ path: "/z/skill" }),
      makeSkill({ path: "/a/skill" }),
    ];
    const sorted = sortInstancesForKeep(instances);
    expect(sorted[0].path).toBe("/a/skill");
    expect(sorted[1].path).toBe("/z/skill");
  });

  it("does not mutate the original array", () => {
    const instances = [
      makeSkill({ scope: "project", path: "/b" }),
      makeSkill({ scope: "global", path: "/a" }),
    ];
    const originalFirst = instances[0];
    sortInstancesForKeep(instances);
    expect(instances[0]).toBe(originalFirst);
  });
});

// ─── reasonLabel ──────────────────────────────────────────────────────────

describe("reasonLabel", () => {
  it("returns 'same dirName' for same-dirName", () => {
    expect(reasonLabel("same-dirName")).toBe("same dirName");
  });

  it("returns 'same name' for same-frontmatterName", () => {
    expect(reasonLabel("same-frontmatterName")).toBe("same name");
  });
});

// ─── formatAuditReport ──────────────────────────────────────────────────────

describe("formatAuditReport", () => {
  beforeEach(() => {
    (globalThis as any).__CLI_NO_COLOR = true;
  });
  afterEach(() => {
    delete (globalThis as any).__CLI_NO_COLOR;
  });

  it("returns green message when no duplicates", () => {
    const report = detectDuplicates([]);
    const output = formatAuditReport(report);
    expect(output).toContain("No duplicate skills found.");
  });

  it("shows duplicate group header with count", () => {
    const skills = [
      makeSkill({
        dirName: "deploy",
        path: "/claude/deploy",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "deploy",
        path: "/codex/deploy",
        location: "global-codex",
      }),
    ];
    const report = detectDuplicates(skills);
    const output = formatAuditReport(report);
    expect(output).toContain("1 duplicate group(s)");
    expect(output).toContain("2 total instances");
  });

  it("shows group key and reason", () => {
    const skills = [
      makeSkill({
        dirName: "deploy",
        path: "/claude/deploy",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "deploy",
        path: "/codex/deploy",
        location: "global-codex",
      }),
    ];
    const report = detectDuplicates(skills);
    const output = formatAuditReport(report);
    expect(output).toContain('"deploy"');
    expect(output).toContain("same dirName");
  });

  it("marks first sorted instance with [keep]", () => {
    const skills = [
      makeSkill({
        dirName: "deploy",
        path: "/codex/deploy",
        location: "global-codex",
        providerLabel: "Codex",
        scope: "project",
      }),
      makeSkill({
        dirName: "deploy",
        path: "/claude/deploy",
        location: "global-claude",
        providerLabel: "Claude Code",
        scope: "global",
      }),
    ];
    const report = detectDuplicates(skills);
    const output = formatAuditReport(report);
    expect(output).toContain("[keep]");
  });

  it("shows asm audit instruction", () => {
    const skills = [
      makeSkill({
        dirName: "deploy",
        path: "/claude/deploy",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "deploy",
        path: "/codex/deploy",
        location: "global-codex",
      }),
    ];
    const report = detectDuplicates(skills);
    const output = formatAuditReport(report);
    expect(output).toContain("asm audit -y");
  });

  it("[keep] names the copy `asm audit --yes` keeps, even when stripping would reorder it (#830)", () => {
    // ICU collation ignores ESC but sorts `?` before letters, so sorting the
    // stripped paths would put "\x1bzz" first. The keep order must come from
    // the original paths, like the removal in src/commands/audit.ts.
    const skills = [
      makeSkill({ name: "dup", dirName: "\x1bzz", path: "/s/\x1bzz" }),
      makeSkill({ name: "dup", dirName: "b", path: "/s/b" }),
    ];
    expect("/s/\x1bzz".localeCompare("/s/b")).toBe(1);
    expect("/s/?zz".localeCompare("/s/b")).toBe(-1);
    const report = detectDuplicates(skills);
    const kept = sortInstancesForKeep(report.duplicateGroups[0].instances)[0];
    expect(kept.path).toBe("/s/b");

    const lines = formatAuditReport(report).split("\n");
    const keepRow = lines.find((l) => l.includes("[keep]"));
    expect(keepRow?.trimEnd().endsWith("/s/b")).toBe(true);
    expect(lines.some((l) => l.trimEnd().endsWith("/s/?zz"))).toBe(true);
    // eslint-disable-next-line no-control-regex
    expect(lines.join("\n")).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
  });

  it("strips the group key, variants and versions at render (#830)", () => {
    const skills = [
      makeSkill({
        name: "Dup\x1b",
        dirName: "dup\x1b",
        path: "/claude/dup",
        location: "global-claude",
        version: "1.0\x07",
      }),
      makeSkill({
        name: "dup\x1b",
        dirName: "dup\x1b",
        path: "/codex/dup",
        location: "global-codex",
        version: "2.0\x07",
      }),
    ];
    const report = detectDuplicates(skills);
    const output = formatAuditReport(report);
    expect(output).toContain("v2.0?, v1.0?");
    expect(output).toContain('"dup?"');
    // eslint-disable-next-line no-control-regex
    expect(output).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
  });

  it("strips each spelling on the variants line (#830)", () => {
    const skills = [
      makeSkill({
        name: "Dup\x1b[31mX",
        dirName: "Dup\x1b[31mX",
        path: "/claude/a",
        location: "global-claude",
      }),
      makeSkill({
        name: "dup\x1b[31mx",
        dirName: "dup\x1b[31mx",
        path: "/codex/b",
        location: "global-codex",
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups[0].variants).toHaveLength(2);
    const output = formatAuditReport(report);
    expect(output).toContain('variants: "Dup?[31mX", "dup?[31mx"');
    // eslint-disable-next-line no-control-regex
    expect(output).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
  });
});

// ─── formatAuditReportJSON ──────────────────────────────────────────────────

describe("formatAuditReportJSON", () => {
  it("returns valid JSON", () => {
    const report = detectDuplicates([]);
    const output = formatAuditReportJSON(report);
    const parsed = JSON.parse(output);
    expect(parsed.totalSkills).toBe(0);
    expect(parsed.duplicateGroups).toHaveLength(0);
  });

  it("includes all report fields", () => {
    const skills = [
      makeSkill({
        dirName: "deploy",
        path: "/claude/deploy",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "deploy",
        path: "/codex/deploy",
        location: "global-codex",
      }),
    ];
    const report = detectDuplicates(skills);
    const output = formatAuditReportJSON(report);
    const parsed = JSON.parse(output);
    expect(parsed.scannedAt).toBeTruthy();
    expect(parsed.totalSkills).toBe(2);
    expect(parsed.duplicateGroups).toHaveLength(1);
    expect(parsed.totalDuplicateInstances).toBe(2);
  });
});

// ─── normalizeSkillKey (#564) ───────────────────────────────────────────────

describe("normalizeSkillKey", () => {
  it("lowercases the key", () => {
    expect(normalizeSkillKey("Code-Review")).toBe("code-review");
  });

  it("folds underscores and whitespace to hyphens", () => {
    expect(normalizeSkillKey("code_review")).toBe("code-review");
    expect(normalizeSkillKey("code review")).toBe("code-review");
  });

  it("collapses separator runs and trims edges", () => {
    expect(normalizeSkillKey("-Code_ Review-")).toBe("code-review");
    expect(normalizeSkillKey("my--skill")).toBe("my-skill");
  });

  it("keeps dots and digits so distinct skills stay distinct", () => {
    expect(normalizeSkillKey("skill.v2")).toBe("skill.v2");
    expect(normalizeSkillKey("skill.v2")).not.toBe(
      normalizeSkillKey("skill-v2"),
    );
    expect(normalizeSkillKey("skill-one")).not.toBe(
      normalizeSkillKey("skillone"),
    );
  });
});

// ─── compareVersions / distinctVersions (#567) ──────────────────────────────

describe("compareVersions", () => {
  it("compares numeric segments numerically", () => {
    expect(compareVersions("2.10.0", "2.9.0")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.1")).toBeLessThan(0);
  });

  it("sorts a missing segment below a present one", () => {
    expect(compareVersions("1.0", "1.0.1")).toBeLessThan(0);
    expect(compareVersions("2.0", "1.0")).toBeGreaterThan(0);
  });

  it("returns 0 for equal versions", () => {
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
  });
});

describe("distinctVersions", () => {
  it("dedupes and sorts ascending, ignoring empty versions", () => {
    const instances = [
      makeSkill({ version: "2.0.0" }),
      makeSkill({ version: "1.0.0" }),
      makeSkill({ version: "" }),
      makeSkill({ version: "2.0.0" }),
    ];
    expect(distinctVersions(instances)).toEqual(["1.0.0", "2.0.0"]);
  });
});

// ─── case/separator-normalized grouping (#564) ─────────────────────────────

describe("detectDuplicates normalization (#564)", () => {
  it("groups dirNames differing only by case", () => {
    const skills = [
      makeSkill({
        dirName: "Code-Review",
        name: "Code-Review",
        path: "/claude/Code-Review",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/codex/code-review",
        location: "global-codex",
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].reason).toBe("same-dirName");
    expect(report.duplicateGroups[0].key).toBe("Code-Review");
    expect(report.duplicateGroups[0].instances).toHaveLength(2);
  });

  it("groups dirNames differing only by separator", () => {
    const skills = [
      makeSkill({
        dirName: "code_review",
        name: "code_review",
        path: "/claude/code_review",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/codex/code-review",
        location: "global-codex",
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].reason).toBe("same-dirName");
  });

  it("does not merge legitimately distinct skill names", () => {
    const skills = [
      makeSkill({
        dirName: "skill-one",
        name: "skill-one",
        path: "/claude/skill-one",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "skillone",
        name: "skillone",
        path: "/codex/skillone",
        location: "global-codex",
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(0);
  });

  it("preserves original spellings in key and variants", () => {
    const skills = [
      makeSkill({
        dirName: "Code_Review",
        name: "Code_Review",
        path: "/claude/Code_Review",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/codex/code-review",
        location: "global-codex",
      }),
    ];
    const report = detectDuplicates(skills);
    const group = report.duplicateGroups[0];
    expect(group.key).toBe("Code_Review");
    expect(group.variants).toContain("Code_Review");
    expect(group.variants).toContain("code-review");
    const output = formatAuditReport(report);
    expect(output).toContain('"Code_Review"');
    expect(output).toContain('variants: "Code_Review", "code-review"');
  });

  it("omits variants when every instance spells its name identically", () => {
    const skills = [
      makeSkill({
        dirName: "deploy",
        name: "deploy",
        path: "/claude/deploy",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "deploy",
        name: "deploy",
        path: "/codex/deploy",
        location: "global-codex",
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups[0].variants).toBeUndefined();
  });

  it("groups frontmatter names differing only by case across dirNames", () => {
    const skills = [
      makeSkill({
        dirName: "review-a",
        name: "Review Tool",
        path: "/claude/review-a",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "review-b",
        name: "review tool",
        path: "/claude/review-b",
        location: "global-claude",
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].reason).toBe("same-frontmatterName");
    expect(report.duplicateGroups[0].key).toBe("Review Tool");
  });

  it("groups frontmatter names differing only by separator across dirNames", () => {
    const skills = [
      makeSkill({
        dirName: "format-a",
        name: "Code Formatter",
        path: "/claude/format-a",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "format-b",
        name: "code_formatter",
        path: "/claude/format-b",
        location: "global-claude",
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].reason).toBe("same-frontmatterName");
  });

  it("does not double-report case-variant dirNames under both rules", () => {
    const skills = [
      makeSkill({
        dirName: "Deploy",
        name: "Deploy",
        path: "/claude/Deploy",
        location: "global-claude",
      }),
      makeSkill({
        dirName: "deploy",
        name: "deploy",
        path: "/codex/deploy",
        location: "global-codex",
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].reason).toBe("same-dirName");
    expect(report.totalDuplicateInstances).toBe(2);
  });
});

// ─── version divergence (#567) ─────────────────────────────────────────────

describe("detectDuplicates version divergence (#567)", () => {
  function sameDirTwoLocations(versionA: string, versionB: string) {
    return [
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/claude/code-review",
        location: "global-claude",
        version: versionA,
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/codex/code-review",
        location: "global-codex",
        version: versionB,
      }),
    ];
  }

  it("flags groups where instance versions differ", () => {
    const report = detectDuplicates(sameDirTwoLocations("1.0.0", "2.0.0"));
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].versionDivergence).toBe(true);
  });

  it("does not flag groups where all versions match", () => {
    const report = detectDuplicates(sameDirTwoLocations("1.0.0", "1.0.0"));
    expect(report.duplicateGroups[0].versionDivergence).toBe(false);
  });

  it("ignores empty versions when computing divergence", () => {
    const report = detectDuplicates(sameDirTwoLocations("", "1.0.0"));
    expect(report.duplicateGroups[0].versionDivergence).toBe(false);
  });

  it("shows each instance's version in the formatted report", () => {
    const report = detectDuplicates(sameDirTwoLocations("1.0.0", "2.0.0"));
    const output = formatAuditReport(report);
    expect(output).toContain("(v1.0.0)");
    expect(output).toContain("(v2.0.0)");
  });

  it("visibly flags divergent groups newest-first", () => {
    const report = detectDuplicates(sameDirTwoLocations("1.0.0", "2.0.0"));
    const output = formatAuditReport(report);
    expect(output).toContain(
      "versions differ: v2.0.0, v1.0.0 — possible upgrade/shadow",
    );
    expect(output).toContain("(v2.0.0)");
  });

  it("does not flag uniform-version groups in the formatted report", () => {
    const report = detectDuplicates(sameDirTwoLocations("1.0.0", "1.0.0"));
    const output = formatAuditReport(report);
    expect(output).not.toContain("versions differ");
  });

  it("carries divergence and variants through the JSON output", () => {
    const skills = [
      makeSkill({
        dirName: "Code_Review",
        name: "Code_Review",
        path: "/claude/Code_Review",
        location: "global-claude",
        version: "1.0.0",
      }),
      makeSkill({
        dirName: "code-review",
        name: "code-review",
        path: "/codex/code-review",
        location: "global-codex",
        version: "2.0.0",
      }),
    ];
    const parsed = JSON.parse(formatAuditReportJSON(detectDuplicates(skills)));
    expect(parsed.duplicateGroups[0].versionDivergence).toBe(true);
    expect(parsed.duplicateGroups[0].variants).toEqual([
      "Code_Review",
      "code-review",
    ]);
  });
});

// ─── content fingerprinting (#562) ─────────────────────────────────────────

const BODY_A = "# Steps\n\nDo the thing.";
const BODY_B = "# Steps\n\nDo the other thing.";
const fm = (name: string, body: string): string =>
  `---\nname: ${name}\ndescription: d\n---\n${body}\n`;

function withContent(overrides: Partial<SkillInfo>): SkillInfo {
  return makeSkill(overrides);
}

describe("extractSkillMdBody (#562)", () => {
  it("returns everything after the closing frontmatter delimiter", () => {
    expect(extractSkillMdBody(fm("x", BODY_A))).toBe(`${BODY_A}\n`);
  });

  it("returns whole content when there is no frontmatter", () => {
    expect(extractSkillMdBody(BODY_A)).toBe(BODY_A);
  });

  it("treats unterminated frontmatter as plain content", () => {
    const content = "---\nname: x\nno closing delimiter";
    expect(extractSkillMdBody(content)).toBe(content);
  });

  it("tolerates CRLF delimiters", () => {
    const content = "---\r\nname: x\r\n---\r\nbody\r\n";
    expect(extractSkillMdBody(content)).toBe("body\r\n");
  });
});

describe("skillContentFingerprint (#562)", () => {
  it("matches renamed copies whose bodies are identical", () => {
    const a = withContent({
      dirName: "alpha",
      path: "/a",
      _skillMdContent: fm("alpha", BODY_A),
    });
    const b = withContent({
      dirName: "beta",
      path: "/b",
      _skillMdContent: fm("beta", BODY_A),
    });
    expect(skillContentFingerprint(a)).toBe(skillContentFingerprint(b));
  });

  it("differs when bodies differ", () => {
    const a = withContent({ path: "/a", _skillMdContent: fm("x", BODY_A) });
    const b = withContent({ path: "/b", _skillMdContent: fm("x", BODY_B) });
    expect(skillContentFingerprint(a)).not.toBe(skillContentFingerprint(b));
  });

  it("returns null when the content cache is absent", () => {
    expect(skillContentFingerprint(makeSkill())).toBeNull();
  });
});

describe("ensureSkillMdContent (#562)", () => {
  it("fills the cache non-enumerably so JSON output never leaks it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "asm-audit-md-"));
    try {
      const skill = makeSkill({ path: dir });
      await writeFile(
        join(dir, "SKILL.md"),
        `---\nname: x\n---\n${BODY_A}\n`,
        "utf-8",
      );
      await ensureSkillMdContent(skill);
      expect(skill._skillMdContent).toContain(BODY_A);
      // The scanner's private cache must never reach serialized output.
      expect(JSON.stringify(skill)).not.toContain("_skillMdContent");
      expect(JSON.stringify(skill)).not.toContain(BODY_A);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("leaves the cache unset when SKILL.md is unreadable", async () => {
    const skill = makeSkill({ path: "/nonexistent/asm-audit-missing" });
    await ensureSkillMdContent(skill);
    expect(skillContentFingerprint(skill)).toBeNull();
  });
});

describe("detectDuplicates content classification (#562)", () => {
  function sameDirTwoLocations(bodyA: string, bodyB: string) {
    return [
      withContent({
        dirName: "code-review",
        name: "code-review",
        path: "/claude/code-review",
        location: "global-claude",
        _skillMdContent: fm("code-review", bodyA),
      }),
      withContent({
        dirName: "code-review",
        name: "code-review",
        path: "/codex/code-review",
        location: "global-codex",
        _skillMdContent: fm("code-review", bodyB),
      }),
    ];
  }

  it("tags a group identical when every member hashes the same", () => {
    const report = detectDuplicates(sameDirTwoLocations(BODY_A, BODY_A));
    expect(report.duplicateGroups[0].contentClass).toBe("identical");
  });

  it("tags a group diverged when any member differs", () => {
    const report = detectDuplicates(sameDirTwoLocations(BODY_A, BODY_B));
    expect(report.duplicateGroups[0].contentClass).toBe("diverged");
  });

  it("omits classification when any instance has no cached content", () => {
    const skills = sameDirTwoLocations(BODY_A, BODY_B);
    delete (skills[1] as { _skillMdContent?: string })._skillMdContent;
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups[0].contentClass).toBeUndefined();
  });

  it("classifies independently of version divergence", () => {
    const skills = sameDirTwoLocations(BODY_A, BODY_A);
    skills[1].version = "2.0.0";
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups[0].versionDivergence).toBe(true);
    expect(report.duplicateGroups[0].contentClass).toBe("identical");
  });

  it("shows the classification and force hint in the formatted report", () => {
    let output = formatAuditReport(
      detectDuplicates(sameDirTwoLocations(BODY_A, BODY_A)),
    );
    expect(output).toContain("identical copies");

    output = formatAuditReport(
      detectDuplicates(sameDirTwoLocations(BODY_A, BODY_B)),
    );
    expect(output).toContain("diverged copies");
    expect(output).toContain("--force");
  });

  it("carries contentClass through the JSON output", () => {
    const parsed = JSON.parse(
      formatAuditReportJSON(
        detectDuplicates(sameDirTwoLocations(BODY_A, BODY_B)),
      ),
    );
    expect(parsed.duplicateGroups[0].contentClass).toBe("diverged");
  });
});

describe("detectDuplicates same-content rule (#562)", () => {
  function renamedIdenticalPair() {
    return [
      withContent({
        dirName: "alpha-skill",
        name: "Alpha Skill",
        path: "/claude/alpha-skill",
        location: "global-claude",
        _skillMdContent: fm("Alpha Skill", BODY_A),
      }),
      withContent({
        dirName: "beta-skill",
        name: "Beta Skill",
        path: "/codex/beta-skill",
        location: "global-codex",
        _skillMdContent: fm("Beta Skill", BODY_A),
      }),
    ];
  }

  it("surfaces different-name skills with byte-identical bodies", () => {
    const report = detectDuplicates(renamedIdenticalPair());
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].reason).toBe("same-content");
    expect(report.duplicateGroups[0].contentClass).toBe("identical");
    expect(report.totalDuplicateInstances).toBe(2);
  });

  it("does not group different bodies under different names", () => {
    const skills = [
      withContent({
        dirName: "alpha-skill",
        name: "Alpha Skill",
        path: "/a",
        location: "global-claude",
        _skillMdContent: fm("Alpha Skill", BODY_A),
      }),
      withContent({
        dirName: "beta-skill",
        name: "Beta Skill",
        path: "/b",
        location: "global-codex",
        _skillMdContent: fm("Beta Skill", BODY_B),
      }),
    ];
    expect(detectDuplicates(skills).duplicateGroups).toHaveLength(0);
  });

  it("does not re-group skills already covered by the name rules", () => {
    const skills = [
      withContent({
        dirName: "code-review",
        name: "code-review",
        path: "/claude/code-review",
        location: "global-claude",
        _skillMdContent: fm("code-review", BODY_A),
      }),
      withContent({
        dirName: "code-review",
        name: "code-review",
        path: "/codex/code-review",
        location: "global-codex",
        _skillMdContent: fm("code-review", BODY_A),
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].reason).toBe("same-dirName");
  });

  it("does not double-report a same-frontmatterName pair as same-content", () => {
    const skills = [
      withContent({
        dirName: "alpha-skill",
        name: "review",
        path: "/claude/alpha-skill",
        location: "global-claude",
        _skillMdContent: fm("review", BODY_A),
      }),
      withContent({
        dirName: "beta-skill",
        name: "review",
        path: "/codex/beta-skill",
        location: "global-codex",
        _skillMdContent: fm("review", BODY_A),
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].reason).toBe("same-frontmatterName");
  });

  it("sorts same-content groups after the name-based rules", () => {
    const skills = [
      ...renamedIdenticalPair(),
      withContent({
        dirName: "deploy",
        name: "deploy",
        path: "/claude/deploy",
        location: "global-claude",
        _skillMdContent: fm("deploy", BODY_B),
      }),
      withContent({
        dirName: "deploy",
        name: "deploy",
        path: "/codex/deploy",
        location: "global-codex",
        _skillMdContent: fm("deploy", BODY_B),
      }),
    ];
    const report = detectDuplicates(skills);
    expect(report.duplicateGroups.map((g) => g.reason)).toEqual([
      "same-dirName",
      "same-content",
    ]);
  });

  it("labels the new reason in human output", () => {
    expect(reasonLabel("same-content")).toBe("identical content");
    const output = formatAuditReport(detectDuplicates(renamedIdenticalPair()));
    expect(output).toContain("identical content");
  });

  it("carries the same-content reason through the JSON output", () => {
    const parsed = JSON.parse(
      formatAuditReportJSON(detectDuplicates(renamedIdenticalPair())),
    );
    expect(parsed.duplicateGroups[0].reason).toBe("same-content");
    expect(parsed.duplicateGroups[0].contentClass).toBe("identical");
  });

  it("never fills the cache from a SKILL.md linked outside the folder (#795)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "asm-audit-md-out-"));
    try {
      await mkdir(join(dir, "skill"));
      await writeFile(join(dir, "secret.md"), `---\nname: x\n---\n${BODY_A}\n`);
      await symlink(join(dir, "secret.md"), join(dir, "skill", "SKILL.md"));
      const skill = makeSkill({ path: join(dir, "skill") });
      await ensureSkillMdContent(skill);
      expect(skill._skillMdContent).toBeUndefined();
      expect(skillContentFingerprint(skill)).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("formatAuditReport with dangling symlinks (#1025)", () => {
  const danglingLink: DanglingSkillLink = {
    dirName: "broken-skill",
    path: "/home/user/.claude/skills/broken-skill",
    originalPath: "/home/user/.claude/skills/broken-skill",
    location: "global-claude",
    scope: "global",
    provider: "claude",
    providerLabel: "Claude Code",
    symlinkTarget: "/home/user/moved-repo/broken-skill",
  };

  it("renders a dangling-only report in human and JSON output", () => {
    const report = {
      ...detectDuplicates([]),
      danglingLinks: [danglingLink],
    };

    const output = formatAuditReport(report);
    expect(output).toContain("No duplicate skills found.");
    expect(output).toContain("Found 1 dangling symlink(s):");
    expect(output).toContain('"broken-skill"');
    expect(output).toContain("[dangling]");
    expect(output).toContain("moved-repo/broken-skill");
    expect(output).toContain("asm uninstall <name> -p <tool> -s <scope>");
    expect(output).not.toContain("asm audit -y");

    const parsed = JSON.parse(formatAuditReportJSON(report));
    expect(parsed.duplicateGroups).toEqual([]);
    expect(parsed.danglingLinks).toEqual([danglingLink]);
  });

  it("renders both duplicate groups and dangling symlinks together in a mixed report", () => {
    const base = detectDuplicates([
      makeSkill({
        name: "review",
        dirName: "review",
        path: "/home/user/.claude/skills/review",
        location: "global-claude",
        provider: "claude",
        providerLabel: "Claude Code",
      }),
      makeSkill({
        name: "review",
        dirName: "review",
        path: "/home/user/.codex/skills/review",
        location: "global-codex",
        provider: "codex",
        providerLabel: "Codex",
      }),
    ]);
    const report = {
      ...base,
      danglingLinks: [danglingLink],
    };

    const output = formatAuditReport(report);
    expect(output).toContain("Found 1 duplicate group(s)");
    expect(output).toContain('"review"');
    expect(output).toContain("asm audit -y");
    expect(output).toContain("Found 1 dangling symlink(s):");
    expect(output).toContain('"broken-skill"');
    expect(output).toContain("[dangling]");
    expect(output).toContain("asm uninstall <name> -p <tool> -s <scope>");

    const parsed = JSON.parse(formatAuditReportJSON(report));
    expect(parsed.duplicateGroups).toHaveLength(1);
    expect(parsed.danglingLinks).toEqual([danglingLink]);
  });
});
