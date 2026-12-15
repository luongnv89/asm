import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
  searchSkills,
  buildSearchIndex,
  writeSearchIndex,
  compareSearchResults,
  getAllIndexedSkills,
  getTotalSkillCount,
  loadAllIndices,
  getMissingMetadataFields,
  resolveIndexedSkillByName,
  _resetMemo,
  _getReadFileCount,
  _searchedViaSearchIndexLast,
} from "./skill-index";
import type { IndexedSkillMatch } from "./skill-index";
import {
  getSkillIndexResourcesPath,
  getBundledIndexDir,
  getBundledSearchIndexPath,
  getIndexDir,
} from "./config";
import type { IndexedSkill } from "./utils/types";

// The slim search index tests (#1051) point the bundled paths at a temp
// corpus; every other test leaves both null and gets the real paths.
const bundledPaths = vi.hoisted(() => ({
  indexDir: null as string | null,
  searchIndexPath: null as string | null,
}));

vi.mock("./config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./config")>();
  return {
    ...actual,
    getBundledIndexDir: () =>
      bundledPaths.indexDir ?? actual.getBundledIndexDir(),
    getBundledSearchIndexPath: () =>
      bundledPaths.searchIndexPath ?? actual.getBundledSearchIndexPath(),
  };
});

// These tests exercise loadAllIndices/searchSkills/etc. against the bundled
// index that ships with the package (data/skill-index/). The user index dir
// is the vitest sandbox (ASM_CONFIG_DIR), so host ~/.config is not merged.

describe("loadAllIndices", () => {
  beforeEach(() => _resetMemo());
  afterEach(() => _resetMemo());

  it("returns an array", async () => {
    const indices = await loadAllIndices();
    expect(Array.isArray(indices)).toBe(true);
  });

  it("each index has required fields", async () => {
    const indices = await loadAllIndices();
    for (const idx of indices) {
      expect(typeof idx.owner).toBe("string");
      expect(typeof idx.repo).toBe("string");
      expect(typeof idx.skillCount).toBe("number");
      expect(Array.isArray(idx.skills)).toBe(true);
    }
  });

  it("second call costs ≤ 5 ms (memoization benchmark)", async () => {
    // First call — cold, reads and parses the full corpus
    const t0 = performance.now();
    await loadAllIndices();
    const cold = performance.now() - t0;

    // Second call — should hit the cache (no reset)
    const t1 = performance.now();
    await loadAllIndices();
    const warm = performance.now() - t1;

    // Warm call must be dramatically faster than cold
    expect(warm).toBeLessThanOrEqual(5);
    expect(warm).toBeLessThan(cold * 0.3);
  });

  it("corpus is read from disk exactly once per process", async () => {
    // First call — reads all files
    await loadAllIndices();
    const afterFirst = _getReadFileCount();

    // Second call — should not read any files
    await loadAllIndices();
    const afterSecond = _getReadFileCount();

    expect(afterSecond).toBe(afterFirst);
  });
});

describe("getTotalSkillCount", () => {
  beforeEach(() => _resetMemo());
  afterEach(() => _resetMemo());

  it("returns a non-negative number", async () => {
    const count = await getTotalSkillCount();
    expect(typeof count).toBe("number");
    expect(count).toBeGreaterThanOrEqual(0);
  });

  it("matches sum of all index skill counts", async () => {
    const indices = await loadAllIndices();
    const expected = indices.reduce((sum, idx) => sum + idx.skillCount, 0);
    const actual = await getTotalSkillCount();
    expect(actual).toBe(expected);
  });

  it("warm call is instant (cached from loadAllIndices)", async () => {
    // First call populates the cache
    await getTotalSkillCount();

    // Second call — should hit the cache
    const t0 = performance.now();
    await getTotalSkillCount();
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThanOrEqual(5);
  });
});

