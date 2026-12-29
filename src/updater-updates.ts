/**
 * Update execution: updateSkill, updateSkills, and formatters.
 * Split from updater.ts (issue #455).
 */
import { execFile } from "child_process";
import { promisify } from "util";
import { getConfigDir, loadConfig } from "./config";
import { resolveProviderPath } from "./config";
import { copySkillTree } from "./utils/fs";
import { errorMessage } from "./utils/errors";
import { replaceFolder } from "./utils/replace-folder";
import {
  carryLicense,
  blockingTargetOverlap,
  describeTargetSourceOverlap,
  linkedTargetRefusal,
  readSourceLicense,
  BothTransportsError,
  formatBothTransportsError,
} from "./installer-core";
import {
  bothTransportsNote,
  GitTransport,
  sourceToRemoteUrls,
} from "./git-transport";
import { writeLockEntry } from "./utils/lock";
import { untrustedRepoGitEnv } from "./utils/spawn";
import type {
  CarriedLicense,
  DroppedLink,
  LockEntry,
  SecurityAuditReport,
  SecurityVerdict,
} from "./utils/types";
import type { UpdateResult } from "./updater-core";
import {
  resolveSourceType,
  shortHash,
  extractOwnerRepo,
  createPinnedGitEnv,
  getUpdateSourceDir,
  resolvedLatestCommits,
  normalizedTargetIdentity,
  checkOutdated,
  poolAll,
  findSkillFoldersByName,
  normalizeSkillPath,
} from "./updater-core";
import { SKILL_MD, skillMdState, type SkillMdState } from "./installer-core";
import { stripControlBytes } from "./security-auditor-scan";
import { readLock } from "./utils/lock";
import {
  auditSkillSecurity,
  describeSecurityHold,
  shellArg,
  type AuditSkillSecurityOptions,
} from "./security-auditor";
import type {
  _CheckOutdatedTestOverrides,
  OutdatedEntry,
  OutdatedSummary,
  UpdateSummary,
} from "./updater-core";
import { isAbsolute, join, relative, sep } from "path";
import { mkdir, rm, access, lstat, readdir } from "fs/promises";
import { debug } from "./logger";
import { ansi } from "./formatter";
import { formatDeprecation, readDeprecation } from "./utils/frontmatter";
import {
  stringifyForOutput,
  stripControlBytesDeep,
  stripControlBytesLine,
} from "./utils/control-chars";

const execFileAsync = promisify(execFile);

export interface _UpdateTestOverrides {
  auditFn?: (
    skillPath: string,
    skillName: string,
    sourceOwner?: string,
    sourceRepo?: string,
    options?: AuditSkillSecurityOptions,
  ) => Promise<
    { verdict: SecurityVerdict } & Partial<
      Pick<
        SecurityAuditReport,
        "verdictReason" | "externalSymlinks" | "codeScans"
      >
    >
  >;
  loadConfigFn?: typeof loadConfig;
  resolveProviderPathFn?: typeof resolveProviderPath;
  writeLockEntryFn?: typeof writeLockEntry;
  skillMdStateFn?: typeof skillMdState;
}

/** @internal — injectable overrides for testing rollbackSkill. */
export interface _RollbackTestOverrides extends _UpdateTestOverrides {
  readLockFn?: typeof readLock;
}

const COMMIT_OID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/**
 * The `asm install` source that reinstalls exactly this skill: the registry
 * name, or the lock source with its ref and skill folder (`#ref:path`), which
 * the lock keeps in separate fields (#809). `null` when `asm install` cannot
 * take the lock source (e.g. `file://`): it must be reinstalled by hand.
 */
export function installSourceOf(
  entry: LockEntry,
  sourceType: ReturnType<typeof resolveSourceType>,
): string | null {
  if (sourceType === "registry" && entry.registryName)
    return entry.registryName;
  const { source, ref, skillPath } = entry;
  if (!source.startsWith("github:")) return null;
  const hashIdx = source.indexOf("#");
  if (hashIdx === -1) {
    return `${source}${ref ? `#${ref}` : ""}${skillPath ? `:${skillPath}` : ""}`;
  }
  // Already `#ref` or `#ref:path`: add the folder only when it is missing.
  const hasPath = source.indexOf(":", hashIdx) !== -1;
  return !hasPath && skillPath ? `${source}:${skillPath}` : source;
}

/**
 * The `asm audit security` source for the incoming update itself: the lock's
 * GitHub repo pinned to `commit` (the one just audited), plus the skill
 * folder. A registry name or `#ref` would audit the installed copy or a
 * moving branch instead (#809). `null` when the lock source is not GitHub.
 */
