/**
 * Environment health checks for `asm doctor`.
 *
 * Each check is a pure async function returning a CheckResult.
 * All independent checks run in parallel via Promise.allSettled.
 */

import { execFile } from "child_process";
import { promisify } from "util";
import {
  access,
  lstat,
  readFile,
  readdir,
  readlink,
  realpath,
  writeFile,
  rm,
  stat,
} from "fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "path";
import { homedir } from "os";
import { constants as fsConstants, type Stats } from "fs";
import {
  loadConfig,
  getConfigPath,
  getLockPath,
  legacyGlobalDir,
  legacyGlobalTemplate,
  partitionByAgentHome,
  resolveProviderPath,
} from "./config";
import { readLock } from "./utils/lock";
import { absolutePathEnv } from "./utils/spawn";
import { REGISTRY_INDEX_URL } from "./registry";
import { buildShadowingReport } from "./utils/path-shadowing";
import type { AppConfig, LockFile, ProviderConfig } from "./utils/types";
import { errorMessage } from "./utils/errors";
import { stringifyForOutput, stripControlBytes } from "./utils/control-chars";

const execFileAsync = promisify(execFile);

// ─── Types ──────────────────────────────────────────────────────────────────

export type CheckStatus = "pass" | "warn" | "fail";

export interface CheckResult {
  name: string;
  status: CheckStatus;
  message: string;
  fix?: string;
  /**
   * Shell commands for the fix, one per entry, each runnable as printed
   * (POSIX sh; PowerShell on Windows). Never prose: that goes in `notes`.
   * `--json` and `--machine` print both arrays under these names.
   */
  commands?: string[];
  /** Prose lines about the fix, shown after the commands. Never a command. */
  notes?: string[];
}

export interface DoctorReport {
  checks: CheckResult[];
  passed: number;
  warnings: number;
  failures: number;
}

/** @internal — injectable exec override for testing check functions. */
export interface _DoctorExecOverrides {
  execFn?: typeof execFileAsync;
}

// ─── Individual Checks ──────────────────────────────────────────────────────

export async function checkGitAvailable(
  _overrides?: _DoctorExecOverrides,
): Promise<CheckResult> {
  const exec = _overrides?.execFn ?? execFileAsync;
  try {
    const { stdout } = await exec("git", ["--version"], {
      timeout: 5_000,
      env: absolutePathEnv(),
    });
    const version = stdout.trim().replace("git version ", "");
    return { name: "Git available", status: "pass", message: version };
  } catch {
    return {
      name: "Git available",
      status: "fail",
      message: "git not found",
      fix: "Install git: https://git-scm.com/downloads",
    };
  }
}

export async function checkGitVersion(
  _overrides?: _DoctorExecOverrides,
): Promise<CheckResult> {
  const exec = _overrides?.execFn ?? execFileAsync;
  try {
    const { stdout } = await exec("git", ["--version"], {
      timeout: 5_000,
      env: absolutePathEnv(),
    });
    const match = stdout.match(/(\d+)\.(\d+)/);
    if (!match) {
      return {
        name: "Git version",
        status: "warn",
        message: "Could not parse git version",
        fix: "Upgrade git: https://git-scm.com/downloads",
      };
    }
    const major = parseInt(match[1], 10);
    const minor = parseInt(match[2], 10);
    if (major > 2 || (major === 2 && minor >= 28)) {
      return {
        name: "Git version",
        status: "pass",
        message: `${major}.${minor} (>= 2.28)`,
      };
    }
    if (major === 2 && minor >= 20) {
      // `asm outdated`'s folder-level check runs
      // `git fetch --filter=blob:none --end-of-options`, which a fresh repo
      // rejects before git 2.28; older git falls back to commit comparison.
      return {
        name: "Git version",
        status: "warn",
        message: `${major}.${minor} — folder-level outdated checks need git >= 2.28; older git falls back to commit comparison`,
        fix: "Upgrade git to 2.28 or newer: https://git-scm.com/downloads",
      };
    }
    return {
      name: "Git version",
      status: "fail",
      message: `${major}.${minor} (requires >= 2.20)`,
      fix: "Upgrade git: https://git-scm.com/downloads",
    };
  } catch {
    // Gracefully skip when git is not available — checkGitAvailable
    // already reports a failure for missing git, so avoid a duplicate.
    return {
      name: "Git version",
      status: "pass",
      message: "Skipped — git not available",
    };
  }
}

export async function checkGhAvailable(
  _overrides?: _DoctorExecOverrides,
): Promise<CheckResult> {
  const exec = _overrides?.execFn ?? execFileAsync;
  try {
    const { stdout } = await exec("gh", ["--version"], {
      timeout: 5_000,
      env: absolutePathEnv(),
    });
    const firstLine = stdout.trim().split("\n")[0];
    const match = firstLine.match(/(\d+\.\d+\.\d+)/);
    const version = match ? match[1] : firstLine;
    return { name: "GitHub CLI available", status: "pass", message: version };
  } catch {
    return {
      name: "GitHub CLI available",
      status: "fail",
      message: "gh not found",
      fix: "Install GitHub CLI: https://cli.github.com",
    };
  }
}

export async function checkGhAuthenticated(
  _overrides?: _DoctorExecOverrides,
): Promise<CheckResult> {
  const exec = _overrides?.execFn ?? execFileAsync;
  try {
    const { stdout } = await exec("gh", ["auth", "status"], {
      timeout: 10_000,
      env: absolutePathEnv(),
    });
    // Extract username without leaking token.
    // NOTE: This regex is fragile — the `gh auth status` output format varies
    // across gh CLI versions (e.g. 2.x vs 3.x). If it breaks, consider using
    // `gh api user --jq .login` or `gh auth status --show-token` instead.
    const userMatch = stdout.match(/Logged in to .+ account (\S+)/);
    const user = userMatch ? userMatch[1] : "authenticated";
    return {
      name: "GitHub CLI authenticated",
      status: "pass",
      message: user,
    };
  } catch (err) {
    // gh auth status outputs to stderr on failure
    const rawStderr = (err as { stderr?: unknown } | null)?.stderr;
    const stderr = typeof rawStderr === "string" ? rawStderr : "";
    const userMatch = stderr.match(/Logged in to .+ account (\S+)/);
    if (userMatch) {
      return {
        name: "GitHub CLI authenticated",
        status: "pass",
        message: userMatch[1],
      };
    }
    return {
      name: "GitHub CLI authenticated",
      status: "fail",
      message: "Not authenticated",
      fix: "Run: gh auth login",
    };
  }
}

