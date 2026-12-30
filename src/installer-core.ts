/**
 * Install pipeline core: source parsing, cloning, validation, and execution.
 * Split from installer.ts (issue #455).
 */
import { execFile, type ChildProcess } from "child_process";
import { promisify } from "util";
import {
  mkdtemp,
  readdir,
  rm,
  access,
  stat,
  lstat,
  mkdir,
  realpath,
  rename,
  writeFile,
} from "fs/promises";

import { join, resolve, relative, basename, dirname, sep } from "path";
import { homedir } from "os";
import { tmpdir } from "os";
import {
  parseFrontmatter,
  resolveVersion,
  resolveAllowedTools,
  resolveSkillDependencies,
  resolveCreator,
  resolveCompatibility,
  resolveDeprecation,
  resolveModelInvocable,
  resolveUserInvocable,
  resolveTags,
} from "./utils/frontmatter";
import { estimateTokenCount } from "./utils/token-count";
import { absolutePathEnv, untrustedRepoGitEnv } from "./utils/spawn";
import { resolveProviderPath } from "./config";
import { debug } from "./logger";
import { isSkillDocsFolder } from "./skill-docs-folder";
import {
  copySkillTree,
  createDirSymlink,
  isPathInside,
  MAX_FILE_SIZE,
  readBoundedFile,
  toPortableRelativePath,
} from "./utils/fs";
import { isLicenseFileName } from "./evaluator-scorers-policy";
import { searchInheritedLicense } from "./evaluator-fix";
import {
  AGENT_CONFIG_CATEGORY,
  AGENT_CONFIG_RISK_CATEGORY,
  CALL_CANDIDATE,
  CREDENTIAL_UPLOAD_CATEGORY,
  DATA_UPLOAD_CATEGORY,
  DYNAMIC_EXEC_RULES,
  INSTRUCTION_RULES,
  METHOD_CALL_CATEGORY,
  POSSIBLE_DYNAMIC_CATEGORY,
  describeAgentConfigFinding,
  fileScanContext,
  matchLineRule,
  scanAgentConfigs,
  stripControlBytes,
  isDocFile,
  type LineRule,
} from "./security-auditor-scan";
import {
  describeUnread,
  readSkillContent,
  unreadFilePaths,
} from "./unread-content";
import { clipText } from "./utils/control-chars";
import {
  copyFolderAsIs,
  removeFolder,
  replaceFolder,
} from "./utils/replace-folder";
import {
  readSkillMd,
  skillMdOutside,
  SkillMdOutsideLinkError,
} from "./evaluator-files";
import { skillMdOutsideWarning } from "./scanner";

import type {
  CarriedLicense,
  SourceLicense,
  LicenseLookup,
  LicenseRefusal,
  ExternalSymlink,
  ParsedSource,
  InstallPlan,
  InstallResult,
  ProviderConfig,
  DiscoveredSkill,
  DroppedLink,
  SkippedProvider,
  TransportMode,
} from "./utils/types";
import {
  findPathOverlap,
  linkedRemovalRefusal,
  realEntryPath,
  resolvesThrough,
  type PathOverlap,
} from "./utils/path-overlap";

const execFileAsync = promisify(execFile);

// ─── Source Parsing ────────────────────────────────────────────────────────

const OWNER_RE = /^[a-zA-Z0-9_-]+$/;
const REPO_RE = /^[a-zA-Z0-9._-]+$/;
const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const MAX_NAME_LENGTH = 128;
const GITHUB_URL_RE =
  /^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\/tree\/(.+))?\/?$/;

export function isLocalPath(input: string): boolean {
  return (
    input.startsWith("/") ||
    input.startsWith("./") ||
    input.startsWith(".\\") ||
    input.startsWith("../") ||
    input.startsWith("..\\") ||
    input.startsWith("~/") ||
    input.startsWith("~\\") ||
    input === "~" ||
    input === "." ||
    input === ".." ||
    /^[a-zA-Z]:[/\\]/.test(input)
  );
}

/**
 * Filesystem-aware disambiguator for path-shaped inputs that are not yet
 * classified as local by `isLocalPath`.
 *
 * Inputs like `skills/x-skill` are syntactically indistinguishable from
 * registry-scoped names like `author/skill`. Both have exactly one `/` and
 * pass `isBareOrScopedName`. Resolve the ambiguity by checking the working
 * directory: if `<cwd>/<input>` exists and is a directory, treat it as a
 * local path; otherwise let the registry resolver handle it.
 *
 * Returns false for inputs without a path separator (a bare name like
 * `code-review` is never local even if a `code-review/` directory exists).
 */
export async function isExistingLocalDir(input: string): Promise<boolean> {
  if (!input.includes("/") && !input.includes("\\")) return false;
  try {
    const s = await stat(resolve(input));
    return s.isDirectory();
  } catch {
    return false;
  }
}

export function parseLocalSource(input: string): ParsedSource {
  let absPath: string;
  if (input === "~") {
    absPath = homedir();
  } else if (input.startsWith("~/") || input.startsWith("~\\")) {
    absPath = resolve(homedir(), input.slice(2));
  } else {
    absPath = resolve(input);
  }

  const dirName = basename(absPath);
  debug(`install: parsed local source -> path=${absPath}`);

  return {
    owner: "local",
    repo: dirName,
    ref: null,
    subpath: null,
    cloneUrl: "",
    sshCloneUrl: "",
    isLocal: true,
    localPath: absPath,
  };
}

export function parseSource(input: string): ParsedSource {
  // Check for local path first
  if (isLocalPath(input)) {
    return parseLocalSource(input);
  }

  // Normalize HTTPS GitHub URLs to github:owner/repo[#ref] format
  const urlMatch = GITHUB_URL_RE.exec(input);
  if (urlMatch) {
    const [, urlOwner, urlRepo, urlRef] = urlMatch;
    const cleanRepo = urlRepo.endsWith(".git") ? urlRepo.slice(0, -4) : urlRepo;
    input = `github:${urlOwner}/${cleanRepo}${urlRef ? `#${urlRef}` : ""}`;
  }

  if (!input.startsWith("github:")) {
    throw new Error(
      `Invalid source format. Got: "${input}"\nSupported formats:\n  github:owner/repo[#ref]\n  github:owner/repo#ref:path\n  https://github.com/owner/repo\n  https://github.com/owner/repo/tree/branch/path/to/skill\n  /path/to/local/skill\n  ./relative/path/to/skill`,
    );
  }

  const rest = input.slice("github:".length);
  const hashIdx = rest.indexOf("#");

  let ownerRepo: string;
  let ref: string | null = null;
  let subpath: string | null = null;

  if (hashIdx !== -1) {
    ownerRepo = rest.slice(0, hashIdx);
    const refAndPath = rest.slice(hashIdx + 1);
    if (!refAndPath) {
      throw new Error("Invalid source: ref cannot be empty after #");
    }
    // Support github:owner/repo#ref:subpath syntax
    // Colon is not valid in git ref names, so this is unambiguous
    const colonIdx = refAndPath.indexOf(":");
    if (colonIdx !== -1) {
      ref = refAndPath.slice(0, colonIdx);
      if (!ref) {
        throw new Error("Invalid source: ref cannot be empty before :");
      }
      subpath = refAndPath.slice(colonIdx + 1) || null;
    } else {
      ref = refAndPath;
    }
  } else {
    // Support github:owner/repo:subpath syntax (no ref)
    const colonIdx = rest.indexOf(":");
    if (colonIdx !== -1) {
      ownerRepo = rest.slice(0, colonIdx);
      subpath = rest.slice(colonIdx + 1) || null;
    } else {
      ownerRepo = rest;
    }
  }

  const slashIdx = ownerRepo.indexOf("/");
  if (slashIdx === -1) {
    throw new Error(
      `Invalid source: format must be github:owner/repo. Got: "${input}"`,
    );
  }

  const owner = ownerRepo.slice(0, slashIdx);
  const repo = ownerRepo.slice(slashIdx + 1);

  if (!owner) {
    throw new Error("Invalid source: owner cannot be empty");
  }
  if (!repo) {
    throw new Error("Invalid source: repo cannot be empty");
  }
  if (!OWNER_RE.test(owner)) {
    throw new Error(
      `Invalid source: owner contains invalid characters: "${owner}". Allowed: [a-zA-Z0-9_-]`,
    );
  }
  if (!REPO_RE.test(repo)) {
    throw new Error(
      `Invalid source: repo contains invalid characters: "${repo}". Allowed: [a-zA-Z0-9._-]`,
    );
  }

  const result = {
    owner,
    repo,
    ref,
    subpath,
    cloneUrl: `https://github.com/${owner}/${repo}.git`,
    sshCloneUrl: `git@github.com:${owner}/${repo}.git`,
  };
  debug(
    `install: parsed source -> owner=${owner} repo=${repo} ref=${ref} subpath=${subpath}`,
  );
  return result;
}

