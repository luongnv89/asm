import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { runCLI, runCliInProcess } from "./cli-test-harness";
import { _resetMemo } from "./skill-index";

// `asm search` CLI tests — split from cli.test.ts (issue #678).
describe("CLI integration: search", () => {
  test("missing query exits 2", async () => {
    const { stderr, exitCode } = await runCLI("search");
    expect(exitCode).toBe(2);
    expect(stderr).toContain("Missing required argument");
  });

  test("search returns filtered results or no-match message", async () => {
    const { stdout, stderr, exitCode } = await runCLI("search", "code-review");
    expect(exitCode).toBe(0);
    // On machines with skills/index: stdout contains results with "code-review"
    // On clean CI: no results, stderr contains "No skills matching"
    const combined = (stdout + stderr).toLowerCase();
    expect(combined).toContain("code-review");
  });

  test("search with --json returns JSON array", async () => {
    const { stdout, exitCode } = await runCLI(
      "search",
      "code-review",
      "--json",
    );
    expect(exitCode).toBe(0);
    const data = JSON.parse(stdout);
    expect(Array.isArray(data)).toBe(true);
  });

  test("search with no installed matches returns empty table", async () => {
    const { stderr, exitCode } = await runCLI(
      "search",
      "zzz-nonexistent-skill-xyz-99999",
      "--installed",
    );
    expect(exitCode).toBe(0);
    expect(stderr).toContain("No skills matching");
  });

  test("search with no installed matches returns empty JSON array", async () => {
    const { stdout, exitCode } = await runCLI(
      "search",
      "zzz-nonexistent-skill-xyz-99999",
      "--installed",
      "--json",
    );
    expect(exitCode).toBe(0);
    const data = JSON.parse(stdout);
    expect(data).toEqual([]);
  });

  test("unified search includes status field in JSON", async () => {
    const { stdout, exitCode } = await runCLI(
      "search",
      "skill-creator",
      "--json",
    );
    expect(exitCode).toBe(0);
    const data = JSON.parse(stdout);
    expect(Array.isArray(data)).toBe(true);
    for (const item of data) {
      expect(["installed", "available"]).toContain(item.status);
    }
  });
});

// ─── CLI integration: search additional flags ───────────────────────────────

describe("CLI integration: search additional flags", () => {
  test("search --available --json returns only available skills", async () => {
    const { stdout, exitCode } = await runCLI(
      "search",
      "code",
      "--available",
      "--json",
    );
    expect(exitCode).toBe(0);
    const data = JSON.parse(stdout);
    for (const item of data) {
      expect(item.status).toBe("available");
    }
  });

  test("search --installed --flat works", async () => {
    const { exitCode } = await runCLI(
      "search",
      "code",
      "--installed",
      "--flat",
    );
    expect(exitCode).toBe(0);
  });
});

// ─── CLI integration: search ranking, cap and quality fields (issue #905) ───

