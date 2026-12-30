// ─── Skill Types ────────────────────────────────────────────────────────────

export interface SkillWarning {
  category: string;
  message: string;
}

/** Author-set deprecation, shared by every skill record that carries it. */
export interface SkillDeprecation {
  /**
   * Set by the author with `metadata.deprecated: true` (#907); absent
   * otherwise. Read through `resolveDeprecation` / `readDeprecation`.
   */
  deprecated?: boolean;
  /** Replacement installUrl from `metadata.superseded-by`, token-checked. */
  supersededBy?: string;
}

export interface SkillInfo extends SkillDeprecation {
  name: string;
  version: string;
  description: string;
  creator: string;
  license: string;
  compatibility: string;
  allowedTools: string[];
  /** Free-form tags assigned to the skill. */
  tags?: string[];
  /** Optional skills resolved and acquired by callers at first use. */
  dependencies?: string[];
  /** Agent Skills model invocation. Default true when omitted. */
  modelInvocable?: boolean;
  /** Agent Skills user/slash invocation. Default true when omitted. */
  userInvocable?: boolean;
  dirName: string;
  path: string;
  originalPath: string;
  location: string;
  scope: "global" | "project";
  provider: string;
  providerLabel: string;
  isSymlink: boolean;
  symlinkTarget: string | null;
  realPath: string;
  /** Regular files only, as `countFiles` in `scanner.ts` defines it (#826). */
  fileCount?: number;
  effort?: string;
  warnings?: SkillWarning[];
  /**
   * Exact SKILL.md text retained by filesystem scanners for downstream checks.
   * @internal Consumers should tolerate this cache being absent.
   */
  _skillMdContent?: string;
  /**
   * Estimated token cost for the skill's SKILL.md content.
   * Computed as `words + spaces` (issue #188 heuristic).
   * Always render as `~N tokens` to signal it is an approximation.
   */
  tokenCount?: number;
  /**
   * Lazily-populated summary of the most recent `asm eval` run for this skill.
   * Filled in by callers that opt to enrich (e.g., the TUI detail view).
   */
  evalSummary?: SkillEvalSummary;
  /** Provider-keyed summaries for all registered eval providers. */
  evalSummaries?: Record<string, SkillEvalSummary>;
  /** Marketplace name when skill was installed via Claude plugin marketplace */
  marketplace?: string;
  /** Codex plugin metadata when skill was discovered via Codex plugin cache */
  codexPlugin?: {
    category?: string;
    hasMcpConfig?: boolean;
    pluginName?: string;
    pluginVersion?: string;
    enabled?: boolean;
  };
  /**
   * True when this row is a Library ghost: the skill exists in the ASM
   * library but is not installed in the listed scope. Ghosts are dimmed in
   * the TUI list and can be activated in place with the `l` key.
   */
  isGhost?: boolean;
  /**
   * True when this skill instance is currently disabled via `asm disable`
   * (its `SKILL.md` was renamed to `SKILL.md.disabled`, so the scanner can't
   * see it — `asm list` reconstructs the row from the skill-state file).
   */
  disabled?: boolean;
}

/**
 * Persisted "disabled" state for skills toggled off via `asm disable`.
 *
 * The on-disk rename of `SKILL.md` → `SKILL.md.disabled` is the enforcement
 * mechanism; this file is the source of truth for what asm itself disabled and
 * lets `asm list` re-surface entries the scanner can no longer see.
 *
 * Structure is keyed by skill dirName → provider → {@link SkillStateScopes},
 * designed to be shared with future sandbox-mode work (issue #92).
 */
export interface SkillStateFile {
  version: 1;
  disabled: Record<string, Record<string, SkillStateScopes>>;
}

/**
 * Where one (skill dirName, provider) is disabled.
 *
 * A project install lives in the provider's project dir resolved from the cwd,
 * so a project entry names that dir by its real path (`projectDirs`, #813):
 * enabling from one directory never clears another project's entry.
 * `project: true` is the older form with no project identity; it still reads
 * as "disabled in an unknown project" and is matched in whichever project
 * holds a `SKILL.md.disabled` for the skill. A `projectDirs` dir that no
 * longer holds that marker (the project moved) reads the same way, and enable
 * keeps it, as it keeps `project: true`.
 */
export interface SkillStateScopes {
  global?: true;
  /** Project entry from before #813: the project is unknown. */
  project?: true;
  /** Real paths of the project skill dirs this skill is disabled in. */
  projectDirs?: string[];
}