/**
 * Reject a source whose subpath would climb out of the clone, before any
 * network access.
 *
 * A `..` segment can hide in the ref as well as in the subpath: for
 * `github:o/r#main/../../x` `parseSource` reports `subpath: null` and
 * `ref: "main/../../x"`, and `resolveSubpath` later splits that back into
 * `ref: "main"` + `subpath: "../../x"`, which is then joined onto the temp
 * clone. Checking only the parsed subpath would let that form through, so both
 * are checked. No legitimate git ref contains `..` (`git check-ref-format`
 * forbids it).
 */
export function hasParentPathSegment(
  value: string | null | undefined,
): boolean {
  return !!value && value.split(/[/\\]/).includes("..");
}

export function assertNoParentSegments(
  source: { subpath: string | null; ref: string | null },
  input: string,
): void {
  if (
    hasParentPathSegment(source.subpath) ||
    hasParentPathSegment(source.ref)
  ) {
    throw new Error(
      `Invalid source: the subpath in "${input}" escapes the repository.`,
    );
  }
}

/** Post-clone containment: resolved candidate must sit inside root (+ sep). */
export function assertPathInsideRoot(
  root: string,
  candidate: string,
  input: string,
): void {
  const cloneRoot = resolve(root);
  const readRoot = resolve(candidate);
  if (readRoot !== cloneRoot && !readRoot.startsWith(cloneRoot + sep)) {
    throw new Error(
      `Invalid source: the subpath in "${input}" escapes the repository.`,
    );
  }
}

/**
 * Resolve ref/subpath ambiguity for URLs like /tree/main/skills/agent-config.
 * Uses git ls-remote to discover valid refs and split the path accordingly.
 */
export async function resolveSubpath(
  source: ParsedSource,
): Promise<ParsedSource> {
  // Already resolved (from github: shorthand with :subpath) or nothing to resolve
  if (source.subpath !== null || !source.ref || !source.ref.includes("/")) {
    return source;
  }

  try {
    const { stdout } = await execFileAsync(
      "git",
      ["ls-remote", "--heads", "--tags", source.cloneUrl],
      { timeout: 15_000, env: untrustedRepoGitEnv() },
    );

    const refs = new Set<string>();
    for (const line of stdout.split("\n")) {
      const match = line.match(/\trefs\/(?:heads|tags)\/(.+)$/);
      if (match) refs.add(match[1]);
    }

    // Try progressively shorter prefixes as the ref (shortest first = most common case)
    const segments = source.ref.split("/");
    for (let i = 1; i < segments.length; i++) {
      const candidateRef = segments.slice(0, i).join("/");
      if (refs.has(candidateRef)) {
        const subpath = segments.slice(i).join("/");
        debug(`install: resolved ref="${candidateRef}" subpath="${subpath}"`);
        return {
          ...source,
          ref: candidateRef,
          subpath: subpath || null,
        };
      }
    }
  } catch (err) {
    debug(`install: ls-remote failed, treating entire ref as branch: ${err}`);
  }

  // Fallback: treat entire ref as the branch (backward compatible)
  return source;
}

export function sanitizeName(name: string): string {
  if (!name) {
    throw new Error("Invalid skill name: name cannot be empty");
  }
  if (name.includes("\0")) {
    throw new Error(
      "Invalid skill name: contains unsafe characters (null byte)",
    );
  }
  if (name.includes("..")) {
    throw new Error("Invalid skill name: contains unsafe characters (..)");
  }
  if (name.includes("/") || name.includes("\\")) {
    throw new Error(
      "Invalid skill name: contains unsafe characters (path separator)",
    );
  }
  if (name.startsWith(".")) {
    throw new Error("Invalid skill name: must not start with a dot");
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new Error(
      `Invalid skill name: exceeds maximum length of ${MAX_NAME_LENGTH} characters`,
    );
  }
  if (!NAME_RE.test(name)) {
    throw new Error(
      `Invalid skill name: "${name}" does not match allowed pattern [a-zA-Z0-9][a-zA-Z0-9._-]*`,
    );
  }
  return name;
}

export function getInstallNameFromPath(relPath: string): string {
  const parts = relPath.split(/[/\\]/).filter(Boolean);
  const rawName = parts.length > 0 ? parts[parts.length - 1] : relPath;
  return sanitizeName(rawName);
}

export function findDuplicateInstallNames(
  relPaths: string[],
  resolveName: (relPath: string) => string = getInstallNameFromPath,
): Array<{ name: string; paths: string[] }> {
  const seen = new Map<string, string[]>();
  for (const relPath of relPaths) {
    const name = resolveName(relPath);
    const paths = seen.get(name);
    if (paths) {
      paths.push(relPath);
    } else {
      seen.set(name, [relPath]);
    }
  }

  return [...seen.entries()]
    .filter(([, paths]) => paths.length > 1)
    .map(([name, paths]) => ({ name, paths }));
}

// ─── Install Pipeline Core ─────────────────────────────────────────────────

export async function checkGitAvailable(): Promise<void> {
  try {
    await execFileAsync("git", ["--version"], { env: absolutePathEnv() });
    debug("install: git available");
  } catch {
    // Only absolute PATH entries are searched (#894), so a git reached
    // through `.` or a relative entry is reported as missing.
    throw new Error(
      "git is required for installing skills, and no absolute PATH entry holds it. Install git from https://git-scm.com",
    );
  }
}

export interface ExecError {
  killed?: boolean;
  stderr?: string;
  message?: string;
}

export function isAuthError(err: ExecError): boolean {
  if (err.killed) return false;
  const stderr = (err.stderr || err.message || "").toLowerCase();
  return (
    stderr.includes("authentication failed") ||
    stderr.includes("could not read username") ||
    stderr.includes("repository not found") ||
    stderr.includes("returned error: 403") ||
    stderr.includes("returned error: 401") ||
    stderr.includes("terminal prompts disabled") ||
    stderr.includes("permission denied")
  );
}

/** `auto` tried HTTPS, which failed on authentication, then SSH, which failed. */
export class BothTransportsError extends Error {
  constructor(
    readonly httpsError: ExecError,
    readonly sshError: ExecError,
  ) {
    super("Failed with both transports", { cause: sshError });
    this.name = "BothTransportsError";
  }
}

/**
 * The `-t/--transport` rule: `https` and `ssh` use that URL only; `auto` tries
 * HTTPS and goes on to SSH only when HTTPS failed on authentication. `run`
 * does the git work with the URL it is given. `known` carries what an earlier
 * step learned about the repository: with an `authError`, HTTPS is not tried
 * again (#1118).
 */