describe("searchSkills", () => {
  it("returns results as SearchResult objects", async () => {
    const results = await searchSkills("test");
    expect(Array.isArray(results)).toBe(true);
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) {
      expect(r).toHaveProperty("skill");
      expect(r).toHaveProperty("repo");
      expect(r).toHaveProperty("score");
      expect(r.score).toBeGreaterThan(0);
    }
  });

  it("returns empty array for gibberish query", async () => {
    const results = await searchSkills("zzzzxyz999nonexistent");
    expect(results).toHaveLength(0);
  });

  it("respects the limit parameter", async () => {
    const results = await searchSkills("skill", 3);
    expect(results.length).toBeLessThanOrEqual(3);
  });

  it("results are sorted by score descending", async () => {
    const results = await searchSkills("code", 50);
    for (let i = 1; i < results.length; i++) {
      expect(results[i].score).toBeLessThanOrEqual(results[i - 1].score);
    }
  });

  it("each result has valid skill structure including license and creator", async () => {
    const results = await searchSkills("deploy", 5);
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) {
      expect(typeof r.skill.name).toBe("string");
      expect(typeof r.skill.description).toBe("string");
      expect(typeof r.skill.version).toBe("string");
      expect(typeof r.skill.installUrl).toBe("string");
      expect(typeof r.repo.owner).toBe("string");
      expect(typeof r.repo.repo).toBe("string");
      expect("license" in r.skill).toBe(true);
      expect("creator" in r.skill).toBe(true);
    }
  });

  it("uses default limit of 20", async () => {
    const results = await searchSkills("a");
    expect(results.length).toBeLessThanOrEqual(20);
  });
});

describe("getAllIndexedSkills", () => {
  it("returns array of skill+repo pairs", async () => {
    const all = await getAllIndexedSkills();
    expect(Array.isArray(all)).toBe(true);
    for (const entry of all) {
      expect(entry).toHaveProperty("skill");
      expect(entry).toHaveProperty("repo");
      expect(typeof entry.skill.name).toBe("string");
      expect(typeof entry.repo.owner).toBe("string");
    }
  });
});

describe("getTotalSkillCount", () => {
  it("returns a non-negative number", async () => {
    const count = await getTotalSkillCount();
    expect(typeof count).toBe("number");
    expect(count).toBeGreaterThanOrEqual(0);
  });

  it("matches sum of all index skill counts", async () => {
    const indices = await loadAllIndices();
    const expected = indices.reduce((sum, idx) => sum + idx.skillCount, 0);
    const actual = await getTotalSkillCount();
    expect(actual).toBe(expected);
  });

  it("every index has skillCount matching skills.length", async () => {
    const indices = await loadAllIndices();
    for (const idx of indices) {
      expect(idx.skillCount).toBe(idx.skills.length);
    }
  });
});

describe("getMissingMetadataFields", () => {
  it("returns all fields for empty skill", () => {
    const skill: IndexedSkill = {
      name: "test",
      description: "desc",
      version: "",
      license: "",
      creator: "",
      compatibility: "",
      allowedTools: [],
      installUrl: "github:test/test",
      relPath: "test",
    };
    const missing = getMissingMetadataFields(skill);
    expect(missing).toContain("license");
    expect(missing).toContain("creator");
    expect(missing).toContain("version");
  });

  it("returns empty array for complete skill", () => {
    const skill: IndexedSkill = {
      name: "test",
      description: "desc",
      version: "1.0.0",
      license: "MIT",
      creator: "Test Author",
      compatibility: "",
      allowedTools: [],
      installUrl: "github:test/test",
      relPath: "test",
    };
    const missing = getMissingMetadataFields(skill);
    expect(missing).toHaveLength(0);
  });

  it("treats version 0.0.0 as missing", () => {
    const skill: IndexedSkill = {
      name: "test",
      description: "desc",
      version: "0.0.0",
      license: "MIT",
      creator: "Author",
      compatibility: "",
      allowedTools: [],
      installUrl: "github:test/test",
      relPath: "test",
    };
    const missing = getMissingMetadataFields(skill);
    expect(missing).toContain("version");
    expect(missing).not.toContain("license");
    expect(missing).not.toContain("creator");
  });
});

describe("searchSkills with tag filters", () => {
  const fixturePath = join(getIndexDir(), "issue-584_tag-fixture.json");

  beforeEach(async () => {
    await mkdir(getIndexDir(), { recursive: true });
    await writeFile(
      fixturePath,
      JSON.stringify({
        repoUrl: "https://github.com/issue-584/tag-fixture",
        owner: "issue-584",
        repo: "tag-fixture",
        updatedAt: "2026-01-01T00:00:00.000Z",
        skillCount: 3,
        skills: [
          { ...fixtureSkill("tagged-cli", "cli"), tags: ["CLI", "Testing"] },
          { ...fixtureSkill("tagged-web", "web"), tags: ["frontend"] },
          fixtureSkill("legacy-untagged", "legacy"),
        ],
      }),
      "utf-8",
    );
    _resetMemo();
  });

  afterEach(async () => {
    await rm(fixturePath, { force: true });
    _resetMemo();
  });

  it("normalizes loaded tags and backfills legacy records", async () => {
    const fixture = (await loadAllIndices()).find(
      (index) => index.owner === "issue-584",
    );
    expect(fixture?.skills.map((skill) => skill.tags)).toEqual([
      ["cli", "testing"],
      ["frontend"],
      [],
    ]);
  });

  it("uses AND semantics for one or more tag filters", async () => {
    expect(
      (await searchSkills("tagged", 20, { tags: ["CLI"] })).map(
        (result) => result.skill.name,
      ),
    ).toEqual(["tagged-cli"]);
    expect(
      (await searchSkills("tagged", 20, { tags: ["cli", "testing"] })).map(
        (result) => result.skill.name,
      ),
    ).toEqual(["tagged-cli"]);
    expect(
      await searchSkills("tagged", 20, { tags: ["cli", "frontend"] }),
    ).toEqual([]);
  });
});