export async function checkNodeVersion(
  _overrides?: _DoctorExecOverrides,
): Promise<CheckResult> {
  const exec = _overrides?.execFn ?? execFileAsync;
  try {
    const { stdout } = await exec("node", ["--version"], {
      timeout: 5_000,
    });
    const version = stdout.trim().replace(/^v/, "");
    const major = parseInt(version.split(".")[0], 10);
    if (major >= 22) {
      return {
        name: "Node.js version",
        status: "pass",
        message: version,
      };
    }
    return {
      name: "Node.js version",
      status: "fail",
      message: `${version} (requires >= 22.0)`,
      fix: "Upgrade Node.js: https://nodejs.org",
    };
  } catch {
    return {
      name: "Node.js version",
      status: "fail",
      message: "node not found",
      fix: "Install Node.js >= 22: https://nodejs.org",
    };
  }
}

/** Check if a directory path is writable. Non-existent dirs count as writable (can be created). */
async function isWritableDir(
  path: string,
): Promise<{ writable: boolean; exists: boolean }> {
  try {
    const testFile = join(path, ".asm-doctor-write-test");
    await writeFile(testFile, "test", "utf-8");
    await rm(testFile);
    return { writable: true, exists: true };
  } catch {
    // Could not write — check if dir exists at all
  }
  try {
    await access(path, fsConstants.W_OK);
    return { writable: true, exists: true };
  } catch {
    // Not writable via access check
  }
  try {
    await access(path, fsConstants.F_OK);
    return { writable: false, exists: true };
  } catch {
    // Doesn't exist — count as writable (can be created later)
    return { writable: true, exists: false };
  }
}

export async function checkAgentDirsWritable(
  config: AppConfig,
): Promise<CheckResult> {
  const enabledProviders = config.providers.filter((p) => p.enabled);
  let writable = 0;
  let total = 0;

  for (const provider of enabledProviders) {
    const dir = resolveProviderPath(provider.global);
    total++;
    const result = await isWritableDir(dir);
    if (result.writable) {
      writable++;
    }
  }

  if (writable === total) {
    return {
      name: "Agent directories writable",
      status: "pass",
      message: `${writable}/${total} providers`,
    };
  }

  const unwritable = total - writable;
  return {
    name: "Agent directories writable",
    status: "warn",
    message: `${writable}/${total} providers (${unwritable} not writable)`,
    fix: "Fix permissions on agent skill directories",
  };
}

/**
 * List which enabled providers have their agent installed (agent home
 * exists) and which do not; `-p all` installs only to the detected ones
 * (#908).
 */
export async function checkAgentsDetected(
  config: AppConfig,
): Promise<CheckResult> {
  const enabled = config.providers.filter((p) => p.enabled);
  const { detected, absent } = await partitionByAgentHome(enabled);
  const list = (ps: typeof enabled) =>
    ps.length > 0 ? ps.map((p) => p.name).join(", ") : "none";
  const message = `${detected.length}/${enabled.length} enabled providers detected: ${list(detected)}; absent: ${list(absent)}`;
  if (absent.length === 0) {
    return { name: "Agents detected", status: "pass", message };
  }
  return {
    name: "Agents detected",
    status: "warn",
    message,
    fix: "Run: asm config edit and set enabled: false for absent providers (-p all already skips them)",
  };
}

export async function checkConfigValid(): Promise<CheckResult> {
  const configPath = getConfigPath();
  try {
    const raw = await readFile(configPath, "utf-8");
    const parsed = JSON.parse(raw);

    // Check for required structure
    const missingFields: string[] = [];
    if (parsed.version === undefined) missingFields.push("version");
    if (!Array.isArray(parsed.providers)) missingFields.push("providers");

    if (missingFields.length > 0) {
      return {
        name: "Config file valid",
        status: "fail",
        message: `Missing required fields: ${missingFields.join(", ")}`,
        fix: "Run: asm init",
      };
    }

    return {
      name: "Config file valid",
      status: "pass",
      message: "OK",
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") {
      return {
        name: "Config file valid",
        status: "pass",
        message: "No config file (using defaults)",
      };
    }
    return {
      name: "Config file valid",
      status: "fail",
      message: "Corrupted or unreadable config",
      fix: "Run: asm init, or delete corrupted config",
    };
  }
}

export async function checkLockFileIntegrity(): Promise<CheckResult> {
  const lockPath = getLockPath();
  try {
    const raw = await readFile(lockPath, "utf-8");
    const parsed = JSON.parse(raw);

    if (parsed.version !== 1 || typeof parsed.skills !== "object") {
      return {
        name: "Lock file integrity",
        status: "fail",
        message: "Invalid lock file schema",
        fix: "Run: asm install to regenerate",
      };
    }

    const skills = parsed.skills as Record<string, unknown>;
    const entries = Object.entries(skills);
    const requiredFields = ["source", "installedAt", "provider"];
    const invalid: string[] = [];

    for (const [name, entry] of entries) {
      if (typeof entry !== "object" || entry === null) {
        invalid.push(name);
        continue;
      }
      const e = entry as Record<string, unknown>;
      for (const field of requiredFields) {
        if (!e[field]) {
          invalid.push(name);
          break;
        }
      }
    }

    if (invalid.length > 0) {
      return {
        name: "Lock file integrity",
        status: "warn",
        message: `${entries.length} skills tracked, ${invalid.length} with missing fields`,
        fix: "Run: asm install to regenerate",
      };
    }

    return {
      name: "Lock file integrity",
      status: "pass",
      message: `${entries.length} skills tracked`,
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") {
      return {
        name: "Lock file integrity",
        status: "pass",
        message: "No lock file (first-time user)",
      };
    }
    return {
      name: "Lock file integrity",
      status: "fail",
      message: "Corrupted lock file",
      fix: "Run: asm install to regenerate",
    };
  }
}