/** Local tag edits keyed by the skill's canonical on-disk directory. */
export interface SkillTagStateFile {
  version: 1;
  skills: Record<
    string,
    {
      /** Tags added locally beyond authoritative SKILL.md frontmatter. */
      added: string[];
      /** Frontmatter tags hidden locally without mutating SKILL.md. */
      removed: string[];
    }
  >;
}

/**
 * Slim, JSON-friendly snapshot of an `asm eval` report for the
 * "before-install" decision surfaces (website cards/modal, TUI detail,
 * CLI inspect).
 *
 * Findings/suggestions are intentionally omitted — they are an authoring
 * aid, not a consumer-facing signal, and including them in catalog.json
 * would bloat the payload by ~1MB+ for a few hundred skills.
 */
export interface SkillEvalSummary {
  /** Provider id that produced the summary (e.g. `quality`). */
  providerId?: string;
  /** Provider version that produced the summary. */
  providerVersion?: string;
  /** Eval result schema version for this provider summary. */
  schemaVersion?: number;
  /** Whether the provider considered the skill a pass. */
  passed?: boolean;
  /** 0..100 normalized score across all categories. */
  overallScore: number;
  /** Letter grade for quick scanning. */
  grade: "A" | "B" | "C" | "D" | "F";
  /** Per-category breakdown (id, name, score, max). */
  categories: Array<{
    id: string;
    name: string;
    score: number;
    max: number;
  }>;
  /** ISO-8601 timestamp of when the eval was produced. */
  evaluatedAt: string;
  /** Skill version that was evaluated (e.g. `0.2.0`). */
  evaluatedVersion?: string;
}

/** Codex plugin manifest (`.codex-plugin/plugin.json`) */
export interface CodexPluginManifest {
  name: string;
  version?: string;
  description?: string;
  skills?: string[];
  mcp?: Record<string, unknown>;
  interface?: {
    displayName?: string;
    category?: string;
    capabilities?: string[];
    branding?: Record<string, unknown>;
  };
}

// ─── Lock File Types ──────────────────────────────────────────────────────

export interface LockEntry {
  source: string;
  commitHash: string;
  /**
   * The commit installed before the last successful `asm update` (or
   * rollback) replaced it; `asm update <name> --rollback` reinstalls it.
   * Absent until the skill is first updated.
   */
  previousCommitHash?: string;
  ref: string | null;
  installedAt: string;
  provider: string;
  /** Scope where the tracked skill was installed. Older lock entries omit this and are treated as global. */
  scope?: "global" | "project";
  /** Repo/local-source relative path to the skill directory. Empty string means repository root. */
  skillPath?: string;
  /** Absolute installed directory at the time the lock entry was written. */
  targetDir?: string;
  /** How the skill was resolved: registry, github, or local */
  sourceType?: "registry" | "github" | "local";
  /** Registry name for registry-installed skills (e.g. "code-review") */
  registryName?: string;
}

export interface LockFile {
  version: 1;
  skills: Record<string, LockEntry>;
}

export interface LibrarySkillEntry {
  name: string;
  version: string;
  source: string;
  commitHash: string;
  ref: string | null;
  skillPath: string;
  libraryPath: string;
  installedAt: string;
  sourceType?: "registry" | "github" | "local";
}

export interface LibraryLockFile {
  version: 1;
  skills: Record<string, LibrarySkillEntry>;
}

// ─── Export Types ───────────────────────────────────────────────────────────

export interface ExportedSkill {
  name: string;
  version: string;
  dirName: string;
  provider: string;
  scope: "global" | "project";
  path: string;
  isSymlink: boolean;
  symlinkTarget: string | null;
  effort?: string;
  /**
   * `asm export --digest` only (#919): content digest of the skill folder in
   * the manifest's `digest` scheme; null when the folder could not be read.
   */
  digest?: string | null;
  /** `asm export --digest` only: ISO time of the latest file edit, or null. */
  modified?: string | null;
}

export interface ExportManifest {
  version: 1;
  exportedAt: string;
  /** `asm export --digest` only: the scheme of every skill's `digest`. */
  digest?: string;
  skills: ExportedSkill[];
}

// ─── Import Types ──────────────────────────────────────────────────────────

/**
 * A skill that exists both locally (at the import target) and in the manifest
 * source, with differing content. Timestamps are the latest file
 * mtime found in each tree, so "newer" reflects the most recent edit.
 */
export interface ImportConflict {
  skillName: string;
  provider: string;
  scope: "global" | "project";
  /** The local version — the directory the import would overwrite. */
  targetDir: string;
  /** The imported version — the source install the manifest resolves to. */
  sourcePath: string;
  /** ISO timestamp of the last modification in the local tree. */
  localModified: string;
  /** ISO timestamp of the last modification in the imported tree. */
  importedModified: string;
  newer: "local" | "imported" | "same";
}

