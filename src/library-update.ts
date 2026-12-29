/**
 * Library update pipeline — `asm library update`.
 * Split from library.ts (issue #455).
 */

import { lstat, readFile, realpath, rm, stat } from "fs/promises";
import { basename, join } from "path";
import { getLibraryLockPath, getLibrarySkillsDir } from "./config";

import { parseFrontmatter } from "./utils/frontmatter";
import { withFileMutationLock } from "./utils/atomic-file";
import { poolAll } from "./updater-core";
import type { GitTransport } from "./git-transport";
import {
  hasParentPathSegment,
  parseSource,
  sanitizeName,
  SKILL_MD,
  skillMdState,
} from "./installer-core";
import { auditSkillSecurity, shellArg } from "./security-auditor";
import {
  gateUpdate,
  type UpdateGate,
  type UpdateOverride,
} from "./update-gate";
import { installSourceOf, updateAuditSourceOf } from "./updater-updates";
import { stripControlBytes } from "./utils/control-chars";
import { errorMessage } from "./utils/errors";
import { externalLink, linksLeavingFolder, outsideLinkKind } from "./utils/fs";
import { removeFolder } from "./utils/replace-folder";
import type { DroppedLink, LibrarySkillEntry } from "./utils/types";
import {
  type LibraryPaths,
  type LibraryUpdateResult,
  type LibraryUpdateSummary,
  readLibraryLock,
  writeLibraryLock,
  readLibraryLockFile,
  persistLibraryLock,
  libraryUpdateFailure,
  libraryEntryMatchesUpdateSource,
  libraryEntryChangedDuringUpdate,
  nextInstalledAt,
  librarySourceRoot,
  validateSourceSkillFrontmatter,
  isContainedPath,
  resolveContainedPath,
  libraryPathRealpathIsContained,
  hashDirectoryContents,
  cloneRemoteLibrarySource,
  stageLibraryCopy,
  replaceDirectoryAtomically,
} from "./library-core";

/**
 * The way past a dangerous verdict: the `asm install --library` command that
 * replaces this library folder from the same source, or what to do by hand
 * when `asm install` cannot take the source, the folder or the name.
 */
export function libraryReinstall(
  dirName: string,
  entry: LibrarySkillEntry,
): UpdateOverride {
  const byHand: UpdateOverride = {
    action: `"asm install" cannot take ${shellArg(entry.source)} as recorded: review that source, copy the skill into a folder named ${shellArg(dirName)} and run "asm install <that folder> --library --force --yes" to install it anyway`,
  };
  const { skillPath } = entry;
  // An update reads `HEAD` as the default branch; a clone takes no such ref.
  const ref = entry.ref && entry.ref !== "HEAD" ? entry.ref : null;
  let source: string;
  let pathFlag = "";
  let defaultName: string;
  try {
    if (entry.sourceType === "local") {
      source = librarySourceRoot(entry) ?? "";
      if (skillPath)
        pathFlag = ` --path ${shellArg(/^[-~]/.test(skillPath) ? `./${skillPath}` : skillPath)}`;
      defaultName = basename(skillPath || source);
    } else {
      source = installSourceOf({ ...entry, ref }, "github") ?? "";
      const parsed = parseSource(source);
      // What `asm install` reads back must be this ref and folder.
      if (
        parsed.ref !== ref ||
        (parsed.subpath ?? "") !== skillPath ||
        hasParentPathSegment(`${ref ?? ""}/${skillPath}`)
      )
        return byHand;
      defaultName = basename(skillPath || parsed.repo);
    }
    sanitizeName(dirName);
  } catch {
    return byHand;
  }
  const nameFlag = defaultName === dirName ? "" : ` --name ${dirName}`;
  const overrideCommand = `asm install ${shellArg(source)}${pathFlag}${nameFlag} --library --force --yes`;
  // A command that loses bytes when printed would not run as shown.
  if (!source || stripControlBytes(overrideCommand) !== overrideCommand)
    return byHand;
  return { overrideCommand, action: "install it anyway" };
}

