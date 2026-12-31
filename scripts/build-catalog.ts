#!/usr/bin/env node
/**
 * Build script for the ASM Skill Catalog website.
 * Merges all data/skill-index/*.json files into a single website/catalog.json,
 * auto-categorizes skills by keyword matching, and copies static assets.
 *
 * Zero external dependencies — runs under Node 18+.
 *
 * Importing this module has no side effects: the build runs only when the
 * file is executed as a script (see the main guard at the bottom).
 */
import {
  readdirSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  existsSync,
  rmSync,
  statSync,
  realpathSync,
} from "fs";
import { createHash } from "crypto";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import MiniSearch from "minisearch";
import { MINISEARCH_OPTIONS } from "./minisearch-options";
import {
  categoryMeta,
  renderCategoryPage,
  renderLlmsCategoryLines,
  renderSitemapCategoryUrls,
} from "./category-seo";
import {
  repoBundlesForIndex,
  type RepoBundleManifest,
} from "../src/repo-bundles";
import { normalizeTags, readDeprecation } from "../src/utils/frontmatter";
import type { RepoStatsReport } from "../src/utils/types";
import {
  BASE_SKILL_CATEGORIES,
  categorizeSkill as categorizeSkillWith,
} from "../src/stats-index";
import {
  catalogRepoKey,
  collectRepoStars,
  exceedsStarFailureThreshold,
  listRepoIndexFiles,
  mergeStarBaseline,
  parseStarBaseline,
  resolveRepoStars,
  STAR_BASELINE_PATH,
  STAR_OFFLINE_ENV,
  starsOfflineFromEnv,
  starTokenFromEnv,
} from "../src/repo-stars";

// ─── Category Taxonomy ───────────────────────────────────────────────────────

const CATEGORIES: Record<string, string[]> = {
  ...BASE_SKILL_CATEGORIES,
  devops: [...BASE_SKILL_CATEGORIES.devops, "ci/cd", "ci-cd"],
};

export function categorizeSkill(name: string, description: string): string[] {
  return categorizeSkillWith(name, description, CATEGORIES);
}

// ─── Interfaces ──────────────────────────────────────────────────────────────

interface SkillEvalSummary {
  overallScore: number;
  grade: "A" | "B" | "C" | "D" | "F";
  categories: Array<{ id: string; name: string; score: number; max: number }>;
  evaluatedAt: string;
  evaluatedVersion?: string;
}

interface IndexedSkill {
  name: string;
  description: string;
  version: string;
  license: string;
  creator: string;
  compatibility: string;
  allowedTools: string[];
  tags?: string[];
  installUrl: string;
  relPath: string;
  verified?: boolean;
  featured?: boolean;
  tokenCount?: number;
  evalSummary?: SkillEvalSummary;
  deprecated?: boolean;
  supersededBy?: string;
}

interface RepoIndex {
  repoUrl: string;
  owner: string;
  repo: string;
  updatedAt: string;
  skillCount: number;
  skills: IndexedSkill[];
  bundles?: RepoBundleManifest[];
}

interface CatalogSkill {
  id: string;
  name: string;
  description: string;
  version: string;
  license: string;
  creator: string;
  compatibility: string;
  allowedTools: string[];
  tags: string[];
  installUrl: string;
  skillUrl: string;
  owner: string;
  repo: string;
  categories: string[];
  verified: boolean;
  /**
   * Pin-to-top flag for featured skills. Sort modes in the website respect
   * this by placing featured skills before everything else, regardless of
   * the active sort (name, grade, tokens, relevance).
   */
  featured?: boolean;
  /**
   * Estimated token count for SKILL.md content (`words + spaces`).
   * Surfaced in the website card and modal so users can gauge context cost.
   */
  tokenCount?: number;
  /**
   * Slim eval summary captured at index time. Surfaced in the modal.
   */
  evalSummary?: SkillEvalSummary;
  /**
   * `metadata.deprecated: true` (#907), re-checked with `readDeprecation`
   * because the index is untrusted input. Omitted when not deprecated.
   */
  deprecated?: true;
  /** Token-checked replacement installUrl; omitted when absent or invalid. */
  supersededBy?: string;
}

interface CatalogRepo {
  owner: string;
  repo: string;
  repoUrl: string;
  description: string;
  maintainer: string;
  skillCount: number;
  /** GitHub star count (best-effort, omitted when unknown — issue #598). */
  stars?: number;
}

interface Catalog {
  generatedAt: string;
  version: string;
  totalSkills: number;
  totalRepos: number;
  stars: number;
  categories: string[];
  /** Pre-computed skill count per category — avoids O(n) recompute in the browser. */
  categoryCounts: Record<string, number>;
  repos: CatalogRepo[];
  skills: CatalogSkill[];
}