export type ImportConflictChoice = "keep-local" | "use-imported" | "skip";

export interface ImportResult {
  skillName: string;
  provider: string;
  scope: "global" | "project";
  status: "installed" | "skipped" | "failed" | "dry-run";
  reason?: string;
  path?: string;
  /**
   * Something the user must act on even though the import succeeded: an old
   * copy left beside the install that could not be removed (#978).
   */
  warning?: string;
  /** Present when this skill was detected as a conflict. */
  conflict?: ImportConflict;
}

export interface ImportSummary {
  total: number;
  installed: number;
  skipped: number;
  failed: number;
  /** Number of results that carried conflict information. */
  conflicts: number;
  results: ImportResult[];
}

// ─── Stats Types ────────────────────────────────────────────────────────────

export interface StatsReport {
  totalSkills: number;
  byProvider: Record<string, number>;
  byScope: { global: number; project: number };
  totalDiskBytes: number;
  perSkillDiskBytes: Record<string, number>;
  duplicateGroups: number;
  duplicateInstances: number;
  /**
   * Estimated tokens the installed set costs on *every* message — the sum of
   * each skill's frontmatter `description` (issue #421). Distinct from
   * `totalBodyTokens`, which is only paid when a skill fires.
   */
  totalResidentTokens: number;
  /** Estimated tokens across every installed `SKILL.md` body (issue #421). */
  totalBodyTokens: number;
}

/** One provider or scope row of the attention-budget report (issue #421). */
export interface TokenBudgetGroup {
  /** Provider name (`claude`, `codex`, …) or scope (`global`, `project`). */
  key: string;
  /** Human label for the key (e.g. `Claude Code`). */
  label: string;
  skills: number;
  residentTokens: number;
  bodyTokens: number;
}

/** One entry of the "heaviest resident descriptions" ranking (issue #421). */
export interface ResidentSkillCost {
  name: string;
  dirName: string;
  provider: string;
  providerLabel: string;
  scope: "global" | "project";
  path: string;
  residentTokens: number;
  bodyTokens: number;
}

/**
 * Attention-budget view over the *installed* set — `asm stats --tokens`.
 *
 * Resident cost (frontmatter descriptions, paid every message) is reported
 * separately from body cost (full `SKILL.md`, paid only when a skill fires).
 */
export interface TokenBudgetReport {
  totalSkills: number;
  totalResidentTokens: number;
  totalBodyTokens: number;
  /** Median resident cost across installed skills — the outlier baseline. */
  medianResidentTokens: number;
  byProvider: TokenBudgetGroup[];
  byScope: TokenBudgetGroup[];
  /** Capped list (see HEAVIEST_RESIDENT_LIMIT). */
  heaviestResident: ResidentSkillCost[];
  /** Full per-skill count before the heaviest-resident cap. */
  heaviestResidentTotal: number;
  /** True when heaviestResident is a prefix of the full ranking. */
  heaviestResidentTruncated: boolean;
}

// ─── Residency Audit Types (issue #423) ─────────────────────────────────

/** Why a skill was flagged as a demotion candidate. */
export type ResidencyReasonId =
  "deprecated" | "expensive-description" | "redundant-activation";

export interface ResidencyReason {
  id: ResidencyReasonId;
  /** One-line human explanation, e.g. `4.1x the median description`. */
  detail: string;
}

/**
 * A signal the residency audit *would* rank on, and whether its data exists.
 *
 * Signals whose data source is not implemented yet (trigger collision — #18,
 * usage counts — #354) are reported as unavailable so the report degrades
 * instead of failing.
 */
export interface ResidencySignal {
  id: string;
  label: string;
  available: boolean;
  /** Why the signal is unavailable, when it is. */
  reason?: string;
}

/** One provider/scope location where a candidate is currently resident. */
export interface ResidencyInstance {
  provider: string;
  providerLabel: string;
  scope: "global" | "project";
  path: string;
  /** True when this instance is a symlink into the ASM library. */
  libraryLinked: boolean;
}

/**
 * The concrete, non-throwing ASM command that demotes a candidate.
 *
 * `deactivate` is only ever emitted for a single instance that is a live
 * symlink into the ASM library — `deactivateLibrarySkill` throws on anything
 * else. Everything else gets `disable`, which is universal and reversible.
 */
export interface ResidencyAction {
  kind: "deactivate" | "disable";
  command: string;
  hint: string;
  /**
   * Second demotion destination: the reference tier. Present when the skill
   * can be pulled in on demand with `asm get` instead of staying resident.
   */
  reference?: ResidencyActionReference;
}