export function updateAuditSourceOf(
  entry: LockEntry,
  commit: string,
): string | null {
  if (!entry.source.startsWith("github:")) return null;
  const rest = entry.source.slice("github:".length);
  const hashIdx = rest.indexOf("#");
  const head = hashIdx === -1 ? rest : rest.slice(0, hashIdx);
  const frag = hashIdx === -1 ? "" : rest.slice(hashIdx + 1);
  // `owner/repo[:path]` before the `#`, or `ref[:path]` after it.
  const headColon = head.indexOf(":");
  const repo = headColon === -1 ? head : head.slice(0, headColon);
  const fragColon = frag.indexOf(":");
  const sourcePath =
    headColon !== -1
      ? head.slice(headColon + 1)
      : fragColon !== -1
        ? frag.slice(fragColon + 1)
        : "";
  const path = entry.skillPath ?? sourcePath;
  // `asm audit security` checks out a 40-hex commit; otherwise use the ref.
  const pin = /^[0-9a-f]{40}$/i.test(commit) ? commit : entry.ref;
  return `github:${repo}${pin ? `#${pin}` : ""}${path ? `:${path}` : ""}`;
}

const SKILL_MD_PROBLEM: Record<Exclude<SkillMdState, "file">, string> = {
  missing: "",
  directory: " (SKILL.md is a directory)",
  symlink: " (SKILL.md is a symlink, which asm does not follow)",
  other: " (SKILL.md is not a regular file)",
};

/**
 * The first component of the path from `repoDir` to `skillDir`, from the
 * checkout root down to the skill folder itself, that is a symlink; `null`
 * when none is. It walks the very path the swap copies, so a lock
 * `skillPath` that `normalizeSkillPath` would rewrite (e.g. `skills\c9` on
 * POSIX) cannot hide a link. `lstat` on SKILL.md alone would follow a linked
 * folder or parent, and the swap would then install the link itself (#814).
 * A missing component ends the walk (the SKILL.md check reports it); a path
 * outside the checkout and other errors are thrown.
 */
async function symlinkInSkillPath(
  repoDir: string,
  skillDir: string,
): Promise<string | null> {
  const rel = relative(repoDir, skillDir);
  if (rel === "") return null;
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error("the skill path is outside the checkout");
  const parts = rel.split(sep);
  for (let i = 1; i <= parts.length; i++) {
    const sub = parts.slice(0, i);
    try {
      if ((await lstat(join(repoDir, ...sub))).isSymbolicLink())
        return sub.join("/");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") return null;
      throw err;
    }
  }
  return null;
}

/** ` (found skill.md; asm needs SKILL.md)` for a SKILL.md in another case. */
async function caseVariantNote(skillDir: string): Promise<string> {
  const entries = await readdir(skillDir).catch(() => [] as string[]);
  const variant = entries.find(
    (e) => e !== SKILL_MD && e.toLowerCase() === SKILL_MD.toLowerCase(),
  );
  return variant ? ` (found ${variant}; asm needs ${SKILL_MD})` : "";
}

/**
 * Refuse an update whose incoming folder is no skill (#814): a component of
 * its path is a symlink, or its SKILL.md is missing, a directory or a
 * symlink, or the check could not run. `null` when the folder is a skill.
 * Runs before the audit and the swap, so a refused skill keeps its installed
 * copy and its lock entry. The next step names the skill's new folder only
 * when this checkout already shows exactly one SKILL.md with the same
 * frontmatter `name` (no extra network call). Commands are printed bare,
 * never inside quotes, so copying them never expands `$(…)`.
 */
async function refuseInvalidSkillFolder(
  name: string,
  entry: LockEntry,
  repoDir: string,
  skillDir: string,
  commit: string,
  stateFn: typeof skillMdState,
): Promise<UpdateResult | null> {
  const at = shortHash(commit);
  const current = normalizeSkillPath(entry.skillPath);
  let problem: string;
  try {
    const link = await symlinkInSkillPath(repoDir, skillDir);
    if (link !== null) {
      problem = ` (${link} is a symlink, which asm does not follow)`;
    } else {
      const state = await stateFn(skillDir);
      if (state === "file") return null;
      problem =
        state === "missing"
          ? await caseVariantNote(skillDir)
          : SKILL_MD_PROBLEM[state];
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      name,
      status: "failed",
      reason: stripControlBytes(
        `Could not check SKILL.md at ${at}: ${msg}. The installed copy was kept.`,
      ),
    };
  }

  // A folder named SKILL.md is never offered as the new path.
  const moved = (
    await findSkillFoldersByName(
      repoDir,
      name,
      commit.length === 64 ? "sha256" : "sha1",
    )
  ).filter(
    (dir) =>
      dir !== current &&
      dir.slice(dir.lastIndexOf("/") + 1).toLowerCase() !==
        SKILL_MD.toLowerCase(),
  );
  const uninstall = `asm uninstall ${shellArg(name)}`;
  let next = `Run: ${uninstall} — or reinstall it from its new path`;
  if (moved.length === 1) {
    const repoSource = entry.source.split("#")[0];
    const install = installSourceOf(
      { ...entry, source: repoSource, skillPath: moved[0] },
      "github",
    );
    next =
      install !== null
        ? `${next}: asm install ${shellArg(install)}`
        : `${next} ${shellArg(moved[0] || ".")} in ${shellArg(repoSource)}`;
  }
  return {
    name,
    status: "failed",
    reason: stripControlBytes(
      `SKILL.md missing at ${at}: the skill was removed or moved upstream${problem}. ${next}`,
    ),
  };
}

