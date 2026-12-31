/**
 * Skill lifecycle management: outdated detection and atomic updates.
 *
 * Provides `checkOutdated()` to compare installed skill commits against
 * remote HEAD, and `updateSkills()` to upgrade skills atomically with
 * security re-audit.
 */

import { execFile } from "child_process";
import { promisify } from "util";

import { join } from "path";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";

import { debug } from "./logger";
import { readLock } from "./utils/lock";
import {
  parseFrontmatter,
  resolveDeprecation,
  type SkillDeprecation,
} from "./utils/frontmatter";
import { absolutePathEnv, untrustedRepoGitEnv } from "./utils/spawn";
import { fetchRegistryIndex } from "./registry";
import type { RegistryIndex } from "./registry";
import type {
  CarriedLicense,
  DroppedLink,
  LicenseNotCarried,
  LockEntry,
} from "./utils/types";
import { isLicenseFileName } from "./evaluator-scorers-policy";

import type { LibraryLockFile, SecurityVerdict } from "./utils/types";
import {
  bothTransportsNote,
  gitFailure,
  GitTransport,
  sourceToRemoteUrls,
  type RemoteUrls,
} from "./git-transport";

const execFileAsync = promisify(execFile);

// Repository-local Git variables can redirect commands away from their cwd.
// Keep transport/auth variables intact, but never inherit repository routing.
const REPOSITORY_LOCAL_GIT_ENV_VARS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_GRAFT_FILE",
  "GIT_SHALLOW_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE",
  "GIT_PREFIX",
  "GIT_INTERNAL_SUPER_PREFIX",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
  "GIT_NAMESPACE",
  "GIT_QUARANTINE_PATH",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
] as const;

export function createPinnedGitEnv(
  objectFormat: "sha1" | "sha256",
): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const variable of REPOSITORY_LOCAL_GIT_ENV_VARS) {
    delete env[variable];
  }
  for (const variable of Object.keys(env)) {
    if (/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(variable)) {
      delete env[variable];
    }
  }
  env.GIT_DEFAULT_HASH = objectFormat;
  return untrustedRepoGitEnv(env);
}

// ─── Types ──────────────────────────────────────────────────────────────────

/**
 * `removed-upstream`: the skill folder at the latest commit has no SKILL.md
 * file (deleted, moved, or replaced by a directory or a symlink), so
 * `asm update` keeps the installed copy and refuses it (#814).
 */
export type OutdatedStatus =
  "outdated" | "removed-upstream" | "up-to-date" | "untracked" | "error";

export interface OutdatedEntry {
  name: string;
  installedCommit: string;
  latestCommit: string;
  source: string;
  sourceType: "registry" | "github" | "local";
  status: OutdatedStatus;
  error?: string;
  /**
   * The skill's `metadata.version` at the installed and latest commits. Set on
   * GitHub-sourced entries only; `null` when the SKILL.md declares no version
   * or could not be read (#807).
   */
  installedVersion?: string | null;
  latestVersion?: string | null;
  /**
   * Why the skill-folder check could not run for this entry; its status then
   * rests on the commit comparison alone (#807).
   */
  inspectionError?: string;
  /**
   * The SKILL.md at the latest commit declares `metadata.deprecated: true`
   * (#907), with its token-checked `superseded-by` replacement when set.
   * GitHub-sourced entries only; absent otherwise. Never changes `status`.
   */
  deprecated?: boolean;
  supersededBy?: string;
  /**
   * Library rows only: the lock's `ref` is a commit id (a registry install),
   * so `asm library update` never moves the skill off it (#1117).
   */
  pinned?: true;
}

export interface OutdatedSummary {
  entries: OutdatedEntry[];
  outdatedCount: number;
  /** Entries whose status is `removed-upstream` (#814); absent means 0. */
  removedUpstreamCount?: number;
  upToDateCount: number;
  untrackedCount: number;
  errorCount: number;
  /** The library skills, when the caller passed the library lock (#1117). */
  library?: OutdatedSummary;
  /** Why the library lock could not be read; its skills are not checked. */
  libraryError?: string;
}

export interface UpdateResult {
  name: string;
  status: "updated" | "skipped" | "failed";
  reason?: string;
  oldCommit?: string;
  newCommit?: string;
  securityVerdict?: SecurityVerdict;
  /**
   * Why a warning/caution audit held (or, with --yes, did not hold) the
   * update: the symlinks not read (path -> target, at most 3 then "and N
   * more") or the verdict reason (#791).
   */
  securityReasons?: string[];
  /** Set when the source repository's licence file was carried in (#1014). */
  licenseCarried?: CarriedLicense;
  /** Set when the licence `asm eval` credits was refused (#1014). */
  licenseNotCarried?: LicenseNotCarried;
  /** Set when links out of the skill were left out of the copy (#1019). */
  linksDropped?: DroppedLink[];
  /** The replaced copy could not be removed and was left beside it (#1082). */
  warning?: string;
}