/** Zero-residency alternative offered alongside a demotion command (issue #422). */
export interface ResidencyActionReference {
  /** `asm get <skill>` — read the body at the point of use, pay no residency. */
  command: string;
  hint: string;
}

export interface ResidencyCandidate {
  name: string;
  dirName: string;
  /** Resident tokens the representative instance costs on every message. */
  residentTokens: number;
  /** Resident tokens summed across every place this skill is installed. */
  totalResidentTokens: number;
  /** Body tokens summed across every place this skill is installed. */
  bodyTokens: number;
  /** Ranking weight — currently `totalResidentTokens`. */
  score: number;
  instances: ResidencyInstance[];
  reasons: ResidencyReason[];
  action: ResidencyAction;
  /** The skill declares `metadata.deprecated: true` (#907); listed first. */
  deprecated?: boolean;
  supersededBy?: string;
}

export interface ResidencyReport {
  scannedAt: string;
  totalSkills: number;
  totalResidentTokens: number;
  medianResidentTokens: number;
  /**
   * Installed skills ASM does not manage (plugin marketplaces / Codex plugin
   * cache). They still cost residency but no ASM command demotes them, so
   * they are counted, never listed as candidates.
   */
  unmanagedSkills: number;
  candidates: ResidencyCandidate[];
  signals: ResidencySignal[];
}

/** One side of an installed-skill overlap pair (issue #566). */
export interface OverlapSide {
  name: string;
  dirName: string;
  provider: string;
  providerLabel: string;
  scope: "global" | "project";
  path: string;
}

/**
 * A pair of installed skills that do substantially the same job despite
 * different names (issue #566). Reported read-only — `asm audit overlap`
 * never removes or disables anything.
 */
export interface InstalledOverlapPair {
  a: OverlapSide;
  b: OverlapSide;
  /** Combined name+description similarity, 0..1; higher means more similar. */
  score: number;
  /** True when `score` reaches the high-confidence threshold. */
  highConfidence: boolean;
  /** One-line human explanation of the overlap. */
  reason: string;
}

/** Result of the semantic overlap check over installed skills (issue #566). */
export interface InstalledOverlapReport {
  scannedAt: string;
  totalSkills: number;
  /**
   * Distinct skills actually compared: multi-provider copies of one install
   * (same real path) collapse to a single comparison unit.
   */
  comparedSkills: number;
  /** Ranked most-similar first. */
  pairs: InstalledOverlapPair[];
  highConfidenceCount: number;
}

/** A folder one tool reads skills from. */
export interface SkillsFolder {
  dir: string;
  scope: "global" | "project";
  toolLabel: string;
}

export interface RemovalPlan {
  /**
   * `scope` is the install scope of the skill the folder belongs to; absent
   * is judged as global, the stricter case (#1021). `otherFolders` are the
   * skills folders of every other tool, in both scopes, whatever the scan was
   * limited to: one may be a link to the folder this entry is in (#1104).
   */
  directories: Array<{
    path: string;
    isSymlink: boolean;
    scope?: "global" | "project";
    otherFolders?: SkillsFolder[];
  }>;
  ruleFiles: string[];
  agentsBlocks: Array<{ file: string; skillName: string }>;
}

export interface RemovalOptions {
  providerFilter?: string;
  scopeFilter?: Scope;
}

export interface RelocationInfo {
  needed: boolean;
  fromProvider: string;
  fromPath: string;
  toProvider: string;
  toPath: string;
  /**
   * Surviving symlinks (not at toPath) to repoint at toPath. Never a real
   * folder: that is another tool's own copy (#1049). May be empty when
   * only one other provider remains.
   */
  repointPaths?: string[];
  /**
   * When true, skip the rename step (the target already holds a real
   * folder) and only repoint surviving symlinks. The removed provider's
   * real folder is deleted via the standard removal path.
   */
  repointOnly?: boolean;
}

// ─── Audit Types ──────────────────────────────────────────────────────────

export interface DuplicateGroup {
  key: string;
  /**
   * Why the group was formed: shared directory name (`same-dirName`),
   * shared frontmatter name across different directories
   * (`same-frontmatterName`), or byte-identical SKILL.md bodies under
   * different names (`same-content`, issue #562).
   */
  reason: "same-dirName" | "same-frontmatterName" | "same-content";
  instances: SkillInfo[];
  /**
   * Content classification from the group's SKILL.md body fingerprints
   * (issue #562): `identical` when every instance hashes the same,
   * `diverged` when any two differ. Absent when any instance's content is
   * unavailable, so an unknown state is never reported as either class.
   */
  contentClass?: "identical" | "diverged";
  /**
   * True when the group's instances carry two or more distinct non-empty
   * `version` strings — likely a shadowed upgrade rather than identical
   * copies (issue #567). Absent/false when all versions match.
   */
  versionDivergence?: boolean;
  /**
   * The original dirName / frontmatter-name spellings found among the
   * group's instances, when normalization (#564) folded case or separator
   * variants into one group. Absent when every instance spells its name
   * identically.
   */
  variants?: string[];
}