export async function checkRegistryReachable(): Promise<CheckResult> {
  try {
    const response = await fetch(REGISTRY_INDEX_URL, {
      method: "HEAD",
      signal: AbortSignal.timeout(5_000),
    });
    if (response.ok) {
      return {
        name: "Registry reachable",
        status: "pass",
        message: "OK",
      };
    }
    return {
      name: "Registry reachable",
      status: "fail",
      message: `HTTP ${response.status}`,
      fix: "Check network connection or proxy settings",
    };
  } catch {
    return {
      name: "Registry reachable",
      status: "fail",
      message: "Network error",
      fix: "Check network connection or proxy settings",
    };
  }
}

export async function checkInstalledSkillsIntact(
  config: AppConfig,
  lock: LockFile,
): Promise<CheckResult> {
  const entries = Object.entries(lock.skills);
  if (entries.length === 0) {
    return {
      name: "Installed skills intact",
      status: "pass",
      message: "No skills in lock file",
    };
  }

  const missing: string[] = [];

  for (const [name, entry] of entries) {
    // Find the provider config
    const provider = config.providers.find((p) => p.name === entry.provider);
    if (!provider) {
      missing.push(name);
      continue;
    }

    // A skill still in the provider's legacy folder (#770) is installed;
    // the "Legacy skill folders" check reports where it is.
    const dirs = [
      resolveProviderPath(provider.global),
      legacyGlobalDir(provider),
    ];
    let found = false;
    for (const dir of dirs) {
      if (!dir) continue;
      try {
        if ((await stat(join(dir, name))).isDirectory()) found = true;
      } catch {
        // not here
      }
      if (found) break;
    }
    if (!found) missing.push(name);
  }

  if (missing.length === 0) {
    return {
      name: "Installed skills intact",
      status: "pass",
      message: `${entries.length} skills verified`,
    };
  }

  const first = missing[0];
  const extra = missing.length > 1 ? ` (+${missing.length - 1} more)` : "";
  return {
    name: "Installed skills intact",
    status: "fail",
    message: `Missing: ${first}${extra}`,
    fix: `Run: asm update ${first}`,
  };
}

export async function checkNoOrphanedSkills(
  config: AppConfig,
  lock: LockFile,
): Promise<CheckResult> {
  const lockedNames = new Set(Object.keys(lock.skills));
  const orphaned: string[] = [];

  for (const provider of config.providers.filter((p) => p.enabled)) {
    const dir = resolveProviderPath(provider.global);
    try {
      const entries = await readdir(dir);
      for (const entry of entries) {
        // Only count directories (skills)
        try {
          const s = await stat(join(dir, entry));
          if (s.isDirectory() && !lockedNames.has(entry)) {
            orphaned.push(entry);
          }
        } catch {
          // skip
        }
      }
    } catch {
      // Directory doesn't exist — no orphans possible
    }
  }

  if (orphaned.length === 0) {
    return {
      name: "No orphaned skills",
      status: "pass",
      message: "OK",
    };
  }

  return {
    name: "No orphaned skills",
    status: "warn",
    message: `${orphaned.length} skill(s) without lock entries`,
    fix: "Run: asm list to review",
  };
}

export async function checkDiskSpace(
  _overrides?: _DoctorExecOverrides,
): Promise<CheckResult> {
  const exec = _overrides?.execFn ?? execFileAsync;
  try {
    // Use df -Pk (POSIX mode) to standardize output across Linux distros.
    // -P forces single-line-per-filesystem and a consistent column layout:
    //   Filesystem 1024-blocks Used Available Capacity Mounted-on
    // This avoids issues with varying column indices or wrapped lines.
    const { stdout } = await exec("df", ["-Pk", homedir()], {
      timeout: 5_000,
    });
    const lines = stdout.trim().split("\n");
    if (lines.length < 2) {
      return {
        name: "Disk space",
        status: "warn",
        message: "Could not parse df output",
      };
    }
    // POSIX df -Pk: available is always the 4th column (index 3)
    const parts = lines[1].split(/\s+/);
    const availableKB = parseInt(parts[3], 10);

    if (isNaN(availableKB)) {
      return {
        name: "Disk space",
        status: "warn",
        message: "Could not parse available space",
      };
    }

    const availableMB = availableKB / 1024;
    const availableGB = availableMB / 1024;

    if (availableMB > 100) {
      const display =
        availableGB >= 1
          ? `${availableGB.toFixed(1)} GB free`
          : `${Math.round(availableMB)} MB free`;
      return {
        name: "Disk space",
        status: "pass",
        message: `OK (${display})`,
      };
    }

    return {
      name: "Disk space",
      status: "fail",
      message: `${Math.round(availableMB)} MB free (requires > 100 MB)`,
      fix: "Free disk space in home directory",
    };
  } catch {
    return {
      name: "Disk space",
      status: "warn",
      message: "Could not check disk space",
    };
  }
}

export async function checkNoPathShadowing(): Promise<CheckResult> {
  try {
    const report = await buildShadowingReport();
    if (report.shadowed.length === 0) {
      if (!report.resolved) {
        return {
          name: "No PATH shadowing",
          status: "pass",
          message: "asm not yet on PATH",
        };
      }
      return {
        name: "No PATH shadowing",
        status: "pass",
        message: `single install at ${report.resolved.path}`,
      };
    }

    const resolved = report.resolved!;
    const firstShadow = report.shadowed[0].path;
    const extra =
      report.shadowed.length > 1
        ? ` (+${report.shadowed.length - 1} more)`
        : "";
    return {
      name: "No PATH shadowing",
      status: "warn",
      message: `resolved ${resolved.path}, shadowed ${firstShadow}${extra}`,
      fix: `Remove the shadowed install at ${firstShadow} (e.g. \`npm uninstall -g agent-skill-manager\`) and keep ${resolved.path}.`,
    };
  } catch (err) {
    return {
      name: "No PATH shadowing",
      status: "warn",
      message: `Could not scan PATH: ${errorMessage(err)}`,
    };
  }
}

// ─── Legacy provider folders (#770) ────────────────────────────────────────