export async function withTransport<T>(
  urls: { https: string; ssh: string },
  mode: TransportMode,
  run: (url: string) => Promise<T>,
  known: {
    authError?: ExecError;
    onAuthError?: (err: ExecError) => void;
  } = {},
): Promise<T> {
  if (mode !== "auto") return run(urls[mode]);
  let httpsError = known.authError;
  if (!httpsError) {
    try {
      return await run(urls.https);
    } catch (err: unknown) {
      if (!isAuthError(err as ExecError)) throw err;
      httpsError = err as ExecError;
      known.onAuthError?.(httpsError);
      debug("git: HTTPS failed with auth error, retrying with SSH...");
    }
  }
  try {
    return await run(urls.ssh);
  } catch (err: unknown) {
    throw new BothTransportsError(httpsError, err as ExecError);
  }
}

function formatCloneError(err: ExecError): string {
  return err.killed
    ? "Clone timed out after 60 seconds"
    : `Clone failed: ${err.stderr || err.message}`;
}

/** Why both clones failed, one transport per line. */
export function formatBothTransportsError(err: BothTransportsError): string {
  return (
    `Clone failed with both transports:\n` +
    `  HTTPS: ${formatCloneError(err.httpsError)}\n` +
    `  SSH:   ${formatCloneError(err.sshError)}`
  );
}

async function cloneWithUrl(
  url: string,
  ref: string | null,
  tempDir: string,
): Promise<string> {
  // Commit SHAs (40-char hex) cannot be used with --branch; clone default
  // branch then checkout the specific commit.
  const isCommitSha = ref !== null && /^[0-9a-f]{40}$/i.test(ref);

  if (isCommitSha) {
    // Clone without --depth so we can checkout an arbitrary commit
    await execFileAsync("git", ["clone", "--no-checkout", url, tempDir], {
      timeout: 60_000,
      env: untrustedRepoGitEnv(),
    });
    await execFileAsync("git", ["checkout", ref], {
      cwd: tempDir,
      timeout: 30_000,
      env: untrustedRepoGitEnv(),
    });
    return tempDir;
  }

  const args = ["clone", "--depth", "1"];
  if (ref) {
    args.push("--branch", ref);
  }
  args.push(url, tempDir);

  await execFileAsync("git", args, {
    timeout: 60_000,
    env: untrustedRepoGitEnv(),
  });
  return tempDir;
}

export async function cloneToTemp(
  source: ParsedSource,
  transport: TransportMode = "auto",
): Promise<string> {
  debug(
    `install: cloning ${source.owner}/${source.repo}${source.ref ? ` (ref: ${source.ref})` : ""} (transport: ${transport})`,
  );

  // One fresh folder per attempt: a failed clone's folder is removed.
  let nextDir: string | null = await mkdtemp(join(tmpdir(), "asm-install-"));
  try {
    return await withTransport(
      { https: source.cloneUrl, ssh: source.sshCloneUrl },
      transport,
      async (url) => {
        const tempDir =
          nextDir ?? (await mkdtemp(join(tmpdir(), "asm-install-")));
        nextDir = null;
        try {
          return await cloneWithUrl(url, source.ref, tempDir);
        } catch (err: unknown) {
          await cleanupTemp(tempDir);
          throw err;
        }
      },
    );
  } catch (err: unknown) {
    if (err instanceof BothTransportsError) {
      throw new Error(formatBothTransportsError(err), { cause: err });
    }
    throw new Error(formatCloneError(err as ExecError), { cause: err });
  }
}

/** The file that makes a folder a skill: every install reads `join(dir, SKILL_MD)`. */
export const SKILL_MD = "SKILL.md";

/** What `dir`'s SKILL.md is, without following a symlink (#814). */
export type SkillMdState =
  "file" | "missing" | "directory" | "symlink" | "other";

/**
 * Classify `dir`'s SKILL.md by the installer's rule — `join(dir, SKILL_MD)` as
 * the filesystem resolves it, so its case handling is the filesystem's — but
 * with `lstat`: only a regular file is a skill, and a symlink is never
 * followed out of the folder. `dir` itself missing is `missing`. Any other
 * error is rethrown, so a caller that cannot tell treats the folder as
 * invalid rather than as a skill.
 */
export async function skillMdState(dir: string): Promise<SkillMdState> {
  let stats: Awaited<ReturnType<typeof lstat>>;
  try {
    stats = await lstat(join(dir, SKILL_MD));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return "missing";
    throw err;
  }
  if (stats.isSymbolicLink()) return "symlink";
  if (stats.isDirectory()) return "directory";
  return stats.isFile() ? "file" : "other";
}

/**
 * A source whose SKILL.md links out of the skill folder (#869): refused
 * before it is read or copied. The message names the link and its target,
 * never anything from the file.
 */
export class SkillMdOutsideFolderError extends Error {
  readonly link: ExternalSymlink;
  constructor(link: ExternalSymlink) {
    super(skillMdOutsideWarning(link).message);
    this.name = "SkillMdOutsideFolderError";
    this.link = link;
  }
}

/**
 * Read a source SKILL.md bound to its folder (#869). A link out of the folder
 * is refused unread with `SkillMdOutsideFolderError`. The read goes through
 * a descriptor checked to be inside the folder's real path, so a file swapped
 * for an outside link after the check is never read: it is refused by name
 * when the re-check sees the link, and otherwise read as missing. Null when
 * the file is missing or cannot be read.
 */
export async function readSourceSkillMd(
  skillMdPath: string,
): Promise<string | null> {
  const abs = resolve(skillMdPath);
  let root: string;
  try {
    root = await realpath(dirname(abs));
  } catch {
    return null;
  }
  try {
    return await readSkillMd(abs, { root, shownAs: abs });
  } catch (err) {
    if (err instanceof SkillMdOutsideLinkError) {
      throw new SkillMdOutsideFolderError(err.link);
    }
    const outside = await skillMdOutside(abs);
    if (outside) throw new SkillMdOutsideFolderError(outside);
    return null;
  }
}

export async function validateSkill(tempDir: string): Promise<{
  name: string;
  version: string;
  description: string;
  effort?: string;
}> {
  const content = await readSourceSkillMd(join(tempDir, SKILL_MD));
  if (content === null) {
    throw new Error("Not a valid skill: SKILL.md not found in repository root");
  }

  const fm = parseFrontmatter(content);
  const dirName = tempDir.split(/[/\\]/).pop() || "unknown";

  const name = fm.name || dirName;
  const version = resolveVersion(fm);
  debug(`install: validated skill "${name}" v${version}`);
  return {
    name,
    version,
    description: (fm.description || "").replace(/\s*\n\s*/g, " ").trim(),
    effort: fm.effort || fm["metadata.effort"] || undefined,
  };
}

/** The fields of a discovered skill that come from its SKILL.md. */
function discoveredSkillFields(
  content: string,
  fallbackName: string,
): Omit<DiscoveredSkill, "relPath"> {
  const fm = parseFrontmatter(content);
  return {
    name: fm.name || fallbackName,
    version: resolveVersion(fm),
    description: (fm.description || "").replace(/\s*\n\s*/g, " ").trim(),
    effort: fm.effort || fm["metadata.effort"] || undefined,
    ...resolveDeprecation(fm),
    license: (fm.license || "").trim(),
    creator: resolveCreator(fm),
    compatibility: resolveCompatibility(fm),
    allowedTools: resolveAllowedTools(fm),
    tags: resolveTags(fm),
    dependencies: resolveSkillDependencies(fm),
    modelInvocable: resolveModelInvocable(fm),
    userInvocable: resolveUserInvocable(fm),
    tokenCount: estimateTokenCount(content),
  };
}

/**
 * Discover the skills in `tempDir`: its own SKILL.md, then nested skill
 * folders. A SKILL.md that links out of its folder is skipped unread and not
 * recursed into; `onRefused` gets its relPath ("" for the root) and the link
 * (#869). A skill's docs folder (`<name>-docs/`, `meta/<name>/`) is not
 * walked, so fixture skills kept there are never listed (#986);
 * `includeDocsFolders` walks them too, for a sweep that must see every
 * SKILL.md in the tree.
 */