describe("searchSkills ranking and exclusion (issue #905)", () => {
  const fixturePath = join(getIndexDir(), "issue-905_rank-fixture.json");

  function ranked(
    name: string,
    overallScore: number | undefined,
    tokenCount?: number,
  ): IndexedSkill {
    return {
      ...fixtureSkill(name, name),
      // Every row shares one description token, so the query "zqxtie"
      // gives the same lexical score unless the name itself contains it.
      description: "zqxtie widget helper",
      tokenCount,
      ...(overallScore === undefined
        ? {}
        : {
            evalSummary: {
              overallScore,
              grade: "B" as const,
              categories: [],
              evaluatedAt: "2026-01-01T00:00:00.000Z",
            },
          }),
    };
  }

  beforeEach(async () => {
    await mkdir(getIndexDir(), { recursive: true });
    // File order is deliberately the reverse of the expected ranking.
    const skills = [
      ranked("no-eval", undefined, 10),
      ranked("low-eval", 60, 10),
      ranked("zeta-tie", 90, 100),
      ranked("alpha-tie", 90, 100),
      ranked("high-eval-no-tokens", 90),
      ranked("high-eval-big", 90, 500),
      ranked("high-eval-small", 90, 50),
      ranked("zqxtie-name-match", 10, 9999),
    ];
    await writeFile(
      fixturePath,
      JSON.stringify({
        repoUrl: "https://github.com/issue-905/rank-fixture",
        owner: "issue-905",
        repo: "rank-fixture",
        updatedAt: "2026-01-01T00:00:00.000Z",
        skillCount: skills.length,
        skills,
      }),
      "utf-8",
    );
    _resetMemo();
  });

  afterEach(async () => {
    await rm(fixturePath, { force: true });
    _resetMemo();
  });

  it("keeps lexical relevance primary, then breaks ties by eval score, token count and name", async () => {
    const names = (await searchSkills("zqxtie", 20)).map((r) => r.skill.name);
    expect(names).toEqual([
      "zqxtie-name-match",
      "high-eval-small",
      "alpha-tie",
      "zeta-tie",
      "high-eval-big",
      "high-eval-no-tokens",
      "low-eval",
      "no-eval",
    ]);
  });

  it("drops excluded names before applying the limit", async () => {
    const results = await searchSkills(
      "zqxtie",
      3,
      undefined,
      new Set(["zqxtie-name-match", "high-eval-small"]),
    );
    expect(results.map((r) => r.skill.name)).toEqual([
      "alpha-tie",
      "zeta-tie",
      "high-eval-big",
    ]);
  });
});

describe("searchSkills with filters", () => {
  it("filter-only search with --missing returns results", async () => {
    // Many bundled skills have empty license/creator, others do not — this verifies the filter works
    const results = await searchSkills("", 100, { missing: ["license"] });
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) {
      expect(r.skill.license || "").toBe("");
    }
  });

  it("filter-only search with --has license excludes empty-license skills", async () => {
    const results = await searchSkills("", 100, { has: ["license"] });
    for (const r of results) {
      expect(r.skill.license.length).toBeGreaterThan(0);
    }
  });

  it("filters combine with query", async () => {
    const allResults = await searchSkills("code", 100);
    const filtered = await searchSkills("code", 100, { missing: ["license"] });
    expect(filtered.length).toBeLessThanOrEqual(allResults.length);
  });

  it("filters by model and user invocability independently", async () => {
    const modelOnly = await searchSkills("", 100, { modelInvocable: true });
    expect(modelOnly.length).toBeGreaterThan(0);
    for (const r of modelOnly) {
      expect(r.skill.modelInvocable).not.toBe(false);
    }
    const both = await searchSkills("", 100, {
      modelInvocable: true,
      userInvocable: true,
    });
    for (const r of both) {
      expect(r.skill.modelInvocable).not.toBe(false);
      expect(r.skill.userInvocable).not.toBe(false);
    }
    expect(both.length).toBeLessThanOrEqual(modelOnly.length);
  });
});