export interface AuditReport {
  scannedAt: string;
  totalSkills: number;
  duplicateGroups: DuplicateGroup[];
  totalDuplicateInstances: number;
}

// ─── Config Types ───────────────────────────────────────────────────────────

export interface ProviderConfig {
  name: string;
  label: string;
  global: string;
  project: string;
  enabled: boolean;
}

export interface CustomPathConfig {
  path: string;
  label: string;
  scope: "global" | "project";
}

export interface UserPreferences {
  defaultScope: Scope;
  defaultSort: SortBy;
  selectedTools?: string[];
}

export interface AppConfig {
  version: number;
  providers: ProviderConfig[];
  customPaths: CustomPathConfig[];
  preferences: UserPreferences;
}

// ─── Install Types ─────────────────────────────────────────────────────────

export type TransportMode = "https" | "ssh" | "auto";
export type InstallMethod = "default" | "vercel";

export interface ParsedSource {
  owner: string;
  repo: string;
  ref: string | null;
  subpath: string | null;
  cloneUrl: string;
  sshCloneUrl: string;
  isLocal?: boolean;
  localPath?: string;
}

export interface InstallPlan {
  source: ParsedSource;
  tempDir: string;
  sourceDir: string;
  targetDir: string;
  skillName: string;
  force: boolean;
  providerName: string;
  providerLabel: string;
  scope: "global" | "project";
  /**
   * The licence lookup the install preview made and scanned (#1014): the
   * install writes its bytes, or reports its refusal. Empty when there is
   * nothing to carry; unset when no preview ran, and the install looks it up
   * itself.
   */
  license?: LicenseLookup;
}

/**
 * A licence file copied into an installed skill from its source repository,
 * because the skill folder had none of its own (#1014).
 */
export interface CarriedLicense {
  /** File name written into the installed skill folder (kept from the source). */
  file: string;
  /** Where it came from, relative to the source repository root (POSIX). */
  from: string;
}

/** A licence file above a skill folder in its source repository (#1014). */
export interface SourceLicense extends CarriedLicense {
  /** The file's bytes, read bounded and confined to the source root. */
  bytes: Buffer;
}

/**
 * Why the licence file `asm eval` credits (or the skill's own licence link
 * names) was not carried (#1014): larger than 512 KiB, a licence-named link
 * to a file that is not a licence, not a regular file, outside the source
 * repository, gone when read, or a skill folder that is itself a link (it is
 * installed as that link, so the install is the source folder).
 */
export type LicenseRefusal =
  | "linked-skill-folder"
  | "over-size-limit"
  | "not-a-licence-file"
  | "not-a-regular-file"
  | "outside-repository"
  | "unreadable";

/** The licence file `asm eval` credits, which the install refused to copy. */
export interface LicenseNotCarried extends CarriedLicense {
  reason: LicenseRefusal;
}

/**
 * The outcome of looking up the licence an installed skill must be given:
 * the bytes to carry, or the refusal; empty when there is nothing to carry.
 */
export interface LicenseLookup {
  license?: SourceLicense;
  refused?: LicenseNotCarried;
}

/**
 * A link the install left out of the copy because it points out of the
 * installed skill (#1019): absolute, leaving the folder, walking through
 * another link, dangling or looping.
 */
export interface DroppedLink {
  /** The link's path inside the skill folder (POSIX). */
  path: string;
  /** The link's text in the source, as written there. */
  target: string;
}

/**
 * A `-p all` provider whose link path is the source folder, or holds it, or
 * already links to it: the skill is already there, so nothing was removed or
 * linked (#1019, #1021).
 */
export interface SkippedProvider {
  /** Provider name (`claude`). */
  provider: string;
  /** Provider label (`Claude Code`). */
  label: string;
  /** The link path that was left alone. */
  path: string;
  relation: "same" | "target-inside-source" | "source-inside-target";
  /**
   * Set when only where the link path leads meets the source: an existing
   * link there already leads to it (#1021 item 1). Absent otherwise.
   */
  via?: "followed";
}