/** `text` as one POSIX shell word. */
function shQuote(text: string): string {
  return `'${text.replace(/'/g, "'\\''")}'`;
}

/** `text` as one PowerShell single-quoted string. */
function psQuote(text: string): string {
  return `'${text.replace(/'/g, "''")}'`;
}

/**
 * Global folders an agent reads besides its own, keyed by provider name
 * (Pi also loads `~/.agents/skills`). A legacy link into one of them needs
 * no new link: the agent already reads its target.
 */
const ALSO_READ_GLOBAL: Readonly<Record<string, readonly string[]>> = {
  pi: ["~/.agents/skills"],
};

type LegacyEntry =
  | { name: string; kind: "folder" }
  | { name: string; kind: "link"; target: string }
  | { name: string; kind: "covered-link"; target: string; via: string }
  | { name: string; kind: "broken-link" }
  | {
      name: string;
      kind: "duplicate";
      /**
       * Where the agent's entry leads, when it is a link and a later run would
       * put this entry under its name (not a broken or covered link).
       */
      linkTo?: string;
      /** The links that still lead into this entry. */
      neededBy?: string[];
    }
  | {
      name: string;
      kind: "blocked";
      is: string;
      remove: string;
      /** The agent does load its entry. */
      loaded?: true;
    }
  | { name: string; kind: "waiting"; why: string }
  /** A link that is not an entry here (`name` is its path) and leads into one. */
  | { name: string; kind: "inner-link"; why: string };

/** What a path that exists is, as a noun. */
function pathNoun(info: Stats): string {
  if (info.isDirectory()) return "folder";
  if (info.isFile()) return "file";
  return info.isFIFO() ? "FIFO" : "special file";
}

/** The code of a filesystem error that is not "there is nothing here". */
function unreadableCode(err: unknown): string | null {
  const code = (err as NodeJS.ErrnoException | null)?.code ?? "unknown error";
  return code === "ENOENT" || code === "ENOTDIR" ? null : code;
}

/**
 * The entries of `legacy` that the agent does not read, or the error code
 * when the folder exists and cannot be read.
 */
async function readLegacyEntries(
  legacy: string,
  current: string,
  alsoRead: readonly string[],
): Promise<LegacyEntry[] | { unreadable: string }> {
  const covered = new Map<string, string>();
  for (const template of alsoRead) {
    const real = await realpath(resolveProviderPath(template)).catch(
      () => null,
    );
    if (real) covered.set(real, template);
  }
  let names: string[];
  try {
    names = (await readdir(legacy)).filter((n) => !n.startsWith(".")).sort();
  } catch (err) {
    const code = unreadableCode(err);
    return code ? { unreadable: code } : [];
  }
  const entries: LegacyEntry[] = [];
  for (const name of names) {
    const from = join(legacy, name);
    let info;
    try {
      info = await lstat(from);
    } catch (err) {
      const code = unreadableCode(err);
      if (code) return { unreadable: code };
      continue;
    }
    if (!info.isDirectory() && !info.isSymbolicLink()) continue;
    const to = join(current, name);
    const entry = await lstat(to).catch(() => null);
    if (entry) {
      // The same entry under both names (one folder links to the other, or
      // the agent's entry links here): the agent reads it, and deleting it
      // here would delete the only copy.
      const [a, b] = await Promise.all(
        [from, to].map((p) => realpath(p).catch(() => null)),
      );
      if (a !== null && a === b) continue;
      // The agent's entry is a link that leads nowhere, or leads to or is
      // something other than a folder: this may be the only copy, so it is
      // never called a duplicate to delete.
      const isLink = entry.isSymbolicLink();
      const found = b === null ? null : await stat(to).catch(() => null);
      if (a !== null && b === null) {
        entries.push({
          name,
          kind: "blocked",
          is: "a broken link",
          remove: "link",
        });
      } else if (a !== null && found && !found.isDirectory()) {
        const noun = pathNoun(found);
        entries.push({
          name,
          kind: "blocked",
          is: `a ${isLink ? "link to a " : ""}${noun}, not a skill folder`,
          remove: isLink ? "link" : noun,
        });
      } else {
        const comesBack =
          a !== null && !(info.isSymbolicLink() && covered.has(dirname(a)));
        entries.push({
          name,
          kind: "duplicate",
          ...(isLink && b !== null && comesBack ? { linkTo: b } : {}),
        });
      }
    } else if (!info.isSymbolicLink()) {
      entries.push({ name, kind: "folder" });
    } else {
      const target = await realpath(from).catch(() => null);
      const via = target ? covered.get(dirname(target)) : undefined;
      entries.push(
        !target
          ? { name, kind: "broken-link" }
          : via
            ? { name, kind: "covered-link", target, via }
            : { name, kind: "link", target },
      );
    }
  }
  return settleSiblingLinks(entries, legacy, current);
}

/** The paths below `folder` of the links in it, at any depth. */
async function linksBelow(folder: string): Promise<string[]> {
  const found = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const links: string[] = [];
  for (const e of found) {
    if (e.isSymbolicLink()) links.push(e.name);
    if (!e.isDirectory()) continue;
    for (const below of await linksBelow(join(folder, e.name))) {
      links.push(join(e.name, below));
    }
  }
  return links.sort();
}

/**
 * Every path that following the link at `path` (in a real folder) passes
 * through, `path` first; none when it leads nowhere (links in a loop would be
 * followed forever). The path may lead through several links.
 */
async function pathsOn(path: string): Promise<string[]> {
  const passed: string[] = [];
  const leads = await stat(path).catch(() => null);
  if (leads === null) return passed;
  let at = dirname(path);
  const rest = [basename(path)];
  while (rest.length > 0) {
    const next = join(at, rest.shift()!);
    passed.push(next);
    const link = await readlink(next).catch(() => null);
    if (link === null) {
      at = next;
      continue;
    }
    if (isAbsolute(link)) at = parse(link).root;
    rest.unshift(...link.slice(isAbsolute(link) ? at.length : 0).split(sep));
  }
  return passed;
}

/** The entries of `folder` (a real path) that `pathsOn(path)` includes. */
async function entriesOnPath(folder: string, path: string): Promise<string[]> {
  const passed = await pathsOn(path);
  return passed.filter((p) => dirname(p) === folder).map((p) => basename(p));
}