describe("Index resource integrity", () => {
  it("every enabled repo in resources has a corresponding index file", async () => {
    const resourcesPath = getSkillIndexResourcesPath();
    const resourcesJson = JSON.parse(
      await (await import("fs/promises")).readFile(resourcesPath, "utf-8"),
    );
    const indexDir = getBundledIndexDir();
    const indexFiles = await readdir(indexDir);
    const indexFileSet = new Set(indexFiles);

    for (const repo of resourcesJson.repos) {
      if (repo.enabled) {
        const expectedFilename = `${repo.owner}_${repo.repo}.json`;
        expect(indexFileSet.has(expectedFilename)).toBe(true);
      }
    }
  });

  it("all index files have non-zero skillCount", async () => {
    const indices = await loadAllIndices();
    for (const idx of indices) {
      expect(idx.skillCount).toBeGreaterThan(0);
    }
  });

  it("does not merge the host user skill-index over bundled data", () => {
    const sandbox = process.env.ASM_CONFIG_DIR;
    expect(sandbox).toBeTruthy();
    expect(getIndexDir()).toBe(join(sandbox!, "skill-index"));
    const hostHome = process.env.ASM_TEST_HOST_HOME;
    if (hostHome) {
      expect(getIndexDir()).not.toBe(
        join(hostHome, ".config", "agent-skill-manager", "skill-index"),
      );
    }
  });

  it("indexes emilkowalski/skills with expected skills and install URLs", async () => {
    const indices = await loadAllIndices();
    const emil = indices.find(
      (idx) => idx.owner === "emilkowalski" && idx.repo === "skills",
    );
    expect(emil).toBeDefined();
    expect(emil!.skillCount).toBe(17);
    const names = new Set(emil!.skills.map((s) => s.name));
    expect(names).toEqual(
      new Set([
        "emil-design-eng",
        "review-animations",
        "animation-vocabulary",
        "apple-design",
        "find-animation-opportunities",
        "improve-animations",
        "pick-ui-library",
        "prototype",
        "animate",
        "animate-expo",
        "ask-sonner",
        "write-swift",
        "mobile-native",
        "break-ui",
        "animation-performance",
        "remove-animations",
        "choreograph",
      ]),
    );
    for (const skill of emil!.skills) {
      expect(skill.installUrl).toMatch(/^github:emilkowalski\/skills:/);
    }
  });

  it("discovers emil-design-eng via search without duplicate repo entries", async () => {
    const results = await searchSkills("emil-design-eng", 20);
    const emilHits = results.filter(
      (r) =>
        r.repo.owner === "emilkowalski" && r.skill.name === "emil-design-eng",
    );
    expect(emilHits).toHaveLength(1);
  });
});

// ─── Exact-name resolution (issue #422) ────────────────────────────────────
//
// Every case below injects its own catalog. `loadAllIndices()` merges the
// bundled index with a user-level one under ~/.config, so a resolver test that
// reads the ambient catalog would pass or fail depending on whose machine ran
// it. The injectable parameter exists precisely so these stay hermetic.

function fixtureSkill(name: string, relPath: string): IndexedSkill {
  return {
    name,
    description: `${name} description`,
    version: "1.0.0",
    license: "MIT",
    creator: "",
    compatibility: "",
    allowedTools: [],
    installUrl: `github:acme/skills:${relPath}`,
    relPath,
    tokenCount: 100,
  };
}

function fixtureCatalog(
  entries: Array<{
    owner: string;
    repo: string;
    name: string;
    relPath: string;
  }>,
): IndexedSkillMatch[] {
  return entries.map((e) => ({
    skill: {
      ...fixtureSkill(e.name, e.relPath),
      installUrl: `github:${e.owner}/${e.repo}:${e.relPath}`,
    },
    repo: { owner: e.owner, repo: e.repo },
  }));
}