export interface UpdateSummary {
  results: UpdateResult[];
  updatedCount: number;
  skippedCount: number;
  failedCount: number;
  /** Warnings for skills requested by name but not found in the lock file. */
  warnings?: string[];
}

// Keep resolved OIDs internal so public entries and formatter output retain their
// existing shape. updateSkills consumes the same entry objects returned below.
export const resolvedLatestCommits = new WeakMap<OutdatedEntry, string>();

function recordResolvedLatestCommit<T extends OutdatedEntry>(
  entry: T,
  commit: string,
): T {
  resolvedLatestCommits.set(entry, commit);
  return entry;
}

// ─── Concurrency Pool ───────────────────────────────────────────────────────

export function normalizedTargetIdentity(name: string): string {
  // toLowerCase uses Unicode's locale-independent default case mapping.
  return name.normalize("NFC").toLowerCase().normalize("NFC");
}

export async function poolAll<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let index = 0;

  async function worker() {
    while (index < items.length) {
      const i = index++;
      results[i] = await fn(items[i]);
    }
  }

  const workers: Promise<void>[] = [];
  for (let w = 0; w < Math.min(concurrency, items.length); w++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  return results;
}

// ─── Remote Commit Resolution ───────────────────────────────────────────────

/** Why a lookup failed when no absolute PATH entry holds git (#894). */
export const GIT_NOT_FOUND =
  "git not found: no absolute PATH entry holds it (relative entries are skipped)";

/** Whether starting `git` fails because no absolute PATH entry holds it. */
export async function isGitMissing(): Promise<boolean> {
  try {
    await execFileAsync("git", ["--version"], {
      timeout: 5_000,
      env: absolutePathEnv(),
    });
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/**
 * The latest commit hash of a remote git repository; `null` when it does not
 * advertise `ref`. Throws when git fails. Times out after 10 seconds.
 */
async function lookUpRemoteCommit(
  repoUrl: string,
  ref: string | null,
): Promise<string | null> {
  const args = ["ls-remote", "--", repoUrl];
  if (ref) {
    // Ask for the peeled form too so annotated tags resolve to commits.
    args.push(ref, `${ref}^{}`);
  } else {
    args.push("HEAD");
  }

  const { stdout } = await execFileAsync("git", args, {
    timeout: 10_000,
    env: untrustedRepoGitEnv(),
  });
  const advertised = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const [hash, advertisedRef] = line.trim().split(/\s+/);
    if (advertisedRef && hash && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hash)) {
      advertised.set(advertisedRef, hash);
    }
  }

  if (!ref || ref === "HEAD") return advertised.get("HEAD") ?? null;
  if (ref.startsWith("refs/")) {
    return advertised.get(`${ref}^{}`) ?? advertised.get(ref) ?? null;
  }
  return (
    advertised.get(`refs/heads/${ref}`) ??
    advertised.get(`refs/tags/${ref}^{}`) ??
    advertised.get(`refs/tags/${ref}`) ??
    null
  );
}

/** {@link lookUpRemoteCommit} with a git failure read as `null`. */
export async function getLatestRemoteCommit(
  repoUrl: string,
  ref: string | null,
): Promise<string | null> {
  try {
    return await lookUpRemoteCommit(repoUrl, ref);
  } catch (err) {
    debug(`updater: git ls-remote failed for ${repoUrl}: ${err}`);
    return null;
  }
}

/**
 * Resolve the source type for a lock entry.
 * Backward compatible: entries without sourceType are inferred from the source string.
 */
export function resolveSourceType(
  entry: LockEntry,
): "registry" | "github" | "local" {
  if (entry.sourceType) return entry.sourceType;
  if (entry.source.startsWith("local:")) return "local";
  return "github";
}

/**
 * Extract the clone URL from a lock entry source string.
 * Handles formats: "github:owner/repo" -> "https://github.com/owner/repo.git"
 */
export function sourceToCloneUrl(source: string): string | null {
  return sourceToRemoteUrls(source)?.https ?? null;
}

/**
 * Extract owner and repo from a source string like "github:owner/repo"
 * or "github:owner/repo#ref". Returns null if the source is not a GitHub source.
 */