interface SkillsMinRow {
  /** Original catalog id — kept so deep-linking and card `data-id` still work. */
  id: string;
  /** Relative path the browser fetches to hydrate the detail view. */
  detailPath: string;
  name: string;
  description: string;
  owner: string;
  repo: string;
  categories: string[];
  installUrl: string;
  license: string;
  version: string;
  verified: boolean;
  featured?: boolean;
  tags: string[];
  /** Derived flag — avoids shipping the full allowedTools array on the list. */
  hasTools: boolean;
  tokenCount?: number;
  /** Slimmed eval summary — only what the card badge needs. */
  evalSummary?: { overallScore: number; grade: "A" | "B" | "C" | "D" | "F" };
  /** GitHub star count for the source repo (omitted when unknown). */
  stars?: number;
  /** Deprecated by its author (#907); omitted otherwise. */
  deprecated?: true;
  supersededBy?: string;
}

interface SkillsMin {
  generatedAt: string;
  version: string;
  totalSkills: number;
  totalRepos: number;
  stars: number;
  categories: string[];
  /** Pre-computed skill count per category — avoids O(n) recompute in the browser. */
  categoryCounts: Record<string, number>;
  repos: CatalogRepo[];
  skills: SkillsMinRow[];
}

interface SkillDetail {
  id: string;
  name: string;
  description: string;
  version: string;
  license: string;
  creator: string;
  compatibility: string;
  allowedTools: string[];
  tags: string[];
  installUrl: string;
  skillUrl: string;
  owner: string;
  repo: string;
  categories: string[];
  verified: boolean;
  featured?: boolean;
  tokenCount?: number;
  evalSummary?: SkillEvalSummary;
  /** GitHub star count for the source repo (omitted when unknown). */
  stars?: number;
  /** Deprecated by its author (#907); omitted otherwise. */
  deprecated?: true;
  supersededBy?: string;
}

interface BundleSkill {
  id?: string;
  name: string;
  installUrl: string;
  description: string;
}

interface Bundle {
  version: number;
  name: string;
  description: string;
  author: string;
  createdAt: string;
  tags: string[];
  skills: BundleSkill[];
}

interface BundlesData {
  generatedAt: string;
  totalBundles: number;
  bundles: Bundle[];
}

// The interfaces above and below repeat parts of src/utils/types.ts and of
// each other (IndexedSkill, RepoIndex, CatalogSkill and SkillDetail, Catalog
// and SkillsMin). Kept: each is the shape of one file this script reads or
// writes, with fields the src type lacks or types differently (topSkills id).
interface AuthorStatsEntry {
  owner: string;
  totalSkills: number;
  repos: string[];
  categories: Record<string, number>;
  verifiedCount: number;
  totalTokens: number;
  avgEvalScore?: number;
  topSkills: Array<{ id: string; name: string; repo: string }>;
}

interface CategoryTopSkill {
  id: string;
  name: string;
  owner: string;
  repo: string;
  evalSummary: SkillEvalSummary;
}

