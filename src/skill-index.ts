import { open, readdir, readFile, stat, writeFile } from "fs/promises";
import { join } from "path";
import {
  getIndexDir,
  getBundledIndexDir,
  getBundledSearchIndexPath,
} from "./config";
import type { RepoIndex, IndexedSkill } from "./utils/types";
import { matchesInvocabilityFilters, normalizeTags } from "./utils/frontmatter";
import { matchesAllTags } from "./skill-tags";

// ─── Memoization (issue #461) ──────────────────────────────────────────────

let _cachedIndices: RepoIndex[] | null = null;
let _cachedTotal: number | undefined = undefined;
let _cachedSearchIndex: Promise<SearchIndexFile | null> | null = null;
let _searchedViaSearchIndex = false;
let _readFileCount = 0;

/** Reset memoization (for tests). */
export function _resetMemo(): void {
  _cachedIndices = null;
  _cachedTotal = undefined;
  _cachedSearchIndex = null;
  _searchedViaSearchIndex = false;
  _readFileCount = 0;
}

/** Whether the last `searchSkills` call ranked over the slim search index (for test assertions). */
export function _searchedViaSearchIndexLast(): boolean {
  return _searchedViaSearchIndex;
}

/** Number of times `readFile` has been called (for test assertions). */
export function _getReadFileCount(): number {
  return _readFileCount;
}

export interface SearchResult {
  skill: IndexedSkill;
  repo: { owner: string; repo: string };
  score: number;
}