export function extractOwnerRepo(
  source: string,
): { owner: string; repo: string } | null {
  if (!source.startsWith("github:")) return null;
  let ownerRepo = source.slice("github:".length);
  // Strip #ref or #ref:subpath fragments
  const hashIdx = ownerRepo.indexOf("#");
  if (hashIdx !== -1) {
    ownerRepo = ownerRepo.slice(0, hashIdx);
  }
  const parts = ownerRepo.split("/");
  if (parts.length < 2 || !parts[0] || !parts[1]) return null;
  return { owner: parts[0], repo: parts[1] };
}

export function getUpdateSourceDir(tempDir: string, entry: LockEntry): string {
  return entry.skillPath ? join(tempDir, entry.skillPath) : tempDir;
}

// ─── Skill Folder Inspection (#807) ─────────────────────────────────────────

const OID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

export interface SkillFolderProbe {
  /** Full OID of the commit the skill was installed from. */
  installedCommit: string;
  /** Repo-relative skill directory; empty for a skill at the repo root. */
  skillPath: string;
}

export interface SkillFolderReport {
  /** Whether anything under the skill folder differs; null when unknown. */
  changed: boolean | null;
  installedVersion: string | null;
  latestVersion: string | null;
  /** Why `changed` (or a version) could not be determined, when it matters. */
  error?: string;
  /**
   * The skill folder had a SKILL.md at the installed commit and has no
   * SKILL.md file, in any case, at the latest one (#814). Absent when either
   * tree could not be read or the installed one had no SKILL.md there.
   */
  removedUpstream?: boolean;
  /** The latest SKILL.md is deprecated (#907); absent otherwise. */
  deprecated?: true;
  supersededBy?: string;
}

export function normalizeSkillPath(skillPath: string | undefined): string {
  const p = (skillPath ?? "")
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+$/, "");
  return p === "." ? "" : p;
}

function isUnderSkillPath(file: string, skillPath: string): boolean {
  return (
    skillPath === "" || file === skillPath || file.startsWith(`${skillPath}/`)
  );
}

/**
 * True when `file` is a licence file in a folder above `skillPath`: the file
 * an install carries into a skill without its own (#1014), so a change to it
 * alone makes the installed copy outdated.
 */
function isAncestorLicense(file: string, skillPath: string): boolean {
  const slash = file.lastIndexOf("/");
  const dir = slash === -1 ? "" : file.slice(0, slash);
  return (
    isLicenseFileName(file.slice(slash + 1)) &&
    (dir === "" || skillPath.startsWith(`${dir}/`))
  );
}

/** Version from SKILL.md frontmatter: `metadata.version`, else `version`. */
export function readSkillVersion(content: string): string | null {
  const fm = parseFrontmatter(content);
  return fm["metadata.version"] || fm.version || null;
}

/** Deprecation signal from SKILL.md frontmatter (#907); `{}` when none. */
export function readSkillDeprecation(content: string): SkillDeprecation {
  try {
    return resolveDeprecation(parseFrontmatter(content));
  } catch {
    // Malformed frontmatter elsewhere (e.g. dependencies) never fails outdated.
    return {};
  }
}

/** A `git ls-tree` mode for a regular file: never a symlink (120000). */
function isRegularFileMode(mode: string | undefined): boolean {
  return mode === "100644" || mode === "100755";
}

/** Parse `git cat-file --batch` output into oid -> content. */
function parseCatFileBatch(buf: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  let pos = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl === -1) break;
    const [oid, type, size] = buf.toString("utf8", pos, nl).split(" ");
    pos = nl + 1;
    if (!size || type === "missing") continue;
    const end = pos + Number(size);
    if (type === "blob") out.set(oid, buf.toString("utf8", pos, end));
    pos = end + 1;
  }
  return out;
}

/**
 * For skills installed from one repository, decide whether each skill's own
 * folder changed between its installed commit and `latestCommit`, and read
 * `metadata.version` at both commits.
 *
 * Network cost per repository: one blobless, depth-1 fetch of every distinct
 * installed commit plus the latest one (trees only), then one fetch of just
 * the SKILL.md blobs. Never throws: whatever cannot be determined is `null`,
 * and a `null` `changed` leaves the caller's commit comparison in force.
 * `changed` is `false` only when the skill folder is known to exist at the
 * installed commit (the repo root, or a SKILL.md under `skillPath`), so a
 * path git does not know (a symlinked parent, a different case, a stale
 * path) never makes a skill current. `skillPath` never reaches git's argv.
 */