/**
 * The content hash of the installed copy, or `null`. `asm install --library`
 * records a local folder's commit as `unknown`, so only the content can say
 * that it is up to date, needing neither an audit nor a swap.
 */
async function installedCopyHash(
  skillsDir: string,
  entry: LibrarySkillEntry,
): Promise<string | null> {
  const dir = resolveContainedPath(skillsDir, entry.libraryPath);
  if (!dir || !(await libraryPathRealpathIsContained(skillsDir, dir)))
    return null;
  return hashDirectoryContents(dir).catch(() => null);
}

/**
 * Audit the staged copy, the very bytes the swap moves in. Staging leaves out
 * each link that leaves the skill, so those are handed to the audit as
 * findings: named from metadata, their targets never opened.
 */
function gateLibraryUpdate(
  dirName: string,
  entry: LibrarySkillEntry,
  incoming: {
    sourceDir: string;
    stagedDir: string;
    linksDropped: DroppedLink[];
    commitHash: string;
  },
  skipConfirm: boolean,
  auditFn: typeof auditSkillSecurity,
): Promise<UpdateGate> {
  return gateUpdate(dirName, skipConfirm, {
    // No owner and repo: the audit would look the author up on GitHub, a
    // network call that says nothing about the content.
    audit: async () =>
      auditFn(incoming.stagedDir, dirName, undefined, undefined, {
        trackSymlinks: true,
        externalSymlinks: await Promise.all(
          incoming.linksDropped
            // The source's own .git is never installed.
            .filter((l) => !l.path.startsWith(".git/"))
            .map(async (l) =>
              externalLink(
                l.path,
                l.target,
                await outsideLinkKind(join(incoming.sourceDir, l.path)),
              ),
            ),
        ),
      }),
    auditTarget: () => {
      const target =
        entry.sourceType === "local"
          ? incoming.sourceDir
          : updateAuditSourceOf(entry, incoming.commitHash);
      return target && stripControlBytes(target) === target
        ? target
        : undefined;
    },
    override: () => libraryReinstall(dirName, entry),
  });
}