interface IndexStatsEntry {
  totalRepos: number;
  totalSkills: number;
  totalAuthors: number;
  categoryDistribution: Record<string, number>;
  categoryTopSkills: Record<string, CategoryTopSkill[]>;
  verifiedCount: number;
  totalTokens: number;
  avgTokensPerSkill: number;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Catalog id of a skill, and the build's dedup key. `relPath` is part of it
 * so plugin-bundle repos that ship the same skill name at multiple install
 * paths (each with a distinct installUrl) are preserved as separate targets
 * instead of collapsed into the first occurrence.
 */
export function catalogSkillId(
  owner: string,
  repo: string,
  relPath: string,
  name: string,
): string {
  return `${owner}/${repo}::${relPath}::${name}`;
}

// Filesystem-safe slug for each skill. IDs contain `/` and `::` so we hash
// them; 16 hex chars (64 bits) collision-free for 6.7K skills (~2.5e-9
// probability). The slug is embedded in every slim row so the frontend
// never has to recompute it. Defence-in-depth: `seen` tracks the slugs of one
// build and a collision throws, so a silently-overwritten detail file can't
// ship.
export function slugForId(id: string, seen: Map<string, string>): string {
  const slug = createHash("sha1").update(id).digest("hex").slice(0, 16);
  const prior = seen.get(slug);
  if (prior !== undefined && prior !== id) {
    throw new Error(
      `Slug collision: SHA1(${id}) and SHA1(${prior}) both truncate to ${slug}. ` +
        `To fix: widen the hash slice in slugForId() from 16 to 20+ hex chars, ` +
        `or disambiguate the inputs (e.g. include relPath in the ID). ` +
        `Current collision key: ${slug} (16 hex = 64 bits).`,
    );
  }
  seen.set(slug, id);
  return slug;
}

/**
 * Attach star counts to the CatalogRepo entries (omitted when unknown, kept
 * when 0) and return the ASM repo's own count, 0 when unknown.
 */
export function attachRepoStars(
  repos: CatalogRepo[],
  starsByRepo: ReadonlyMap<string, number | null>,
): number {
  let asmStars = 0;
  for (const r of repos) {
    const key = r.owner + "/" + r.repo;
    const value = starsByRepo.get(key);
    if (typeof value === "number") {
      r.stars = value;
      if (r.owner === "luongnv89" && r.repo === "asm") asmStars = value;
    }
  }
  return asmStars;
}

/**
 * Star count a skill row or detail file shows for its source repo:
 * `undefined` when the repo's count is unknown or 0.
 */
export function repoStarsForSkill(
  skill: { owner: string; repo: string },
  starsByRepo: ReadonlyMap<string, number | null>,
): number | undefined {
  const repoStars = starsByRepo.get(skill.owner + "/" + skill.repo);
  return typeof repoStars === "number" && repoStars > 0 ? repoStars : undefined;
}

function kb(bytes: number): string {
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(2)} MB`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/** A build failure whose message is the whole report (no stack needed). */
export class CatalogBuildError extends Error {}

/**
 * True when this module is the script being run, not an import. Both sides
 * are resolved through symlinks, so a checkout reached by a linked path
 * (/tmp on macOS) still builds.
 */
export function isMainModule(
  argv1: string | undefined,
  metaUrl: string,
): boolean {
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}

export interface BuildCatalogOptions {
  /** Repo root: reads `data/`, `website-src/`, `assets/` and `package.json`. */
  root: string;
  /** Where the site artifacts go. Default: `<root>/website`. */
  outDir?: string;
  /** Resolve stars from the committed baseline only. Default: the env. */
  offline?: boolean;
}

// ─── Build ───────────────────────────────────────────────────────────────────

/**
 * Build every catalog artifact for `root` into `outDir`. Rejects with a
 * CatalogBuildError when too many repos lack star data.
 */
export async function buildCatalog({
  root,
  outDir = join(root, "website"),
  offline: starsOffline = starsOfflineFromEnv(),
}: BuildCatalogOptions): Promise<void> {
  const indexDir = join(root, "data", "skill-index");
  const resourcesPath = join(root, "data", "skill-index-resources.json");
  const assetsOutDir = join(outDir, "assets");
  const skillsDetailDir = join(outDir, "skills");

  // Load repo metadata from resources file
  const resourcesMap = new Map<
    string,
    { description: string; maintainer: string }
  >();
  if (existsSync(resourcesPath)) {
    const resources = JSON.parse(readFileSync(resourcesPath, "utf-8"));
    for (const r of resources.repos) {
      resourcesMap.set(`${r.owner}/${r.repo}`, {
        description: r.description,
        maintainer: r.maintainer,
      });
    }
  }

  // Read all index files
  // Same file list and repo key as catalogRepoKeysFromIndexDir, which the
  // star-baseline coverage test uses (issue #784).
  const files = listRepoIndexFiles(indexDir);
  const repos: CatalogRepo[] = [];
  const repoDerivedBundles: Bundle[] = [];
  const skillMap = new Map<string, CatalogSkill>();
  const categorySet = new Set<string>();

  for (const file of files) {
    const filePath = join(indexDir, file);
    let repoIndex: RepoIndex;
    try {
      repoIndex = JSON.parse(readFileSync(filePath, "utf-8"));
    } catch (e) {
      console.warn(`Skipping ${file}: invalid JSON — ${e}`);
      continue;
    }

    const key = catalogRepoKey(repoIndex);
    if (key === null) continue;
    const meta = resourcesMap.get(key);

    repos.push({
      owner: repoIndex.owner,
      repo: repoIndex.repo,
      repoUrl: repoIndex.repoUrl,
      description: meta?.description || "",
      maintainer: meta?.maintainer || "",
      skillCount: repoIndex.skills.length,
    });

    repoDerivedBundles.push(
      ...repoBundlesForIndex(repoIndex as any).map((bundle) => ({
        ...bundle,
        tags: bundle.tags || [],
        skills: bundle.skills.map((skill) => ({
          name: skill.name,
          installUrl: skill.installUrl,
          description: skill.description || "",
        })),
      })),
    );

    for (const skill of repoIndex.skills) {
      // Include relPath so plugin-bundle repos that ship the same skill name at
      // multiple install paths (each with a distinct installUrl) are preserved
      // as separate targets instead of collapsed into the first occurrence.
      const id = catalogSkillId(
        repoIndex.owner,
        repoIndex.repo,
        skill.relPath,
        skill.name,
      );
      if (skillMap.has(id)) {
        console.warn(`Duplicate skill id: ${id} — skipping`);
        continue;
      }

      const categories = categorizeSkill(skill.name, skill.description);
      for (const c of categories) categorySet.add(c);

      // Build SKILL.md URL from installUrl (format: github:owner/repo:relPath)
      const relPath = skill.installUrl.split(":").slice(2).join(":") || "";
      const skillUrl = relPath
        ? `https://github.com/${repoIndex.owner}/${repoIndex.repo}/blob/main/${relPath}/SKILL.md`
        : `https://github.com/${repoIndex.owner}/${repoIndex.repo}/blob/main/SKILL.md`;