export async function discoverSkills(
  tempDir: string,
  maxDepth: number = 5,
  onRefused?: (relPath: string, link: ExternalSymlink) => void,
  options: { includeDocsFolders?: boolean } = {},
): Promise<DiscoveredSkill[]> {
  const skills: DiscoveredSkill[] = [];

  // Index root SKILL.md when present, then discover nested skills in
  // subdirectories (same walk rules as repos without a root skill).
  let rootContent: string | null = null;
  try {
    rootContent = await readSourceSkillMd(join(tempDir, SKILL_MD));
  } catch (err) {
    if (!(err instanceof SkillMdOutsideFolderError)) throw err;
    onRefused?.("", err.link);
  }
  if (rootContent !== null) {
    try {
      skills.push({
        relPath: "",
        ...discoveredSkillFields(rootContent, basename(tempDir)),
      });
    } catch {
      // No root skill; subdirectory discovery still runs below.
    }
  }

  async function walk(dir: string, relPrefix: string, depth: number) {
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry === ".git" || entry === "node_modules") continue;

      const fullPath = join(dir, entry);
      try {
        const s = await stat(fullPath);
        if (!s.isDirectory()) continue;
      } catch {
        continue;
      }

      const relPath = relPrefix ? `${relPrefix}/${entry}` : entry;
      const childDepth = depth + 1;

      const skillMdPath = join(fullPath, SKILL_MD);
      let content: string | null;
      try {
        content = await readSourceSkillMd(skillMdPath);
      } catch (err) {
        if (!(err instanceof SkillMdOutsideFolderError)) throw err;
        onRefused?.(relPath, err.link);
        continue;
      }
      try {
        if (content === null) throw new Error("no SKILL.md");
        skills.push({
          relPath,
          ...discoveredSkillFields(content, entry),
        });
        // Don't recurse into directories that have SKILL.md
      } catch {
        // No SKILL.md here — recurse deeper if within depth limit, unless it
        // is a skill's docs folder (#986).
        if (
          childDepth < maxDepth &&
          (options.includeDocsFolders ||
            !(await isSkillDocsFolder(dir, entry, tempDir)))
        ) {
          await walk(fullPath, relPath, childDepth);
        }
      }
    }
  }

  await walk(tempDir, "", 0);
  skills.sort((a, b) => a.name.localeCompare(b.name));
  return skills;
}

export async function installScriptDependencies(
  skillDir: string,
  runner: typeof execFileAsync = execFileAsync,
  outcome = "Installed skill, but",
): Promise<void> {
  const scriptsDir = join(skillDir, "scripts");
  const packageJson = join(scriptsDir, "package.json");

  try {
    await access(packageJson);
  } catch {
    debug(
      `install: no scripts/package.json in ${skillDir}; skipping npm install`,
    );
    return;
  }

  debug(`install: installing script dependencies in ${scriptsDir}`);
  try {
    // --ignore-scripts: skill content is untrusted, so installing it must not
    // run lifecycle scripts from its package.json or its dependencies.
    // --git=git: a skill-supplied scripts/.npmrc is read as project config and
    // could point `git` at a script it ships; CLI flags outrank .npmrc.
    // env: nested npm installs (pacote preparing git deps) don't get the CLI
    // flags but do inherit env, which also outranks their project .npmrc.
    // --allow-git=none: git deps are refused outright, because preparing one
    // spawns a nested npm that a skill's .npmrc can hijack (node-options, git).
    // Older npm ignores the unknown flag, so --node-options= and --git=git
    // stay as a backstop.
    // --global=false --location=user: a skill's .npmrc (global=true or
    // location=global) could otherwise turn this into a global install that
    // links its bins, e.g. a fake `git`, into the user's prefix on PATH.
    stopIfInterrupted();
    const running = runner(
      "npm",
      [
        "install",
        "--ignore-scripts",
        "--git=git",
        "--allow-git=none",
        "--node-options=",
        "--global=false",
        "--location=user",
      ],
      {
        cwd: scriptsDir,
        timeout: 120_000,
        env: untrustedRepoGitEnv({
          ...process.env,
          npm_config_git: "git",
          npm_config_ignore_scripts: "true",
          npm_config_allow_git: "none",
          npm_config_global: "false",
          npm_config_location: "user",
        }),
      },
    );
    npmInstall = running.child;
    await running;
  } catch (err: unknown) {
    const execErr = err as ExecError;
    const detail = execErr.stderr || execErr.message;
    const hint = detail?.includes("EALLOWGIT")
      ? " (git dependencies in scripts/package.json are not allowed)"
      : "";
    throw new Error(
      `${outcome} failed to install dependencies in scripts/${hint}: ${detail}`,
      { cause: err },
    );
  } finally {
    npmInstall = undefined;
  }
}

export interface SecurityWarning {
  category: string;
  file: string;
  line: number;
  match: string;
}