/**
 * `entries` with each link into another entry of `legacy` set by what becomes
 * of that entry, since a link to its old place would break once it is gone:
 * - moved: the link is made last, to where its target will be;
 * - a duplicate, to be deleted: the link is made to the agent's copy, or
 *   waits while that copy lacks the target;
 * - not moved in this run: the link waits for a later one.
 * A later run still follows each link that waits or is blocked, so every entry
 * on its path stays as it is too. A link that is a duplicate only keeps other
 * duplicates from being deleted before the user compares it: its own note may
 * have to wait, so an entry waiting for it could wait forever.
 *
 * A link in the agent's folder, or inside an old skill folder, can need an old
 * entry too. No command makes it again, so it gets a note of its own, and what
 * it leads through stays until the user has followed that. One such link can
 * lead through another, so none is changed before all they need has a copy.
 */
async function settleSiblingLinks(
  entries: LegacyEntry[],
  legacy: string,
  current: string,
): Promise<LegacyEntry[]> {
  // Spares the walk of the agent's folder, which can be large.
  if (entries.length === 0) return entries;
  const legacyReal = await realpath(legacy).catch(() => null);
  if (legacyReal === null) return entries;
  const byName = new Map(entries.map((e) => [e.name, e]));
  // The path below `legacy` of a target at or inside one of the entries, all
  // of which leave that folder, or null.
  const inEntry = (target: string): string | null => {
    const rel = relative(legacyReal, target);
    return byName.has(rel.split(sep)[0]) ? rel : null;
  };
  const siblingAt = (rel: string) => byName.get(rel.split(sep)[0])!;
  const currentReal = await realpath(current).catch(() => current);
  for (const { name, ...e } of entries) {
    if (e.kind !== "duplicate" || !e.linkTo) continue;
    // The agent's entry leads through an entry here or another one of the
    // agent, so it is not a second copy: deleting this one could lose the only
    // one, and moving what the link leads through would break it.
    const passes = await pathsOn(join(currentReal, name));
    const folders = passes.slice(1).map((p) => dirname(p));
    if (folders.includes(legacyReal) || folders.includes(currentReal)) {
      byName.set(name, {
        name,
        kind: "blocked",
        is: `a link to ${e.linkTo}`,
        remove: "link",
        loaded: true,
      });
    }
  }
  const keepPathOf = async (name: string, path = join(legacyReal, name)) => {
    const compared = byName.get(name)?.kind === "duplicate";
    for (const on of new Set(await entriesOnPath(legacyReal, path))) {
      const e = byName.get(on);
      if (!e || on === name) continue;
      if (e.kind === "duplicate") {
        e.neededBy ??= [];
        if (!e.neededBy.includes(name)) e.neededBy.push(name);
      } else if (!compared && e.kind !== "blocked" && e.kind !== "waiting") {
        const why = `${name} leads into it; follow the note for ${name}`;
        byName.set(on, { name: on, kind: "waiting", why });
      }
    }
  };
  for (const e of entries) {
    if (e.kind === "blocked" || e.kind === "duplicate") {
      await keepPathOf(e.name);
    }
  }
  // The first link whose note asks for a change at a path.
  const askedBy = new Map<string, string>();
  const whyWait = async (name: string, target: string, rel: string) => {
    const sibling = siblingAt(rel);
    if (sibling.kind === "folder") return null;
    if (sibling.kind !== "duplicate") {
      return `links into ${sibling.name}, which is not moved yet; follow the note for ${sibling.name}`;
    }
    const gap = await findCopyGap(target, current, rel, inEntry);
    return gap === null ? null : whyGap(name, target, gap);
  };
  const whyGap = (name: string, target: string, gap: CopyGap) => {
    // One step can serve several links; a second copy to one place would
    // end up inside the first.
    const first = askedBy.get(gap.path);
    if (!first) askedBy.set(gap.path, name);
    const step = first ? `follow the note for ${first}` : gap.step;
    return `links to ${target}, ${gap.problem}; ${step}`;
  };
  const inner = await innerLinks(legacyReal, legacy, current, byName, inEntry);
  const toRemove: { path: string; real: string; passes: string[] }[] = [];
  for (const e of byName.values()) {
    if (inner.size === 0 || e.kind !== "blocked" || !e.loaded) continue;
    const real = join(currentReal, e.name);
    toRemove.push({ path: e.name, real, passes: await pathsOn(real) });
  }
  // First everything these links need gets a copy, which changes none of them.
  // Next come those that stand where the old folder has something of its own,
  // then the rest; a link that leads through another one goes before it.
  const all = [...inner.values()];
  const lacksCopy = (l: InnerLink) => l.gap !== null && !inner.has(l.gap.path);
  const inPlace = all.filter((l) => l.old !== null);
  // One that leads straight to its old target while its copy's place still has
  // another of these links: making it again now would change nothing, forever.
  const stuck = new Set<InnerLink>();
  for (const l of all) {
    if (l.gap === null || l.old !== null || lacksCopy(l)) continue;
    const to = resolve(dirname(l.real), await readlink(l.real));
    if (to === l.target) stuck.add(l);
  }
  const first = inPlace.length > 0 ? inPlace : all.filter((l) => !stuck.has(l));
  type Step = { path: string; real: string; passes: string[] };
  const free = (steps: Step[], links: Step[]) =>
    steps.filter(
      (l) => !links.some((o) => o !== l && o.passes.includes(l.real)),
    );
  // A removed link breaks every link through it, also one not in `first`.
  let now: Step[] = all.some(lacksCopy)
    ? all.filter(lacksCopy)
    : [
        ...free(first, [...first, ...toRemove]),
        ...free(toRemove, [...all, ...toRemove]),
      ];
  if (now.length === 0) {
    // Those in `first` wait for links to remove, and these for one that is not
    // in `first`: that one goes before them all.
    now = free(all, [...all, ...toRemove]).filter((l) =>
      toRemove.some((r) => l.passes.includes(r.real)),
    );
  }
  const isNow = new Set(now.map((l) => l.path));
  // No other note may say to remove one of these links.
  for (const l of all) askedBy.set(l.path, l.path);
  for (const l of all) {
    const { path, real, target, gap, old, holder } = l;
    let why = `links to ${target}; `;
    if (!isNow.has(path)) why += `follow the note for ${now[0].path}`;
    else if (lacksCopy(l)) why = whyGap(path, target, gap!);
    else if (old !== null) why += `replace this link with a copy of ${old}`;
    // The copy's place can still have a link that has to wait for this one.
    else why += `make this link again to ${gap === null ? l.copy : target}`;
    byName.set(path, { name: path, kind: "inner-link", why });
    await keepPathOf(path, real);
    // Its own note would move or remove the link, or what replaces it; not so
    // when that is about the agent's entry and comes before this one.
    const held = holder === null ? undefined : byName.get(holder);
    if (held && held.kind !== "waiting" && !isNow.has(held.name)) {
      const into = inEntry(target)!.split(sep)[0];
      const why = `${path} leads into ${into}; follow the note for ${path}`;
      byName.set(held.name, { name: held.name, kind: "waiting", why });
    }
  }
  for (const { path: name, real } of toRemove) {
    const e = byName.get(name)!;
    if (e.kind === "blocked" && !isNow.has(name)) {
      const why = `${join(current, name)} is ${e.is}; follow the note for ${now[0].path}`;
      byName.set(name, { name, kind: "waiting", why });
    }
    await keepPathOf(name, real);
  }
  // A link that waits can make another one wait, so repeat until none does.
  let waits = true;
  while (waits) {
    waits = false;
    for (const e of byName.values()) {
      const rel = e.kind === "link" ? inEntry(e.target) : null;
      if (e.kind !== "link" || rel === null) continue;
      const why = await whyWait(e.name, e.target, rel);
      if (why === null) continue;
      byName.set(e.name, { name: e.name, kind: "waiting", why });
      await keepPathOf(e.name);
      waits = true;
    }
  }
  const settled: LegacyEntry[] = [];
  const last: LegacyEntry[] = [];
  for (const e of byName.values()) {
    const rel = e.kind === "link" ? inEntry(e.target) : null;
    if (e.kind !== "link" || rel === null) {
      settled.push(e);
    } else {
      const to = siblingAt(rel).kind === "folder" ? last : settled;
      to.push({ ...e, target: join(current, rel) });
    }
  }
  return [...settled, ...last];
}