export async function inspectSkillFolders(
  cloneUrl: string,
  latestCommit: string,
  probes: SkillFolderProbe[],
): Promise<SkillFolderReport[]> {
  const latest = latestCommit.toLowerCase();
  // A probe already at the latest commit never depends on the folder check.
  const unknown = (error: string): SkillFolderReport[] =>
    probes.map((p) =>
      p.installedCommit.toLowerCase() === latest
        ? { changed: false, installedVersion: null, latestVersion: null }
        : { changed: null, installedVersion: null, latestVersion: null, error },
    );
  if (probes.length === 0) return [];
  if (!OID_RE.test(latest)) return unknown("invalid latest commit");

  const env = createPinnedGitEnv(latest.length === 40 ? "sha1" : "sha256");
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), "asm-outdated-"));
    const cwd = dir;
    const git = (args: string[], timeout = 10_000) =>
      execFileAsync("git", args, {
        cwd,
        env,
        timeout,
        maxBuffer: GIT_MAX_BUFFER,
      });
    await git(["init", "-q"]);

    const installedCommits = [
      ...new Set(
        probes
          .map((p) => p.installedCommit.toLowerCase())
          .filter((c) => c.length === latest.length && OID_RE.test(c)),
      ),
    ].filter((c) => c !== latest);

    const fetchTrees = ["fetch", "-q", "--no-tags", "--depth=1"];
    fetchTrees.push("--filter=blob:none", "--end-of-options", cloneUrl);
    try {
      await git([...fetchTrees, latest, ...installedCommits], 60_000);
    } catch (err) {
      // An installed commit may no longer exist upstream; keep the latest.
      debug(`updater: tree fetch failed for ${cloneUrl}: ${err}`);
      if (installedCommits.length === 0) {
        return unknown(`fetch failed: ${gitFailure(err)}`);
      }
      await git([...fetchTrees, latest], 60_000);
    }

    // Commit -> (path -> blob OID) for the SKILL.md files we care about.
    const skillPaths = probes.map((p) => normalizeSkillPath(p.skillPath));
    const wantedDirs = new Set(skillPaths);
    const skillMdByCommit = new Map<string, Map<string, string>>();
    // Skill folders holding a SKILL.md regular file at the latest commit. Any
    // case counts here: whether `skill.md` is a skill depends on the
    // filesystem, so only `asm update`'s own check can refuse it (#814).
    const skillMdFileAtLatest = new Set<string>();
    for (const commit of [latest, ...installedCommits]) {
      try {
        const { stdout } = await git([
          "ls-tree",
          "-r",
          "-z",
          "--full-tree",
          "--end-of-options",
          commit,
        ]);
        const found = new Map<string, string>();
        for (const record of stdout.split("\0")) {
          const tab = record.indexOf("\t");
          if (tab === -1) continue;
          const [mode, type, oid] = record.slice(0, tab).split(" ");
          const path = record.slice(tab + 1);
          const slash = path.lastIndexOf("/");
          const dirName = slash === -1 ? "" : path.slice(0, slash);
          const base = path.slice(slash + 1);
          if (type !== "blob" || !wantedDirs.has(dirName)) continue;
          if (
            commit === latest &&
            isRegularFileMode(mode) &&
            /^skill\.md$/i.test(base)
          ) {
            skillMdFileAtLatest.add(dirName);
          }
          if (
            base === "SKILL.md" ||
            (!found.has(dirName) && /^skill\.md$/i.test(base))
          ) {
            found.set(dirName, oid);
          }
        }
        skillMdByCommit.set(commit, found);
      } catch {
        // Commit not fetched (gone upstream): its probes stay unknown.
      }
    }

    // Changed paths per installed commit, compared with the latest tree.
    const changedByCommit = new Map<string, string[]>();
    const diffErrors = new Map<string, string>();
    for (const commit of installedCommits) {
      if (!skillMdByCommit.has(commit)) continue;
      try {
        const { stdout } = await git([
          "diff-tree",
          "-r",
          "-z",
          "--no-renames",
          "--name-only",
          "--end-of-options",
          commit,
          latest,
        ]);
        changedByCommit.set(commit, stdout.split("\0").filter(Boolean));
      } catch (err) {
        debug(`updater: diff-tree failed for ${cloneUrl}: ${err}`);
        diffErrors.set(commit, gitFailure(err));
      }
    }

    // Fetch every needed SKILL.md blob in one request (a no-op for blobs the
    // tree fetch already brought), then read them with lazy fetching off: the
    // blobless fetch marks the URL as a promisor, and git would otherwise
    // fetch each missing blob in its own round trip.
    const blobOids = new Set<string>();
    for (const found of skillMdByCommit.values()) {
      for (const oid of found.values()) blobOids.add(oid);
    }
    const contents = new Map<string, string>();
    let blobError: string | undefined;
    if (blobOids.size > 0) {
      try {
        await git(
          [
            "-c",
            "fetch.negotiationAlgorithm=noop",
            "fetch",
            "-q",
            "--no-tags",
            "--filter=blob:none",
            "--end-of-options",
            cloneUrl,
            ...blobOids,
          ],
          60_000,
        );
        const run = execFileAsync("git", ["cat-file", "--batch"], {
          cwd,
          env: { ...env, GIT_NO_LAZY_FETCH: "1" },
          timeout: 10_000,
          maxBuffer: GIT_MAX_BUFFER,
          encoding: "buffer",
        });
        run.child.stdin?.end(`${[...blobOids].join("\n")}\n`);
        const { stdout } = await run;
        for (const [oid, text] of parseCatFileBatch(stdout)) {
          contents.set(oid, text);
        }
      } catch (err) {
        debug(`updater: SKILL.md fetch failed for ${cloneUrl}: ${err}`);
        blobError = gitFailure(err);
      }
    }

    const textAt = (commit: string, skillPath: string): string | undefined => {
      const oid = skillMdByCommit.get(commit)?.get(skillPath);
      return oid ? contents.get(oid) : undefined;
    };
    const versionAt = (commit: string, skillPath: string): string | null => {
      const text = textAt(commit, skillPath);
      return text === undefined ? null : readSkillVersion(text);
    };
    // Deprecation is the author's word at the latest commit (#907).
    const deprecationAt = (skillPath: string): SkillDeprecation => {
      const text = textAt(latest, skillPath);
      return text === undefined ? {} : readSkillDeprecation(text);
    };

    return probes.map((probe, i) => {
      const installed = probe.installedCommit.toLowerCase();
      const skillPath = skillPaths[i];
      const installedTree = skillMdByCommit.get(installed);
      let changed: boolean | null = null;
      let error: string | undefined;
      if (installed === latest) {
        changed = false;
      } else if (!installedTree) {
        error = `installed commit ${shortHash(installed)} could not be fetched`;
      } else if (skillPath !== "" && !installedTree.has(skillPath)) {
        // Unknown to git at that commit: never read as "unchanged".
        error = `no SKILL.md at "${skillPath}" in installed commit ${shortHash(installed)}`;
      } else {
        const files = changedByCommit.get(installed);
        if (files)
          changed = files.some(
            (f) =>
              isUnderSkillPath(f, skillPath) || isAncestorLicense(f, skillPath),
          );
        else
          error = `could not compare commits: ${diffErrors.get(installed) ?? "unknown error"}`;
      }
      const wantsBlob = [installed, latest].some((c) => {
        const oid = skillMdByCommit.get(c)?.get(skillPath);
        return oid !== undefined && !contents.has(oid);
      });
      if (!error && blobError && wantsBlob) {
        error = `could not read SKILL.md: ${blobError}`;
      }
      return {
        changed,
        installedVersion: versionAt(installed, skillPath),
        latestVersion: versionAt(latest, skillPath),
        ...deprecationAt(skillPath),
        ...(error ? { error } : {}),
        // Known only when both trees were read and the installed one had a
        // SKILL.md there; a path git never knew stays a plain `outdated`.
        ...(skillMdByCommit.has(latest) && installedTree?.has(skillPath)
          ? { removedUpstream: !skillMdFileAtLatest.has(skillPath) }
          : {}),
      };
    });
  } catch (err) {
    debug(`updater: skill folder inspection failed for ${cloneUrl}: ${err}`);
    return unknown(`skill folder check failed: ${gitFailure(err)}`);
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Repo-relative folders whose SKILL.md (a regular file named exactly
 * `SKILL.md`, as the installer reads it) declares frontmatter `name: <name>`,
 * read from `HEAD` of the local checkout `repoDir` (#814). Local only: the
 * update's own fetch already brought every blob, and lazy fetching is off,
 * so this never touches the network. Reads git objects, never the worktree,
 * so a symlink in the repo is never followed. `[]` on any failure.
 */
export async function findSkillFoldersByName(
  repoDir: string,
  name: string,
  objectFormat: "sha1" | "sha256",
): Promise<string[]> {
  const env = { ...createPinnedGitEnv(objectFormat), GIT_NO_LAZY_FETCH: "1" };
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["ls-tree", "-r", "-z", "--full-tree", "--end-of-options", "HEAD"],
      { cwd: repoDir, env, timeout: 10_000, maxBuffer: GIT_MAX_BUFFER },
    );
    const dirsByOid = new Map<string, string[]>();
    // inspectSkillFolders splits `ls-tree -z` records the same way; kept apart:
    // the two loops filter differently and a shared parser would be no shorter.
    for (const record of stdout.split("\0")) {
      const tab = record.indexOf("\t");
      if (tab === -1) continue;
      const [mode, type, oid] = record.slice(0, tab).split(" ");
      const path = record.slice(tab + 1);
      const slash = path.lastIndexOf("/");
      if (type !== "blob" || !isRegularFileMode(mode)) continue;
      if (path.slice(slash + 1) !== "SKILL.md") continue;
      const dirs = dirsByOid.get(oid) ?? [];
      dirs.push(slash === -1 ? "" : path.slice(0, slash));
      dirsByOid.set(oid, dirs);
    }
    if (dirsByOid.size === 0) return [];
    const run = execFileAsync("git", ["cat-file", "--batch"], {
      cwd: repoDir,
      env,
      timeout: 10_000,
      maxBuffer: GIT_MAX_BUFFER,
      encoding: "buffer",
    });
    run.child.stdin?.end(`${[...dirsByOid.keys()].join("\n")}\n`);
    const { stdout: batch } = await run;
    const found: string[] = [];
    for (const [oid, text] of parseCatFileBatch(batch)) {
      if ((parseFrontmatter(text).name || "").trim() === name) {
        found.push(...(dirsByOid.get(oid) ?? []));
      }
    }
    return found.sort();
  } catch (err) {
    debug(`updater: skill name search failed in ${repoDir}: ${err}`);
    return [];
  }
}