export async function updateSkill(
  name: string,
  entry: LockEntry,
  skipConfirm: boolean,
  _overrides?: _UpdateTestOverrides,
  knownLatestCommit?: string,
  options: { rollback?: boolean; transport?: GitTransport } = {},
): Promise<UpdateResult> {
  const sourceType = resolveSourceType(entry);
  const rollback = options.rollback === true;
  const transport = options.transport ?? new GitTransport();

  // Cannot update local skills
  if (sourceType === "local") {
    return { name, status: "skipped", reason: "Local skill (not updatable)" };
  }

  let pinnedCommit: string | undefined;
  if (knownLatestCommit !== undefined) {
    if (!COMMIT_OID_RE.test(knownLatestCommit)) {
      return { name, status: "failed", reason: "Invalid known commit OID" };
    }
    pinnedCommit = knownLatestCommit.toLowerCase();
    if (pinnedCommit === entry.commitHash.toLowerCase()) {
      return { name, status: "skipped", reason: "Already up to date" };
    }
  }

  // Need a clone URL
  const urls = sourceToRemoteUrls(entry.source);
  if (!urls) {
    return { name, status: "failed", reason: "Cannot determine remote URL" };
  }

  // Under getConfigDir(), so ASM_CONFIG_DIR covers it (#819).
  const tempParent = join(getConfigDir(), ".tmp");
  const tempDir = join(tempParent, `${name}-${Date.now()}`);

  try {
    // Ensure the parent temp directory exists
    await mkdir(tempParent, { recursive: true });

    // Step 1: Fetch the exact commit already resolved by checkOutdated. Direct
    // callers without one retain the existing ref-based shallow clone path.
    debug(`updater: fetching latest ${name} to ${tempDir}`);
    if (pinnedCommit) {
      try {
        const objectFormat = pinnedCommit.length === 40 ? "sha1" : "sha256";
        const gitEnv = createPinnedGitEnv(objectFormat);
        await execFileAsync("git", ["init", tempDir], {
          timeout: 10_000,
          env: gitEnv,
        });
        await transport.run(urls, (url) =>
          execFileAsync(
            "git",
            ["fetch", "--depth", "1", "--", url, pinnedCommit],
            { cwd: tempDir, timeout: 60_000, env: gitEnv },
          ),
        );
        await execFileAsync("git", ["checkout", "--detach", pinnedCommit], {
          cwd: tempDir,
          timeout: 10_000,
          env: gitEnv,
        });
      } catch (err: unknown) {
        return {
          name,
          status: "failed",
          reason: `Resolved commit is unavailable in the shallow fetch${bothTransportsNote(err)}`,
        };
      }
    } else {
      const cloneArgs = ["clone", "--depth", "1"];
      if (entry.ref && entry.ref !== "HEAD") {
        cloneArgs.push("--branch", entry.ref);
      }

      try {
        await transport.run(urls, (url) =>
          execFileAsync("git", [...cloneArgs, "--", url, tempDir], {
            timeout: 60_000,
            env: untrustedRepoGitEnv(),
          }),
        );
      } catch (cloneErr: unknown) {
        if (cloneErr instanceof BothTransportsError) {
          return {
            name,
            status: "failed",
            reason: formatBothTransportsError(cloneErr),
          };
        }
        const execErr = cloneErr as { stderr?: string; message?: string };
        return {
          name,
          status: "failed",
          reason: `Clone failed: ${execErr.stderr || execErr.message || String(cloneErr)}`,
        };
      }
    }

    // A successful detached checkout is the pinning gate; only direct callers
    // need to discover the commit selected by their ref-based clone.
    let newCommit: string;
    if (pinnedCommit) {
      newCommit = pinnedCommit;
    } else {
      try {
        const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], {
          cwd: tempDir,
          timeout: 5_000,
          env: untrustedRepoGitEnv(),
        });
        newCommit = stdout.trim().toLowerCase();
      } catch {
        return { name, status: "failed", reason: "Could not read new commit" };
      }
    }

    // Check if already up to date
    if (newCommit === entry.commitHash) {
      return { name, status: "skipped", reason: "Already up to date" };
    }

    const updateSourceDir = getUpdateSourceDir(tempDir, entry);

    // Step 2: The incoming folder must still be a skill, before anything
    // touches the installed copy (#814).
    const refused = await refuseInvalidSkillFolder(
      name,
      entry,
      tempDir,
      updateSourceDir,
      newCommit,
      _overrides?.skillMdStateFn ?? skillMdState,
    );
    if (refused) return refused;

    // Step 3: Security audit on the new version
    debug(`updater: running security audit on ${name}`);
    let securityVerdict: SecurityVerdict = "safe";
    let securityReasons: string[] | undefined;
    try {
      const auditFn = _overrides?.auditFn ?? auditSkillSecurity;
      const ownerRepo = extractOwnerRepo(entry.source);
      // Confined to the clone (#791): a link out of it is a finding (verdict
      // at least warning, so --yes is needed), never read.
      const auditReport = await auditFn(
        updateSourceDir,
        name,
        ownerRepo?.owner,
        ownerRepo?.repo,
        { trackSymlinks: true, boundary: tempDir },
      );
      securityVerdict = auditReport.verdict;
      // Audits the incoming commit, never the installed copy (#809).
      const auditTarget = updateAuditSourceOf(entry, newCommit) ?? undefined;

      if (securityVerdict === "dangerous") {
        // --yes never applies a dangerous update. Name the findings and the
        // deliberate override: a forced install of the same source, which
        // runs the install preview and its own risk gate (#809). A rollback
        // names the rolled-back commit, never the ref's tip (#906).
        const source = rollback
          ? (auditTarget ?? null)
          : installSourceOf(entry, sourceType);
        const hold = describeSecurityHold(auditReport, {
          verdict: `dangerous — ${rollback ? "rollback" : "update"} blocked`,
          prefix: "Security audit",
          auditTarget,
          ...(source !== null
            ? {
                overrideCommand: `asm install ${shellArg(source)} --force --yes`,
                action: rollback
                  ? "install that commit anyway"
                  : "install it anyway",
              }
            : {
                action: rollback
                  ? `"asm install" cannot take ${shellArg(entry.source)}: review that source at ${shortHash(newCommit)} and reinstall it by hand to install that commit anyway`
                  : `"asm install" cannot take ${shellArg(entry.source)}: review that source and reinstall it by hand to install it anyway`,
              }),
          findings: 5,
        });
        return {
          name,
          status: "skipped",
          reason: hold.message,
          securityVerdict,
          securityReasons: [...hold.reasons, ...hold.findings],
        };
      }

      if (securityVerdict === "warning" || securityVerdict === "caution") {
        // Name why (e.g. the symlinks not read) and the next step (#791).
        const hold = describeSecurityHold(auditReport, {
          verdict: securityVerdict,
          prefix: "Security audit",
          auditTarget,
          overrideFlag: "--yes",
          action: rollback ? "roll back anyway" : "update anyway",
        });
        securityReasons = hold.reasons;
        if (!skipConfirm) {
          // Without --yes, skip warned/cautioned skills and tell the user how to override
          return {
            name,
            status: "skipped",
            reason: hold.message,
            securityVerdict,
            securityReasons,
          };
        }
        // With --yes, warn but proceed with the update
        debug(
          `updater: security audit ${securityVerdict} for ${name} — proceeding (--yes)`,
        );
      }
    } catch (auditErr: unknown) {
      const msg =
        auditErr instanceof Error ? auditErr.message : String(auditErr);
      debug(`updater: security audit failed for ${name}: ${msg}`);
      return {
        name,
        status: "failed",
        reason: `Security audit failed — skipping update: ${msg}`,
      };
    }

    // Step 4: Atomic swap
    // Determine the installed path from the provider config.
    const loadConfigFn = _overrides?.loadConfigFn ?? loadConfig;
    const resolvePathFn =
      _overrides?.resolveProviderPathFn ?? resolveProviderPath;
    const config = await loadConfigFn();
    const providerConfig = config.providers.find(
      (p) => p.name === entry.provider,
    );
    const scope = entry.scope ?? "global";
    const configuredPath = providerConfig
      ? scope === "project"
        ? providerConfig.project
        : providerConfig.global
      : `~/.${entry.provider}/skills`;
    const installedPath = resolvePathFn(configuredPath);
    const targetDir = join(installedPath, name);

    // The target is never the source: checked before anything is renamed,
    // removed or copied (#1019).
    const overlap = await blockingTargetOverlap(updateSourceDir, targetDir);
    if (overlap)
      return {
        name,
        status: "failed",
        reason: describeTargetSourceOverlap(overlap),
      };
    // Nor a real folder reached through a linked folder (#1024).
    const linked = await linkedTargetRefusal(targetDir, scope);
    if (linked) return { name, status: "failed", reason: linked };

    // A skill without its own licence file gets the one `asm eval` credits
    // in its source repo (#1014), read from the new commit while the clone
    // still has its .git (the search's bound), so a changed licence arrives.
    const { license, refused: licenseNotCarried } = await readSourceLicense(
      updateSourceDir,
      tempDir,
    );

    // Remove .git from cloned repo
    const gitDir = join(tempDir, ".git");
    try {
      await rm(gitDir, { recursive: true, force: true });
    } catch {
      // .git might not exist
    }

    let licenseCarried: CarriedLicense | undefined;
    // Links out of the skill, left out of the copy (#1019).
    let linksDropped: DroppedLink[] = [];
    // The old copy left beside the install, when it could not be removed.
    let warning: string | undefined;

    let targetExists = true;
    try {
      await access(targetDir);
    } catch (err: unknown) {
      if (
        !(err instanceof Error) ||
        !("code" in err) ||
        err.code !== "ENOENT"
      ) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          name,
          status: "failed",
          reason: `Cannot access installed skill: ${msg}`,
        };
      }
      targetExists = false;
    }

    const writeLockFn = _overrides?.writeLockEntryFn ?? writeLockEntry;
    // Keep the replaced commit so `asm update <name> --rollback` can
    // reinstall it (#906).
    const updatedEntry: LockEntry = {
      ...entry,
      commitHash: newCommit,
      previousCommitHash: entry.commitHash,
      installedAt: new Date().toISOString(),
    };
    // The result of both install paths below, once done.
    const updated = (): UpdateResult => ({
      name,
      status: "updated",
      oldCommit: shortHash(entry.commitHash),
      newCommit: shortHash(newCommit),
      securityVerdict,
      ...(securityReasons ? { securityReasons } : {}),
      ...(licenseCarried ? { licenseCarried } : {}),
      ...(licenseNotCarried ? { licenseNotCarried } : {}),
      ...(linksDropped.length > 0 ? { linksDropped } : {}),
      ...(warning ? { warning } : {}),
    });

    if (!targetExists) {
      try {
        await mkdir(installedPath, { recursive: true });
        linksDropped = await copySkillTree(updateSourceDir, targetDir);
        licenseCarried = await carryLicense(targetDir, license);
      } catch (copyErr: unknown) {
        await rm(targetDir, { recursive: true, force: true });
        const msg =
          copyErr instanceof Error ? copyErr.message : String(copyErr);
        return {
          name,
          status: "failed",
          reason: `Atomic swap failed: ${msg}`,
        };
      }

      try {
        await writeLockFn(name, updatedEntry);
      } catch (lockErr: unknown) {
        try {
          await rm(targetDir, { recursive: true, force: true });
        } catch (rollbackErr: unknown) {
          const lockMsg =
            lockErr instanceof Error ? lockErr.message : String(lockErr);
          const rbMsg =
            rollbackErr instanceof Error
              ? rollbackErr.message
              : String(rollbackErr);
          return {
            name,
            status: "failed",
            reason: `Lock file update failed: ${lockMsg}. Removal of the new installation also failed: ${rbMsg}`,
          };
        }
        return {
          name,
          status: "failed",
          reason: `Lock file update failed: ${errorMessage(lockErr)}`,
        };
      }

      return updated();
    }

    // Keep the old installation until the corresponding lock entry is durable:
    // any failure up to there puts it back (#1082).
    let failing = "Atomic swap failed";
    try {
      warning = await replaceFolder(targetDir, "bak", async () => {
        linksDropped = await copySkillTree(updateSourceDir, targetDir);
        licenseCarried = await carryLicense(targetDir, license);
        failing = "Lock file update failed";
        await writeLockFn(name, updatedEntry);
      });
    } catch (err: unknown) {
      return {
        name,
        status: "failed",
        reason: `${failing}: ${errorMessage(err)}`,
      };
    }

    return updated();
  } finally {
    // Cleanup temp directory
    try {
      await rm(tempDir, { recursive: true, force: true });
    } catch {
      // Best effort cleanup
    }
  }
}