/** A link the commands do not make again and that needs an old entry. */
interface InnerLink {
  path: string;
  /** `path` with its folder resolved. */
  real: string;
  target: string;
  /** Where the agent's own copy of `target` is, or goes. */
  copy: string;
  gap: CopyGap | null;
  /** What the old folder itself has where a link in an agent's skill is. */
  old: string | null;
  /** The old entry whose own note would move or remove the link or `old`. */
  holder: string | null;
  /** Every path the link leads through. */
  passes: string[];
}

/**
 * By path, the links in `current` that end in or lead through one of
 * `entries`, and those inside the skill folders of `legacy` that end in a
 * duplicate other than the one they are in. Left out are those for which
 * nothing is to be done, since the link leads to the agent's copy once its
 * folder is moved. A link with a note of its own as one of `entries` (an old
 * link, or the agent's under the name of one that is not a duplicate) is here
 * only while its target needs a copy; an old one, only when it leads through
 * one of the others.
 */
async function innerLinks(
  legacyReal: string,
  legacy: string,
  current: string,
  entries: ReadonlyMap<string, LegacyEntry>,
  inEntry: (target: string) => string | null,
): Promise<Map<string, InnerLink>> {
  const links = new Map<string, InnerLink>();
  const noted: InnerLink[] = [];
  for (const folder of [current, legacy]) {
    const folderReal = await realpath(folder).catch(() => null);
    if (folderReal === null) continue;
    for (const below of await linksBelow(folderReal)) {
      const top = below.split(sep)[0];
      // The note for a duplicate is only about the old entry, not this link.
      const isEntry =
        top === below &&
        entries.has(top) &&
        entries.get(top)!.kind !== "duplicate";
      const real = join(folderReal, below);
      const path = join(folder, below);
      const target = await realpath(real).catch(() => null);
      if (target === null) continue;
      const passes = await pathsOn(real);
      const link = { path, real, target, passes, old: null, holder: null };
      const rel = inEntry(target);
      if (rel === null) {
        // It leads out of the old folder, maybe through a link there.
        const needs = passes.some(
          (p) => dirname(p) === legacyReal && entries.has(basename(p)),
        );
        if (folder === legacy || isEntry || !needs) continue;
        links.set(path, { ...link, copy: target, gap: null });
        continue;
      }
      const into = rel.split(sep)[0];
      const { kind } = entries.get(into)!;
      if (kind !== "duplicate" && (kind !== "folder" || folder === legacy)) {
        continue;
      }
      if (folder === legacy && top === into) continue;
      const copy = join(current, rel);
      const gap = await findCopyGap(target, current, rel, inEntry);
      if (top === below && (isEntry || folder === legacy)) {
        // A folder is moved, so its content stays.
        if (gap === null || kind === "folder") continue;
        const holder = folder === legacy ? null : top;
        noted.push({ ...link, copy, gap, holder });
        continue;
      }
      const moved = dirname(join(current, below));
      if (gap === null && resolve(moved, await readlink(real)) === copy) {
        continue;
      }
      const same = join(legacyReal, below);
      const old =
        folder === current &&
        top !== below &&
        (await realpath(same).catch(() => null)) === same
          ? same
          : null;
      const holds = folder === legacy || (old && top !== into);
      links.set(path, { ...link, copy, gap, old, holder: holds ? top : null });
    }
  }
  const others = [...links.values()].map((l) => l.real);
  for (const l of noted) {
    if (links.has(l.gap!.path)) continue;
    const through = l.passes.some((p) => others.includes(p));
    if (l.holder !== null || through) links.set(l.path, l);
  }
  return links;
}

type CopyGap = { path: string; problem: string; step: string };

/**
 * Null when `current` has its own copy of `target` at `rel`, else the first
 * path where it does not, and the step to take there. Each part of the path is
 * looked at in turn: a change made below a link would be made where that link
 * leads, and copying only the end of a missing path would leave a folder that
 * looks like a copy and is not.
 */
