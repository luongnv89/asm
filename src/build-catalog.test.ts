/**
 * Tests for the functions exported from scripts/build-catalog.ts (#1054).
 *
 * tests/fixtures/build-catalog/expected-output.json maps every file the build
 * writes to its text. It was recorded from the script as it was BEFORE the
 * refactor (72881d6), in a scratch directory S outside the repo:
 *
 *   git archive 72881d6 scripts src | tar -x -C S
 *   cp -R tests/fixtures/build-catalog/root/. S/
 *   ln -s "$PWD/node_modules" S/node_modules
 *   cd S && ASM_STARS_OFFLINE=1 NODE_OPTIONS="--import <clock.mjs>" \
 *     ./node_modules/.bin/tsx scripts/build-catalog.ts
 *
 * where clock.mjs makes `new Date()` return FIXED_NOW. Change the manifest
 * only for output a change is meant to alter.
 *
 * The fixture is free of sort ties (deduplicated skill counts per repo are
 * 4/3/2/1; no skill name, bundle name or installUrl is shared between index
 * files), so the output does not depend on directory order.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  attachRepoStars,
  buildCatalog,
  CatalogBuildError,
  catalogSkillId,
  categorizeSkill,
  isMainModule,
  repoStarsForSkill,
  slugForId,
} from "../scripts/build-catalog.ts";
import { staleCatalogReason } from "../tests/e2e/catalog-freshness.ts";

const FIXTURE_DIR = resolve("tests/fixtures/build-catalog");
const FIXTURE_ROOT = join(FIXTURE_DIR, "root");
const FIXED_NOW = "2026-01-02T03:04:05.678Z";

/** Every file under `dir`, keyed by its posix relative path. */
function readTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        out[relative(dir, full).split("\\").join("/")] = readFileSync(
          full,
          "utf-8",
        );
      }
    }
  };
  walk(dir);
  return out;
}

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "asm-build-catalog-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // No test here may reach the network.
  vi.stubGlobal("fetch", () => {
    throw new Error("unexpected fetch");
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

describe("catalogSkillId", () => {
  it("joins owner/repo, relPath and name", () => {
    expect(
      catalogSkillId("acme", "widgets", "skills/deploy-pipeline", "deploy"),
    ).toBe("acme/widgets::skills/deploy-pipeline::deploy");
  });

  it("keeps one skill name at two install paths apart (5f8e731)", () => {
    const a = catalogSkillId("acme", "widgets", "plugins/a/skills/x", "x");
    const b = catalogSkillId("acme", "widgets", "plugins/b/skills/x", "x");
    expect(a).not.toBe(b);
  });
});

describe("slugForId", () => {
  const id = "acme/widgets::plugins/a/skills/code-review::code-review";

  it("is the first 16 hex chars of the id's SHA-1", () => {
    expect(slugForId(id, new Map())).toBe("574d1074a3412d77");
  });

  it("returns the same slug for an id it has already seen", () => {
    const seen = new Map<string, string>();
    expect(slugForId(id, seen)).toBe(slugForId(id, seen));
    expect([...seen]).toEqual([["574d1074a3412d77", id]]);
  });

  it("throws when two ids share a slug", () => {
    const seen = new Map([["574d1074a3412d77", "some/other::id"]]);
    expect(() => slugForId(id, seen)).toThrow(
      "Slug collision: SHA1(" + id + ") and SHA1(some/other::id)",
    );
  });
});

describe("categorizeSkill", () => {
  it("matches the build's own ci/cd keyword as devops", () => {
    expect(categorizeSkill("checks", "Runs CI/CD on every push")).toEqual([
      "devops",
    ]);
    expect(categorizeSkill("ci-cd-checks", "Runs on every push")).toEqual([
      "devops",
    ]);
  });

  it("falls back to general when no keyword matches", () => {
    expect(categorizeSkill("misc-helper", "Does a small thing.")).toEqual([
      "general",
    ]);
  });
});

describe("attachRepoStars", () => {
  const repo = (owner: string, name: string) => ({
    owner,
    repo: name,
    repoUrl: "https://github.com/" + owner + "/" + name,
    description: "",
    maintainer: "",
    skillCount: 1,
  });

  it("sets known counts, 0 included, and leaves unknown repos without one", () => {
    const repos = [
      repo("acme", "widgets"),
      repo("zero", "stars"),
      repo("null", "stars"),
      repo("missing", "entry"),
    ];
    const asmStars = attachRepoStars(
      repos,
      new Map<string, number | null>([
        ["acme/widgets", 1234],
        ["zero/stars", 0],
        ["null/stars", null],
      ]),
    );
    expect(repos.map((r) => ("stars" in r ? r.stars : "absent"))).toEqual([
      1234,
      0,
      "absent",
      "absent",
    ]);
    expect(asmStars).toBe(0);
  });

  it("returns the luongnv89/asm count", () => {
    const repos = [repo("luongnv89", "asm"), repo("luongnv89", "skills")];
    expect(
      attachRepoStars(
        repos,
        new Map([
          ["luongnv89/asm", 321],
          ["luongnv89/skills", 999],
        ]),
      ),
    ).toBe(321);
  });
});

describe("repoStarsForSkill", () => {
  const stars = new Map<string, number | null>([
    ["acme/widgets", 1234],
    ["one/star", 1],
    ["zero/stars", 0],
    ["null/stars", null],
  ]);

  it("returns the count of the skill's own repo when it is above 0", () => {
    expect(repoStarsForSkill({ owner: "acme", repo: "widgets" }, stars)).toBe(
      1234,
    );
    expect(repoStarsForSkill({ owner: "one", repo: "star" }, stars)).toBe(1);
  });

  it("returns undefined for 0, unknown and unlisted repos", () => {
    expect(
      repoStarsForSkill({ owner: "zero", repo: "stars" }, stars),
    ).toBeUndefined();
    expect(
      repoStarsForSkill({ owner: "null", repo: "stars" }, stars),
    ).toBeUndefined();
    expect(
      repoStarsForSkill({ owner: "missing", repo: "entry" }, stars),
    ).toBeUndefined();
  });
});

describe("isMainModule", () => {
  it("is true for the module's own path, also through a symlink", () => {
    const script = join(tmp, "script.ts");
    writeFileSync(script, "");
    const link = join(tmp, "link.ts");
    symlinkSync(script, link);
    const url = pathToFileURL(script).href;
    expect(isMainModule(script, url)).toBe(true);
    expect(isMainModule(link, url)).toBe(true);
  });

  it("is false for another file, a missing file and no argv[1]", () => {
    const script = join(tmp, "script.ts");
    const other = join(tmp, "other.ts");
    writeFileSync(script, "");
    writeFileSync(other, "");
    const url = pathToFileURL(script).href;
    expect(isMainModule(other, url)).toBe(false);
    expect(isMainModule(join(tmp, "absent.ts"), url)).toBe(false);
    expect(isMainModule(undefined, url)).toBe(false);
  });
});

describe("buildCatalog", () => {
  it("writes the output recorded before the refactor for the fixture index", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(FIXED_NOW));
    const expected: Record<string, string> = JSON.parse(
      readFileSync(join(FIXTURE_DIR, "expected-output.json"), "utf-8"),
    );
    const fixtureBefore = readTree(FIXTURE_ROOT);
    const outDir = join(tmp, "site");

    await buildCatalog({ root: FIXTURE_ROOT, outDir, offline: true });

    const actual = readTree(outDir);
    expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort());
    expect(actual).toEqual(expected);
    expect(readTree(FIXTURE_ROOT)).toEqual(fixtureBefore);
  });

  it("stamps the stats files with the catalog's generatedAt, however long the build takes (#1072)", async () => {
    let tick = Date.parse(FIXED_NOW);
    vi.spyOn(Date.prototype, "toISOString").mockImplementation(() =>
      String(tick++),
    );
    const outDir = join(tmp, "site");

    await buildCatalog({ root: FIXTURE_ROOT, outDir, offline: true });

    const read = (name: string) =>
      JSON.parse(readFileSync(join(outDir, name), "utf-8"));
    const catalog = read("catalog.json");
    const stats = {
      "repo-stats.json": read("repo-stats.json"),
      "author-stats.json": read("author-stats.json"),
      "index-stats.json": read("index-stats.json"),
    };
    for (const file of Object.values(stats)) {
      expect(file.generatedAt).toBe(catalog.generatedAt);
    }
    expect(staleCatalogReason(catalog, stats)).toBeNull();
  });

  it("rejects before writing anything when too many repos lack star data", async () => {
    const root = join(tmp, "root");
    const indexDir = join(root, "data", "skill-index");
    mkdirSync(indexDir, { recursive: true });
    for (const repo of ["one", "two", "three"]) {
      writeFileSync(
        join(indexDir, "acme_" + repo + ".json"),
        JSON.stringify({
          repoUrl: "https://github.com/acme/" + repo,
          owner: "acme",
          repo,
          updatedAt: FIXED_NOW,
          skillCount: 1,
          skills: [
            {
              name: repo,
              description: "",
              installUrl: "github:acme/" + repo,
              relPath: "",
            },
          ],
        }),
      );
    }
    const outDir = join(tmp, "site");

    const failure = await buildCatalog({ root, outDir, offline: true }).then(
      () => null,
      (e: unknown) => e,
    );

    expect(failure).toBeInstanceOf(CatalogBuildError);
    expect((failure as Error).message).toContain(
      "3/3 repos have unknown star counts — refusing to publish",
    );
    expect(existsSync(outDir)).toBe(false);
  });
});