describe("CLI integration: search quality fields and cap after dedupe (issue #905)", () => {
  let base: string;
  let home: string;
  let cwd: string;
  let configDir: string;

  function indexed(name: string, overallScore?: number) {
    return {
      name,
      description: "qqv905 fixture helper",
      version: "1.0.0",
      license: "MIT",
      creator: "",
      compatibility: "",
      allowedTools: [],
      installUrl: `github:issue-905/cli-fixture:${name}`,
      relPath: name,
      verified: overallScore !== undefined,
      tokenCount: overallScore === undefined ? undefined : 120,
      ...(overallScore === undefined
        ? {}
        : {
            evalSummary: {
              overallScore,
              grade: overallScore >= 90 ? "A" : "C",
              categories: [],
              evaluatedAt: "2026-01-01T00:00:00.000Z",
            },
          }),
    };
  }

  const search = (...args: string[]) =>
    runCliInProcess(["search", "qqv905", ...args], {
      cwd,
      env: { HOME: home, ASM_CONFIG_DIR: configDir },
    });

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-search-905-"));
    home = join(base, "home");
    cwd = join(base, "cwd");
    configDir = join(base, "config");
    await mkdir(cwd, { recursive: true });
    // The top-ranked index skill is also installed, so it must be deduped.
    const installed = join(home, ".claude", "skills", "best-one");
    await mkdir(installed, { recursive: true });
    await writeFile(
      join(installed, "SKILL.md"),
      "---\nname: best-one\ndescription: qqv905 installed copy\n---\n\n# best-one\n",
    );
    const indexDir = join(configDir, "skill-index");
    await mkdir(indexDir, { recursive: true });
    const skills = [
      indexed("unscored"),
      indexed("mid-one", 70),
      indexed("good-one", 92),
      indexed("best-one", 99),
    ];
    await writeFile(
      join(indexDir, "issue-905_cli-fixture.json"),
      JSON.stringify({
        repoUrl: "https://github.com/issue-905/cli-fixture",
        owner: "issue-905",
        repo: "cli-fixture",
        updatedAt: "2026-01-01T00:00:00.000Z",
        skillCount: skills.length,
        skills,
      }),
    );
    _resetMemo();
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
    _resetMemo();
  });

  test("--json available rows carry score, grade, tokenCount and verified, ranked by score", async () => {
    const { stdout, exitCode } = await search("--json");
    expect(exitCode).toBe(0);
    const rows = JSON.parse(stdout) as Array<Record<string, unknown>>;
    const available = rows.filter((r) => r.status === "available");
    expect(available.map((r) => r.name)).toEqual([
      "good-one",
      "mid-one",
      "unscored",
    ]);
    expect(available[0]).toMatchObject({
      score: 92,
      grade: "A",
      tokenCount: 120,
      verified: true,
    });
    expect(available[2]).toMatchObject({
      score: null,
      grade: null,
      tokenCount: null,
      verified: false,
    });
    expect(rows.find((r) => r.name === "best-one")?.status).toBe("installed");
  });

  test("--limit N returns N available rows after removing installed duplicates", async () => {
    const { stdout, exitCode } = await search("--json", "--limit", "2");
    expect(exitCode).toBe(0);
    const rows = JSON.parse(stdout) as Array<Record<string, unknown>>;
    expect(
      rows.filter((r) => r.status === "available").map((r) => r.name),
    ).toEqual(["good-one", "mid-one"]);
  });

  test("--available --limit N keeps an installed skill's row: nothing installed is scanned (#935)", async () => {
    const { stdout, exitCode } = await search(
      "--json",
      "--available",
      "--limit",
      "2",
    );
    expect(exitCode).toBe(0);
    const rows = JSON.parse(stdout) as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.name)).toEqual(["best-one", "good-one"]);
  });

  test("--machine available rows carry score, grade, token_count and verified", async () => {
    const { stdout, exitCode } = await search("--machine", "--available");
    expect(exitCode).toBe(0);
    const envelope = JSON.parse(stdout) as {
      data: Array<Record<string, unknown>>;
    };
    expect(envelope.data.map((r) => r.name)).toEqual([
      "best-one",
      "good-one",
      "mid-one",
      "unscored",
    ]);
    expect(envelope.data[0]).toMatchObject({
      source: "index",
      score: 99,
      grade: "A",
      token_count: 120,
      verified: true,
    });
  });
});

// ─── CLI integration: deprecated skills (issue #907) ────────────────────────