async function findCopyGap(
  target: string,
  current: string,
  rel: string,
  inEntry: (target: string) => string | null,
): Promise<CopyGap | null> {
  const parts = rel.split(sep);
  for (let i = 1; i <= parts.length; i++) {
    const path = join(current, ...parts.slice(0, i));
    const info = await lstat(path).catch(() => null);
    if (!info) {
      const from = join(target, ...parts.slice(i).map(() => ".."));
      return {
        path,
        problem: `which ${join(current, parts[0])} lacks`,
        step: `copy ${from} to ${path}`,
      };
    }
    const real = await realpath(path).catch(() => null);
    if (real === null || inEntry(real) !== null) {
      const is = real === null ? "broken link" : "link into the old folder";
      return {
        path,
        problem: `but ${path} is a ${is}`,
        step: "remove that link",
      };
    }
    const found = await stat(path);
    const wantFolder = i < parts.length || (await stat(target)).isDirectory();
    if (found.isDirectory() !== wantFolder) {
      return {
        path,
        problem: `but ${path} is a ${pathNoun(found)}`,
        step: "move that away",
      };
    }
  }
  return null;
}

/**
 * The commands that move the entries to `current` without overwriting
 * anything, and the notes about entries that are not moved. A link is made
 * again with its absolute target, since a relative link (as `-p all` makes)
 * would break one folder deeper; on Windows it is a junction, the link type
 * asm itself creates there, and the old link goes only once the new one
 * exists. A link the agent already reads through another folder is only
 * removed (re-linking it would show the skill twice).
 */
function legacyMoveAdvice(
  label: string,
  legacy: string,
  current: string,
  entries: LegacyEntry[],
  currentExists: boolean,
  platform: NodeJS.Platform,
): { commands: string[]; notes: string[] } {
  const win = platform === "win32";
  const q = win ? psQuote : shQuote;
  const lines: string[] = [];
  const notes: string[] = [];
  const removeLink = (from: string) =>
    win ? `(Get-Item -LiteralPath ${q(from)}).Delete()` : `rm ${q(from)}`;
  if (
    !currentExists &&
    entries.some((e) => e.kind === "folder" || e.kind === "link")
  ) {
    lines.push(
      win
        ? `New-Item -ItemType Directory -Force -Path ${q(current)}`
        : `mkdir -p ${q(current)}`,
    );
  }
  for (const e of entries) {
    const from = join(legacy, e.name);
    const to = join(current, e.name);
    switch (e.kind) {
      case "folder":
        lines.push(
          win
            ? `Move-Item -LiteralPath ${q(from)} -Destination ${q(to)}`
            : `mv -n ${q(from)} ${q(current + "/")}`,
        );
        break;
      case "link":
        lines.push(
          win
            ? `New-Item -ItemType Junction -Path ${q(to)} -Target ${q(e.target)}; if ($?) { ${removeLink(from)} }`
            : `ln -s ${q(e.target)} ${q(to)} && rm ${q(from)}`,
        );
        break;
      case "covered-link":
        lines.push(removeLink(from));
        notes.push(
          `${e.name}: links to ${e.target}, which ${label} already reads from ${e.via}; only the old link is removed`,
        );
        break;
      case "broken-link":
        lines.push(removeLink(from));
        notes.push(`${e.name}: a broken link; only the link is removed`);
        break;
      case "blocked":
        notes.push(
          `${e.name}: ${to} is ${e.is}${e.loaded ? "" : `, so ${label} does not load it`}; remove that ${e.remove}, then run asm doctor again`,
        );
        break;
      case "waiting":
      case "inner-link":
        notes.push(`${e.name}: ${e.why}, then run asm doctor again`);
        break;
      case "duplicate":
        notes.push(
          e.neededBy
            ? `${e.name}: already in ${current}; compare the two, but keep ${from} for now, since ${e.neededBy.sort().join(", ")} lead${e.neededBy.length === 1 ? "s" : ""} into it`
            : `${e.name}: already in ${current}; compare the two, then delete ${from}`,
        );
        break;
    }
  }
  return { commands: lines, notes };
}

/**
 * Skills left in a provider's legacy global folder, which the agent does
 * not read (#770: Pi reads ~/.pi/agent/skills, not ~/.pi/skills), with the
 * commands that move them. Nothing is moved here.
 */
export async function checkLegacySkillFolders(
  config: AppConfig,
  platform: NodeJS.Platform = process.platform,
): Promise<CheckResult> {
  const name = "Legacy skill folders";
  const messages: string[] = [];
  const commands: string[] = [];
  const notes: string[] = [];
  let unreadable = false;
  for (const provider of config.providers.filter((p) => p.enabled)) {
    const legacy = legacyGlobalDir(provider);
    if (!legacy) continue;
    const current = resolveProviderPath(provider.global);
    const entries = await readLegacyEntries(
      legacy,
      current,
      ALSO_READ_GLOBAL[provider.name] ?? [],
    );
    if (!Array.isArray(entries)) {
      messages.push(
        `${legacyGlobalTemplate(provider)} cannot be read (${entries.unreadable}), ` +
          `so asm cannot tell whether ${provider.label} skills are left there`,
      );
      unreadable = true;
      continue;
    }
    if (entries.length === 0) continue;
    const currentExists = await stat(current).then(
      (s) => s.isDirectory(),
      () => false,
    );
    const names = entries
      .filter((e) => e.kind !== "inner-link")
      .map((e) => e.name);
    messages.push(
      `${provider.label} does not read ${legacyGlobalTemplate(provider)} as its global folder: ` +
        `${names.length} skill folder${names.length === 1 ? "" : "s"} there ` +
        `(${names.join(", ")})`,
    );
    const advice = legacyMoveAdvice(
      provider.label,
      legacy,
      current,
      entries,
      currentExists,
      platform,
    );
    commands.push(...advice.commands);
    notes.push(...advice.notes);
  }
  if (messages.length === 0) return { name, status: "pass", message: "OK" };
  return {
    name,
    status: "warn",
    message: messages.join("; "),
    fix:
      commands.length > 0
        ? "Move them where the agent reads them with the commands below (nothing is overwritten)"
        : notes.length > 0 || !unreadable
          ? "Nothing to move; see the notes below"
          : "Make the folder readable, then run asm doctor again",
    ...(commands.length > 0 ? { commands } : {}),
    ...(notes.length > 0 ? { notes } : {}),
  };
}