/** The reason a rollback gives for a name the lock file does not hold. */
export const ROLLBACK_NOT_FOUND =
  "Not found in the lock file: nothing to roll back";

/**
 * Reinstall the commit recorded in the lock as `previousCommitHash` (#906).
 * It runs through updateSkill pinned to that commit, so a rollback gets the
 * same SKILL.md refusal, security audit and hold, backup swap and lock write
 * as an update; the lock then records the rolled-back-from commit as the
 * previous one, so a second rollback returns to it. The lock name matches
 * case-insensitively, as `asm update <name>` does.
 */
export async function rollbackSkill(
  name: string,
  skipConfirm: boolean,
  _overrides?: _RollbackTestOverrides,
  transport?: GitTransport,
): Promise<UpdateResult> {
  const lock = await (_overrides?.readLockFn ?? readLock)();
  const key =
    name in lock.skills
      ? name
      : Object.keys(lock.skills).find(
          (k) => k.toLowerCase() === name.toLowerCase(),
        );
  if (key === undefined) {
    return {
      name,
      status: "failed",
      reason: ROLLBACK_NOT_FOUND,
    };
  }
  const entry = lock.skills[key];
  const previous = entry.previousCommitHash;
  if (previous === undefined || previous === "") {
    return {
      name: key,
      status: "failed",
      reason:
        'No previous commit recorded: asm records one each time "asm update" replaces the skill, so there is nothing to roll back to',
    };
  }
  if (typeof previous !== "string" || !COMMIT_OID_RE.test(previous)) {
    return {
      name: key,
      status: "failed",
      reason:
        "The previous commit recorded in the lock file is not a commit id; nothing was changed",
    };
  }
  if (previous.toLowerCase() === entry.commitHash.toLowerCase()) {
    return {
      name: key,
      status: "skipped",
      reason: "Already at the previous commit",
    };
  }
  return updateSkill(key, entry, skipConfirm, _overrides, previous, {
    rollback: true,
    transport,
  });
}