describe("CLI integration: search shows and demotes deprecated skills (issue #907)", () => {
  let base: string;
  let home: string;
  let cwd: string;
  let configDir: string;
  const ESC = String.fromCharCode(27);

  function indexed(name: string, extra: Record<string, unknown> = {}) {
    return {
      name,
      description: "qqv907 fixture helper",
      version: "1.0.0",
      license: "MIT",
      creator: "",
      compatibility: "",
      allowedTools: [],
      installUrl: `github:issue-907/cli-fixture:${name}`,
      relPath: name,
      verified: true,
      ...extra,
    };
  }

  const search = (...args: string[]) =>
    runCliInProcess(["search", "qqv907", ...args], {
      cwd,
      env: { HOME: home, ASM_CONFIG_DIR: configDir },
    });

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-search-907-"));
    home = join(base, "home");
    cwd = join(base, "cwd");
    configDir = join(base, "config");
    await mkdir(cwd, { recursive: true });
    const indexDir = join(configDir, "skill-index");
    await mkdir(indexDir, { recursive: true });
    // Equally relevant: the query matches only the shared description.
    const skills = [
      indexed("aaa-old", {
        deprecated: true,
        supersededBy: "github:issue-907/cli-fixture:zzz-new",
      }),
      indexed("bbb-hostile", {
        deprecated: true,
        supersededBy: `github:x/y:z${ESC}[2J${ESC}]0;pwned`,
      }),
      indexed("ccc-huge", {
        deprecated: true,
        supersededBy: "github:x/y:" + "a".repeat(100 * 1024),
      }),
      indexed("ddd-text", {
        deprecated: true,
        supersededBy: "please use zzz-new instead",
      }),
      indexed("zzz-new"),
    ];
    await writeFile(
      join(indexDir, "issue-907_cli-fixture.json"),
      JSON.stringify({
        repoUrl: "https://github.com/issue-907/cli-fixture",
        owner: "issue-907",
        repo: "cli-fixture",
        updatedAt: "2026-01-01T00:00:00.000Z",
        skillCount: skills.length,
        skills,
      }),
    );
    _resetMemo();
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
    _resetMemo();
  });

  test("--json ranks a deprecated skill below an equally relevant one and drops invalid replacements", async () => {
    const { stdout, exitCode } = await search("--json", "--available");
    expect(exitCode).toBe(0);
    const rows = JSON.parse(stdout) as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.name)).toEqual([
      "zzz-new",
      "aaa-old",
      "bbb-hostile",
      "ccc-huge",
      "ddd-text",
    ]);
    expect(rows[0]).not.toHaveProperty("deprecated");
    expect(rows[0]).not.toHaveProperty("supersededBy");
    expect(rows[1]).toMatchObject({
      deprecated: true,
      supersededBy: "github:issue-907/cli-fixture:zzz-new",
    });
    for (const row of rows.slice(2)) {
      expect(row.deprecated).toBe(true);
      expect(row).not.toHaveProperty("supersededBy");
    }
    expect(stdout).not.toContain(ESC);
    expect(stdout.length).toBeLessThan(100 * 1024);
  });

  test("--machine carries deprecated and superseded_by", async () => {
    const { stdout, exitCode } = await search("--machine", "--available");
    expect(exitCode).toBe(0);
    const envelope = JSON.parse(stdout) as {
      data: Array<Record<string, unknown>>;
    };
    expect(envelope.data[0].name).toBe("zzz-new");
    expect(envelope.data[0]).not.toHaveProperty("deprecated");
    expect(envelope.data[1]).toMatchObject({
      name: "aaa-old",
      deprecated: true,
      superseded_by: "github:issue-907/cli-fixture:zzz-new",
    });
    expect(envelope.data[2]).not.toHaveProperty("superseded_by");
  });

  test("installed deprecated skills carry the fields and a status line", async () => {
    const installed = join(home, ".claude", "skills", "qqv-installed");
    await mkdir(installed, { recursive: true });
    await writeFile(
      join(installed, "SKILL.md"),
      "---\nname: qqv-installed\ndescription: qqv907 installed copy\nmetadata:\n  deprecated: true\n  superseded-by: github:issue-907/cli-fixture:zzz-new\n---\n\n# x\n",
    );
    const json = await search("--json", "--installed");
    const rows = JSON.parse(json.stdout) as Array<Record<string, unknown>>;
    expect(rows[0]).toMatchObject({
      name: "qqv-installed",
      status: "installed",
      deprecated: true,
      supersededBy: "github:issue-907/cli-fixture:zzz-new",
    });
    const machine = await search("--machine", "--installed");
    const envelope = JSON.parse(machine.stdout) as {
      data: Array<Record<string, unknown>>;
    };
    expect(envelope.data[0]).toMatchObject({
      deprecated: true,
      superseded_by: "github:issue-907/cli-fixture:zzz-new",
    });
    const human = await search("--installed");
    expect(human.stdout + human.stderr).toContain(
      "qqv-installed: deprecated → github:issue-907/cli-fixture:zzz-new",
    );
  });

  test("human output tags deprecated rows with their replacement", async () => {
    const { stdout, stderr, exitCode } = await search("--available");
    expect(exitCode).toBe(0);
    const out = stdout + stderr;
    expect(out).toContain(
      "[deprecated → github:issue-907/cli-fixture:zzz-new]",
    );
    expect(out).toContain("[deprecated]");
    expect(out).not.toContain(ESC + "[2J");
    expect(out).not.toContain("pwned");
  });
});