// ─── Outdated Check ─────────────────────────────────────────────────────────

/**
 * Check all installed skills for newer versions.
 * Registry skills are compared against index.json.
 * Non-registry skills use one git ls-remote per repository and ref (at most
 * 5 at once); GitHub skills then get one folder/version inspection per
 * repository (`inspectSkillFolders`, #807).
 */

/** @internal — injectable overrides for testing checkOutdated. */
export interface _CheckOutdatedTestOverrides {
  readLockFn?: typeof readLock;
  fetchRegistryIndexFn?: typeof fetchRegistryIndex;
  /** Pre-read lock file — avoids a redundant readLock() call when the caller already has it. */
  lock?: import("./utils/types").LockFile;
  getLatestRemoteCommitFn?: typeof getLatestRemoteCommit;
  inspectSkillFoldersFn?: typeof inspectSkillFolders;
  /** How to reach the repositories; share it with the steps that follow. */
  transport?: GitTransport;
  /** Check these library skills too, into the summary's `library` (#1117). */
  libraryLock?: LibraryLockFile;
}

/** The counts over `entries`, as one summary. */
function summarizeOutdated(entries: OutdatedEntry[]): OutdatedSummary {
  const count = (status: OutdatedStatus) =>
    entries.filter((e) => e.status === status).length;
  return {
    entries,
    outdatedCount: count("outdated"),
    removedUpstreamCount: count("removed-upstream"),
    upToDateCount: count("up-to-date"),
    untrackedCount: count("untracked"),
    errorCount: count("error"),
  };
}