      skillMap.set(id, {
        id,
        name: skill.name,
        description: skill.description ?? "",
        version: skill.version,
        license: skill.license,
        creator: skill.creator,
        compatibility: skill.compatibility,
        allowedTools: skill.allowedTools || [],
        tags: normalizeTags(skill.tags || []),
        installUrl: skill.installUrl,
        skillUrl,
        owner: repoIndex.owner,
        repo: repoIndex.repo,
        categories,
        verified: skill.verified === true,
        featured: skill.featured === true ? true : undefined,
        tokenCount:
          typeof skill.tokenCount === "number" ? skill.tokenCount : undefined,
        evalSummary: skill.evalSummary,
        ...readDeprecation(skill),
      });
    }
  }

  const skills = Array.from(skillMap.values());

  // Recompute skillCount per repo from the actual deduplicated skill entries so
  // that repos with true duplicates report the correct count (pre-dedup input
  // count is stale once any entry is skipped by the duplicate guard above).
  const actualSkillCountByRepo = new Map<string, number>();
  for (const skill of skills) {
    const key = `${skill.owner}/${skill.repo}`;
    actualSkillCountByRepo.set(key, (actualSkillCountByRepo.get(key) ?? 0) + 1);
  }
  for (const r of repos) {
    const key = `${r.owner}/${r.repo}`;
    r.skillCount = actualSkillCountByRepo.get(key) ?? 0;
  }

  // Sort skills alphabetically by name
  skills.sort((a, b) => a.name.localeCompare(b.name));

  // Sort categories alphabetically, but put "general" last
  const categories = Array.from(categorySet).sort((a, b) => {
    if (a === "general") return 1;
    if (b === "general") return -1;
    return a.localeCompare(b);
  });

  // ─── Fetch GitHub star counts for every unique repo ──────────────────────────
  // Best-effort trust signal (issue #598). Failures resolve to `null`
  // (unknown), never `0`, so "unknown" can't sink a repo in the default
  // "Most popular" sort. Unauthenticated callers get 60 req/hour for ~73
  // repos — set GITHUB_TOKEN (5,000/hour) or the tail of the loop is
  // rate-limited; CI passes it via the workflow env (see deploy-website.yml).
  // ASM_STARS_OFFLINE=1 (CI test builds, issue #784) skips the fetch and
  // resolves every repo from the committed baseline; the same unknown-count
  // gate still applies. The production deploy never sets it.

  // Collect unique (owner, repo) pairs
  const uniqueRepos = new Map<string, { owner: string; repo: string }>();
  for (const r of repos) {
    const key = r.owner + "/" + r.repo;
    if (!uniqueRepos.has(key))
      uniqueRepos.set(key, { owner: r.owner, repo: r.repo });
  }
  const repoEntries = Array.from(uniqueRepos.values());
  const repoKeys = repoEntries.map((r) => r.owner + "/" + r.repo);

  // Committed baseline: last known values so a rate-limited run degrades to
  // stale data instead of zeros. Refreshed below on every run with fresh
  // successes — commit the result to make it stick (CI deploys never write
  // it back).
  let starBaseline: Record<string, number> = {};
  const starBaselinePath = join(root, STAR_BASELINE_PATH);
  if (existsSync(starBaselinePath)) {
    try {
      starBaseline = parseStarBaseline(
        JSON.parse(readFileSync(starBaselinePath, "utf-8")),
      );
    } catch (e) {
      console.warn(
        `  stars: ignoring invalid baseline ${STAR_BASELINE_PATH} — ${e}`,
      );
    }
  }

  let fetchedStars = new Map<string, number>();
  if (starsOffline) {
    console.log(
      `  stars: offline (${STAR_OFFLINE_ENV}) — resolving ${repoKeys.length} repos from ${STAR_BASELINE_PATH}, no network`,
    );
  } else {
    const starToken = starTokenFromEnv();
    console.log(
      `  stars: fetching ${repoKeys.length} repos (${starToken ? "authenticated" : "unauthenticated — set GITHUB_TOKEN to avoid rate limits"})…`,
    );
    const collected = await collectRepoStars(repoKeys, { token: starToken });
    fetchedStars = collected.stars;
    for (const key of collected.failures) {
      const fallback = starBaseline[key];
      console.warn(
        `  stars: fetch failed for ${key} (${collected.reasons.get(key) ?? "unknown reason"}) — ${fallback !== undefined ? `using baseline (${fallback})` : "omitting from output"}`,
      );
    }
  }
  const { values: starsByRepo, unknown: unknownStars } = resolveRepoStars(
    repoKeys,
    fetchedStars,
    starBaseline,
  );
  if (starsOffline) {
    for (const key of unknownStars) {
      console.warn(
        `  stars: no baseline for ${key} in ${STAR_BASELINE_PATH} — omitting from output`,
      );
    }
  }

  // Refresh the baseline with fresh successes. Skipped when nothing succeeded
  // so offline builds don't churn the timestamp.
  if (fetchedStars.size > 0) {
    writeFileSync(
      starBaselinePath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          stars: mergeStarBaseline(starBaseline, fetchedStars),
        } satisfies { generatedAt: string; stars: Record<string, number> },
        null,
        2,
      ) + "\n",
      "utf-8",
    );
  }

  // Fail loudly when most repos lack star data so this can't silently
  // regress again — every unknown repo is already logged above.
  if (exceedsStarFailureThreshold(unknownStars.length, repoKeys.length)) {
    throw new CatalogBuildError(
      `  stars: ${unknownStars.length}/${repoKeys.length} repos have unknown star counts — refusing to publish. ` +
        `Set GITHUB_TOKEN and re-run, or commit an updated ${STAR_BASELINE_PATH}.`,
    );
  }

  // ASM repo star count (best-effort, 0 when unknown — the header falls back
  // to a live fetch at runtime)
  const stars = attachRepoStars(repos, starsByRepo);

  // Read version from package.json
  const pkgJsonPath = join(root, "package.json");
  const pkgVersion =
    JSON.parse(readFileSync(pkgJsonPath, "utf-8")).version || "0.0.0";

  // Pre-compute category counts so the frontend doesn't need to iterate 7k+ skills
  const categoryCounts: Record<string, number> = {};
  for (const s of skills) {
    for (const c of s.categories) {
      categoryCounts[c] = (categoryCounts[c] || 0) + 1;
    }
  }

  const catalog: Catalog = {
    generatedAt: new Date().toISOString(),
    version: pkgVersion,
    totalSkills: skills.length,
    totalRepos: repos.length,
    stars,
    categories,
    categoryCounts,
    repos: repos.sort((a, b) => b.skillCount - a.skillCount),
    skills,
  };

  // ─── Output ──────────────────────────────────────────────────────────────────

  mkdirSync(outDir, { recursive: true });
  mkdirSync(assetsOutDir, { recursive: true });

  writeFileSync(join(outDir, "catalog.json"), JSON.stringify(catalog), "utf-8");

  // ─── Split artifacts (issue #214) ────────────────────────────────────────────
  // Emit three browser-facing artifacts so visitors download only what they need:
  //
  //   1. website/skills.min.json   — compact list (cards, filters, sorts)
  //   2. website/search.idx.json   — MiniSearch index serialized with toJSON
  //   3. website/skills/<slug>.json — one per skill, fetched on demand
  //
  // catalog.json stays the authoritative internal source (upstream tooling and
  // tests still consume it); the split artifacts are derived deterministically.

  const seenSlugs = new Map<string, string>();

  // Build the slim rows in the same order as catalog.skills so the frontend can
  // rely on deterministic ordering when the backing index drops out of sync.
  const slimSkills: SkillsMinRow[] = skills.map((s) => {
    const slug = slugForId(s.id, seenSlugs);
    const row: SkillsMinRow = {
      id: s.id,
      detailPath: `skills/${slug}.json`,
      name: s.name,
      description: s.description,
      owner: s.owner,
      repo: s.repo,
      categories: s.categories,
      installUrl: s.installUrl,
      license: s.license,
      version: s.version,
      verified: s.verified,
      tags: s.tags,
      hasTools: Array.isArray(s.allowedTools) && s.allowedTools.length > 0,
    };
    if (s.featured === true) row.featured = true;
    if (typeof s.tokenCount === "number") row.tokenCount = s.tokenCount;
    if (s.evalSummary) {
      row.evalSummary = {
        overallScore: s.evalSummary.overallScore,
        grade: s.evalSummary.grade,
      };
    }
    const repoStars = repoStarsForSkill(s, starsByRepo);
    if (repoStars !== undefined) row.stars = repoStars;
    if (s.deprecated === true) {
      row.deprecated = true;
      if (s.supersededBy) row.supersededBy = s.supersededBy;
    }
    return row;
  });

  const skillsMin: SkillsMin = {
    generatedAt: catalog.generatedAt,
    version: catalog.version,
    totalSkills: catalog.totalSkills,
    totalRepos: catalog.totalRepos,
    stars: catalog.stars,
    categories: catalog.categories,
    categoryCounts: catalog.categoryCounts,
    repos: catalog.repos,
    skills: slimSkills,
  };

  writeFileSync(
    join(outDir, "skills.min.json"),
    JSON.stringify(skillsMin),
    "utf-8",
  );

  // MiniSearch options live in ./minisearch-options.ts so the build-verification
  // test can import them and compare against the frontend's inline copy — see
  // that file's doc comment for why we split it out.
  //
  // `id` is the row's position in skills.min.json.skills so the frontend can
  // look the row up by array index instead of re-storing the full string ID
  // twice in the serialized index — saves ~1.5 MB on search.idx.json.
  const miniSearch = new MiniSearch(MINISEARCH_OPTIONS);
  miniSearch.addAll(
    skills.map((s, i) => ({
      id: i,
      name: s.name,
      description: s.description,
      categoriesStr: [...(s.categories || []), ...(s.tags || [])].join(" "),
    })),
  );

  // Embed generatedAt so the frontend can detect when skills.min.json and
  // search.idx.json come from different builds (CDN/cache skew would otherwise
  // silently map every hit to the wrong slim row). loadJS ignores unknown keys.
  const miniSearchSerialized = {
    ...miniSearch.toJSON(),
    generatedAt: catalog.generatedAt,
  };
  writeFileSync(
    join(outDir, "search.idx.json"),
    JSON.stringify(miniSearchSerialized),
    "utf-8",
  );

  // Per-skill detail files. Clear the directory first so slugs that no longer
  // correspond to a live skill don't linger across rebuilds.
  if (existsSync(skillsDetailDir)) {
    rmSync(skillsDetailDir, { recursive: true, force: true });
  }
  mkdirSync(skillsDetailDir, { recursive: true });

  let detailFilesWritten = 0;
  for (const s of skills) {
    const slug = slugForId(s.id, seenSlugs);
    const detail: SkillDetail = {
      id: s.id,
      name: s.name,
      description: s.description,
      version: s.version,
      license: s.license,
      creator: s.creator,
      compatibility: s.compatibility,
      allowedTools: s.allowedTools,
      tags: s.tags,
      installUrl: s.installUrl,
      skillUrl: s.skillUrl,
      owner: s.owner,
      repo: s.repo,
      categories: s.categories,
      verified: s.verified,
    };
    if (s.featured === true) detail.featured = true;
    if (typeof s.tokenCount === "number") detail.tokenCount = s.tokenCount;
    if (s.evalSummary) detail.evalSummary = s.evalSummary;
    const repoStars = repoStarsForSkill(s, starsByRepo);
    if (repoStars !== undefined) detail.stars = repoStars;
    if (s.deprecated === true) {
      detail.deprecated = true;
      if (s.supersededBy) detail.supersededBy = s.supersededBy;
    }
    writeFileSync(
      join(skillsDetailDir, `${slug}.json`),
      JSON.stringify(detail),
      "utf-8",
    );
    detailFilesWritten++;
  }

  // ─── Bundles ─────────────────────────────────────────────────────────────────

  const bundlesDir = join(root, "data", "bundles");
  const bundleFiles = existsSync(bundlesDir)
    ? readdirSync(bundlesDir).filter((f) => f.endsWith(".json"))
    : [];

  const bundles: Bundle[] = [...repoDerivedBundles];
  for (const file of bundleFiles.sort()) {
    const filePath = join(bundlesDir, file);
    try {
      const bundle: Bundle = JSON.parse(readFileSync(filePath, "utf-8"));
      bundles.push(bundle);
    } catch (e) {
      console.warn(`Skipping bundle ${file}: invalid JSON — ${e}`);
    }
  }

  const bundleMap = new Map<string, Bundle>();
  for (const bundle of bundles) {
    if (!bundleMap.has(bundle.name)) bundleMap.set(bundle.name, bundle);
  }
  const skillIdByInstallUrl = new Map(
    skills.map((skill) => [skill.installUrl, skill.id]),
  );
  const uniqueBundles = Array.from(bundleMap.values())
    .map((bundle) => ({
      ...bundle,
      skills: bundle.skills.map((skill) => {
        const id = skillIdByInstallUrl.get(skill.installUrl);
        return id ? { ...skill, id } : skill;
      }),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const bundlesData: BundlesData = {
    generatedAt: new Date().toISOString(),
    totalBundles: uniqueBundles.length,
    bundles: uniqueBundles,
  };

  writeFileSync(
    join(outDir, "bundles.json"),
    JSON.stringify(bundlesData),
    "utf-8",
  );

  // Copy logo assets
  const faviconSrc = join(root, "assets", "logo", "favicon.svg");
  if (existsSync(faviconSrc)) {
    copyFileSync(faviconSrc, join(assetsOutDir, "favicon.svg"));
  }
  const logoMarkSrc = join(root, "assets", "logo", "logo-mark.svg");
  if (existsSync(logoMarkSrc)) {
    copyFileSync(logoMarkSrc, join(assetsOutDir, "logo-mark.svg"));
  }
  // OG image for social cards. Shipped as a pre-rendered PNG (not the SVG
  // template) because social unfurlers — Twitter/X, Facebook, LinkedIn, Slack,
  // Discord — do not render SVG og:images. The PNG carries rounded catalog
  // counts (e.g. "3,800+") which stay truthful as the catalog grows (monotonic,
  // with a trailing "+"), and platforms cache OG images anyway, so a per-build
  // "live" number would be frozen on first share regardless. Plain copy: the PNG
  // has no tokens, so it is not part of the renderSeoTemplate token pipeline.
  const ogImagePngSrc = join(root, "website-src", "assets", "og-image.png");
  if (existsSync(ogImagePngSrc)) {
    copyFileSync(ogImagePngSrc, join(assetsOutDir, "og-image.png"));
  }

  // ─── SEO static files (llms.txt, sitemap.xml, robots.txt) ────────────────────
  // These live as templates in website-src/ and are rendered into website/ with
  // live catalog counts so AI crawlers and search engines read accurate numbers
  // without executing JS. Keeping the templates source-controlled (rather than
  // hand-editing the built website/ copies) means the counts can never drift out
  // of sync with the catalog again. index.html counts are injected separately by
  // the Vite `inject-catalog-counts` plugin during `build:site`.
  const seoSrcDir = join(root, "website-src");
  // catalog.generatedAt is an ISO timestamp; sitemap <lastmod> wants YYYY-MM-DD.
  const seoLastmod = catalog.generatedAt.slice(0, 10);
  const seoTokens: Record<string, string> = {
    "{{SKILL_COUNT}}": String(catalog.totalSkills),
    "{{REPO_COUNT}}": String(catalog.totalRepos),
    "{{CATEGORY_COUNT}}": String(categories.length),
    "{{LASTMOD}}": seoLastmod,
    "{{CATEGORY_URLS}}": renderSitemapCategoryUrls(categories, seoLastmod),
    "{{CATEGORY_LINKS}}": renderLlmsCategoryLines(categories),
  };
  // Each entry renders website-src/<from> → website/<to> with token substitution.
  const seoTemplates: { from: string; to: string }[] = [
    { from: "llms.txt", to: "llms.txt" },
    { from: "sitemap.xml", to: "sitemap.xml" },
    { from: "robots.txt", to: "robots.txt" },
    { from: "assets/og-image.svg", to: "assets/og-image.svg" },
  ];
  function renderSeoTemplate(from: string, to: string): void {
    const srcPath = join(seoSrcDir, from);
    if (!existsSync(srcPath)) {
      console.warn(
        `  SEO: template ${from} not found in website-src/, skipping`,
      );
      return;
    }
    let content = readFileSync(srcPath, "utf-8");
    for (const [token, value] of Object.entries(seoTokens)) {
      content = content.split(token).join(value);
    }
    const leftover = content.match(/\{\{[A-Z_]+\}\}/);
    if (leftover) {
      throw new Error(
        `SEO: unresolved placeholder ${leftover[0]} in ${from}. ` +
          `Add it to seoTokens in scripts/build-catalog.ts.`,
      );
    }
    writeFileSync(join(outDir, to), content, "utf-8");
  }
  for (const { from, to } of seoTemplates) {
    renderSeoTemplate(from, to);
  }

  // ─── Static category pages (category SEO) ───────────────────────────────────
  // One crawlable HTML page per category at website/categories/<slug>.html:
  // unique title/description/H1, self-canonical, CollectionPage + ItemList +
  // BreadcrumbList JSON-LD. The SPA keeps its HashRouter — these static pages
  // are the indexable surface crawlers (including no-JS AI crawlers) read.
  // Skills sort best-score-first, same comparator as the related-skills shelf.
  const categoriesDir = join(outDir, "categories");
  mkdirSync(categoriesDir, { recursive: true });
  for (const category of categories) {
    categoryMeta(category); // validates the slug has a label/description
    const catSkills = skills
      .filter((s) => s.categories.includes(category))
      .sort(
        (a, b) =>
          (b.evalSummary?.overallScore ?? -1) -
            (a.evalSummary?.overallScore ?? -1) || a.name.localeCompare(b.name),
      )
      .map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        owner: s.owner,
        repo: s.repo,
        overallScore: s.evalSummary?.overallScore,
        grade: s.evalSummary?.grade,
      }));
    writeFileSync(
      join(categoriesDir, `${category}.html`),
      renderCategoryPage({
        slug: category,
        skills: catSkills,
        totalRepos: repos.length,
        lastmod: seoLastmod,
      }),
      "utf-8",
    );
  }

  // ─── Per-Repo and Per-Author Stats (issue #344) ─────────────────────────────

  // Compute per-repo stats
  const repoStats: RepoStatsReport[] = repos
    .map((r) => {
      const repoSkills = skills.filter(
        (s) => s.owner === r.owner && s.repo === r.repo,
      );
      const catCounts: Record<string, number> = {};
      let verifiedCount = 0;
      let totalTokens = 0;
      let evalScoreSum = 0;
      let evalScoreCount = 0;

      for (const s of repoSkills) {
        for (const c of s.categories) {
          catCounts[c] = (catCounts[c] || 0) + 1;
        }
        if (s.verified) verifiedCount++;
        totalTokens += s.tokenCount ?? 0;
        if (s.evalSummary) {
          evalScoreSum += s.evalSummary.overallScore;
          evalScoreCount++;
        }
      }

      return {
        owner: r.owner,
        repo: r.repo,
        repoUrl: r.repoUrl,
        skillCount: r.skillCount,
        categories: catCounts,
        verifiedCount,
        totalTokens,
        avgEvalScore:
          evalScoreCount > 0
            ? Math.round(evalScoreSum / evalScoreCount)
            : undefined,
      };
    })
    .sort((a, b) => b.skillCount - a.skillCount);

  // Compute per-author stats
  const authorMap = new Map<string, AuthorStatsEntry>();
  for (const r of repos) {
    let author = authorMap.get(r.owner);
    if (!author) {
      author = {
        owner: r.owner,
        totalSkills: 0,
        repos: [],
        categories: {},
        verifiedCount: 0,
        totalTokens: 0,
        topSkills: [],
      };
      authorMap.set(r.owner, author);
    }

    const repoSkills = skills.filter(
      (s) => s.owner === r.owner && s.repo === r.repo,
    );
    author.repos.push(`${r.owner}/${r.repo}`);

    for (const s of repoSkills) {
      author.totalSkills++;
      for (const c of s.categories) {
        author.categories[c] = (author.categories[c] || 0) + 1;
      }
      if (s.verified) author.verifiedCount++;
      author.totalTokens += s.tokenCount ?? 0;
      author.topSkills.push({
        id: s.id,
        name: s.name,
        repo: `${r.owner}/${r.repo}`,
      });
    }
  }

  const authorStats: AuthorStatsEntry[] = Array.from(authorMap.values())
    .map((a) => ({
      ...a,
      topSkills: a.topSkills
        .sort((a, b) => b.name.localeCompare(a.name))
        .slice(0, 10),
    }))
    .sort((a, b) => b.totalSkills - a.totalSkills);

  // Compute index-wide stats
  const indexCatDist: Record<string, number> = {};
  for (const s of skills) {
    for (const c of s.categories) {
      indexCatDist[c] = (indexCatDist[c] || 0) + 1;
    }
  }
  const categoryTopSkills: Record<string, CategoryTopSkill[]> = {};
  for (const category of categories) {
    categoryTopSkills[category] = skills
      .filter(
        (skill) => skill.categories.includes(category) && skill.evalSummary,
      )
      .sort(
        (a, b) =>
          b.evalSummary!.overallScore - a.evalSummary!.overallScore ||
          a.id.localeCompare(b.id),
      )
      .slice(0, 10)
      .map((skill) => ({
        id: skill.id,
        name: skill.name,
        owner: skill.owner,
        repo: skill.repo,
        evalSummary: skill.evalSummary!,
      }));
  }

  const indexStats: IndexStatsEntry = {
    totalRepos: repos.length,
    totalSkills: skills.length,
    totalAuthors: authorMap.size,
    categoryDistribution: indexCatDist,
    categoryTopSkills,
    verifiedCount: skills.filter((s) => s.verified).length,
    totalTokens: skills.reduce((sum, s) => sum + (s.tokenCount ?? 0), 0),
    avgTokensPerSkill:
      skills.length > 0
        ? Math.round(
            skills.reduce((sum, s) => sum + (s.tokenCount ?? 0), 0) /
              skills.length,
          )
        : 0,
  };

  // Write stats artifacts. They carry the catalog's own generatedAt because
  // they are tracked and catalog.json is not: equal stamps are how the e2e
  // checks tell files of one build from an out-of-date local catalog (#1072).
  writeFileSync(
    join(outDir, "repo-stats.json"),
    JSON.stringify({ generatedAt: catalog.generatedAt, stats: repoStats }),
    "utf-8",
  );
  writeFileSync(
    join(outDir, "author-stats.json"),
    JSON.stringify({
      generatedAt: catalog.generatedAt,
      stats: authorStats,
    }),
    "utf-8",
  );
  writeFileSync(
    join(outDir, "index-stats.json"),
    JSON.stringify({
      generatedAt: catalog.generatedAt,
      stats: indexStats,
    }),
    "utf-8",
  );

  // ─── Stats ───────────────────────────────────────────────────────────────────

  console.log(`Catalog built successfully:`);
  console.log(`  Skills: ${skills.length}`);
  console.log(`  Repos:  ${repos.length}`);
  console.log(`  Categories: ${categories.join(", ")}`);
  console.log(`  Bundles: ${uniqueBundles.length}`);
  console.log(`  Split artifacts (issue #214):`);
  console.log(
    `    catalog.json:     ${kb(statSync(join(outDir, "catalog.json")).size)}`,
  );
  console.log(
    `    skills.min.json:  ${kb(statSync(join(outDir, "skills.min.json")).size)}`,
  );
  console.log(
    `    search.idx.json:  ${kb(statSync(join(outDir, "search.idx.json")).size)}`,
  );
  console.log(`    skills/*.json:    ${detailFilesWritten} files`);
  console.log(
    `  SEO: llms.txt, sitemap.xml, robots.txt, og-image.svg rendered + ${categories.length} category pages (skills=${catalog.totalSkills}, repos=${catalog.totalRepos}, lastmod=${seoTokens["{{LASTMOD}}"]})`,
  );

  // Category distribution
  const catCounts: Record<string, number> = {};
  for (const s of skills) {
    for (const c of s.categories) {
      catCounts[c] = (catCounts[c] || 0) + 1;
    }
  }
  for (const [cat, count] of Object.entries(catCounts).sort(
    (a, b) => b[1] - a[1],
  )) {
    console.log(`    ${cat}: ${count}`);
  }
}

if (isMainModule(process.argv[1], import.meta.url)) {
  buildCatalog({
    root: join(dirname(fileURLToPath(import.meta.url)), ".."),
  }).catch((e) => {
    console.error(e instanceof CatalogBuildError ? e.message : e);
    process.exit(1);
  });
}