describe("staleCatalogReason (#1072, #1080)", () => {
  const OLD = { generatedAt: "2026-09-12T21:38:45.846Z" };
  const NEW = { generatedAt: "2026-09-17T09:44:52.909Z" };

  it("is null when every file carries the catalog's stamp", () => {
    expect(staleCatalogReason(NEW, { a: NEW, b: { ...NEW } })).toBeNull();
  });

  it.each([
    ["older", OLD, NEW],
    ["newer", NEW, OLD],
  ])(
    "says the files are out of date when the catalog is %s than the stats",
    (_age, catalog, stats) => {
      const reason = staleCatalogReason(catalog, {
        "website/index-stats.json": stats,
        "website/author-stats.json": stats,
      });
      expect(reason).toContain("out of date");
      expect(reason).toContain(
        `website/catalog.json (built ${catalog.generatedAt})`,
      );
      expect(reason).toContain(
        `website/index-stats.json (${stats.generatedAt}), website/author-stats.json (${stats.generatedAt})`,
      );
    },
  );

  it("names only the file from another build", () => {
    const reason = staleCatalogReason(NEW, { same: NEW, other: OLD });
    expect(reason).toContain(`other (${OLD.generatedAt})`);
    expect(reason).not.toContain("same (");
  });

  it("does not take two missing stamps for one build", () => {
    expect(staleCatalogReason({}, { stats: {} })).toContain("unknown time");
  });
});