/** The fields the check reads from a library lock entry; `null` if malformed. */
function checkableLibraryEntry(value: unknown): LockEntry | null {
  if (!value || typeof value !== "object") return null;
  const entry = value as Record<string, unknown>;
  const { name, source, sourceType, commitHash, ref, skillPath } = entry;
  const optionalString = (v: unknown) => v == null || typeof v === "string";
  if (
    typeof source !== "string" ||
    ![name, sourceType, commitHash, ref, skillPath].every(optionalString)
  ) {
    return null;
  }
  return {
    ...entry,
    // The library lock keeps no registry name; the skill's own name is it.
    ...(sourceType === "registry" && name ? { registryName: name } : {}),
  } as unknown as LockEntry;
}

export async function checkOutdated(
  _overrides?: _CheckOutdatedTestOverrides,
): Promise<OutdatedSummary> {
  const readLockFn = _overrides?.readLockFn ?? readLock;
  const fetchRegistryFn =
    _overrides?.fetchRegistryIndexFn ?? fetchRegistryIndex;
  const lock = _overrides?.lock ?? (await readLockFn());
  const installedEntries = Object.entries(lock.skills);
  // Library rows take the same path as installed ones and are split off at
  // the end: a name may be in both locks, at different versions (#1117).
  const libraryLock = _overrides?.libraryLock;
  const entries: Array<[string, LockEntry | null, boolean]> = [
    ...installedEntries.map(([name, entry]): [string, LockEntry, boolean] => [
      name,
      entry,
      false,
    ]),
    ...Object.entries(libraryLock?.skills ?? {}).map(
      ([name, entry]): [string, LockEntry | null, boolean] => [
        name,
        checkableLibraryEntry(entry),
        true,
      ],
    ),
  ];
  const transport = _overrides?.transport ?? new GitTransport();
  const latestCommitFn =
    _overrides?.getLatestRemoteCommitFn ?? lookUpRemoteCommit;
  const inspectFn = _overrides?.inspectSkillFoldersFn ?? inspectSkillFolders;

  // One ls-remote per (repository, ref), however many skills it supplies,
  // with at most REMOTE_CONCURRENCY running at once.
  const REMOTE_CONCURRENCY = 5;
  let activeRemotes = 0;
  const remoteWaiters: Array<() => void> = [];
  const limitedLatestCommit = async (url: string, ref: string | null) => {
    while (activeRemotes >= REMOTE_CONCURRENCY) {
      await new Promise<void>((resolve) => remoteWaiters.push(resolve));
    }
    activeRemotes++;
    try {
      return await latestCommitFn(url, ref);
    } finally {
      activeRemotes--;
      remoteWaiters.shift()?.();
    }
  };
  // Asked once, and only after a lookup failed: is git missing altogether?
  let gitMissing: Promise<boolean> | undefined;
  const remoteCommits = new Map<
    string,
    Promise<{ commit: string | null; note: string }>
  >();
  const resolveRemote = (urls: RemoteUrls, ref: string | null) => {
    const key = `${urls.https}\n${ref ?? ""}`;
    let pending = remoteCommits.get(key);
    if (!pending) {
      pending = transport
        .run(urls, (url) => limitedLatestCommit(url, ref))
        .then(
          (commit) => ({ commit, note: "" }),
          (err: unknown) => {
            debug(`updater: git ls-remote failed for ${urls.https}: ${err}`);
            return { commit: null, note: bothTransportsNote(err) };
          },
        );
      remoteCommits.set(key, pending);
    }
    return pending;
  };

  // GitHub entries whose latest commit resolved, grouped per repository and
  // latest commit for the folder/version inspection below.
  const inspectGroups = new Map<
    string,
    {
      cloneUrl: string;
      latestCommit: string;
      items: { entry: OutdatedEntry; probe: SkillFolderProbe }[];
    }
  >();

  if (entries.length === 0) {
    return {
      entries: [],
      outdatedCount: 0,
      upToDateCount: 0,
      untrackedCount: 0,
      errorCount: 0,
      ...(libraryLock ? { library: summarizeOutdated([]) } : {}),
    };
  }

  // Fetch registry index once for all registry skills
  let registryIndex: RegistryIndex | null = null;
  const hasRegistrySkills = entries.some(
    ([, e]) => e && (resolveSourceType(e) === "registry" || e.registryName),
  );
  if (hasRegistrySkills) {
    registryIndex = await fetchRegistryFn();
  }

  // Per-entry work is only bookkeeping around the shared remote lookups, so
  // walk every entry at once: skills from one repository must not hold the
  // lookups for other repositories behind them.
  const width = entries.length;
  const check = async ([name, entry, isLibrary]: (typeof entries)[number]) => {
    if (!entry) {
      return {
        name,
        installedCommit: "unknown",
        latestCommit: "unknown",
        source: "",
        sourceType: "local" as const,
        status: "error" as OutdatedStatus,
        error: `Invalid ${isLibrary ? "library " : ""}lock entry`,
      };
    }
    const sourceType = resolveSourceType(entry);

    // Untracked: no commit hash recorded (pre-registry installs)
    if (!entry.commitHash || entry.commitHash === "unknown") {
      return {
        name,
        installedCommit: entry.commitHash || "unknown",
        latestCommit: "unknown",
        source: entry.source,
        sourceType,
        status: "untracked" as OutdatedStatus,
      };
    }

    // Local skills: cannot check for updates remotely
    if (sourceType === "local") {
      return {
        name,
        // A local library skill records a 64-character content hash.
        installedCommit: isLibrary
          ? shortHash(entry.commitHash)
          : entry.commitHash,
        latestCommit: isLibrary
          ? shortHash(entry.commitHash)
          : entry.commitHash,
        source: entry.source,
        sourceType,
        status: "up-to-date" as OutdatedStatus,
      };
    }

    // Registry skills: check against index.json manifest
    if (sourceType === "registry" && registryIndex) {
      const registryName = entry.registryName || name;
      const manifest = registryIndex.manifests.find(
        (m) => m.name.toLowerCase() === registryName.toLowerCase(),
      );
      if (manifest) {
        const isOutdated = manifest.commit !== entry.commitHash;
        // Same entry as the git ls-remote path below, from another commit
        // source (the manifest); kept apart: the shared part is one literal.
        return recordResolvedLatestCommit(
          {
            name,
            installedCommit: shortHash(entry.commitHash),
            latestCommit: shortHash(manifest.commit),
            source: entry.source,
            sourceType,
            status: isOutdated
              ? ("outdated" as OutdatedStatus)
              : ("up-to-date" as OutdatedStatus),
          },
          manifest.commit,
        );
      }
      // Registry skill not found in index — fall through to git ls-remote
    }

    // GitHub skills: use git ls-remote
    const unchecked = (error: string) => ({
      name,
      installedCommit: shortHash(entry.commitHash),
      latestCommit: "unknown",
      source: entry.source,
      sourceType,
      status: "error" as OutdatedStatus,
      error,
    });
    const urls = sourceToRemoteUrls(entry.source);
    if (!urls) return unchecked("Cannot determine remote URL");

    const { commit: latestCommit, note } = await resolveRemote(urls, entry.ref);
    if (!latestCommit) {
      return unchecked(
        (await (gitMissing ??= isGitMissing()))
          ? GIT_NOT_FOUND
          : `Failed to fetch remote commit${note}`,
      );
    }

    const isOutdated = latestCommit !== entry.commitHash;
    const result = recordResolvedLatestCommit(
      {
        name,
        installedCommit: shortHash(entry.commitHash),
        latestCommit: shortHash(latestCommit),
        source: entry.source,
        sourceType,
        status: isOutdated
          ? ("outdated" as OutdatedStatus)
          : ("up-to-date" as OutdatedStatus),
      },
      latestCommit,
    );
    if (sourceType === "github") {
      // Library skills are inspected apart: one of their commits missing
      // upstream must not cost an installed skill its folder check.
      const key = `${isLibrary}\n${urls.https}\n${latestCommit}`;
      const group = inspectGroups.get(key) ?? {
        cloneUrl: transport.urlFor(urls),
        latestCommit,
        items: [],
      };
      group.items.push({
        entry: result,
        probe: {
          installedCommit: entry.commitHash,
          skillPath: entry.skillPath ?? "",
        },
      });
      inspectGroups.set(key, group);
    }
    return result;
  };
  const results: OutdatedEntry[] = await poolAll(entries, width, check);

  // A commit that changes nothing under the skill's own folder does not make
  // it outdated (#807). The lock keeps the installed commit; only `asm update`
  // records a new one, when it actually installs. Only a pre-inspection
  // `outdated` entry (installed != latest) depends on the folder check, so
  // only such an entry can carry an `inspectionError`.
  await poolAll([...inspectGroups.values()], 4, async (group) => {
    let reports: SkillFolderReport[];
    try {
      reports = await inspectFn(
        group.cloneUrl,
        group.latestCommit,
        group.items.map((item) => item.probe),
      );
    } catch (err) {
      debug(`updater: inspection failed for ${group.cloneUrl}: ${err}`);
      const reason = `skill folder check failed: ${gitFailure(err)}`;
      for (const { entry } of group.items) {
        if (entry.status === "outdated") entry.inspectionError = reason;
      }
      return;
    }
    group.items.forEach(({ entry }, i) => {
      const report = reports[i];
      if (!report) return;
      entry.installedVersion = report.installedVersion;
      entry.latestVersion = report.latestVersion;
      if (report.deprecated) {
        entry.deprecated = true;
        if (report.supersededBy) entry.supersededBy = report.supersededBy;
      }
      if (report.error && entry.status === "outdated") {
        entry.inspectionError = report.error;
      }
      if (entry.status === "outdated" && report.changed === false) {
        entry.status = "up-to-date";
      }
      // Still outdated and the latest folder is no skill: say so (#814).
      if (entry.status === "outdated" && report.removedUpstream === true) {
        entry.status = "removed-upstream";
      }
    });
  });

  for (const result of results) {
    if (result.sourceType === "github") {
      result.installedVersion ??= null;
      result.latestVersion ??= null;
    }
  }

  results.forEach((result, i) => {
    const [, entry, isLibrary] = entries[i];
    if (isLibrary && /^[0-9a-f]{40}$/i.test(entry?.ref ?? "")) {
      result.pinned = true;
    }
  });

  return {
    ...summarizeOutdated(results.slice(0, installedEntries.length)),
    ...(libraryLock
      ? { library: summarizeOutdated(results.slice(installedEntries.length)) }
      : {}),
  };
}

// ─── Update Skills ──────────────────────────────────────────────────────────

/**
 * Update one or more skills to the latest version.
 * For each skill:
 *   1. Clone latest version to temp directory
 *   2. Run SecurityAuditor on the new version
 *   3. If audit fails (dangerous): skip
 *   4. Atomic swap: remove old -> move new into place
 *   5. Update .skill-lock.json with new commit SHA
 */
/** @internal — injectable overrides for testing (avoids mock.module leaks). */

export function shortHash(hash: string): string {
  if (!hash || hash === "unknown") return "unknown";
  return hash.slice(0, 7);
}