export interface InstallResult {
  success: boolean;
  path: string;
  name: string;
  version: string;
  provider: string;
  source: string;
  error?: string;
  /** Set when the source repository's licence file was carried in (#1014). */
  licenseCarried?: CarriedLicense;
  /** Set when the licence `asm eval` credits was refused (#1014). */
  licenseNotCarried?: LicenseNotCarried;
  /** Set when links out of the skill were left out of the copy (#1019). */
  linksDropped?: DroppedLink[];
  /** The replaced copy could not be removed and was left beside it (#1082). */
  warning?: string;
  /** `-p all` providers left alone: their folder is the source (#1019). */
  providersSkipped?: SkippedProvider[];
}

export interface DiscoveredSkill extends SkillDeprecation {
  relPath: string;
  name: string;
  version: string;
  description: string;
  effort?: string;
  license: string;
  creator: string;
  compatibility: string;
  allowedTools: string[];
  tags?: string[];
  dependencies?: string[];
  modelInvocable?: boolean;
  userInvocable?: boolean;
  /**
   * Estimated token count for the SKILL.md content. Populated by
   * `discoverSkills` so downstream consumers (ingester) don't have to
   * re-read the file.
   */
  tokenCount?: number;
}

// ─── Skill Index Types ───────────────────────────────────────────────────────

export interface SkillIndexResource {
  source: string;
  url: string;
  owner: string;
  repo: string;
  description: string;
  maintainer: string;
  enabled: boolean;
  /** Skill names to leave out of this repo's curated index. */
  excludeSkills?: string[];
}

export interface SkillIndexResources {
  updatedAt: string;
  repos: SkillIndexResource[];
}

// DiscoveredSkill and IndexedSkill repeat the frontmatter fields (license to
// userInvocable), ResidentSkillCost and OverlapSide a skill's place, and
// UpdateResult in updater-core.ts the three copy notes of InstallResult; kept
// as written so each record lists its own fields.
export interface IndexedSkill extends SkillDeprecation {
  name: string;
  description: string;
  version: string;
  license: string;
  creator: string;
  compatibility: string;
  allowedTools: string[];
  tags?: string[];
  dependencies?: string[];
  modelInvocable?: boolean;
  userInvocable?: boolean;
  installUrl: string;
  relPath: string;
  verified?: boolean;
  /**
   * Pin to the top of the catalog list across every sort mode. Reserved for
   * first-party ASM skills that should always surface first (e.g. the
   * eval-driven skill-improver workflow).
   */
  featured?: boolean;
  /**
   * Estimated token count for the SKILL.md content
   * (`words + spaces` heuristic — see `src/utils/token-count.ts`).
   */
  tokenCount?: number;
  /**
   * Slim eval summary captured at index time for "before-install"
   * surfaces (website + TUI + CLI inspect).
   */
  evalSummary?: SkillEvalSummary;
  /** Provider-keyed summaries for all registered eval providers. */
  evalSummaries?: Record<string, SkillEvalSummary>;
}

export interface RepoBundleSource {
  owner: string;
  repo: string;
  repoUrl: string;
  relPath?: string;
}

export interface RepoIndexBundle extends BundleManifest {
  sourceRepo: RepoBundleSource;
  inferred?: boolean;
  explicit?: boolean;
}

export interface RepoIndex {
  repoUrl: string;
  owner: string;
  repo: string;
  updatedAt: string;
  skillCount: number;
  skills: IndexedSkill[];
  /** Repo-derived bundles created from explicit bundle metadata or inference. */
  bundles?: RepoIndexBundle[];
}

// ─── Stats / Visualization Types ──────────────────────────────────────────

/** Per-repo aggregated statistics for the catalog index. */
export interface RepoStatsReport {
  owner: string;
  repo: string;
  repoUrl: string;
  skillCount: number;
  categories: Record<string, number>;
  verifiedCount: number;
  totalTokens: number;
  avgEvalScore?: number;
}

/** Per-author (owner) aggregated statistics across all indexed repos. */
export interface AuthorStatsReport {
  owner: string;
  totalSkills: number;
  repos: string[];
  categories: Record<string, number>;
  verifiedCount: number;
  totalTokens: number;
  avgEvalScore?: number;
  topSkills: Array<{ name: string; repo: string }>;
}

/** Aggregated stats across all indexed repos and authors. */
export interface IndexStatsReport {
  totalRepos: number;
  totalSkills: number;
  totalAuthors: number;
  categoryDistribution: Record<string, number>;
  verifiedCount: number;
  totalTokens: number;
  avgTokensPerSkill: number;
}

// ─── Security Audit Types ────────────────────────────────────────────────