export async function updateLibrarySkill(
  name: string,
  paths: LibraryPaths = {},
  _overrides?: {
    writeLibraryLockFn?: typeof writeLibraryLock;
    auditFn?: typeof auditSkillSecurity;
  },
  transport?: GitTransport,
  skipConfirm = false,
): Promise<LibraryUpdateResult> {
  const lockPath = paths.lockPath ?? getLibraryLockPath();
  const skillsDir = paths.skillsDir ?? getLibrarySkillsDir();
  const persistLibraryLockFn =
    _overrides?.writeLibraryLockFn ?? persistLibraryLock;
  const lock = await readLibraryLock(lockPath);
  const directEntry = lock.skills[name] ?? null;
  const nameMatch =
    (Object.entries(lock.skills) as Array<[string, LibrarySkillEntry]>).find(
      ([, entry]) => entry.name === name,
    ) ?? null;
  const selected: [string, LibrarySkillEntry] | null = directEntry
    ? [name, directEntry]
    : nameMatch;

  if (!selected) {
    return libraryUpdateFailure(
      name,
      `Library skill "${name}" not found. Run "asm library list".`,
    );
  }

  const [dirName, entry] = selected;
  const expectedEntry = { ...entry };

  if (!entry.source || !entry.source.trim()) {
    return libraryUpdateFailure(dirName, "Missing update metadata: source");
  }
  if (!entry.sourceType || !entry.sourceType.trim()) {
    return libraryUpdateFailure(dirName, "Missing update metadata: sourceType");
  }
  if (entry.skillPath === undefined || entry.skillPath === null) {
    return libraryUpdateFailure(dirName, "Missing update metadata: skillPath");
  }
  if (!entry.libraryPath || !entry.libraryPath.trim()) {
    return libraryUpdateFailure(
      dirName,
      "Missing update metadata: libraryPath",
    );
  }

  let cleanupSourceRoot: string | null = null;
  let expectedLocalSourceIdentity: string | null = null;
  try {
    let sourceRoot: string;
    let nextCommitHash: string | null = null;

    if (entry.sourceType === "local") {
      const localSourceRoot = librarySourceRoot(entry);
      if (!localSourceRoot) {
        return libraryUpdateFailure(
          dirName,
          `Unsupported library source for update: ${entry.source}`,
        );
      }
      sourceRoot = localSourceRoot;
    } else if (
      entry.sourceType === "github" ||
      entry.sourceType === "registry"
    ) {
      const cloneResult = await cloneRemoteLibrarySource(
        entry,
        dirName,
        lockPath,
        transport,
      );
      if ("reason" in cloneResult) {
        if (cloneResult.tempDir) {
          cleanupSourceRoot = cloneResult.tempDir;
        }
        return libraryUpdateFailure(dirName, cloneResult.reason);
      }
      sourceRoot = cloneResult.tempDir;
      cleanupSourceRoot = cloneResult.tempDir;
      nextCommitHash = cloneResult.commitHash;
    } else {
      return libraryUpdateFailure(
        dirName,
        `Unsupported library source type for update: ${entry.sourceType}`,
      );
    }

    const sourceDir = resolveContainedPath(
      sourceRoot,
      join(sourceRoot, entry.skillPath),
    );
    if (!sourceDir) {
      return libraryUpdateFailure(
        dirName,
        "Invalid update metadata: skillPath escapes source root",
      );
    }

    const sourceSkillPath = join(sourceDir, "SKILL.md");
    let realSourceRoot: string;
    let realSourceDir: string;
    try {
      [realSourceRoot, realSourceDir] = await Promise.all([
        realpath(sourceRoot),
        realpath(sourceDir),
      ]);
    } catch (err: unknown) {
      return libraryUpdateFailure(
        dirName,
        `Unable to read source SKILL.md at ${sourceSkillPath}: ${
          err instanceof Error ? (err.message ?? String(err)) : String(err)
        }`,
      );
    }
    if (!isContainedPath(realSourceRoot, realSourceDir)) {
      return libraryUpdateFailure(
        dirName,
        "Invalid update metadata: skillPath escapes source root",
      );
    }
    if (entry.sourceType === "local") {
      expectedLocalSourceIdentity = realSourceDir;
    }

    let sourceMarkdown: string;
    try {
      // Staging cannot copy a folder that is a link, and leaves out a SKILL.md
      // that links out of the skill: refuse both before anything is read.
      if ((await lstat(sourceDir)).isSymbolicLink()) {
        return libraryUpdateFailure(
          dirName,
          "Invalid source: the skill folder is a symlink, which asm does not follow",
        );
      }
      const skillMd = await skillMdState(sourceDir);
      if (
        skillMd === "symlink" &&
        (await linksLeavingFolder(sourceDir)).some((l) => l.path === SKILL_MD)
      ) {
        return libraryUpdateFailure(
          dirName,
          "Invalid source SKILL.md: it is a symlink that leaves the skill folder or cannot be followed, so it was not read",
        );
      }
      // Reading a FIFO, linked or not, would never end.
      if (skillMd !== "missing" && !(await stat(sourceSkillPath)).isFile()) {
        return libraryUpdateFailure(
          dirName,
          "Invalid source SKILL.md: not a regular file",
        );
      }
      sourceMarkdown = await readFile(sourceSkillPath, "utf-8");
    } catch (err: unknown) {
      return libraryUpdateFailure(
        dirName,
        `Unable to read source SKILL.md at ${sourceSkillPath}: ${
          err instanceof Error ? (err.message ?? String(err)) : String(err)
        }`,
      );
    }

    const frontmatter = parseFrontmatter(sourceMarkdown);
    const sourceMetadata = validateSourceSkillFrontmatter(frontmatter);
    if ("reason" in sourceMetadata) {
      return libraryUpdateFailure(dirName, sourceMetadata.reason);
    }

    const nameFromSource = sourceMetadata.name;
    const versionFromSource = sourceMetadata.version;
    let staged: Awaited<ReturnType<typeof stageLibraryCopy>>;
    try {
      if (entry.sourceType === "local") {
        nextCommitHash = await hashDirectoryContents(sourceDir);
      }
      if (!nextCommitHash) {
        return libraryUpdateFailure(dirName, "Could not read new commit");
      }
      if (
        entry.commitHash === "unknown" &&
        nextCommitHash === (await installedCopyHash(skillsDir, entry))
      ) {
        // Record the content hash, as an update does, so `asm outdated` stops
        // calling the skill untracked. The files and their audit are not new.
        try {
          return await withFileMutationLock(lockPath, async () => {
            const currentLock = await readLibraryLockFile(lockPath);
            const currentEntry = currentLock.skills[dirName];
            if (
              currentEntry?.commitHash !== expectedEntry.commitHash ||
              currentEntry.installedAt !== expectedEntry.installedAt
            )
              return libraryEntryChangedDuringUpdate(dirName);
            await persistLibraryLockFn(
              {
                ...currentLock,
                skills: {
                  ...currentLock.skills,
                  [dirName]: { ...currentEntry, commitHash: nextCommitHash! },
                },
              },
              lockPath,
            );
            return {
              name: entry.name,
              status: "skipped" as const,
              oldVersion: entry.version,
              newVersion: versionFromSource,
              oldCommit: entry.commitHash,
              newCommit: nextCommitHash!,
            };
          });
        } catch (err: unknown) {
          // Nothing was copied: a lock problem, reported as such.
          return libraryUpdateFailure(
            dirName,
            `Library copy is up to date, but failed to write lock file: ${errorMessage(err)}`,
          );
        }
      }
      staged = await stageLibraryCopy(sourceDir, join(skillsDir, dirName));
    } catch (err: unknown) {
      // One skill that cannot be copied (e.g. an unreadable file) must not
      // stop `--all`.
      return libraryUpdateFailure(
        dirName,
        `Could not copy the new version: ${errorMessage(err)}`,
      );
    }
    const { stagedDir } = staged;

    try {
      // Outside the lock, and only for new content. When the commits are
      // equal the code under the lock never reaches the swap: it needs the
      // lock to still hold `expectedEntry.commitHash` and to differ from the
      // new one.
      let security: Pick<
        LibraryUpdateResult,
        "securityVerdict" | "securityReasons"
      > = {};
      if (nextCommitHash !== expectedEntry.commitHash) {
        const gate = await gateLibraryUpdate(
          dirName,
          entry,
          { sourceDir, commitHash: nextCommitHash, ...staged },
          skipConfirm,
          _overrides?.auditFn ?? auditSkillSecurity,
        );
        security = {
          ...(gate.securityVerdict
            ? { securityVerdict: gate.securityVerdict }
            : {}),
          ...(gate.securityReasons
            ? { securityReasons: gate.securityReasons }
            : {}),
        };
        if (!gate.proceed) {
          return {
            name: dirName,
            // `asm update` reports a dangerous update as skipped; here it is
            // a failure, so the exit code says that content was refused.
            status: gate.why === "unconfirmed" ? "skipped" : "failed",
            reason: gate.reason,
            ...security,
          };
        }
      }

      return await withFileMutationLock(lockPath, async () => {
        const currentLock = await readLibraryLockFile(lockPath);
        const currentEntry = currentLock.skills[dirName];
        if (!currentEntry) {
          return libraryUpdateFailure(
            dirName,
            `Library skill "${dirName}" not found. Run "asm library list".`,
          );
        }

        const currentLibraryPath = resolveContainedPath(
          skillsDir,
          currentEntry.libraryPath,
        );
        if (!currentLibraryPath) {
          return libraryUpdateFailure(
            dirName,
            "Invalid update metadata: libraryPath escapes library skills directory",
          );
        }
        if (
          !(await libraryPathRealpathIsContained(skillsDir, currentLibraryPath))
        ) {
          return libraryUpdateFailure(
            dirName,
            "Invalid update metadata: libraryPath escapes library skills directory",
          );
        }

        let updateSourceStillMatches: boolean;
        try {
          updateSourceStillMatches = await libraryEntryMatchesUpdateSource(
            currentEntry,
            expectedEntry,
            expectedLocalSourceIdentity,
          );
        } catch {
          return libraryEntryChangedDuringUpdate(dirName);
        }
        const installedGenerationStillMatches =
          currentEntry.installedAt === expectedEntry.installedAt;
        if (
          installedGenerationStillMatches &&
          updateSourceStillMatches &&
          currentEntry.commitHash === nextCommitHash
        ) {
          return {
            name: currentEntry.name,
            status: "skipped" as const,
            oldVersion: currentEntry.version,
            newVersion: versionFromSource,
            oldCommit: currentEntry.commitHash,
            newCommit: nextCommitHash,
          };
        }

        if (
          !installedGenerationStillMatches ||
          !updateSourceStillMatches ||
          currentEntry.commitHash !== expectedEntry.commitHash
        ) {
          return libraryEntryChangedDuringUpdate(dirName);
        }

        const updatedLock = {
          ...currentLock,
          skills: {
            ...currentLock.skills,
            [dirName]: {
              ...currentEntry,
              name: nameFromSource,
              version: versionFromSource,
              commitHash: nextCommitHash,
              installedAt: nextInstalledAt(currentEntry.installedAt),
            },
          },
        };

        const swapResult = await replaceDirectoryAtomically({
          stagedDir,
          targetDir: currentLibraryPath,
          writeLock: () => persistLibraryLockFn(updatedLock, lockPath),
        });
        if (swapResult) {
          return libraryUpdateFailure(
            dirName,
            swapResult.reason ?? "Failed to update library skill",
          );
        }

        return {
          name: nameFromSource,
          status: "updated" as const,
          oldVersion: currentEntry.version,
          newVersion: versionFromSource,
          oldCommit: currentEntry.commitHash,
          newCommit: nextCommitHash,
          ...security,
        };
      });
    } finally {
      // A held copy can hold read-only folders.
      await removeFolder(stagedDir);
    }
  } finally {
    if (cleanupSourceRoot) {
      await rm(cleanupSourceRoot, { recursive: true, force: true });
    }
  }
}