// ─── CLI integration: search --fuzzy / --root (issue #735) ──────────────────

describe("CLI integration: search --fuzzy / --root (issue #735)", () => {
  let base: string;
  let home: string;
  let cwd: string;
  let projects: string;
  let deployProject: string;

  async function writeSkill(dir: string, name: string, description: string) {
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`,
    );
  }

  // cwd is a temp dir: the asm repo root itself holds .claude/skills.
  const search = (...args: string[]) =>
    runCliInProcess(["search", ...args], { cwd, env: { HOME: home } });

  const jsonRows = async (...args: string[]) => {
    const { stdout, exitCode } = await search(...args, "--json");
    expect(exitCode).toBe(0);
    return JSON.parse(stdout) as Array<Record<string, unknown>>;
  };

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-fuzzy-search-"));
    home = join(base, "home");
    cwd = join(base, "cwd");
    projects = join(base, "projects");
    deployProject = join(projects, "client", "web", "app");
    await writeSkill(
      join(home, ".claude", "skills", "code-review"),
      "code-review",
      "Review pull requests and diffs for bugs and security issues",
    );
    await writeSkill(
      join(home, ".claude", "skills", "review"),
      "review",
      "Generic review checklist",
    );
    await writeSkill(
      join(home, ".agents", "skills", "pdf-tools"),
      "pdf-tools",
      "Extract text and tables from PDF documents",
    );
    await writeSkill(
      join(deployProject, ".claude", "skills", "deploy-helper"),
      "deploy-helper",
      "Ship releases to staging and production servers",
    );
    await writeSkill(
      join(cwd, ".claude", "skills", "deploy-local"),
      "deploy-local",
      "Deploy from the current project",
    );
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  test("--root finds a skill installed in another project", async () => {
    const rows = await jsonRows("deploy", "--root", projects);
    expect(rows.map((r) => r.name)).toEqual(["deploy-helper"]);
    expect(rows[0]).toMatchObject({
      scope: "project",
      provider: "claude",
      projectRoot: deployProject,
      path: join(deployProject, ".claude", "skills", "deploy-helper"),
      status: "installed",
    });
    expect(rows[0].score).toEqual(expect.any(Number));
  });

  test("--fuzzy without --root searches only global dirs", async () => {
    const rows = await jsonRows("deploy", "--fuzzy");
    expect(rows).toEqual([]);
  });

  test("--root expands ~ and resolves relative paths", async () => {
    await writeSkill(
      join(home, "work", "proj", ".claude", "skills", "tilde-skill"),
      "tilde-skill",
      "Found through a home-relative root",
    );
    await writeSkill(
      join(cwd, "sub", "proj", ".claude", "skills", "relative-skill"),
      "relative-skill",
      "Found through a cwd-relative root",
    );
    const tilde = await jsonRows("tilde-skill", "--root", "~/work");
    expect(tilde.map((r) => r.name)).toEqual(["tilde-skill"]);
    const relative = await jsonRows("relative-skill", "--root", "sub");
    expect(relative.map((r) => r.name)).toEqual(["relative-skill"]);
  });

  test("a misspelled or partial name still finds the skill", async () => {
    const typo = await jsonRows("revew", "--fuzzy");
    expect(typo.map((r) => r.name)).toContain("code-review");
    const partial = await jsonRows("code", "--fuzzy");
    expect(partial.map((r) => r.name)).toContain("code-review");
  });

  test("a description-only query matches on what the skill does", async () => {
    const rows = await jsonRows("extract tables from documents", "--fuzzy");
    expect(rows.map((r) => r.name)).toEqual(["pdf-tools"]);
  });

  test("results are ordered best match first", async () => {
    const rows = await jsonRows("review", "--fuzzy");
    expect(rows.map((r) => r.name)).toEqual(["review", "code-review"]);
    const scores = rows.map((r) => r.score as number);
    expect(scores[0]).toBeGreaterThan(scores[1]);
  });

  test("human output shows tool and install location", async () => {
    const { stdout, exitCode } = await search("deploy", "--root", projects);
    expect(exitCode).toBe(0);
    // Columns: Name, Score, Tool, Location, Path (two-space separated).
    const cells = (out: string, name: string) =>
      (out.split("\n").find((l) => l.startsWith(name)) ?? "").split(/\s{2,}/);
    expect(stdout.split("\n")[0].split(/\s{2,}/)).toEqual([
      "Name",
      "Score",
      "Tool",
      "Location",
      "Path",
    ]);
    const [, , tool, location, path] = cells(stdout, "deploy-helper");
    expect(tool).toBe("Claude Code");
    expect(location).toBe(deployProject);
    expect(path).toBe(
      join(deployProject, ".claude", "skills", "deploy-helper"),
    );

    const global = await search("pdf", "--fuzzy");
    const [, , globalTool, globalLocation] = cells(global.stdout, "pdf-tools");
    expect(globalTool).toBe("Agents");
    expect(globalLocation).toBe("global");
  });

  test("human output explains an empty result", async () => {
    const { stderr, exitCode } = await search("zzz-nothing-here", "--fuzzy");
    expect(exitCode).toBe(0);
    expect(stderr).toContain("No installed skills matching");
    expect(stderr).toContain("--root");
  });

  test("--machine rows carry score, project_root, and path", async () => {
    const { stdout, exitCode } = await search(
      "deploy",
      "--root",
      projects,
      "--machine",
    );
    expect(exitCode).toBe(0);
    const envelope = JSON.parse(stdout);
    expect(envelope.status).toBe("ok");
    expect(envelope.data[0]).toMatchObject({
      name: "deploy-helper",
      source: "installed",
      match_count: 1,
      scope: "project",
      provider: "claude",
      project_root: deployProject,
      path: join(deployProject, ".claude", "skills", "deploy-helper"),
    });
    expect(envelope.data[0].score).toEqual(expect.any(Number));
  });

  test("-p/--tool still filters fuzzy results", async () => {
    const rows = await jsonRows("code", "--fuzzy", "-p", "agents");
    expect(rows.map((r) => r.name)).not.toContain("code-review");
  });

  test("--root that is not a directory exits 2", async () => {
    const missing = join(base, "does-not-exist");
    const { stderr, exitCode } = await search("x", "--root", missing);
    expect(exitCode).toBe(2);
    expect(stderr).toContain("not an existing directory");

    const machine = await search("x", "--root", missing, "--machine");
    expect(machine.exitCode).toBe(2);
    expect(JSON.parse(machine.stdout)).toMatchObject({
      status: "error",
      error: { code: "INVALID_ARGUMENT" },
    });
  });

  test("--root with no value exits 2", async () => {
    const { stderr, exitCode } = await search("x", "--root");
    expect(exitCode).toBe(2);
    expect(stderr).toContain('Missing value for "--root"');
  });

  test("--fuzzy with --available exits 2", async () => {
    const { stderr, exitCode } = await search("x", "--fuzzy", "--available");
    expect(exitCode).toBe(2);
    expect(stderr).toContain("--available");
  });
});

// ─── CLI integration: realPath grouping & negative-trigger clauses (#998) ──

describe("CLI integration: search deduplication and negative-trigger clauses (issue #998)", () => {
  let base: string;
  let home: string;
  let cwd: string;
  let configDir: string;

  const run = (...args: string[]) =>
    runCliInProcess(args, {
      cwd,
      env: { HOME: home, ASM_CONFIG_DIR: configDir },
    });

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-search-998-"));
    home = join(base, "home");
    cwd = join(base, "cwd");
    configDir = join(base, "config");
    await mkdir(cwd, { recursive: true });
    await mkdir(configDir, { recursive: true });

    // One physical skill linked into 3 agent folders (agents + claude + hermes).
    const canonicalDir = join(home, ".agents", "skills", "drawio-generator");
    await mkdir(canonicalDir, { recursive: true });
    await writeFile(
      join(canonicalDir, "SKILL.md"),
      [
        "---",
        "name: drawio-generator",
        "version: 1.0.0",
        'description: "Generate architecture diagrams in draw.io. Don\'t use for presentation slide decks or photo editing."',
        "---",
        "",
        "# drawio-generator",
        "",
      ].join("\n"),
    );

    const claudeSkills = join(home, ".claude", "skills");
    const hermesSkills = join(home, ".hermes", "skills");
    await mkdir(claudeSkills, { recursive: true });
    await mkdir(hermesSkills, { recursive: true });
    await symlink(canonicalDir, join(claudeSkills, "drawio-generator"));
    await symlink(canonicalDir, join(hermesSkills, "drawio-generator"));
    _resetMemo();
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
    _resetMemo();
  });

  test("groups one skill symlinked into 3 agent folders into 1 row naming all 3 providers", async () => {
    const jsonRes = await run(
      "search",
      "drawio-generator",
      "--installed",
      "--json",
    );
    expect(jsonRes.exitCode).toBe(0);
    const jsonRows = JSON.parse(jsonRes.stdout) as Array<
      Record<string, unknown>
    >;
    expect(jsonRows).toHaveLength(1);
    expect(jsonRows[0]).toMatchObject({
      name: "drawio-generator",
      status: "installed",
      provider: "agents",
      providers: ["agents", "claude", "hermes"],
    });

    const humanRes = await run("search", "drawio-generator", "--installed");
    expect(humanRes.exitCode).toBe(0);
    const matchingLines = humanRes.stdout
      .split("\n")
      .filter((line) => line.startsWith("drawio-generator"));
    expect(matchingLines).toHaveLength(1);
    expect(matchingLines[0]).toContain("[Agents]");
    expect(matchingLines[0]).toContain("[Claude Code]");
    expect(matchingLines[0]).toContain("[Hermes]");

    const machineRes = await run(
      "search",
      "drawio-generator",
      "--installed",
      "--machine",
    );
    expect(machineRes.exitCode).toBe(0);
    const envelope = JSON.parse(machineRes.stdout) as {
      data: Array<Record<string, unknown>>;
    };
    expect(envelope.data).toHaveLength(1);
    expect(envelope.data[0]).toMatchObject({
      name: "drawio-generator",
      source: "installed",
      provider: "agents",
      providers: ["agents", "claude", "hermes"],
    });

    const flatRes = await run(
      "search",
      "drawio-generator",
      "--installed",
      "--flat",
      "--json",
    );
    expect(flatRes.exitCode).toBe(0);
    const flatRows = JSON.parse(flatRes.stdout) as Array<
      Record<string, unknown>
    >;
    expect(flatRows).toHaveLength(3);
  });

  test("query matching only a skill's Don't use for clause does not match installed skill and returns committed deck skills first", async () => {
    const res = await run("search", "slide deck", "--json", "--limit", "6");
    expect(res.exitCode).toBe(0);
    const rows = JSON.parse(res.stdout) as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.name)).not.toContain("drawio-generator");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0].status).toBe("available");
    expect(rows.slice(0, 3).map((r) => r.name)).toEqual(
      expect.arrayContaining(["baoyu-slide-deck", "presentation-deck"]),
    );
  });

  test("asm index search shares the negative-clause rule", async () => {
    const indexDir = join(configDir, "skill-index");
    await mkdir(indexDir, { recursive: true });
    await writeFile(
      join(indexDir, "issue-998_neg-fixture.json"),
      JSON.stringify({
        repoUrl: "https://github.com/issue-998/neg-fixture",
        owner: "issue-998",
        repo: "neg-fixture",
        updatedAt: "2026-01-01T00:00:00.000Z",
        skillCount: 2,
        skills: [
          {
            name: "refuses-qqv998",
            description:
              "Handles vector art. Don't use for qqv998widget workflows.",
            version: "1.0.0",
            license: "MIT",
            creator: "",
            compatibility: "",
            allowedTools: [],
            installUrl: "github:issue-998/neg-fixture:refuses-qqv998",
            relPath: "refuses-qqv998",
          },
          {
            name: "handles-qqv998",
            description:
              "Builds qqv998widget workflows end to end. Not for spreadsheets.",
            version: "1.0.0",
            license: "MIT",
            creator: "",
            compatibility: "",
            allowedTools: [],
            installUrl: "github:issue-998/neg-fixture:handles-qqv998",
            relPath: "handles-qqv998",
          },
        ],
      }),
    );
    _resetMemo();

    const res = await run("index", "search", "qqv998widget", "--json");
    expect(res.exitCode).toBe(0);
    const rows = JSON.parse(res.stdout) as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.name)).toEqual(["handles-qqv998"]);
  });

  test("preserves positive sentences after a leading negative clause in search", async () => {
    const leadingNegDir = join(home, ".agents", "skills", "lead-neg-diagram");
    await mkdir(leadingNegDir, { recursive: true });
    await writeFile(
      join(leadingNegDir, "SKILL.md"),
      [
        "---",
        "name: lead-neg-diagram",
        "version: 1.0.0",
        'description: "Don\'t use for slide decks. Creates zqx998vector diagrams."',
        "---",
        "",
        "# lead-neg-diagram",
        "",
      ].join("\n"),
    );

    const posRes = await run("search", "zqx998vector", "--installed", "--json");
    expect(posRes.exitCode).toBe(0);
    const posRows = JSON.parse(posRes.stdout) as Array<Record<string, unknown>>;
    expect(posRows.map((r) => r.name)).toEqual(["lead-neg-diagram"]);

    const negRes = await run("search", "slide deck", "--installed", "--json");
    expect(negRes.exitCode).toBe(0);
    const negRows = JSON.parse(negRes.stdout) as Array<Record<string, unknown>>;
    expect(negRows.map((r) => r.name)).not.toContain("lead-neg-diagram");
  });

  test("preserves --sort version order after choosing non-symlink representative", async () => {
    const oldAlphaTarget = join(base, "old-alpha-target");
    await mkdir(oldAlphaTarget, { recursive: true });
    await writeFile(
      join(oldAlphaTarget, "SKILL.md"),
      "---\nname: alpha-sort\nversion: 1.0.0\ndescription: zqx998sort helper\n---\n\n# alpha\n",
    );
    await symlink(
      oldAlphaTarget,
      join(home, ".claude", "skills", "alpha-sort"),
    );

    const betaDir = join(home, ".claude", "skills", "beta-sort");
    await mkdir(betaDir, { recursive: true });
    await writeFile(
      join(betaDir, "SKILL.md"),
      "---\nname: beta-sort\nversion: 2.0.0\ndescription: zqx998sort helper\n---\n\n# beta\n",
    );

    const codexAlphaDir = join(home, ".codex", "skills", "alpha-sort");
    await mkdir(codexAlphaDir, { recursive: true });
    await writeFile(
      join(codexAlphaDir, "SKILL.md"),
      "---\nname: alpha-sort\nversion: 3.0.0\ndescription: zqx998sort helper\n---\n\n# alpha\n",
    );

    const jsonRes = await run(
      "search",
      "zqx998sort",
      "--installed",
      "--sort",
      "version",
      "--json",
    );
    expect(jsonRes.exitCode).toBe(0);
    const jsonRows = JSON.parse(jsonRes.stdout) as Array<
      Record<string, unknown>
    >;
    expect(jsonRows.map((r) => [r.name, r.version])).toEqual([
      ["beta-sort", "2.0.0"],
      ["alpha-sort", "3.0.0"],
    ]);
    expect(jsonRows[1]).toMatchObject({
      provider: "codex",
      providers: ["codex", "claude"],
    });

    const humanRes = await run(
      "search",
      "zqx998sort",
      "--installed",
      "--sort",
      "version",
    );
    expect(humanRes.exitCode).toBe(0);
    expect(humanRes.stdout.indexOf("beta-sort")).toBeLessThan(
      humanRes.stdout.indexOf("alpha-sort"),
    );
  });

  test("searching by provider label includes all eligible same-realPath siblings while respecting explicit filters", async () => {
    const jsonRes = await run("search", "Claude Code", "--installed", "--json");
    expect(jsonRes.exitCode).toBe(0);
    const jsonRows = JSON.parse(jsonRes.stdout) as Array<
      Record<string, unknown>
    >;
    expect(jsonRows).toHaveLength(1);
    expect(jsonRows[0]).toMatchObject({
      name: "drawio-generator",
      provider: "agents",
      providers: ["agents", "claude", "hermes"],
    });

    const machineRes = await run(
      "search",
      "Claude Code",
      "--installed",
      "--machine",
    );
    expect(machineRes.exitCode).toBe(0);
    const envelope = JSON.parse(machineRes.stdout) as {
      data: Array<Record<string, unknown>>;
    };
    expect(envelope.data).toHaveLength(1);
    expect(envelope.data[0]).toMatchObject({
      name: "drawio-generator",
      provider: "agents",
      providers: ["agents", "claude", "hermes"],
    });

    const humanRes = await run("search", "Claude Code", "--installed");
    expect(humanRes.exitCode).toBe(0);
    expect(humanRes.stdout).toContain("[Agents]");
    expect(humanRes.stdout).toContain("[Claude Code]");
    expect(humanRes.stdout).toContain("[Hermes]");

    // Explicit -p filter must narrow eligible providers.
    const providerFiltered = await run(
      "search",
      "Claude Code",
      "--installed",
      "-p",
      "claude",
      "--json",
    );
    expect(providerFiltered.exitCode).toBe(0);
    const filteredRows = JSON.parse(providerFiltered.stdout) as Array<
      Record<string, unknown>
    >;
    expect(filteredRows).toHaveLength(1);
    expect(filteredRows[0]).toMatchObject({
      name: "drawio-generator",
      provider: "claude",
      providers: ["claude"],
    });

    // Explicit --flat stays ungrouped and returns only direct matches.
    const flatRes = await run(
      "search",
      "Claude Code",
      "--installed",
      "--flat",
      "--json",
    );
    expect(flatRes.exitCode).toBe(0);
    const flatRows = JSON.parse(flatRes.stdout) as Array<
      Record<string, unknown>
    >;
    expect(flatRows).toHaveLength(1);
    expect(flatRows[0]).toMatchObject({
      name: "drawio-generator",
      provider: "claude",
      providers: ["claude"],
    });

    // Explicit --scope project must not pull in global siblings sharing realPath.
    const projectClaudeDir = join(cwd, ".claude", "skills");
    await mkdir(projectClaudeDir, { recursive: true });
    await symlink(
      join(home, ".agents", "skills", "drawio-generator"),
      join(projectClaudeDir, "drawio-generator"),
    );
    const scopeRes = await run(
      "search",
      "Claude Code",
      "--installed",
      "--scope",
      "project",
      "--json",
    );
    expect(scopeRes.exitCode).toBe(0);
    const scopeRows = JSON.parse(scopeRes.stdout) as Array<
      Record<string, unknown>
    >;
    expect(scopeRows).toHaveLength(1);
    expect(scopeRows[0]).toMatchObject({
      name: "drawio-generator",
      scope: "project",
      provider: "claude",
      providers: ["claude"],
    });
  });
});