/**
 * Pi reads its skills from `$PI_CODING_AGENT_DIR/skills` when that variable
 * is set (pi `getAgentDir()`). asm keeps its configured path, the same for
 * every shell, and warns when the two differ (#770).
 */
export async function checkPiAgentDir(
  config: AppConfig,
  env: NodeJS.ProcessEnv = process.env,
): Promise<CheckResult> {
  const name = "Pi agent folder";
  const pi: ProviderConfig | undefined = config.providers.find(
    (p) => p.name === "pi" && p.enabled,
  );
  const envDir = env.PI_CODING_AGENT_DIR;
  if (!pi || !envDir) {
    return { name, status: "pass", message: "PI_CODING_AGENT_DIR not set" };
  }
  const expanded =
    envDir === "~"
      ? homedir()
      : envDir.startsWith("~/") || envDir.startsWith("~\\")
        ? join(homedir(), envDir.slice(2))
        : resolve(envDir);
  const piReads = join(expanded, "skills");
  if (resolve(resolveProviderPath(pi.global)) === resolve(piReads)) {
    return { name, status: "pass", message: piReads };
  }
  return {
    name,
    status: "warn",
    message: `PI_CODING_AGENT_DIR is set: Pi reads ${piReads}, asm uses ${pi.global}`,
    fix: `Run: asm config edit and set the pi provider's global to ${piReads}`,
  };
}

// ─── Run All Checks ─────────────────────────────────────────────────────────

export async function runAllChecks(): Promise<DoctorReport> {
  const config = await loadConfig();
  const lock = await readLock();

  // Run independent checks in parallel
  const results = await Promise.allSettled([
    checkGitAvailable(),
    checkGitVersion(),
    checkGhAvailable(),
    checkGhAuthenticated(),
    checkNodeVersion(),
    checkAgentDirsWritable(config),
    checkAgentsDetected(config),
    checkConfigValid(),
    checkLockFileIntegrity(),
    checkRegistryReachable(),
    checkInstalledSkillsIntact(config, lock),
    checkNoOrphanedSkills(config, lock),
    checkLegacySkillFolders(config),
    checkPiAgentDir(config),
    checkDiskSpace(),
    checkNoPathShadowing(),
  ]);

  const checks: CheckResult[] = results.map((r, i) => {
    if (r.status === "fulfilled") return r.value;
    // If a check itself threw, report it as a failure
    const names = [
      "Git available",
      "Git version",
      "GitHub CLI available",
      "GitHub CLI authenticated",
      "Node.js version",
      "Agent directories writable",
      "Agents detected",
      "Config file valid",
      "Lock file integrity",
      "Registry reachable",
      "Installed skills intact",
      "No orphaned skills",
      "Legacy skill folders",
      "Pi agent folder",
      "Disk space",
      "No PATH shadowing",
    ];
    return {
      name: names[i],
      status: "fail" as CheckStatus,
      message: `Check threw: ${r.reason}`,
    };
  });

  const passed = checks.filter((c) => c.status === "pass").length;
  const warnings = checks.filter((c) => c.status === "warn").length;
  const failures = checks.filter((c) => c.status === "fail").length;

  return { checks, passed, warnings, failures };
}

// ─── Formatters ─────────────────────────────────────────────────────────────

const STATUS_ICONS: Record<CheckStatus, string> = {
  pass: "\u2705",
  warn: "\u26A0\uFE0F ",
  fail: "\u274C",
};

export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = ["Checking your environment...", ""];

  for (const check of report.checks) {
    const icon = STATUS_ICONS[check.status];
    const line = `  ${icon} ${check.name}${check.message ? ` (${check.message})` : ""}`;
    // Messages can name lock keys and paths (#830): stripped at render.
    lines.push(stripControlBytes(line));
    if (check.fix && check.status !== "pass") {
      let fixText: string;
      if (check.fix.startsWith("Run: ")) {
        fixText = check.fix;
      } else if (/^[a-z/~]/.test(check.fix)) {
        fixText = `Run: ${check.fix}`;
      } else {
        fixText = `Fix: ${check.fix}`;
      }
      lines.push(`      \u2192 ${stripControlBytes(fixText)}`);
      for (const detail of [
        ...(check.commands ?? []),
        ...(check.notes ?? []),
      ]) {
        lines.push(`        ${stripControlBytes(detail)}`);
      }
    }
  }

  lines.push("");
  lines.push(
    `${report.passed} passed, ${report.warnings} warning${report.warnings !== 1 ? "s" : ""}, ${report.failures} error${report.failures !== 1 ? "s" : ""}`,
  );

  return lines.join("\n");
}

export function formatDoctorJSON(report: DoctorReport): string {
  return stringifyForOutput(
    {
      checks: report.checks.map((c) => ({
        name: c.name,
        status: c.status,
        message: c.message,
        ...(c.fix ? { fix: c.fix } : {}),
        ...(c.commands ? { commands: c.commands } : {}),
        ...(c.notes ? { notes: c.notes } : {}),
      })),
      summary: {
        passed: report.passed,
        warnings: report.warnings,
        failures: report.failures,
      },
    },
    null,
    2,
  );
}

/**
 * @deprecated Superseded by the centralized machine envelope in utils/machine.ts.
 * Retained for backward compatibility with external consumers. Use formatMachineOutput() instead.
 */
export function formatDoctorMachine(report: DoctorReport): string {
  return stringifyForOutput({
    v: 1,
    type: "doctor",
    data: {
      checks: report.checks.map((c) => ({
        name: c.name,
        status: c.status,
        message: c.message,
        ...(c.fix ? { fix: c.fix } : {}),
        ...(c.commands ? { commands: c.commands } : {}),
        ...(c.notes ? { notes: c.notes } : {}),
      })),
      passed: report.passed,
      warnings: report.warnings,
      failures: report.failures,
    },
  });
}