export interface SourceAnalysis {
  owner: string;
  repo: string;
  profileUrl: string;
  reposUrl: string;
  isOrganization: boolean | null;
  publicRepos: number | null;
  accountAge: string | null;
  fetchError: string | null;
}

export interface CodeScanMatch {
  file: string;
  line: number;
  match: string;
  severity: "critical" | "warning" | "info";
}

export interface CodeScanCategory {
  category: string;
  description: string;
  matches: CodeScanMatch[];
}

export interface PermissionRequest {
  type: "filesystem" | "shell" | "network" | "code-execution" | "environment";
  evidence: Array<{ file: string; line: number; match: string }>;
  reason: string;
}

export type SecurityVerdict = "safe" | "caution" | "warning" | "dangerous";

export interface SecurityAuditReport {
  scannedAt: string;
  skillName: string;
  skillPath: string;
  source: SourceAnalysis | null;
  codeScans: CodeScanCategory[];
  permissions: PermissionRequest[];
  totalFiles: number;
  totalLines: number;
  verdict: SecurityVerdict;
  verdictReason: string;
  /**
   * Symlinks in a local audit target that leave the audited folder, dangle,
   * or loop (#779). Present only when non-empty; any entry raises the verdict
   * to at least `warning`.
   */
  externalSymlinks?: ExternalSymlink[];
  /**
   * Local audits only: regular files inside the folder with more than one
   * hard link. Info only; never changes the verdict. Present when non-empty.
   */
  hardLinks?: HardLinkNote[];
  /**
   * Local audits only: the real path audited, present when the target path
   * the user named (or one of its parents) is a symlink that was followed.
   */
  resolvedPath?: string;
  /**
   * What the audit found and did not read (#1125), sorted by path. Present
   * only when non-empty; any entry raises the verdict to at least `warning`.
   */
  unreadContent?: UnreadContent[];
  /**
   * Images, fonts, audio, video and documents, recognised by their content
   * (#1125), and over `MAX_FILE_SIZE` by their extension too, sorted by path.
   * Being listed never changes the verdict; one of at most `MAX_FILE_SIZE`
   * without a binary extension is scanned as text too. Present when
   * non-empty.
   */
  mediaFiles?: MediaFile[];
}

/** Content of a skill that a scan found and did not read (#1125). */
export interface UnreadContent {
  /** Path relative to the skill folder (the original string). */
  path: string;
  /**
   * `skipped-folder`: a `node_modules` or nested `.git` folder.
   * `over-size-limit`: over `MAX_FILE_SIZE`. `binary`: content
   * that is neither text nor a known media format, whatever the name.
   * `special-file`: a FIFO, socket or device. `unreadable`: a file or folder
   * that could not be opened, listed or examined.
   */
  reason:
    | "skipped-folder"
    | "over-size-limit"
    | "binary"
    | "special-file"
    | "unreadable";
  /** Files only: size in bytes. */
  size?: number;
  /** `binary` only: the file was also scanned as text, and counted. */
  scannedAsText?: true;
  /** Skipped folders only: how many files are below it. */
  fileCount?: number;
  /**
   * Set when `fileCount` is not the whole count: counting stopped at its
   * `limit`, or a folder below was `unreadable`.
   */
  fileCountPartial?: "limit" | "unreadable";
}

/** A media or document file a scan recognised by its content (#1125). */
export interface MediaFile {
  path: string;
  /** From the content, whatever the extension: `png`, `woff2`, `pdf`, … */
  format: string;
  size: number;
}

/** A file inside a local audit target with `st_nlink > 1` (#779). */
export interface HardLinkNote {
  /** File path relative to the audited folder. */
  path: string;
  /** `st_nlink` of the file. */
  links: number;
  severity: "info";
  note: string;
}

/**
 * A symlink found while auditing a local folder that the audit cannot treat
 * as part of that folder (#779). `file`/`directory`/`special`: resolves
 * outside the folder; the target is never opened, read or walked.
 * `dangling`/`loop`: never followed. Always a critical finding.
 */
export interface ExternalSymlink {
  /** Link path relative to the audited folder. */
  path: string;
  /** Absolute resolved target (for `dangling`, the path the link names). */
  target: string;
  kind: "file" | "directory" | "special" | "dangling" | "loop";
  severity: "critical";
  /** Human-readable statement that the target was not read or followed. */
  note: string;
}

// ─── Bundle Types ─────────────────────────────────────────────────────────

export interface BundleSkillRef {
  name: string;
  installUrl: string;
  description?: string;
  version?: string;
}

export interface BundleManifest {
  version: 1;
  name: string;
  description: string;
  author: string;
  createdAt: string;
  skills: BundleSkillRef[];
  tags?: string[];
}