/** @internal — injectable overrides for testing updateSkills. */
export interface _UpdateSkillsTestOverrides {
  readLockFn?: typeof readLock;
  checkOutdatedFn?: (
    overrides?: _CheckOutdatedTestOverrides,
  ) => Promise<OutdatedSummary>;
  updateSkillFn?: typeof updateSkill;
  writeLockEntryFn?: typeof writeLockEntry;
}

/**
 * Update multiple skills with bounded concurrency.
 * Lock-file writes are serialized within this invocation to protect each
 * writeLockEntry read-modify-write cycle from other workers in the same run.
 */
export async function updateSkills(
  names: string[] | null,
  skipConfirm: boolean,
  _overrides?: _UpdateSkillsTestOverrides,
  transport: GitTransport = new GitTransport(),
): Promise<UpdateSummary> {
  const readLockFn = _overrides?.readLockFn ?? readLock;
  const checkOutdatedFn = _overrides?.checkOutdatedFn ?? checkOutdated;
  const updateSkillFn = _overrides?.updateSkillFn ?? updateSkill;

  // Read lock once and share with checkOutdated to avoid redundant reads
  const lock = await readLockFn();
  const outdated = await checkOutdatedFn({ lock, transport });

  // Outdated skills, plus those removed upstream: updateSkill checks the
  // incoming folder itself and reports why it keeps the installed copy (#814).
  // Entries whose check errored (e.g. an unreachable source) are reported as
  // failed, never dropped as if they were up to date (#822).
  let candidates = outdated.entries.filter(
    (e) =>
      e.status === "outdated" ||
      e.status === "removed-upstream" ||
      e.status === "error",
  );

  // Track warnings for skills requested by name but not found in lock file
  const notFoundWarnings: string[] = [];

  // If specific names given, filter further
  if (names && names.length > 0) {
    const nameSet = new Set(names.map((n) => n.toLowerCase()));
    candidates = candidates.filter((e) => nameSet.has(e.name.toLowerCase()));

    // Check for names that don't exist or aren't outdated, and collect
    // not-found warnings so the caller can surface them to the user.
    for (const name of names) {
      if (
        !candidates.find((e) => e.name.toLowerCase() === name.toLowerCase())
      ) {
        const exists = outdated.entries.find(
          (e) => e.name.toLowerCase() === name.toLowerCase(),
        );
        if (!exists) {
          debug(`updater: skill "${name}" not found in lock file`);
          notFoundWarnings.push(name);
        } else {
          debug(`updater: skill "${name}" is already up to date`);
        }
      }
    }
  }

  const toUpdate = candidates.filter((e) => e.status !== "error");
  const checkFailures: UpdateResult[] = candidates
    .filter((e) => e.status === "error")
    .map((e) => ({
      name: e.name,
      status: "failed",
      reason: e.error || "Failed to check for updates",
    }));

  if (toUpdate.length === 0 && checkFailures.length === 0) {
    return {
      results: [],
      updatedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      ...(notFoundWarnings.length > 0 ? { warnings: notFoundWarnings } : {}),
    };
  }

  const updateEntries = toUpdate.flatMap((entry) => {
    const lockEntry = lock.skills[entry.name];
    return lockEntry
      ? [
          {
            name: entry.name,
            lockEntry,
            knownLatestCommit: resolvedLatestCommits.get(entry),
          },
        ]
      : [];
  });

  const writeLockFn = _overrides?.writeLockEntryFn ?? writeLockEntry;
  let lockWriteTail: Promise<void> = Promise.resolve();
  const serializedWriteLockEntry: typeof writeLockEntry = (name, entry) => {
    const write = lockWriteTail.then(() => writeLockFn(name, entry));
    lockWriteTail = write.then(
      () => undefined,
      () => undefined,
    );
    return write;
  };

  const updateGroups = new Map<
    string,
    Array<(typeof updateEntries)[number] & { index: number }>
  >();
  updateEntries.forEach((entry, index) => {
    const identity = normalizedTargetIdentity(entry.name);
    const group = updateGroups.get(identity) ?? [];
    group.push({ ...entry, index });
    updateGroups.set(identity, group);
  });

  const updateResults: UpdateResult[] = new Array(updateEntries.length);
  await poolAll([...updateGroups.values()], 4, async (group) => {
    for (const entry of group) {
      try {
        updateResults[entry.index] = await updateSkillFn(
          entry.name,
          entry.lockEntry,
          skipConfirm,
          { writeLockEntryFn: serializedWriteLockEntry },
          entry.knownLatestCommit,
          { transport },
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        updateResults[entry.index] = {
          name: entry.name,
          status: "failed",
          reason: `Unexpected update failure: ${message}`,
        };
      }
    }
  });

  const results = [...updateResults, ...checkFailures];

  return {
    results,
    updatedCount: results.filter((r) => r.status === "updated").length,
    skippedCount: results.filter((r) => r.status === "skipped").length,
    failedCount: results.filter((r) => r.status === "failed").length,
    ...(notFoundWarnings.length > 0 ? { warnings: notFoundWarnings } : {}),
  };
}

// ─── Formatting ─────────────────────────────────────────────────────────────

/**
 * `1.6.0 → 1.7.0` for an outdated skill, the single version otherwise, `-`
 * when unknown or for non-GitHub sources (#807).
 */
function formatVersionCell(entry: OutdatedEntry): string {
  if (entry.sourceType !== "github") return "-";
  const installed = entry.installedVersion ?? null;
  const latest = entry.latestVersion ?? null;
  if (installed === null && latest === null) return "-";
  if (entry.status === "outdated" || installed !== latest) {
    return `${installed ?? "?"} → ${latest ?? "?"}`;
  }
  return installed ?? "-";
}

export function formatOutdatedTable(
  summary: OutdatedSummary,
  useColor: boolean,
  library = false,
): string {
  if (summary.entries.length === 0) {
    return "No skills installed.";
  }
  // Compare commits and versions on the original strings, then strip the
  // table cells at render (#830).
  const versionCells = summary.entries.map((e) =>
    stripControlBytesLine(formatVersionCell(e)),
  );
  const folderUnchanged = summary.entries.map(
    (e) => e.installedCommit !== e.latestCommit,
  );
  // `deprecated` or `deprecated → <replacement>`, stripped and clipped (#907).
  const deprecationCells = summary.entries.map((e) =>
    formatDeprecation(readDeprecation(e)),
  );
  const deprecatedCount = deprecationCells.filter(Boolean).length;
  summary = stripControlBytesDeep(summary, stripControlBytesLine);

  const id = (s: string) => s;
  const red = useColor ? ansi.red : id;
  const green = useColor ? ansi.green : id;
  const yellow = useColor ? ansi.yellow : id;
  const dim = useColor ? ansi.dim : id;

  // Wide enough for the longest name, so it never runs into the next column.
  const nameWidth = Math.max(
    22,
    ...summary.entries.map((e) => e.name.length + 2),
  );
  const header = `${"Skill".padEnd(nameWidth)}${"Installed".padEnd(14)}${"Latest".padEnd(14)}${"Version".padEnd(18)}Source`;
  const separator = "─".repeat(nameWidth + 56);
  const lines: string[] = [header, separator];

  for (const [index, entry] of summary.entries.entries()) {
    const nameCol = entry.name.padEnd(nameWidth);
    const installedCol = entry.installedCommit.padEnd(14);
    const versionCol = versionCells[index].padEnd(18);
    let latestCol: string;
    let sourceCol: string;

    switch (entry.status) {
      case "outdated":
        latestCol = red(entry.latestCommit.padEnd(14));
        sourceCol = entry.sourceType;
        break;
      case "removed-upstream":
        latestCol = red(entry.latestCommit.padEnd(14));
        sourceCol = red("(removed upstream: no SKILL.md)");
        break;
      case "up-to-date":
        latestCol = green(entry.latestCommit.padEnd(14));
        // Newer repo commit that leaves this skill's folder untouched.
        sourceCol = dim(
          folderUnchanged[index]
            ? "(up to date, skill folder unchanged)"
            : "(up to date)",
        );
        break;
      case "untracked":
        latestCol = yellow("untracked".padEnd(14));
        sourceCol = yellow("untracked");
        break;
      case "error":
        latestCol = dim("error".padEnd(14));
        sourceCol = dim(entry.error || "error");
        break;
    }

    if (deprecationCells[index]) {
      sourceCol += ` ${yellow(`(${deprecationCells[index]})`)}`;
    }

    lines.push(
      `${nameCol}${installedCol}${latestCol}${versionCol}${library ? "library " : ""}${sourceCol}`,
    );
  }

  lines.push("");
  const parts: string[] = [];
  if (summary.outdatedCount > 0)
    parts.push(red(`${summary.outdatedCount} outdated`));
  const removedUpstream = summary.removedUpstreamCount ?? 0;
  if (removedUpstream > 0)
    parts.push(red(`${removedUpstream} removed upstream`));
  if (summary.upToDateCount > 0)
    parts.push(green(`${summary.upToDateCount} up to date`));
  if (summary.untrackedCount > 0)
    parts.push(yellow(`${summary.untrackedCount} untracked`));
  if (summary.errorCount > 0) parts.push(dim(`${summary.errorCount} error`));
  if (deprecatedCount > 0) parts.push(yellow(`${deprecatedCount} deprecated`));
  lines.push(parts.join(", "));

  // Say when the folder check was incomplete, without needing --verbose.
  const unchecked = summary.entries.filter((e) => e.inspectionError).length;
  if (unchecked > 0) {
    lines.push(
      dim(
        `${unchecked} skill${unchecked === 1 ? "" : "s"} not fully checked against ${unchecked === 1 ? "its" : "their"} folder (see --json inspectionError)`,
      ),
    );
  }

  return lines.join("\n");
}

/**
 * The library part of `asm outdated`'s table output (#1117): its own table,
 * each row marked `library`, and the command that updates those skills, which
 * `asm update` does not. Empty when the library holds no skill.
 */
export function formatLibraryOutdated(
  library: OutdatedSummary,
  useColor: boolean,
): string {
  if (library.entries.length === 0) return "";
  const lines = [
    "Library skills (not covered by asm update)",
    formatOutdatedTable(library, useColor, true),
    "",
    "Update library skills with: asm library update <name>, or asm library update --all",
  ];
  const pinned = library.entries.filter(
    (e) => e.pinned && e.status !== "up-to-date",
  );
  if (pinned.length > 0) {
    lines.push(
      `Pinned to a commit, which asm library update keeps: ${pinned.map((e) => stripControlBytesLine(e.name)).join(", ")}. To move one, reinstall it: asm install <name> --library --force for a registry skill, or asm install github:<owner>/<repo> --path <skill folder> --library --force`,
    );
  }
  return lines.join("\n");
}

export function formatOutdatedJSON(summary: OutdatedSummary): string {
  // formatOutdatedMachine repeats the first five keys; kept apart: a
  // shared row would save one line and the key order is the output.
  const part = (summary: OutdatedSummary) => ({
    skills: summary.entries.map((e) => ({
      name: e.name,
      installed: e.installedCommit,
      latest: e.latestCommit,
      source: e.sourceType,
      status: e.status,
      ...(e.sourceType === "github"
        ? {
            installedVersion: e.installedVersion ?? null,
            latestVersion: e.latestVersion ?? null,
          }
        : {}),
      ...(e.error ? { error: e.error } : {}),
      ...(e.inspectionError ? { inspectionError: e.inspectionError } : {}),
      // Only on a deprecated skill (#907), so other rows are unchanged.
      ...readDeprecation(e),
      ...(e.pinned ? { pinned: true } : {}),
    })),
    summary: {
      outdated: summary.outdatedCount,
      removedUpstream: summary.removedUpstreamCount ?? 0,
      upToDate: summary.upToDateCount,
      untracked: summary.untrackedCount,
      errors: summary.errorCount,
    },
  });
  const library = part(
    summary.library ?? {
      entries: [],
      outdatedCount: 0,
      upToDateCount: 0,
      untrackedCount: 0,
      errorCount: 0,
    },
  );
  return stringifyForOutput(
    {
      ...part(summary),
      // Always present, so a reader can tell "no library skills" from an asm
      // that does not check them (#1117).
      librarySkills: library.skills,
      librarySummary: library.summary,
      ...(summary.libraryError ? { libraryError: summary.libraryError } : {}),
    },
    null,
    2,
  );
}

/**
 * @deprecated Superseded by the centralized machine envelope in utils/machine.ts.
 * Retained for backward compatibility with external consumers. Use formatMachineOutput() instead.
 */
export function formatOutdatedMachine(summary: OutdatedSummary): string {
  return stringifyForOutput({
    v: 1,
    type: "outdated",
    data: {
      skills: summary.entries.map((e) => ({
        name: e.name,
        installed: e.installedCommit,
        latest: e.latestCommit,
        source: e.sourceType,
        status: e.status,
      })),
      outdated: summary.outdatedCount,
      upToDate: summary.upToDateCount,
      untracked: summary.untrackedCount,
    },
  });
}

/** `extra`: keys added after `summary`, for what the update did not cover. */
export function formatUpdateJSON(
  summary: UpdateSummary,
  extra: Record<string, unknown> = {},
): string {
  return stringifyForOutput(
    {
      results: summary.results.map((r) => ({
        name: r.name,
        status: r.status,
        ...(r.reason ? { reason: r.reason } : {}),
        ...(r.oldCommit ? { oldCommit: r.oldCommit } : {}),
        ...(r.newCommit ? { newCommit: r.newCommit } : {}),
        ...(r.securityVerdict ? { securityVerdict: r.securityVerdict } : {}),
        ...(r.securityReasons ? { securityReasons: r.securityReasons } : {}),
        ...(r.licenseCarried ? { licenseCarried: r.licenseCarried } : {}),
        ...(r.licenseNotCarried
          ? { licenseNotCarried: r.licenseNotCarried }
          : {}),
        ...(r.linksDropped ? { linksDropped: r.linksDropped } : {}),
        ...(r.warning ? { warning: r.warning } : {}),
      })),
      summary: {
        updated: summary.updatedCount,
        skipped: summary.skippedCount,
        failed: summary.failedCount,
      },
      ...extra,
    },
    null,
    2,
  );
}

/**
 * @deprecated Superseded by the centralized machine envelope in utils/machine.ts.
 * Retained for backward compatibility with external consumers. Use formatMachineOutput() instead.
 */
export function formatUpdateMachine(summary: UpdateSummary): string {
  return stringifyForOutput({
    v: 1,
    type: "update",
    data: {
      results: summary.results.map((r) => ({
        name: r.name,
        status: r.status,
        reason: r.reason || null,
        oldCommit: r.oldCommit || null,
        newCommit: r.newCommit || null,
        securityVerdict: r.securityVerdict || null,
        securityReasons: r.securityReasons ?? null,
      })),
      updated: summary.updatedCount,
      skipped: summary.skippedCount,
      failed: summary.failedCount,
    },
  });
}