export function tokenize(text: string): Set<string> {
  const tokens = new Set<string>();
  const words = text.toLowerCase().split(/[\s\-_.,;:()[\]{}"']+/);
  for (const word of words) {
    if (word.length >= 2) {
      tokens.add(word);
    }
  }
  return tokens;
}

const SCORE_NAME_EXACT = 10;
const SCORE_NAME_PARTIAL = 5;
const SCORE_DESC_EXACT = 3;
const SCORE_DESC_PARTIAL = 1;

/** The last query's tokens: one search scores every skill with one query. */
let _queryTokens: { query: string; tokens: Set<string> } | null = null;

function calculateScore(query: string, skill: IndexedSkill): number {
  if (_queryTokens?.query !== query) {
    _queryTokens = { query, tokens: tokenize(query) };
  }
  const name = skill.name.toLowerCase();
  const description = skill.description.toLowerCase();
  // A token of the lower-cased text is also a substring of it, so the token
  // sets are only built for a skill the query already matches as a substring.
  let nameTokens: Set<string> | undefined;
  let descTokens: Set<string> | undefined;

  let score = 0;

  for (const qt of _queryTokens.tokens) {
    const inName = name.includes(qt);
    const inDescription = description.includes(qt);
    if (inName && (nameTokens ??= tokenize(skill.name)).has(qt)) {
      score += SCORE_NAME_EXACT;
    }
    if (inDescription && (descTokens ??= tokenize(skill.description)).has(qt)) {
      score += SCORE_DESC_EXACT;
    }
    if (inName) {
      score += SCORE_NAME_PARTIAL;
    }
    if (inDescription) {
      score += SCORE_DESC_PARTIAL;
    }
  }

  return score;
}

/**
 * Parse one index file and backfill the fields older files lack. Null when
 * the content is not a repo index.
 */
function parseRepoIndex(content: string): RepoIndex | null {
  try {
    const index = JSON.parse(content) as RepoIndex;
    for (const skill of index.skills) backfillSkill(skill);
    return index;
  } catch {
    return null;
  }
}

/** Backfill license/creator/verified for indices created before these fields existed. */
function backfillSkill(skill: IndexedSkill): IndexedSkill {
  const s = skill as Partial<IndexedSkill> & Record<string, unknown>;
  if (!("license" in s) || s.license === undefined) s.license = "";
  if (!("creator" in s) || s.creator === undefined) s.creator = "";
  if (!("compatibility" in s) || s.compatibility === undefined)
    s.compatibility = "";
  if (!("allowedTools" in s) || s.allowedTools === undefined)
    s.allowedTools = [];
  if (!("verified" in s) || s.verified === undefined) s.verified = false;
  s.tags = Array.isArray(s.tags)
    ? normalizeTags(
        s.tags.filter((tag): tag is string => typeof tag === "string"),
      )
    : [];
  return skill;
}

/** How many index files loadIndicesFromDir reads at once. */
const INDEX_READ_CONCURRENCY = 8;

/**
 * Read all index JSON files from a directory, returning a map keyed by
 * "owner/repo" so callers can merge/dedupe across directories.
 */
async function loadIndicesFromDir(
  dir: string,
): Promise<Map<string, RepoIndex>> {
  const indices = new Map<string, RepoIndex>();

  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    return indices;
  }

  const jsonFiles = files.filter((file) => file.endsWith(".json"));
  // Read a few files at a time; parse and store them in directory order.
  for (let i = 0; i < jsonFiles.length; i += INDEX_READ_CONCURRENCY) {
    const contents = await Promise.all(
      jsonFiles.slice(i, i + INDEX_READ_CONCURRENCY).map((file) => {
        _readFileCount++;
        return readFile(join(dir, file), "utf-8").catch(() => null);
      }),
    );
    for (const content of contents) {
      // Skip unreadable files
      if (content === null) continue;
      // Skip invalid files
      const index = parseRepoIndex(content);
      if (index) indices.set(`${index.owner}/${index.repo}`, index);
    }
  }

  return indices;
}

/**
 * Load all indices from both bundled (shipped with npm) and user (runtime)
 * directories. User indices take precedence over bundled ones for the same
 * owner/repo — this way `asm index ingest` can refresh bundled data.
 *
 * Results are memoized within a process so the ~21 MB / 57-file corpus is
 * read and parsed only once (issue #461).
 */
export async function loadAllIndices(): Promise<RepoIndex[]> {
  if (_cachedIndices !== null) return _cachedIndices;

  const bundled = await loadIndicesFromDir(getBundledIndexDir());
  const user = await loadIndicesFromDir(getIndexDir());

  // Merge: user overrides bundled for same owner/repo
  const merged = new Map(bundled);
  for (const [key, index] of user) {
    merged.set(key, index);
  }

  _cachedIndices = Array.from(merged.values());
  // Pre-compute the total so getTotalSkillCount() is instant on warm calls.
  _cachedTotal = _cachedIndices.reduce((s, idx) => s + idx.skillCount, 0);
  return _cachedIndices;
}

/** Read only the `skillCount` integer from a single index file. */
async function readSkillCountFromFile(
  filePath: string,
): Promise<number | null> {
  try {
    _readFileCount++;
    const content = await readFile(filePath, "utf-8");
    // Extract the skillCount value from the JSON without full parsing.
    // The field appears as "skillCount":<number> at the top level.
    const m = content.match(/"skillCount"\s*:\s*(\d+)/);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/**
 * Load the `skillCount` from every index JSON in a directory.
 * Reads only the integer field — no full JSON parse (issue #462).
 */
async function loadSkillCountsFromDir(dir: string): Promise<number> {
  let total = 0;
  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    return total;
  }

  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    const count = await readSkillCountFromFile(join(dir, file));
    if (count !== null) total += count;
  }
  return total;
}

/**
 * Return the total number of skills across all indices.
 * Uses the memoized corpus data (issue #461) and a lightweight
 * per-file read for cold starts (issue #462).
 */
export async function getTotalSkillCount(): Promise<number> {
  // Warm path — cached from loadAllIndices()
  if (_cachedTotal !== undefined) return _cachedTotal;

  // Cold path — read only skillCount from each file (no full parse)
  const bundled = await loadSkillCountsFromDir(getBundledIndexDir());
  const user = await loadSkillCountsFromDir(getIndexDir());
  const total = bundled + user;

  // Cache for subsequent calls
  _cachedTotal = total;
  return total;
}

export interface SearchFilters {
  has?: string[];
  missing?: string[];
  modelInvocable?: boolean;
  userInvocable?: boolean;
  tags?: string[];
}

const FILTERABLE_FIELDS = ["license", "creator", "version"] as const;
type FilterableField = (typeof FILTERABLE_FIELDS)[number];

function isFilterableField(field: string): field is FilterableField {
  return (FILTERABLE_FIELDS as readonly string[]).includes(field);
}

function getFilterableValue(
  skill: IndexedSkill,
  field: FilterableField,
): string {
  return skill[field] || "";
}

function matchesFilters(skill: IndexedSkill, filters: SearchFilters): boolean {
  if (!matchesInvocabilityFilters(skill, filters)) return false;
  if (filters.has) {
    for (const field of filters.has) {
      if (!isFilterableField(field)) continue;
      if (!getFilterableValue(skill, field)) return false;
    }
  }
  if (filters.missing) {
    for (const field of filters.missing) {
      if (!isFilterableField(field)) continue;
      if (getFilterableValue(skill, field)) return false;
    }
  }
  if (filters.tags && filters.tags.length > 0) {
    const requested = normalizeTags(filters.tags);
    if (requested.length === 0 || !matchesAllTags(skill.tags, requested)) {
      return false;
    }
  }
  return true;
}

export function getMissingMetadataFields(skill: IndexedSkill): string[] {
  const missing: string[] = [];
  if (!skill.license) missing.push("license");
  if (!skill.creator) missing.push("creator");
  if (!skill.version || skill.version === "0.0.0") missing.push("version");
  return missing;
}

/**
 * Order index search results. Lexical relevance is the primary key; ties are
 * broken by deprecation (a skill with `metadata.deprecated: true` after an
 * equally relevant one without, #907), then eval score (higher first,
 * unscored last), then token count
 * (smaller first, unknown last), then skill name, then repo, so the order
 * never depends on index file order (issue #905).
 */
export function compareSearchResults(a: SearchResult, b: SearchResult): number {
  if (b.score !== a.score) return b.score - a.score;
  const deprecatedA = a.skill.deprecated === true ? 1 : 0;
  const deprecatedB = b.skill.deprecated === true ? 1 : 0;
  if (deprecatedA !== deprecatedB) return deprecatedA - deprecatedB;
  const evalA = a.skill.evalSummary?.overallScore ?? -1;
  const evalB = b.skill.evalSummary?.overallScore ?? -1;
  if (evalB !== evalA) return evalB - evalA;
  const tokensA = a.skill.tokenCount ?? Number.POSITIVE_INFINITY;
  const tokensB = b.skill.tokenCount ?? Number.POSITIVE_INFINITY;
  if (tokensA !== tokensB) return tokensA < tokensB ? -1 : 1;
  return (
    a.skill.name.localeCompare(b.skill.name) ||
    `${a.repo.owner}/${a.repo.repo}`.localeCompare(
      `${b.repo.owner}/${b.repo.repo}`,
    )
  );
}

/**
 * Search the skill index. `excludeNames` (lowercase skill names) are dropped
 * before the `limit` cap, so excluded rows never cost a slot.
 */
export async function searchSkills(
  query: string,
  limit: number = 20,
  filters?: SearchFilters,
  excludeNames?: ReadonlySet<string>,
): Promise<SearchResult[]> {
  _searchedViaSearchIndex = false;
  // The corpus is already in memory: nothing left to save.
  if (_cachedIndices === null) {
    // Anything the slim path cannot make sense of means a full search.
    const fast = await searchViaSearchIndex(
      query,
      limit,
      filters,
      excludeNames,
    ).catch(() => null);
    if (fast) {
      _searchedViaSearchIndex = true;
      return fast;
    }
  }
  return rankSkills(
    sourcesOf(await loadAllIndices()),
    query,
    limit,
    filters,
    excludeNames,
  ).map(({ skill, repo, score }) => ({ skill, repo, score }));
}

// ─── Slim search index (issue #1051) ───────────────────────────────────────

/**
 * What a search reads of one skill: the fields that filter, score and order
 * results. A value equal to its default is left out.
 */
interface SearchIndexSkill {
  name: string;
  description: string;
  relPath: string;
  version?: string;
  license?: string;
  creator?: string;
  tags?: string[];
  /** Present only as `false`. */
  modelInvocable?: false;
  /** Present only as `false`. */
  userInvocable?: false;
  /** Present only as `true`. */
  deprecated?: true;
  /** `evalSummary.overallScore`. */
  evalScore?: number;
  tokenCount?: number;
  /**
   * Where the skill's record is in its index file: byte offset and byte
   * length. Absent when the builder could not locate it.
   */
  at?: [number, number];
}

interface SearchIndexRepo {
  /** File name under the bundled index directory. */
  file: string;
  /** Size of that file; a file of another size is not the one indexed here. */
  bytes: number;
  owner: string;
  repo: string;
  /** In the order of the file's `skills`. */
  skills: SearchIndexSkill[];
}

/** `data/skill-search-index.json`: every bundled skill, slimmed for search. */
export interface SearchIndexFile {
  version: 1;
  repos: SearchIndexRepo[];
}

function toSearchIndexSkill(
  skill: IndexedSkill,
  at?: [number, number],
): SearchIndexSkill {
  const slim: SearchIndexSkill = {
    name: skill.name,
    description: skill.description,
    relPath: skill.relPath,
  };
  if (skill.version) slim.version = skill.version;
  if (skill.license) slim.license = skill.license;
  if (skill.creator) slim.creator = skill.creator;
  if (skill.tags && skill.tags.length > 0) slim.tags = skill.tags;
  if (skill.modelInvocable === false) slim.modelInvocable = false;
  if (skill.userInvocable === false) slim.userInvocable = false;
  if (skill.deprecated === true) slim.deprecated = true;
  const evalScore = skill.evalSummary?.overallScore;
  if (evalScore !== undefined && evalScore !== null) slim.evalScore = evalScore;
  if (skill.tokenCount !== undefined && skill.tokenCount !== null)
    slim.tokenCount = skill.tokenCount;
  if (at) slim.at = at;
  return slim;
}

/**
 * Byte spans (offset, length) of the elements of the top-level `skills`
 * array of an index file, or null when the file has no such array.
 */
function findSkillSpans(content: Buffer): [number, number][] | null {
  const QUOTE = 0x22;
  const BACKSLASH = 0x5c;
  const OPEN_ARRAY = 0x5b;
  const CLOSE_ARRAY = 0x5d;
  const OPEN_OBJECT = 0x7b;
  const CLOSE_OBJECT = 0x7d;

  const spans: [number, number][] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let stringStart = 0;
  // The last string closed at depth 1: the key of the value that follows.
  let lastKey = "";
  let inSkills = false;
  let elementStart = -1;

  for (let i = 0; i < content.length; i++) {
    const byte = content[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (byte === BACKSLASH) escaped = true;
      else if (byte === QUOTE) {
        inString = false;
        if (depth === 1) lastKey = content.toString("utf-8", stringStart, i);
      }
    } else if (byte === QUOTE) {
      inString = true;
      stringStart = i + 1;
    } else if (byte === OPEN_ARRAY || byte === OPEN_OBJECT) {
      if (depth === 1 && byte === OPEN_ARRAY && lastKey === "skills") {
        inSkills = true;
      } else if (inSkills && depth === 2) {
        elementStart = i;
      }
      depth++;
    } else if (byte === CLOSE_ARRAY || byte === CLOSE_OBJECT) {
      depth--;
      if (inSkills && depth === 2) {
        spans.push([elementStart, i + 1 - elementStart]);
      } else if (inSkills && depth === 1) {
        return spans;
      }
    }
  }
  return null;
}

/**
 * The span of each skill of `index` in `content`, or null unless every
 * span parses back to exactly the record `index` holds.
 */
function locateSkills(
  content: Buffer,
  index: RepoIndex,
): [number, number][] | null {
  const spans = findSkillSpans(content);
  if (!spans || spans.length !== index.skills.length) return null;
  for (let i = 0; i < spans.length; i++) {
    const [start, length] = spans[i];
    try {
      const record = backfillSkill(
        JSON.parse(content.toString("utf-8", start, start + length)),
      );
      if (JSON.stringify(record) !== JSON.stringify(index.skills[i])) {
        return null;
      }
    } catch {
      return null;
    }
  }
  return spans;
}

/** The record `matchesFilters`, `calculateScore` and the comparator read. */
function fromSearchIndexSkill(slim: SearchIndexSkill): IndexedSkill {
  return {
    name: slim.name,
    description: slim.description,
    relPath: slim.relPath,
    version: slim.version ?? "",
    license: slim.license ?? "",
    creator: slim.creator ?? "",
    tags: slim.tags ?? [],
    modelInvocable: slim.modelInvocable,
    userInvocable: slim.userInvocable,
    deprecated: slim.deprecated,
    evalSummary:
      slim.evalScore === undefined
        ? undefined
        : { overallScore: slim.evalScore },
    tokenCount: slim.tokenCount,
  } as IndexedSkill;
}

/**
 * Build the slim search index from the index files in `indexDir`. It is a
 * function of those files alone, so it can be rebuilt without an ingest.
 */
export async function buildSearchIndex(
  indexDir: string,
): Promise<SearchIndexFile> {
  const files = (await readdir(indexDir))
    .filter((file) => file.endsWith(".json"))
    .sort();
  const repos: SearchIndexRepo[] = [];
  for (const file of files) {
    const content = await readFile(join(indexDir, file));
    const index = parseRepoIndex(content.toString("utf-8"));
    if (!index) continue;
    const spans = locateSkills(content, index);
    repos.push({
      file,
      bytes: content.length,
      owner: index.owner,
      repo: index.repo,
      skills: index.skills.map((skill, i) =>
        toSearchIndexSkill(skill, spans?.[i]),
      ),
    });
  }
  return { version: 1, repos };
}

/** Build the slim search index of `indexDir` and write it to `outPath`. */
export async function writeSearchIndex(
  indexDir: string,
  outPath: string,
): Promise<SearchIndexFile> {
  const searchIndex = await buildSearchIndex(indexDir);
  await writeFile(outPath, JSON.stringify(searchIndex) + "\n", "utf-8");
  return searchIndex;
}

/** The bundled slim search index, or null when it is missing or malformed. */
function loadSearchIndex(): Promise<SearchIndexFile | null> {
  _cachedSearchIndex ??= (async () => {
    try {
      _readFileCount++;
      const parsed = JSON.parse(
        await readFile(getBundledSearchIndexPath(), "utf-8"),
      ) as SearchIndexFile;
      if (parsed.version === 1 && Array.isArray(parsed.repos)) return parsed;
    } catch {
      // No usable slim index: the caller searches the full corpus.
    }
    return null;
  })();
  return _cachedSearchIndex;
}

/** One repo's skills as a search scans them. */
interface SearchSource {
  owner: string;
  repo: string;
  skills: IndexedSkill[];
  /** Set when `skills` are built from the slim records of this bundled file. */
  slim?: { file: string; skills: SearchIndexSkill[] };
}

interface RankedResult extends SearchResult {
  /** Where the full record of a slim result is. */
  from?: { file: string; position: number; at?: [number, number] };
}

function sourcesOf(indices: RepoIndex[]): SearchSource[] {
  return indices.map(({ owner, repo, skills }) => ({ owner, repo, skills }));
}

function rankSkills(
  sources: SearchSource[],
  query: string,
  limit: number,
  filters?: SearchFilters,
  excludeNames?: ReadonlySet<string>,
): RankedResult[] {
  const results: RankedResult[] = [];

  const isFilterOnly = !query && filters;

  for (const source of sources) {
    for (let position = 0; position < source.skills.length; position++) {
      const skill = source.skills[position];
      if (filters && !matchesFilters(skill, filters)) continue;
      if (excludeNames?.has(skill.name.toLowerCase())) continue;
      const score = isFilterOnly ? 1 : calculateScore(query, skill);
      if (score > 0) {
        results.push({
          skill,
          repo: { owner: source.owner, repo: source.repo },
          score,
          from: source.slim && {
            file: source.slim.file,
            position,
            at: source.slim.skills[position].at,
          },
        });
      }
    }
  }

  results.sort(compareSearchResults);
  return results.slice(0, limit);
}

/**
 * Search through the slim index, then load the full record of each hit from
 * its repo file. Returns null whenever the slim index cannot be shown to
 * describe the bundled files on disk; the caller then searches the full
 * corpus, which gives the same results.
 */
async function searchViaSearchIndex(
  query: string,
  limit: number,
  filters?: SearchFilters,
  excludeNames?: ReadonlySet<string>,
): Promise<SearchResult[] | null> {
  const searchIndex = await loadSearchIndex();
  if (!searchIndex) return null;

  const bundledDir = getBundledIndexDir();
  let files: string[];
  try {
    files = (await readdir(bundledDir)).filter((f) => f.endsWith(".json"));
  } catch {
    return null;
  }

  // The slim index must cover exactly the files on disk, each at its size.
  const slimByFile = new Map<string, SearchIndexRepo>();
  const keys = new Set<string>();
  for (const repo of searchIndex.repos) {
    slimByFile.set(repo.file, repo);
    keys.add(`${repo.owner}/${repo.repo}`);
  }
  if (
    slimByFile.size !== searchIndex.repos.length ||
    keys.size !== searchIndex.repos.length ||
    files.length !== searchIndex.repos.length
  ) {
    return null;
  }
  try {
    const sizes = await Promise.all(
      files.map((file) => stat(join(bundledDir, file)).then((st) => st.size)),
    );
    if (files.some((file, i) => slimByFile.get(file)?.bytes !== sizes[i])) {
      return null;
    }
  } catch {
    return null;
  }

  // The same sources, in the same order, as loadAllIndices(): the bundled
  // files in directory order, a user index replacing the bundled one in
  // place, then the user-only repos.
  const user = await loadIndicesFromDir(getIndexDir());
  const sources: SearchSource[] = [];
  for (const file of files) {
    const slim = slimByFile.get(file)!;
    const override = user.get(`${slim.owner}/${slim.repo}`);
    if (override) {
      sources.push(...sourcesOf([override]));
    } else {
      sources.push({
        owner: slim.owner,
        repo: slim.repo,
        skills: slim.skills.map(fromSearchIndexSkill),
        slim: { file, skills: slim.skills },
      });
    }
  }
  for (const [key, index] of user) {
    if (!keys.has(key)) sources.push(...sourcesOf([index]));
  }

  const ranked = rankSkills(sources, query, limit, filters, excludeNames);

  // Load the full record of each slim hit, one index file at a time.
  const hitsByFile = new Map<string, RankedResult[]>();
  for (const hit of ranked) {
    if (!hit.from) continue;
    const hits = hitsByFile.get(hit.from.file);
    if (hits) hits.push(hit);
    else hitsByFile.set(hit.from.file, [hit]);
  }
  const full = new Map<RankedResult, IndexedSkill | undefined>();
  await Promise.all(
    [...hitsByFile].map(async ([file, hits]) => {
      const records = await readHitRecords(join(bundledDir, file), hits);
      hits.forEach((hit, i) => full.set(hit, records[i]));
    }),
  );

  const results: SearchResult[] = [];
  for (const hit of ranked) {
    const { skill, repo, score } = hit;
    if (!hit.from) {
      results.push({ skill, repo, score });
      continue;
    }
    // The record must be the skill the slim file ranked.
    const record = full.get(hit);
    if (
      !record ||
      record.name !== skill.name ||
      record.relPath !== skill.relPath ||
      record.description !== skill.description
    ) {
      return null;
    }
    results.push({ skill: record, repo, score });
  }
  return results;
}

/**
 * The full records of the slim `hits` in one index file: each read at its
 * recorded span, or from a parse of the whole file when a span is missing.
 */
async function readHitRecords(
  path: string,
  hits: RankedResult[],
): Promise<(IndexedSkill | undefined)[]> {
  _readFileCount++;
  if (hits.some((hit) => !hit.from?.at)) {
    const index = parseRepoIndex(await readFile(path, "utf-8"));
    return hits.map((hit) => index?.skills[hit.from!.position]);
  }
  const handle = await open(path, "r");
  try {
    const records: IndexedSkill[] = [];
    for (const hit of hits) {
      const [start, length] = hit.from!.at!;
      const { buffer, bytesRead } = await handle.read(
        Buffer.alloc(length),
        0,
        length,
        start,
      );
      if (bytesRead !== length) throw new Error("short read");
      records.push(backfillSkill(JSON.parse(buffer.toString("utf-8"))));
    }
    return records;
  } finally {
    await handle.close();
  }
}

export async function getAllIndexedSkills(): Promise<
  Array<{ skill: IndexedSkill; repo: { owner: string; repo: string } }>
> {
  const indices = await loadAllIndices();
  const allSkills: Array<{
    skill: IndexedSkill;
    repo: { owner: string; repo: string };
  }> = [];

  for (const index of indices) {
    for (const skill of index.skills) {
      allSkills.push({
        skill,
        repo: { owner: index.owner, repo: index.repo },
      });
    }
  }

  return allSkills;
}

// ─── Exact-name resolution (issue #422) ────────────────────────────────────

export interface IndexedSkillMatch {
  skill: IndexedSkill;
  repo: { owner: string; repo: string };
}

/**
 * Outcome of resolving an exact skill name against the indexed catalog.
 *
 * `searchSkills` is fuzzy and limit-capped, so it can rank an unrelated skill
 * first — it can never be the resolution primitive for a command that has to
 * deliver *the* named skill. This is that primitive: exact, case-insensitive
 * name equality, with cross-repo collisions surfaced rather than guessed.
 */
export type IndexedNameResolution =
  | { status: "found"; match: IndexedSkillMatch }
  | { status: "none" }
  | { status: "ambiguous"; matches: IndexedSkillMatch[] };

/**
 * Resolve a skill name to a single catalog entry.
 *
 * @param name    Exact skill name (compared case-insensitively).
 * @param catalog Optional pre-loaded catalog. Injecting it keeps callers and
 *                tests off the ambient user index directory.
 */
export async function resolveIndexedSkillByName(
  name: string,
  catalog?: IndexedSkillMatch[],
): Promise<IndexedNameResolution> {
  const target = name.trim().toLowerCase();
  if (!target) return { status: "none" };

  const all = catalog ?? (await getAllIndexedSkills());
  const matches = all.filter((e) => e.skill.name.toLowerCase() === target);
  if (matches.length === 0) return { status: "none" };

  // Collapse entries that point at the same repo + path: the same skill listed
  // twice is not a collision the user has to disambiguate.
  const seen = new Set<string>();
  const unique: IndexedSkillMatch[] = [];
  for (const m of matches) {
    const key = `${m.repo.owner}/${m.repo.repo}:${m.skill.relPath}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(m);
  }

  if (unique.length === 1) return { status: "found", match: unique[0] };
  return { status: "ambiguous", matches: unique };
}