// `exec`, `spawn`, `eval` and `Function` use the audit's candidate + real-call
// rule (#809, #820), so `asm install` and `asm audit security` / `asm update`
// classify the same lines: a real call is "Shell commands" / "Code execution"
// (high risk), a method-shaped one such as `obj.eval(` is
// `METHOD_CALL_CATEGORY` (medium risk). The indirect and string-based rules
// (`DYNAMIC_EXEC_RULES`, #815) are the audit's own, mapped to these
// categories, with `POSSIBLE_DYNAMIC_CATEGORY` as medium risk.
const WARNING_PATTERNS: Array<LineRule & { category: string }> = [
  { category: "Shell commands", pattern: /\b(bash|sh\s+-c)\b/ },
  { category: "Shell commands", pattern: CALL_CANDIDATE.exec, call: "exec" },
  { category: "Shell commands", pattern: /\bchild_process\b/ },
  { category: "Shell commands", pattern: /\bBun\.spawn\b/ },
  // `child_process.spawn`, `pexpect.spawn`, `pty.spawn`, Ruby `spawn(…)`:
  // critical in the audit, so high risk here (#820).
  { category: "Shell commands", pattern: CALL_CANDIDATE.spawn, call: "spawn" },
  // As in the audit: `shell.exec(cmd)` is method-shaped, so the import is
  // what keeps a shelljs skill high risk (#809).
  { category: "Shell commands", pattern: /\bshelljs\b/ },
  { category: "Code execution", pattern: CALL_CANDIDATE.eval, call: "eval" },
  {
    category: "Code execution",
    pattern: CALL_CANDIDATE.Function,
    call: "Function",
  },
  { category: "Code execution", pattern: /\bnew\s+Function\b/ },
  ...DYNAMIC_EXEC_RULES.map(({ kind, ...rule }) => ({
    ...rule,
    category:
      kind === "shell"
        ? "Shell commands"
        : kind === "code"
          ? "Code execution"
          : POSSIBLE_DYNAMIC_CATEGORY,
  })),
  // Download-and-run, reverse shells and uploads (#999), as in the audit.
  ...INSTRUCTION_RULES.map(({ kind, ...rule }) => ({
    ...rule,
    category:
      kind === "shell"
        ? "Shell commands"
        : kind === "exfil"
          ? CREDENTIAL_UPLOAD_CATEGORY
          : DATA_UPLOAD_CATEGORY,
  })),
  {
    category: "Credentials",
    pattern: /\b(API_KEY|SECRET|TOKEN|PASSWORD)\s*[=:]/,
  },
  { category: "External URLs", pattern: /https?:\/\// },
];

/**
 * A Markdown fence delimiter line and nothing else: ```` ```bash ````,
 * `~~~sh`, a closing ```` ``` ````. A line with more after the tag (a
 * one-line ```` ```cmd``` ````, ```` ```sh curl … ````, ```` ``` ; cmd ````)
 * is read like any other line.
 */
const FENCE_LINE = /^ {0,3}(?:`{3,}|~{3,})[\w+.#-]*\s*$/;

/**
 * The fence run that opens a line with more after it (` ```sh curl … | sh`,
 * `~~~ eval "$(…)"`): blanked, so what follows is read at a command's start.
 */
const FENCE_RUN = /^ {0,3}(?:`{3,}|~{3,})/;

/** A matched line as the preview prints it: stripped, at most 101 units. */
function previewMatch(line: string): string {
  return clipText(stripControlBytes(line.trim()), 101, "…");
}

/**
 * A doc-file line as the preview's rules read it (#999): null for a line
 * that is only a fence delimiter, otherwise the line with an opening fence
 * run blanked. Every other line keeps every rule, as before #999.
 */
function docLine(line: string): string | null {
  if (FENCE_LINE.test(line)) return null;
  return line.replace(FENCE_RUN, (run) => " ".repeat(run.length));
}

/** Preview category for a symlink the scan did not follow (#791). */
export const OUTSIDE_SYMLINK_CATEGORY = "Symlinks not read";

/** Preview category for other content the scan did not read (#1125). */
export const UNREAD_CONTENT_CATEGORY = "Content not read";

/**
 * Pattern scan behind the `asm install` and `asm get` previews. Content it
 * finds and does not read is a high-risk warning (#1125). Like every
 * scan of a skill's files, it never opens, reads or walks anything outside
 * the skill folder (#791): a symlink that leaves `root` (default: `dir`),
 * dangles or loops becomes a high-risk warning and is never followed.
 *
 * Every file gets every rule (#999). In a doc file (`SKILL.md`, `README.md`,
 * any `.md` / `.txt` / …; `isDocFile`) the only exception is a line that is
 * a fence delimiter and nothing else (```` ```bash ````, `~~~`), which is
 * skipped; a fence run before more text is blanked, so the command after it
 * is read and quoted.
 *
 * `carried` is a licence file the install will copy in from above the skill
 * folder (#1014): it is scanned as the file it becomes, at the skill root.
 */
export async function scanForWarnings(
  dir: string,
  options: { root?: string; carried?: SourceLicense } = {},
): Promise<SecurityWarning[]> {
  const warnings: SecurityWarning[] = [];
  const links: ExternalSymlink[] = [];
  const content = await readSkillContent(dir, {
    root: options.root,
    onExternalSymlink: (link) => {
      links.push(link);
      warnings.push({
        category: OUTSIDE_SYMLINK_CATEGORY,
        file: stripControlBytes(link.path),
        line: 0,
        match:
          link.kind === "dangling" || link.kind === "loop"
            ? `symlink ${link.kind === "loop" ? "loops" : "dangles"} -> ${stripControlBytes(link.target)} — not followed`
            : `symlink leaves the skill folder -> ${stripControlBytes(link.target)} (${link.kind}) — not read`,
      });
    },
  });
  const { files, unread } = content;
  // Named as the audit names it, from the same helper (#1125).
  for (const u of unread) {
    warnings.push({
      category: UNREAD_CONTENT_CATEGORY,
      file: stripControlBytes(u.path),
      line: 0,
      match: `${describeUnread(u)}${u.scannedAsText ? "; what it really holds was not checked" : " — not read"}`,
    });
  }
  // A carried link the walk already read is scanned once (#1014).
  if (options.carried) {
    const content = options.carried.bytes.toString("utf-8");
    // A carried link the walk already read, with the same bytes, is scanned
    // once; changed bytes are scanned as well, since they are what is written.
    if (
      !files.some(
        (f) => f.relPath === options.carried!.file && f.content === content,
      )
    )
      files.push({
        relPath: options.carried.file,
        content,
        lineCount: content.split("\n").length,
      });
  }

  // MCP servers and hooks (#886), as `asm audit security` finds them. Kept
  // as the original strings; the preview strips and clips them to print.
  for (const f of scanAgentConfigs({
    files,
    unread: unreadFilePaths(content),
    externalSymlinks: links,
  })) {
    warnings.push({
      category:
        f.risks.length > 0 ? AGENT_CONFIG_RISK_CATEGORY : AGENT_CONFIG_CATEGORY,
      file: f.file,
      line: f.line,
      match: describeAgentConfigFinding(f),
    });
  }

  for (const file of files) {
    const { relPath, content } = file;
    const doc = isDocFile(relPath, file);
    const context = fileScanContext(relPath, content);
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = doc ? docLine(lines[i]) : lines[i];
      if (line === null) continue;
      for (const rule of WARNING_PATTERNS) {
        const hit = matchLineRule(rule, line, context);
        if (hit === null) continue;
        const { category } = rule;
        const method = hit === "method";
        warnings.push({
          category: method ? METHOD_CALL_CATEGORY : category,
          file: stripControlBytes(relPath),
          line: i + 1,
          match: previewMatch(lines[i]),
        });
      }
    }
  }

  return warnings;
}

/** Warning categories that make an install a high-risk preview. */
export const HIGH_RISK_WARNING_CATEGORIES = [
  "Shell commands",
  "Code execution",
  "Credentials",
  CREDENTIAL_UPLOAD_CATEGORY,
  OUTSIDE_SYMLINK_CATEGORY,
  UNREAD_CONTENT_CATEGORY,
  AGENT_CONFIG_RISK_CATEGORY,
];
/** Warning categories that make an install a medium-risk preview. */
const MEDIUM_RISK_WARNING_CATEGORIES = [
  "External URLs",
  METHOD_CALL_CATEGORY,
  POSSIBLE_DYNAMIC_CATEGORY,
  DATA_UPLOAD_CATEGORY,
  AGENT_CONFIG_CATEGORY,
];

/**
 * Collapse raw `scanForWarnings` output into the High / Medium / Safe label
 * the install preview shows. Single home for the mapping so `asm get` reports
 * the same verdict `asm install` would (issue #422).
 */
export function classifyWarningRisk(
  warnings: SecurityWarning[],
): "high" | "medium" | "safe" {
  if (warnings.some((w) => HIGH_RISK_WARNING_CATEGORIES.includes(w.category)))
    return "high";
  if (warnings.some((w) => MEDIUM_RISK_WARNING_CATEGORIES.includes(w.category)))
    return "medium";
  return "safe";
}

// ─── Carry the source repo's licence (#1014) ───────────────────────────────

/** Licence names in the order a folder's are tried: LICENSE before COPYING. */
const copyingLast = (a: string, b: string) =>
  Number(/^copying/i.test(a)) - Number(/^copying/i.test(b)) ||
  (a < b ? -1 : a > b ? 1 : 0);

/** A licence text's own extensions, stripped before the name is judged. */
const LICENSE_DOC_EXT = /\.(?:md|markdown|txt|rst)$/i;
/** The licence word of a part: LICENSE, LICENCE, COPYING (COPYING3), UNLICENSE. */
const LICENSE_WORD = /^(?:licen[cs]e|copying|unlicense)\d*$/i;
/** A part: a word, then `.<digit…>` or `.<Capitalised…>` suffixes. */
const LICENSE_PART =
  /^[A-Za-z0-9+]+(?:\.(?:\d[A-Za-z0-9+]*|[A-Z][A-Za-z0-9+]*))*$/;
/** Tokens that name a key, secret or config file, never a licence. */
const NOT_LICENSE_TOKEN =
  /^(?:keys?|apikey|secrets?|tokens?|credentials?|passwords?|certs?|pem|env|config|private|privkey|rsa|dsa|ecdsa|ed25519)$/i;
/** Extensions of key, licence-key and config files. */
const NOT_LICENSE_EXT =
  /\.(?:key|lic|dat|pem|json|ya?ml|env|p12|pfx|crt|cer|der|jks|toml|ini|cfg|conf|xml|properties)$/i;

/**
 * True when a licence-named link's real target is itself a licence file, so
 * a link named LICENSE never carries an arbitrary file — a `.env`, a
 * `license.key` or a config beside a vendored collection in the user's
 * checkout (#1014). The name, less a `.md` / `.markdown` / `.txt` / `.rst`
 * extension, is `-` / `_`-separated parts, each a word with optional
 * `.<digit…>` or `.<Capitalised…>` suffixes (`COPYING.LESSER`,
 * `LICENSE.Apache-2.0`): one part's word is LICENSE / LICENCE / COPYING /
 * UNLICENSE, optionally numbered (`LICENSE_MIT`, `MIT-LICENSE`, `COPYING3`),
 * or the file sits in a `LICENSES` folder (the REUSE layout,
 * `Apache-2.0.txt`). Never a dotfile, a name with a key / secret / config
 * token (split on `-`, `_` and `.`), or a key or config extension, before or
 * after the licence extension. Linear: the name is split, then each part is
 * matched on its own; names over 255 characters are refused first.
 */
export function isLicenseTarget(real: string): boolean {
  const name = basename(real);
  if (name.startsWith(".") || name.length > 255) return false;
  const stem = name.replace(LICENSE_DOC_EXT, "");
  if (NOT_LICENSE_EXT.test(name) || NOT_LICENSE_EXT.test(stem)) return false;
  const parts = stem.split(/[-_]/);
  if (!parts.every((p) => LICENSE_PART.test(p))) return false;
  if (parts.some((p) => p.split(".").some((t) => NOT_LICENSE_TOKEN.test(t))))
    return false;
  return (
    parts.some((p) => LICENSE_WORD.test(p.split(".")[0])) ||
    /^licen[cs]es$/i.test(basename(dirname(real)))
  );
}

/**
 * Why the file at `real` could not be read as a licence within `rootReal`.
 */
async function refusalOf(
  real: string,
  rootReal: string,
): Promise<LicenseRefusal> {
  if (!isPathInside(rootReal, real)) return "outside-repository";
  try {
    const info = await stat(real);
    if (!info.isFile()) return "not-a-regular-file";
    if (info.size > MAX_FILE_SIZE) return "over-size-limit";
  } catch {
    // gone or unreadable
  }
  return "unreadable";
}

/**
 * The safe read of the licence at `path`, carried under `file`: a regular
 * file (a link is followed only to a licence file, `isLicenseTarget`) of at
 * most MAX_FILE_SIZE whose real path is inside `rootReal`, read byte for
 * byte. `from` is that real path, relative to `rootReal`. Anything else is a
 * refusal, named.
 */
async function readLicenseAt(
  path: string,
  file: string,
  rootReal: string,
): Promise<LicenseLookup> {
  let real: string;
  try {
    real = await realpath(path);
  } catch {
    return { refused: { file, from: file, reason: "unreadable" } };
  }
  const from = toPortableRelativePath(relative(rootReal, real));
  if (!isPathInside(rootReal, real))
    return { refused: { file, from: file, reason: "outside-repository" } };
  if (real !== path && !isLicenseTarget(real))
    return { refused: { file, from, reason: "not-a-licence-file" } };
  const bytes = await readBoundedFile(path, MAX_FILE_SIZE, rootReal);
  if (bytes === null)
    return {
      refused: { file, from, reason: await refusalOf(real, rootReal) },
    };
  return { license: { file, from, bytes } };
}

/**
 * The licence a skill folder's installed copy must be given (#1014):
 *
 * - A skill folder with a licence-named entry (LICENSE / LICENSE.md /
 *   LICENSE.txt / COPYING, any case, `.md` / `.txt`) names its own licence.
 *   Its copy holds it — a regular file, a folder, or a link inside the
 *   folder — so nothing is carried; unless every such entry is a link out of
 *   the folder, which the copy cannot follow: then the first one that reaches
 *   a readable licence file inside the repository is carried, with that
 *   file's bytes under the link's own name. A dangling link or one leaving
 *   the repository carries nothing: another licence never stands in for the
 *   one the skill names.
 * - Otherwise exactly the file `asm eval` credits on the source path as
 *   named (`searchInheritedLicense`, #771 / #856), read through the safe
 *   reader (`readLicenseAt`) within eval's bound. If the reader refuses it,
 *   nothing is carried and the refusal is returned; no other file stands in.
 *
 * `within`, for a remote source, is the clone: a bound outside it carries
 * nothing. Empty when there is nothing to carry. Every licence found and
 * not carried is a named refusal — including a skill folder that is itself
 * a link (`linked-skill-folder`): `fs.cp` copies it as that link, so the
 * install is the source folder and nothing may be written into it.
 */
export async function readSourceLicense(
  skillDir: string,
  within?: string,
): Promise<LicenseLookup> {
  const lookup = await lookUpSourceLicense(skillDir, within);
  if (!lookup.license) return lookup;
  // Judged on the path exactly as the copy is given it: `fs.cp` keeps a
  // linked root. Only a direct caller's `link/` is followed and copied; the
  // CLI resolves a trailing slash away (`parseLocalSource`), so
  // `asm install link/` installs as the link and names `linked-skill-folder`.
  const linked = await lstat(skillDir).then(
    (info) => info.isSymbolicLink(),
    () => false,
  );
  if (!linked) return lookup;
  const { file, from } = lookup.license;
  return { refused: { file, from, reason: "linked-skill-folder" } };
}

async function lookUpSourceLicense(
  skillDir: string,
  within?: string,
): Promise<LicenseLookup> {
  let start: string;
  let own: string[];
  try {
    start = await realpath(skillDir);
    own = (await readdir(start)).filter(isLicenseFileName).sort(copyingLast);
  } catch {
    return {};
  }
  for (const name of own) {
    const path = join(start, name);
    try {
      if (!(await lstat(path)).isSymbolicLink()) return {};
      if (isPathInside(start, await realpath(path))) return {};
    } catch {
      // dangling link: the copy cannot hold it either
    }
  }

  const { license: credited, boundReal } =
    await searchInheritedLicense(skillDir);
  if (boundReal === undefined) return {};
  if (within !== undefined) {
    try {
      if (!isPathInside(await realpath(within), boundReal)) return {};
    } catch {
      return {};
    }
  }

  if (own.length > 0) {
    // The skill's own licence links out of its folder: the first readable
    // one is carried; if none is, the last refusal is named.
    let last: LicenseLookup = {};
    for (const name of own) {
      last = await readLicenseAt(join(start, name), name, boundReal);
      if (last.license) return last;
    }
    return last;
  }

  if (!credited) return {};
  const path = join(skillDir, credited.path);
  return readLicenseAt(path, basename(path), boundReal);
}

/**
 * Write `license` into the installed `targetDir`. The copy may hold only
 * licence-named links (the skill's links out of its folder, which would
 * dangle or reach the source tree); the one named `license.file` is replaced
 * by the bytes. Any other licence-named entry means the copy has its own, and
 * nothing is written. A `targetDir` that is itself a link (a skill folder
 * named by a link is copied as that link) is the source folder, never
 * written to. Never fatal: a failed write leaves the install as it is and
 * reports nothing carried.
 */
export async function carryLicense(
  targetDir: string,
  license: SourceLicense | undefined,
): Promise<CarriedLicense | undefined> {
  if (!license) return undefined;
  const dest = join(targetDir, license.file);
  try {
    if ((await lstat(targetDir)).isSymbolicLink()) {
      debug(`install: ${targetDir} links to its source; nothing carried`);
      return undefined;
    }
    const names = (await readdir(targetDir)).filter(isLicenseFileName);
    for (const name of names) {
      if (!(await lstat(join(targetDir, name))).isSymbolicLink())
        return undefined;
    }
    if (names.includes(license.file)) await rm(dest);
    await writeFile(dest, license.bytes, { flag: "wx" });
  } catch (err) {
    debug(`install: could not carry ${license.from}: ${err}`);
    return undefined;
  }
  return { file: license.file, from: license.from };
}

// ─── The install target is never the source (#1019) ─────────────────────────

/** An install target that is its source folder, holds it, or sits in it. */
export interface TargetSourceOverlap {
  /** The install target, as the install names it. */
  target: string;
  /** The source skill folder, as the install names it. */
  source: string;
  relation: "same" | "target-inside-source" | "source-inside-target";
  /**
   * Which form of the target matched (`findPathOverlap`): the entry it names,
   * or where it leads when it is a link.
   */
  via: PathOverlap["via"];
  /** The target entry is itself a link. */
  targetIsLink: boolean;
  /**
   * The target is a link the source path resolves through: unlinking it
   * would cut the source off (#1021 item 2).
   */
  sourceThroughTarget?: boolean;
  /**
   * The target is another tool's `-p all` link path, not where the copy
   * goes: what lands inside the source is a link (#1021 item 5).
   */
  linkPath?: boolean;
}

/** The refusal an overlap gets: what it is, and that nothing was touched. */
export function describeTargetSourceOverlap(o: TargetSourceOverlap): string {
  const target = stripControlBytes(o.target);
  const source = stripControlBytes(o.source);
  const what = o.sourceThroughTarget
    ? `is a link the source ${source} is reached through: replacing it would cut the source off`
    : o.relation === "same"
      ? `is the source ${source} itself: this skill is already installed here (a link leads from one to the other)`
      : o.relation === "target-inside-source"
        ? o.linkPath
          ? `is inside the source ${source}: a link to the installed copy would be written into the source tree`
          : `is inside the source ${source}: installing would copy the source into itself`
        : `contains the source ${source}: replacing it would delete the source`;
  // A link target is only ever unlinked; outside the source's own entry,
  // removing it first lets the install copy (review of #1020, NIT 2).
  const hint = o.sourceThroughTarget
    ? " Name the source by its real path to replace the link with a copy."
    : o.targetIsLink && o.relation !== "same"
      ? ` To replace the link with a copy, run "asm uninstall ${stripControlBytes(basename(o.target))}" first.`
      : "";
  return `The install target ${target} ${what}. Nothing was removed or copied.${hint}`;
}

/**
 * Thrown before anything is removed or copied when an install target and
 * its source are one folder or nest (#1019), as when `.claude/skills` links
 * to `../skills` and `asm install ./skills/x` names it: replacing the target
 * would delete the source.
 */
export class TargetIsSourceError extends Error {
  readonly overlap: TargetSourceOverlap;
  constructor(overlap: TargetSourceOverlap) {
    super(describeTargetSourceOverlap(overlap));
    this.name = "TargetIsSourceError";
    this.overlap = overlap;
  }
}

/**
 * How `target` overlaps `sourceDir` (`findPathOverlap`: real paths, device
 * and inode), or null when they are apart.
 */
export async function findTargetSourceOverlap(
  sourceDir: string,
  target: string,
): Promise<TargetSourceOverlap | null> {
  const o = await findPathOverlap(target, sourceDir);
  if (!o) return null;
  const targetIsLink = await lstat(target).then(
    (info) => info.isSymbolicLink(),
    () => false,
  );
  return {
    target,
    source: sourceDir,
    relation:
      o.relation === "a-inside-b"
        ? "target-inside-source"
        : o.relation === "b-inside-a"
          ? "source-inside-target"
          : "same",
    via: o.via,
    targetIsLink,
  };
}

/**
 * The overlap that must stop a removal or copy at `target`, or null. A
 * target that is a link and meets the source only where it leads is not one:
 * it is unlinked, never followed, and the copy lands at its own entry, apart
 * from the source (as main did after `asm link`; review of #1020, NIT 2).
 * Unless the source path itself runs through that link: unlinking it would
 * cut the source off before the copy (#1021 item 2).
 */
export async function blockingTargetOverlap(
  sourceDir: string,
  target: string,
): Promise<TargetSourceOverlap | null> {
  const o = await findTargetSourceOverlap(sourceDir, target);
  if (!o) return null;
  if (o.via === "followed" && o.targetIsLink) {
    if (!(await resolvesThrough(sourceDir, target))) return null;
    return { ...o, sourceThroughTarget: true };
  }
  return o;
}

/**
 * Why an install, reinstall or update must not replace `target`, decided
 * from the disk alone (#1024), or null: a real folder there reached through
 * a linked folder (`~/.claude/skills -> ~/R/skills`) is the user's own, and
 * `-f` does not change that. A link there is only unlinked, and nothing
 * there installs fresh, as before. The same rule as uninstall (#1021).
 * `outcome` ends the reason: what was (not) done when it fires.
 */
export async function linkedTargetRefusal(
  target: string,
  scope: "global" | "project",
  outcome = "Nothing was removed or copied.",
): Promise<string | null> {
  const reason = await linkedRemovalRefusal(target, scope, "replace");
  return reason && `${reason} ${outcome}`;
}

/** Each other provider's link path for a `-p all` install of `plan`. */
function otherProviderTargets(
  plan: InstallPlan,
  allProviders: ProviderConfig[] | null | undefined,
): Array<{ provider: ProviderConfig; providerDir: string; path: string }> {
  const out = [];
  for (const provider of allProviders ?? []) {
    if (provider.name === plan.providerName) continue;
    const base = plan.scope === "project" ? provider.project : provider.global;
    const providerDir = resolveProviderPath(base);
    out.push({
      provider,
      providerDir,
      path: join(providerDir, plan.skillName),
    });
  }
  return out;
}

/**
 * The overlap that stops an install of `plan` before anything is removed or
 * copied (#1019), or null. The primary target may not meet the source at
 * all (`blockingTargetOverlap`). With `-p all`, another provider's link path
 * stops it only when it sits inside the source, where a link would be
 * written into the source tree; a provider folder that is the source, or
 * holds it, is skipped by `executeInstallAllProviders` instead (review of
 * #1020, SHOULD-FIX 1).
 */
export async function findInstallBlocker(
  plan: InstallPlan,
  allProviders?: ProviderConfig[] | null,
): Promise<TargetSourceOverlap | null> {
  const primary = await blockingTargetOverlap(plan.sourceDir, plan.targetDir);
  if (primary) return primary;
  for (const other of otherProviderTargets(plan, allProviders)) {
    const o = await blockingTargetOverlap(plan.sourceDir, other.path);
    if (o?.relation === "target-inside-source") return { ...o, linkPath: true };
  }
  return null;
}

/** Whether `path` is a link whose destination cannot be reached. */
async function isDanglingLink(path: string): Promise<boolean> {
  const entry = await lstat(path).catch(() => null);
  if (!entry?.isSymbolicLink()) return false;
  return stat(path).then(
    () => false,
    () => true,
  );
}

export async function executeInstall(
  plan: InstallPlan,
): Promise<InstallResult> {
  return installAndLink(plan, async () => {});
}

// The install under way, so a signal can stop it cleanly (#1082).
let interrupted = false;
let npmInstall: ChildProcess | undefined;
let installing: Promise<unknown> = Promise.resolve();

/**
 * For a command's SIGINT/SIGTERM/SIGHUP handler: stop the install under way and
 * wait until it has removed its unfinished copy. A swap already begun is
 * finished or undone, and no later install starts. The process must exit after
 * this.
 */
export async function interruptInstall(): Promise<void> {
  interrupted = true;
  npmInstall?.kill("SIGKILL");
  await installing.catch(() => {});
}

function stopIfInterrupted(): void {
  if (interrupted) throw new Error("Interrupted");
}

/**
 * Install `plan`, then run `link` (the `-p all` links). What is at the target
 * stays in place until the new copy is complete beside it, and comes back if
 * the swap or `link` fails (#1082). A fresh install is written straight to
 * the target.
 */
function installAndLink(
  plan: InstallPlan,
  link: () => Promise<void>,
): Promise<InstallResult> {
  const run = stageAndSwap(plan, link);
  installing = run;
  return run;
}

async function stageAndSwap(
  plan: InstallPlan,
  link: () => Promise<void>,
): Promise<InstallResult> {
  stopIfInterrupted();
  // Refuse a SKILL.md that links out of the source folder before anything
  // is removed or copied (#869).
  const outside = await skillMdOutside(join(plan.sourceDir, SKILL_MD));
  if (outside) throw new SkillMdOutsideFolderError(outside);
  // And a target that is the source, holds it or sits in it (#1019).
  const blocker = await blockingTargetOverlap(plan.sourceDir, plan.targetDir);
  if (blocker) throw new TargetIsSourceError(blocker);
  // And a real folder reached through a linked folder, -f or not (#1024).
  const linked = await linkedTargetRefusal(plan.targetDir, plan.scope);
  if (linked) throw new Error(linked);
  // A link there that leads nowhere is unlinked, never followed, -f or not,
  // as a live one is. Taken for a missing target, it met the copy (#1027).
  const existing = await lstat(plan.targetDir).catch(() => null);
  // Without force, a folder there is not known to be this skill (its SKILL.md
  // has another name, or there is none): the new files go over its own.
  const merging = !plan.force && existing?.isDirectory() === true;
  const replacing =
    merging ||
    (existing !== null &&
      (plan.force || (await isDanglingLink(plan.targetDir))));
  if (!replacing) {
    const result = await writeInstall(plan, plan.targetDir, false);
    await link();
    return result;
  }

  // In the same folder, so the swap below is two renames.
  const stagedDir = `${plan.targetDir}.installing-${Date.now()}`;
  try {
    if (merging) await copyFolderAsIs(plan.targetDir, stagedDir);
    const result = await writeInstall(plan, stagedDir, true);
    stopIfInterrupted();
    const warning = await replaceFolder(
      plan.targetDir,
      "install-backup",
      async () => {
        await rename(stagedDir, plan.targetDir);
        await link();
      },
    );
    return warning ? { ...result, warning } : result;
  } catch (err) {
    // Gone already when the swap was made and undone.
    await removeFolder(stagedDir).catch((cleanupErr: unknown) => {
      debug(`install: could not remove ${stagedDir}: ${cleanupErr}`);
    });
    throw err;
  }
}

/**
 * Write the complete copy of `plan` to `dir`: the target itself, or a folder
 * beside it when the copy there is being replaced (`replacing`).
 */
async function writeInstall(
  plan: InstallPlan,
  dir: string,
  replacing: boolean,
): Promise<InstallResult> {
  const sourceStr = plan.source.isLocal
    ? `local:${plan.source.localPath}`
    : `github:${plan.source.owner}/${plan.source.repo}${plan.source.ref ? `#${plan.source.ref}` : ""}${plan.source.subpath ? `:${plan.source.subpath}` : ""}`;

  // Use sourceDir (may be a subdirectory of tempDir for multi-skill repos)
  const installSource = plan.sourceDir;

  // Copy source to target (always copy since sourceDir may be a subdirectory).
  // Links out of the skill are left out and named (#1019).
  let linksDropped: DroppedLink[];
  try {
    linksDropped = await copySkillTree(installSource, dir);
  } catch (cpErr: unknown) {
    const msg = cpErr instanceof Error ? cpErr.message : String(cpErr);
    throw new Error(`Failed to install: ${msg}`, { cause: cpErr });
  }

  // Remove .git from the installed copy (a repo-root skill). A target that is
  // a link (a linked skill folder is copied as that link) is the source
  // folder: nothing is removed through it (#1019).
  const targetIsLink = await lstat(dir).then(
    (info) => info.isSymbolicLink(),
    () => true,
  );
  if (!targetIsLink) {
    try {
      await rm(join(dir, ".git"), { recursive: true, force: true });
    } catch {
      // .git might not exist, that's fine
    }
  }

  debug(`install: copied files to ${dir}`);

  // Verify SKILL.md at target, read bound to the copy: a source swapped for
  // an outside link after the check above copies as that link, and is
  // refused here and removed before anything runs in it (#869).
  let content: string | null;
  try {
    content = await readSourceSkillMd(join(dir, SKILL_MD));
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
  if (content === null) {
    throw new Error(
      "Installation verification failed: SKILL.md not found at target",
    );
  }

  // A skill without its own licence file gets its source repo's (#1014).
  // The preview's read, when one ran, so the bytes written are those it
  // scanned.
  const lookup =
    plan.license ??
    (await readSourceLicense(
      plan.sourceDir,
      plan.source.isLocal ? undefined : plan.tempDir,
    ));
  const licenseCarried = await carryLicense(dir, lookup.license);

  await installScriptDependencies(
    dir,
    undefined,
    replacing ? "Kept the installed copy:" : undefined,
  );
  const fm = parseFrontmatter(content);

  return {
    success: true,
    path: plan.targetDir,
    name: fm.name || plan.skillName,
    version: resolveVersion(fm),
    provider: plan.providerLabel,
    source: sourceStr,
    ...(licenseCarried ? { licenseCarried } : {}),
    ...(lookup.refused ? { licenseNotCarried: lookup.refused } : {}),
    ...(linksDropped.length > 0 ? { linksDropped } : {}),
  };
}

/**
 * Link the installed copy of `plan` into every other provider of a `-p all`
 * install. Returns the providers left alone because they hold the source.
 */
async function linkOtherProviders(
  plan: InstallPlan,
  allProviders: ProviderConfig[],
): Promise<SkippedProvider[]> {
  const providersSkipped: SkippedProvider[] = [];
  for (const {
    provider,
    providerDir,
    path: targetPath,
  } of otherProviderTargets(plan, allProviders)) {
    // A provider folder that is the source, or holds it, already has the
    // skill: nothing is removed or linked there (#1019). Nor is a link that
    // already leads to the source: it may be the user's own (#1021 item 1).
    const overlap = await findTargetSourceOverlap(plan.sourceDir, targetPath);
    if (overlap) {
      providersSkipped.push({
        provider: provider.name,
        label: provider.label,
        path: targetPath,
        relation: overlap.relation,
        ...(overlap.via === "followed" ? { via: overlap.via } : {}),
      });
      debug(
        `install: skipping ${targetPath} — ${describeTargetSourceOverlap(overlap)}`,
      );
      continue;
    }

    // Ensure parent directory exists
    await mkdir(providerDir, { recursive: true });

    // Remove existing symlink, or warn and skip if it's a real directory
    try {
      const stats = await lstat(targetPath);
      if (stats.isSymbolicLink()) {
        await rm(targetPath);
      } else {
        debug(
          `install: skipping ${targetPath} — existing non-symlink directory`,
        );
        continue;
      }
    } catch {
      // doesn't exist — fine
    }

    // Create relative symlink pointing to the primary install location,
    // from where the link really lands: a linked provider folder
    // (`.claude/skills -> ../skills`) is elsewhere than its path (#1021 item 6).
    const linkAt = await realEntryPath(targetPath);
    const relTarget = relative(
      dirname(linkAt),
      await realEntryPath(plan.targetDir),
    );
    await createDirSymlink(relTarget, linkAt);
    debug(`install: symlinked ${targetPath} -> ${relTarget}`);
  }
  return providersSkipped;
}

export async function executeInstallAllProviders(
  plan: InstallPlan,
  allProviders: ProviderConfig[],
): Promise<InstallResult> {
  // Checked before the primary install removes or copies anything (#1019).
  const blocker = await findInstallBlocker(plan, allProviders);
  if (blocker) throw new TargetIsSourceError(blocker);

  // Install to the "agents" provider as primary (the canonical location),
  // then create symlinks in all other enabled providers.
  let providersSkipped: SkippedProvider[] = [];
  const primaryResult = await installAndLink(plan, async () => {
    providersSkipped = await linkOtherProviders(plan, allProviders);
  });
  if (providersSkipped.length > 0)
    primaryResult.providersSkipped = providersSkipped;

  // Update result to indicate all-providers install
  primaryResult.provider = `All (${allProviders.map((p) => p.label).join(", ")})`;
  return primaryResult;
}

export async function cleanupTemp(tempDir: string): Promise<void> {
  try {
    await rm(tempDir, { recursive: true, force: true });
  } catch {
    // best effort
  }
}