describe("resolveIndexedSkillByName (issue #422)", () => {
  const catalog = fixtureCatalog([
    {
      owner: "acme",
      repo: "skills",
      name: "code-review",
      relPath: "skills/code-review",
    },
    {
      owner: "acme",
      repo: "skills",
      name: "dataviz",
      relPath: "skills/dataviz",
    },
    {
      owner: "other",
      repo: "pack",
      name: "code-review",
      relPath: "code-review",
    },
  ]);

  it("resolves a unique name to its single catalog entry", async () => {
    const res = await resolveIndexedSkillByName("dataviz", catalog);
    expect(res.status).toBe("found");
    if (res.status !== "found") throw new Error("unreachable");
    expect(res.match.skill.installUrl).toBe(
      "github:acme/skills:skills/dataviz",
    );
    expect(res.match.repo).toEqual({ owner: "acme", repo: "skills" });
  });

  it("matches case-insensitively and ignores surrounding whitespace", async () => {
    const res = await resolveIndexedSkillByName("  DataViz ", catalog);
    expect(res.status).toBe("found");
  });

  it("reports a cross-repo collision instead of guessing", async () => {
    const res = await resolveIndexedSkillByName("code-review", catalog);
    expect(res.status).toBe("ambiguous");
    if (res.status !== "ambiguous") throw new Error("unreachable");
    expect(res.matches).toHaveLength(2);
    expect(
      res.matches.map((m) => `${m.repo.owner}/${m.repo.repo}`).sort(),
    ).toEqual(["acme/skills", "other/pack"]);
  });

  it("collapses duplicate entries for the same repo and path", async () => {
    const dupes = fixtureCatalog([
      {
        owner: "acme",
        repo: "skills",
        name: "dataviz",
        relPath: "skills/dataviz",
      },
      {
        owner: "acme",
        repo: "skills",
        name: "dataviz",
        relPath: "skills/dataviz",
      },
    ]);
    const res = await resolveIndexedSkillByName("dataviz", dupes);
    expect(res.status).toBe("found");
  });

  it("returns none for an unknown name", async () => {
    expect((await resolveIndexedSkillByName("nope", catalog)).status).toBe(
      "none",
    );
  });

  it("returns none for an empty or whitespace-only name", async () => {
    expect((await resolveIndexedSkillByName("", catalog)).status).toBe("none");
    expect((await resolveIndexedSkillByName("   ", catalog)).status).toBe(
      "none",
    );
  });

  it("is exact, not fuzzy — a partial name does not resolve", async () => {
    expect((await resolveIndexedSkillByName("code", catalog)).status).toBe(
      "none",
    );
    expect((await resolveIndexedSkillByName("data", catalog)).status).toBe(
      "none",
    );
  });

  it("falls back to the real catalog when none is injected", async () => {
    const res = await resolveIndexedSkillByName(
      "definitely-not-a-real-skill-name-422",
    );
    expect(res.status).toBe("none");
  });
});