// Each update may shell out to git / hit the GitHub remote; a small cap keeps
// `--all` under rate limits while avoiding a fully serial pass.
const LIBRARY_UPDATE_CONCURRENCY = 4;

export async function updateLibrarySkills(
  names: string[] | null,
  paths: LibraryPaths = {},
  _overrides?: {
    updateLibrarySkillFn?: typeof updateLibrarySkill;
  },
  transport?: GitTransport,
  skipConfirm = false,
): Promise<LibraryUpdateSummary> {
  const lockPath = paths.lockPath ?? getLibraryLockPath();
  const lock = await readLibraryLock(lockPath);
  const selectedNames = names === null ? Object.keys(lock.skills) : names;
  const warnings: string[] = [];
  const updateFn = _overrides?.updateLibrarySkillFn ?? updateLibrarySkill;

  const results = await poolAll(
    selectedNames,
    LIBRARY_UPDATE_CONCURRENCY,
    (selectedName) =>
      updateFn(selectedName, paths, undefined, transport, skipConfirm),
  );

  for (const result of results) {
    if (
      result.status === "failed" &&
      result.reason?.includes('Run "asm library list"')
    ) {
      warnings.push(result.reason);
    }
  }

  return {
    results,
    updatedCount: results.filter((result) => result.status === "updated")
      .length,
    skippedCount: results.filter((result) => result.status === "skipped")
      .length,
    failedCount: results.filter((result) => result.status === "failed").length,
    warnings,
  };
}