export interface BundleValidation {
  valid: boolean;
  errors: string[];
}

// ─── Publish Types ───────────────────────────────────────────────────────────

export interface PublishResult {
  success: boolean;
  manifest: import("../registry").RegistryManifest | null;
  prUrl: string | null;
  error: string | null;
  securityVerdict: "pass" | "warning" | "dangerous";
  /** Why a `warning` verdict held the publish: symlinks not read or the verdict reason (#791). */
  securityReasons?: string[];
  securityReport: SecurityAuditReport;
  fallback?: boolean;
  fallbackReason?: string;
}

// ─── UI Types ───────────────────────────────────────────────────────────────

export type Scope = "global" | "project" | "both";
export type SortBy = "name" | "version" | "location";
export type ViewState =
  "dashboard" | "detail" | "confirm" | "help" | "config" | "audit" | "link";

// ─── Reference Tier Types (issue #422) ─────────────────────────────────────

/** Which rung of the resolution ladder produced a `asm get` body. */
export type GetTier =
  "installed" | "library" | "index" | "registry" | "remote" | "local";

/**
 * Security verdict attached to a remotely fetched body. This is the same scan
 * `asm install` runs before writing anything (`scanForWarnings`), reported
 * rather than enforced — `asm get` never installs or executes the skill.
 */
export interface GetSecurityVerdict {
  /** `high` | `medium` | `safe` — same mapping the install preview uses. */
  risk: "high" | "medium" | "safe";
  /** Number of raw warnings the scan produced. */
  warnings: number;
  /** Distinct warning categories, e.g. `Shell commands`, `External URLs`. */
  categories: string[];
}

/**
 * Result of resolving a skill for the zero-residency reference tier.
 *
 * Assembled field by field — never spread from a `SkillInfo`, whose
 * `_skillMdContent` cache is deliberately non-enumerable.
 */
export interface GetResult {
  name: string;
  description: string;
  /** Optional dependency references declared by this skill. */
  dependencies: string[];
  /** Which rung of the ladder answered. */
  tier: GetTier;
  /** Provenance: an absolute path for local tiers, a `github:` ref for remote. */
  source: string;
  /** Resolved commit SHA when the body came from a clone; null otherwise. */
  commit: string | null;
  /** Estimated token cost of the body (issue #188 heuristic). */
  tokenCount: number;
  /** Present only for remotely fetched bodies. */
  security: GetSecurityVerdict | null;
  /** The exact SKILL.md text. */
  content: string;
}

/** Full-directory reference; the default GetResult/body contract is unchanged. */
export interface GetPathResult extends Omit<GetResult, "content"> {
  /** Absolute, canonical ASM-owned copy, usable after `get` exits. */
  path: string;
  /** Sorted relative file paths using `/`, excluding ownership metadata/.git. */
  files: string[];
  /** Explicit cleanup instruction as argv (no shell interpolation required). */
  cleanup: { command: "asm"; args: ["cleanup", string] };
}

export interface GetBorrowCleanupResult {
  path: string;
  status: "removed" | "missing" | "not-found" | "refused";
  errors: string[];
}

// ─── Temporary Dependency Lease Types (issue #621) ───────────────────────

export interface DependencyLeaseAcquisition {
  /** Caller-provided reference used to resolve this skill. */
  request: string;
  name: string;
  /** Canonical directory containing the immediately usable SKILL.md. */
  path: string;
  skillMdPath: string;
  tier: GetTier;
  source: string;
  commit: string | null;
  /** Pending is persisted before copying so hard-interruption recovery is safe. */
  status: "pending" | "ready";
  /**
   * True only when ASM copied this artifact specifically for this lease.
   * False means the target pre-dated the lease and must be preserved.
   */
  owned: boolean;
  /** Random ownership proof for an ASM-owned artifact; null when pre-existing. */
  artifactId: string | null;
  acquiredAt: string;
}

export interface DependencyLeaseSession {
  version: 1;
  sessionId: string;
  createdAt: string;
  updatedAt: string;
  acquisitions: Record<string, DependencyLeaseAcquisition>;
}

export interface DependencyAcquireResult extends DependencyLeaseAcquisition {
  sessionId: string;
  reused: boolean;
}

export interface DependencyReleaseResult {
  sessionId: string;
  alreadyReleased: boolean;
  removed: string[];
  preserved: string[];
  missing: string[];
  errors: string[];
}

export interface DependencyStaleCleanupResult {
  staleBefore: string;
  dryRun: boolean;
  stale: string[];
  active: string[];
  cleaned: string[];
  errors: Array<{ sessionId: string; message: string }>;
}