describe("compareSearchResults deprecation (#907)", () => {
  const row = (name: string, score: number, extra: object = {}) => ({
    skill: {
      name,
      description: "",
      version: "1.0.0",
      license: "",
      creator: "",
      compatibility: "",
      allowedTools: [],
      installUrl: `github:o/r:${name}`,
      relPath: name,
      ...extra,
    },
    repo: { owner: "o", repo: "r" },
    score,
  });

  it("ranks a deprecated skill below an equally relevant one, even with a better eval", () => {
    const deprecated = row("aaa", 10, {
      deprecated: true,
      evalSummary: {
        overallScore: 99,
        grade: "A",
        categories: [],
        evaluatedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    const current = row("zzz", 10);
    expect([deprecated, current].sort(compareSearchResults)).toEqual([
      current,
      deprecated,
    ]);
  });

  it("keeps lexical relevance as the primary key", () => {
    const deprecated = row("aaa", 20, { deprecated: true });
    const current = row("zzz", 10);
    expect([current, deprecated].sort(compareSearchResults)).toEqual([
      deprecated,
      current,
    ]);
  });
});

describe("slim search index (issue #1051)", () => {
  /** Search cold (the slim path when it applies), then over the full corpus. */
  async function coldAndFull(
    ...args: Parameters<typeof searchSkills>
  ): Promise<{
    cold: unknown;
    full: unknown;
    coldReads: number;
    viaSlim: boolean;
  }> {
    _resetMemo();
    const cold = await searchSkills(...args);
    const coldReads = _getReadFileCount();
    const viaSlim = _searchedViaSearchIndexLast();
    await loadAllIndices();
    const full = await searchSkills(...args);
    expect(_searchedViaSearchIndexLast()).toBe(false);
    _resetMemo();
    return { cold, full, coldReads, viaSlim };
  }

  describe("bundled corpus", () => {
    afterEach(() => _resetMemo());

    it("is the committed output of buildSearchIndex over data/skill-index/", async () => {
      // Stale? Rebuild it without an ingest: npm run preindex -- --search-only
      const committed = await readFile(getBundledSearchIndexPath(), "utf-8");
      const built = await buildSearchIndex(getBundledIndexDir());
      expect(committed === JSON.stringify(built) + "\n").toBe(true);
    });

    it("a cold search reads the slim file and only the repo files of its hits", async () => {
      const bundledFiles = (await readdir(getBundledIndexDir())).length;
      _resetMemo();
      const results = await searchSkills("pdf", 5);
      const hitRepos = new Set(
        results.map((r) => `${r.repo.owner}/${r.repo.repo}`),
      );
      expect(results).toHaveLength(5);
      expect(_getReadFileCount()).toBe(1 + hitRepos.size);
      expect(_getReadFileCount()).toBeLessThan(bundledFiles);
    });

    it("returns what a search of the full corpus returns", async () => {
      const cases: Parameters<typeof searchSkills>[] = [
        ["pdf"],
        ["code review", 50],
        ["react", 5],
        ["a", 200],
        ["zzzzqqqxxx"],
        ["", 20, { missing: ["license"] }],
        ["", 50, { has: ["license", "creator", "version"] }],
        ["review", 20, { modelInvocable: true, userInvocable: true }],
        ["", 20, { tags: ["security"] }],
        ["pdf", 20, undefined, new Set(["pdf"])],
      ];
      for (const args of cases) {
        const { cold, full, viaSlim } = await coldAndFull(...args);
        expect(viaSlim).toBe(true);
        expect(cold).toEqual(full);
      }
    }, 60_000);
  });

  describe("temp corpus", () => {
    let root: string;
    let indexDir: string;
    let searchIndexPath: string;
    const userFiles: string[] = [];

    function skill(name: string, extra: Partial<IndexedSkill> = {}) {
      return { ...fixtureSkill(name, name), ...extra };
    }

    async function writeRepo(
      dir: string,
      owner: string,
      repo: string,
      skills: unknown[],
    ): Promise<string> {
      const path = join(dir, `${owner}_${repo}.json`);
      await writeFile(
        path,
        JSON.stringify({
          repoUrl: `https://github.com/${owner}/${repo}`,
          owner,
          repo,
          updatedAt: "2026-01-01T00:00:00.000Z",
          skillCount: skills.length,
          skills,
        }),
        "utf-8",
      );
      return path;
    }

    async function writeUserRepo(
      owner: string,
      repo: string,
      skills: unknown[],
    ): Promise<void> {
      await mkdir(getIndexDir(), { recursive: true });
      userFiles.push(await writeRepo(getIndexDir(), owner, repo, skills));
    }

    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), "asm-search-index-"));
      indexDir = join(root, "skill-index");
      searchIndexPath = join(root, "skill-search-index.json");
      await mkdir(indexDir);
      await writeRepo(indexDir, "acme", "alpha", [
        skill("zqslim-one", {
          tags: ["CLI", "Testing"],
          version: "2.0.0",
          creator: "Acme",
        }),
        // No license, creator or tags keys: an index older than those fields.
        {
          name: "zqslim-legacy",
          description: "zqslim legacy record",
          version: "0.0.0",
          installUrl: "github:acme/alpha:skills/zqslim-legacy",
          relPath: "skills/zqslim-legacy",
        },
        skill("zqslim-hidden", { modelInvocable: false }),
        skill("zqslim-old", { deprecated: true }),
      ]);
      await writeRepo(indexDir, "acme", "beta", [
        skill("zqslim-scored", {
          tokenCount: 40,
          evalSummary: {
            overallScore: 88,
            grade: "B",
            categories: [],
            evaluatedAt: "2026-01-01T00:00:00.000Z",
          },
        }),
        // The same name twice in one repo: only file order separates them.
        skill("zqslim-twin", { relPath: "a/zqslim-twin" }),
        skill("zqslim-twin", { relPath: "b/zqslim-twin" }),
      ]);
      await writeSearchIndex(indexDir, searchIndexPath);
      bundledPaths.indexDir = indexDir;
      bundledPaths.searchIndexPath = searchIndexPath;
      _resetMemo();
    });

    afterEach(async () => {
      bundledPaths.indexDir = null;
      bundledPaths.searchIndexPath = null;
      await Promise.all(userFiles.splice(0).map((f) => rm(f, { force: true })));
      await rm(root, { recursive: true, force: true });
      _resetMemo();
    });

    it("builds one entry per index file, with only the fields a search reads", async () => {
      const built = await buildSearchIndex(indexDir);
      expect(built.version).toBe(1);
      expect(built.repos.map((r) => r.file)).toEqual([
        "acme_alpha.json",
        "acme_beta.json",
      ]);
      const alphaBytes = (await readFile(join(indexDir, "acme_alpha.json")))
        .length;
      expect(built.repos[0].bytes).toBe(alphaBytes);
      expect(built.repos[0].skills).toEqual([
        {
          name: "zqslim-one",
          description: "zqslim-one description",
          relPath: "zqslim-one",
          version: "2.0.0",
          license: "MIT",
          creator: "Acme",
          tags: ["cli", "testing"],
          tokenCount: 100,
          at: [expect.any(Number), expect.any(Number)],
        },
        {
          name: "zqslim-legacy",
          description: "zqslim legacy record",
          relPath: "skills/zqslim-legacy",
          version: "0.0.0",
          at: [expect.any(Number), expect.any(Number)],
        },
        expect.objectContaining({
          name: "zqslim-hidden",
          modelInvocable: false,
        }),
        expect.objectContaining({ name: "zqslim-old", deprecated: true }),
      ]);
      expect(built.repos[1].skills[0]).toEqual(
        expect.objectContaining({ evalScore: 88, tokenCount: 40 }),
      );
      expect(JSON.parse(await readFile(searchIndexPath, "utf-8"))).toEqual(
        built,
      );
    });

    it("records where each skill's record is in its index file", async () => {
      // A multi-byte description, and braces, brackets and quotes in strings.
      await writeRepo(indexDir, "acme", "gamma", [
        skill("zqslim-bytes", { description: 'é {x} ["y"] \\ ✓ }' }),
        skill("zqslim-after"),
      ]);
      const built = await buildSearchIndex(indexDir);
      expect(built.repos).toHaveLength(3);
      for (const repo of built.repos) {
        const content = await readFile(join(indexDir, repo.file));
        const records = JSON.parse(content.toString("utf-8")).skills;
        expect(repo.skills).toHaveLength(records.length);
        repo.skills.forEach((slim, i) => {
          const [start, length] = slim.at!;
          expect(
            JSON.parse(content.toString("utf-8", start, start + length)),
          ).toEqual(records[i]);
        });
      }
    });

    it("searches without the recorded positions, from the whole hit file", async () => {
      const searchIndex = JSON.parse(await readFile(searchIndexPath, "utf-8"));
      for (const repo of searchIndex.repos) {
        for (const slim of repo.skills) delete slim.at;
      }
      await writeFile(searchIndexPath, JSON.stringify(searchIndex), "utf-8");
      const { cold, full, viaSlim } = await coldAndFull("zqslim", 50);
      expect(viaSlim).toBe(true);
      expect(cold).toEqual(full);
    });

    it("serves concurrent cold searches from one read of the slim file", async () => {
      _resetMemo();
      const [scored, twins] = await Promise.all([
        searchSkills("zqslim-scored", 1),
        searchSkills("zqslim-twin", 2),
      ]);
      // The slim file once, then acme_beta.json for each search.
      expect(_getReadFileCount()).toBe(3);
      expect(scored[0].skill.name).toBe("zqslim-scored");
      expect(twins.map((r) => r.skill.relPath)).toEqual([
        "a/zqslim-twin",
        "b/zqslim-twin",
      ]);
    });

    it("returns the full records, having read only the hit repo's file", async () => {
      const { cold, full, coldReads, viaSlim } = await coldAndFull(
        "zqslim-scored",
        1,
      );
      expect(viaSlim).toBe(true);
      expect(cold).toEqual(full);
      expect((cold as { skill: IndexedSkill }[])[0].skill.installUrl).toBe(
        "github:acme/skills:zqslim-scored",
      );
      // The slim file and acme_beta.json; acme_alpha.json holds no hit.
      expect(coldReads).toBe(2);
    });

    it("matches the full search for queries, filters, exclusions and limits", async () => {
      const cases: Parameters<typeof searchSkills>[] = [
        ["zqslim"],
        ["zqslim", 2],
        ["zqslim-twin"],
        ["legacy record"],
        ["", 20, { missing: ["license"] }],
        ["", 20, { has: ["license", "creator"] }],
        ["", 20, { missing: ["version"] }],
        ["zqslim", 20, { modelInvocable: true }],
        ["zqslim", 20, { tags: ["cli", "testing"] }],
        ["zqslim", 20, undefined, new Set(["zqslim-one", "zqslim-twin"])],
        ["nothing-matches-this"],
      ];
      for (const args of cases) {
        const { cold, full, viaSlim } = await coldAndFull(...args);
        expect(viaSlim).toBe(true);
        expect(cold).toEqual(full);
      }
    });

    it("lets a user index replace a bundled repo and add its own", async () => {
      await writeUserRepo("acme", "alpha", [
        skill("zqslim-one", { description: "zqslim replaced by the user" }),
      ]);
      await writeUserRepo("user", "only", [skill("zqslim-user-only")]);

      const { cold, full, viaSlim } = await coldAndFull("zqslim", 50);
      expect(viaSlim).toBe(true);
      expect(cold).toEqual(full);
      const names = (cold as { skill: IndexedSkill }[]).map(
        (r) => r.skill.name,
      );
      expect(names).toContain("zqslim-user-only");
      expect(names).not.toContain("zqslim-legacy");
      const one = (cold as { skill: IndexedSkill }[]).find(
        (r) => r.skill.name === "zqslim-one",
      );
      expect(one?.skill.description).toBe("zqslim replaced by the user");
    });

    describe("falls back to the full corpus", () => {
      /** Reads of a cold search over the full corpus: both bundled files. */
      const FULL_READS = 2;

      async function expectFullSearch(slimReads: number): Promise<void> {
        const { cold, full, coldReads, viaSlim } = await coldAndFull(
          "zqslim",
          50,
        );
        expect(viaSlim).toBe(false);
        expect(cold).toEqual(full);
        expect(coldReads).toBe(slimReads + FULL_READS);
      }

      it("when the slim file is missing", async () => {
        await rm(searchIndexPath);
        await expectFullSearch(1);
      });

      it("when the slim file is not a search index", async () => {
        await writeFile(searchIndexPath, '{"version":2,"repos":[]}', "utf-8");
        await expectFullSearch(1);
      });

      it("when the slim file's entries are malformed", async () => {
        await writeFile(
          searchIndexPath,
          '{"version":1,"repos":[null]}',
          "utf-8",
        );
        await expectFullSearch(1);
      });

      it("when a hit's description is no longer the one the slim file ranked", async () => {
        // Same size and same position, so only the record itself can tell.
        const path = join(indexDir, "acme_beta.json");
        const content = await readFile(path, "utf-8");
        await writeFile(
          path,
          content.replace(
            "zqslim-scored description",
            "zqslim-scored descriptiom",
          ),
          "utf-8",
        );
        const { cold, full, viaSlim } = await coldAndFull("zqslim", 50);
        expect(viaSlim).toBe(false);
        expect(cold).toEqual(full);
      });

      it("when an index file was added after the slim file was built", async () => {
        await writeRepo(indexDir, "acme", "gamma", [skill("zqslim-new")]);
        const { cold, full, viaSlim } = await coldAndFull("zqslim", 50);
        expect(viaSlim).toBe(false);
        expect(cold).toEqual(full);
        expect(
          (cold as { skill: IndexedSkill }[]).map((r) => r.skill.name),
        ).toContain("zqslim-new");
      });

      it("when an index file changed size", async () => {
        await writeRepo(indexDir, "acme", "beta", [skill("zqslim-rewritten")]);
        const { cold, full, viaSlim } = await coldAndFull("zqslim", 50);
        expect(viaSlim).toBe(false);
        expect(cold).toEqual(full);
        expect(
          (cold as { skill: IndexedSkill }[]).map((r) => r.skill.name),
        ).toContain("zqslim-rewritten");
      });

      it("when a hit's record is no longer the skill the slim file names", async () => {
        // Same size, so only loading the record can tell.
        const path = join(indexDir, "acme_beta.json");
        const content = await readFile(path, "utf-8");
        await writeFile(
          path,
          content.replaceAll("zqslim-scored", "zqslim-scared"),
          "utf-8",
        );
        const { cold, full, viaSlim } = await coldAndFull("zqslim", 50);
        expect(viaSlim).toBe(false);
        expect(cold).toEqual(full);
        expect(
          (cold as { skill: IndexedSkill }[]).map((r) => r.skill.name),
        ).toContain("zqslim-scared");
      });
    });
  });
});
