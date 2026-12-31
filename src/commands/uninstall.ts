import { lstat } from "fs/promises";
import {
  getLockPath,
  legacyGlobalDir,
  loadConfig,
  resolveProviderPath,
} from "../config";
import {
  isProjectAliasOfGlobal,
  LEGACY_PROVIDER_PATH_CATEGORY,
  probeDanglingLink,
  scanAllSkills,
  scanDanglingLinks,
} from "../scanner";
import {
  buildFullRemovalPlan,
  executeRemoval,
  findRemovalRefusals,
  getExistingTargets,
  buildRelocationInfo,
} from "../uninstaller";
import { ansi, shortenPath } from "../formatter";
import { stripControlBytes } from "../utils/control-chars";
import type { AppConfig, LockEntry, RelocationInfo } from "../utils/types";
import {
  readLockReadOnly,
  removeLockEntry,
  removeLockEntryIf,
  setLockEntryProvider,
} from "../utils/lock";
import { join, resolve } from "path";
import { realEntryPath } from "../utils/path-overlap";
import type { Scope } from "../utils/types";

import { error, readLine } from "./shared";
import { errorMessage } from "../utils/errors";
import type { ParsedArgs } from "../cli";

function printUninstallHelp() {
  console.log(`${ansi.bold("Usage:")} asm uninstall <skill-name> [options]

Remove a skill and its associated rule files. Shows a removal plan
before proceeding and asks for confirmation.

${ansi.bold("Options:")}
  -y, --yes          Skip confirmation prompt
  -s, --scope <s>    Filter: global, project, or both (default: both)
  -p, --tool <name>  Filter by tool/provider (e.g., claude, codex)
  --no-color         Disable ANSI colors
  -V, --verbose      Show debug output

${ansi.bold("Examples:")}
  asm uninstall code-review              ${ansi.dim("Remove with confirmation")}
  asm uninstall code-review -y           ${ansi.dim("Remove without confirmation")}
  asm uninstall code-review -s project   ${ansi.dim("Remove project copy only")}
  asm uninstall code-review -p claude    ${ansi.dim("Remove from Claude only")}`);
}

type DiskState = "present" | "gone" | { error: unknown };

/** Only ENOENT/ENOTDIR mean gone; any other lstat error leaves it open. */
async function diskState(target: string): Promise<DiskState> {
  try {
    await lstat(target);
    return "present";
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    return code === "ENOENT" || code === "ENOTDIR" ? "gone" : { error: err };
  }
}

type StaleLock =
  | { kind: "gone"; target: string; entry: LockEntry }
  | { kind: "unchecked"; target: string; error: unknown }
  | { kind: "unknown-project" };

function resolveLockEntryTarget(
  name: string,
  entry: LockEntry,
  config: AppConfig,
): string | null {
  if (entry.targetDir) return entry.targetDir;
  const scope = entry.scope ?? "global";
  if (scope === "project") return null;
  const provider = config.providers.find((p) => p.name === entry.provider);
  if (!provider) return null;
  return join(resolveProviderPath(provider.global), name);
}

async function isSurvivingLockInstall(
  lockTarget: string | null,
  lockScope: "global" | "project",
  scopeFilter: Scope | undefined,
  removedAnyInLockScope: boolean,
): Promise<boolean> {
  if (scopeFilter && lockScope !== scopeFilter) {
    return true;
  }
  if (!lockTarget) {
    return lockScope === "project" && !removedAnyInLockScope;
  }
  // Even a dangling link needs its lock if the tool is disabled and was not selected.
  return (await diskState(lockTarget)) !== "gone";
}

/**
 * The lock entry for `name` when it matches the `-p`/`-s` filters and the
 * folder it records cannot be found (#1021): "gone" when nothing is there,
 * "unchecked" when the disk cannot say, "unknown-project" for an older
 * project entry without `targetDir` (never resolved against the current
 * folder). An older global entry uses its provider's global folder. Null
 * when there is no such entry or its folder is there.
 */
async function staleLockEntry(
  name: string,
  config: AppConfig,
  options: { providerFilter?: string; scopeFilter?: Scope },
): Promise<StaleLock | null> {
  const skills = (await readLockReadOnly()).skills;
  if (!Object.hasOwn(skills, name)) return null;
  const entry = skills[name];
  const scope = entry.scope ?? "global";
  if (options.providerFilter && options.providerFilter !== entry.provider)
    return null;
  if (options.scopeFilter && options.scopeFilter !== scope) return null;
  if (!entry.targetDir && scope === "project") {
    return { kind: "unknown-project" };
  }
  const target = resolveLockEntryTarget(name, entry, config);
  if (!target) return null;
  const state = await diskState(target);
  if (state === "present") return null;
  if (state === "gone") return { kind: "gone", target, entry };
  return { kind: "unchecked", target, error: state.error };
}

/**
 * Resolve a lock entry for `name` (respecting `-p`/`-s`) when the recorded path
 * is a dangling symlink on disk (#1025). Never resolves an older project entry
 * without `targetDir` against cwd.
 */
async function danglingLockTarget(
  name: string,
  config: AppConfig,
  options: { providerFilter?: string; scopeFilter?: Scope },
): Promise<{ target: string; scope: "global" | "project" } | null> {
  const skills = (await readLockReadOnly()).skills;
  if (!Object.hasOwn(skills, name)) return null;
  const entry = skills[name];
  const scope = entry.scope ?? "global";
  if (options.providerFilter && options.providerFilter !== entry.provider)
    return null;
  if (options.scopeFilter && options.scopeFilter !== scope) return null;
  const target = resolveLockEntryTarget(name, entry, config);
  if (!target) return null;
  // A project entry in the shared lock may belong to another working tree.
  // Apply the scanner's scope rules even when the provider is disabled.
  const provider = config.providers.find((p) => p.name === entry.provider);
  if (!provider) return null;
  const globals = [
    resolveProviderPath(provider.global),
    legacyGlobalDir(provider),
  ].filter((dir): dir is string => dir !== null);
  const project = resolveProviderPath(provider.project);
  if (scope === "project" && (await isProjectAliasOfGlobal(project, globals)))
    return null;
  const roots = scope === "project" ? [project] : globals;
  const expected = await Promise.all(
    roots.map((dir) => realEntryPath(join(dir, name))),
  );
  if (!expected.includes(await realEntryPath(target))) return null;
  return (await probeDanglingLink(target)) ? { target, scope } : null;
}

/**
 * Forget a "gone" entry after re-reading the lock and re-checking that it is
 * the same entry and its folder is still gone: an `asm install` that ran
 * since the first look keeps its entry. The lock-file lock orders writers in
 * this process only. An `asm install` in another process that lands between
 * the re-check and the lock write can still lose its fresh lock entry (as
 * with any two concurrent asm lock writers); the disk is never touched.
 */
function forgetStaleEntry(
  name: string,
  stale: { target: string; entry: LockEntry },
): Promise<boolean> {
  const was = stale.entry;
  return removeLockEntryIf(
    name,
    async (now) =>
      now.installedAt === was.installedAt &&
      now.targetDir === was.targetDir &&
      now.provider === was.provider &&
      now.scope === was.scope &&
      (await diskState(stale.target)) === "gone",
  );
}

export async function cmdUninstall(args: ParsedArgs) {
  if (args.flags.help) {
    printUninstallHelp();
    return;
  }

  const skillName = args.subcommand;
  if (!skillName) {
    error("Missing required argument: <skill-name>");
    console.error(`Run "asm uninstall --help" for usage.`);
    process.exit(2);
  }

  const config = await loadConfig();
  const [allSkills, allDangling] = await Promise.all([
    scanAllSkills(config, args.flags.scope),
    scanDanglingLinks(config, args.flags.scope),
  ]);

  // Apply provider filter if --tool flag is provided
  const options: { providerFilter?: string; scopeFilter?: Scope } = {};
  if (args.flags.provider) {
    options.providerFilter = args.flags.provider;
  }
  if (args.flags.scope && args.flags.scope !== "both") {
    options.scopeFilter = args.flags.scope;
  }

  const plan = buildFullRemovalPlan(skillName, allSkills, config, options);

  // Include matching dangling symlinks in provider folders (and in the lock
  // record, if any) so `asm uninstall <name>` can unlink them safely (#1025).
  const matchingDanglingAll = allDangling.filter(
    (d) => d.dirName === skillName,
  );
  let matchingDangling = matchingDanglingAll;
  if (options.providerFilter) {
    matchingDangling = matchingDangling.filter(
      (d) => d.provider === options.providerFilter,
    );
  }
  if (options.scopeFilter) {
    matchingDangling = matchingDangling.filter(
      (d) => d.scope === options.scopeFilter,
    );
  }
  const seenPlanDirs = new Set(plan.directories.map((d) => resolve(d.path)));
  for (const link of matchingDangling) {
    const abs = resolve(link.originalPath);
    if (!seenPlanDirs.has(abs)) {
      seenPlanDirs.add(abs);
      plan.directories.push({
        path: link.originalPath,
        isSymlink: true,
        scope: link.scope,
        linkOnly: true,
      });
    }
  }
  let lockLookupError: unknown;
  let lockDangling: { target: string; scope: "global" | "project" } | null =
    null;
  try {
    lockDangling = await danglingLockTarget(skillName, config, options);
  } catch (err) {
    lockLookupError = err;
  }
  if (lockDangling) {
    const abs = resolve(lockDangling.target);
    if (!seenPlanDirs.has(abs)) {
      seenPlanDirs.add(abs);
      plan.directories.push({
        path: lockDangling.target,
        isSymlink: true,
        scope: lockDangling.scope,
        linkOnly: true,
      });
    }
  }

  const existing = await getExistingTargets(plan);
  if (existing.length === 0) {
    // The folder the lock records is gone (deleted by hand after a refusal,
    // #1021): forget the entry. Only the lock changes, never the disk.
    const stale = await staleLockEntry(skillName, config, options);
    if (stale?.kind === "gone") {
      if (await forgetStaleEntry(skillName, stale)) {
        console.error(
          ansi.yellow(
            stripControlBytes(
              `Skill "${skillName}" is no longer on disk (${shortenPath(stale.target)}). ` +
                `Removed its lock entry; nothing on disk was changed.`,
            ),
          ),
        );
        return;
      }
      error(
        `Skill "${skillName}" changed while asm was checking it (installed again?). ` +
          `Kept its lock entry; nothing was changed. Run the command again.`,
      );
      process.exit(1);
    }
    if (stale?.kind === "unchecked") {
      error(
        `Could not check whether skill "${skillName}" is still on disk ` +
          `(${shortenPath(stale.target)}): ${errorMessage(stale.error)}. ` +
          `Kept its lock entry; nothing was changed.`,
      );
      process.exit(1);
    }
    if (stale?.kind === "unknown-project") {
      error(
        `Skill "${skillName}" not found. Its lock entry is a project install ` +
          `from an older asm that did not record the project folder, so asm ` +
          `can't tell where it was installed. Kept its lock entry; nothing was changed.`,
      );
      console.error(
        stripControlBytes(
          `If it is still installed, run "asm uninstall ${skillName}" from that ` +
            `project's folder. If it is gone, delete the "${skillName}" entry ` +
            `from ${shortenPath(getLockPath())}.`,
        ),
      );
      process.exit(1);
    }
    error(`Skill "${skillName}" not found or nothing to remove.`);
    process.exit(1);
  }

  if (lockLookupError !== undefined) {
    console.error(
      ansi.yellow(
        stripControlBytes(
          `Warning: could not read lock file (${shortenPath(getLockPath())}): ${errorMessage(lockLookupError)}. Continuing with targets found on disk.`,
        ),
      ),
    );
  }

  // A real folder reached through a link is not asm's to delete (#1021), nor
  // is one another tool reaches through a link (#1104): refuse the whole
  // uninstall before anything is shown, asked or removed.
  const refusals = await findRemovalRefusals(plan);
  if (refusals.length > 0) {
    for (const r of refusals) console.error(`  ${ansi.red("•")} ${r.reason}`);
    error(
      `Refused to uninstall "${stripControlBytes(skillName)}". Nothing was removed.`,
    );
    process.exit(1);
  }

  // Detect real-folder relocation
  const matchingSkills = allSkills.filter((s) => s.dirName === skillName);
  const targetProvider = options.providerFilter;
  let relocationInfo: RelocationInfo | null = null;
  if (targetProvider) {
    relocationInfo = buildRelocationInfo(plan, matchingSkills, targetProvider);
  }

  // Show removal plan with details
  console.error(ansi.bold("Removal plan:"));
  console.error(`  ${ansi.dim("Scope:")} ${options.scopeFilter || "both"}`);
  if (targetProvider) {
    console.error(`  ${ansi.dim("Tool:")} ${targetProvider}`);
    if (relocationInfo?.repointOnly) {
      console.error(
        `  ${ansi.yellow("⚠ Links will be repointed to the kept copy:")} ${relocationInfo.toPath} (${relocationInfo.toProvider})`,
      );
    } else if (relocationInfo?.needed) {
      console.error(
        `  ${ansi.yellow("⚠ Real folder relocation:")} ${relocationInfo.fromPath} → ${relocationInfo.toPath} (${relocationInfo.toProvider})`,
      );
    }
  }
  console.error("");
  // A copy in a legacy provider folder says so (#770).
  const legacyNotes = new Map(
    matchingSkills.flatMap((s) =>
      (s.warnings ?? [])
        .filter((w) => w.category === LEGACY_PROVIDER_PATH_CATEGORY)
        .map((w) => [s.originalPath, w.message] as const),
    ),
  );
  for (const target of existing) {
    const note = legacyNotes.get(
      target.replace(/ \((directory|symlink|dangling symlink)\)$/, ""),
    );
    const shown = note ? ` ${ansi.dim(`— ${stripControlBytes(note)}`)}` : "";
    console.error(
      `  ${ansi.red("•")} ${stripControlBytes(shortenPath(target))}${shown}`,
    );
  }

  if (!args.flags.yes) {
    // Interactive confirmation
    if (!process.stdin.isTTY) {
      error(
        "Cannot prompt for confirmation in non-interactive mode. Use --yes to skip.",
      );
      process.exit(2);
    }
    process.stderr.write(`\n${ansi.bold("Proceed with removal?")} [y/N] `);
    const answer = await readLine();
    if (answer.toLowerCase() !== "y" && answer.toLowerCase() !== "yes") {
      console.error("Aborted.");
      process.exit(0);
    }
  }

  // Snapshot canonical paths before removal so post-removal checks still match
  // symlinked roots (e.g. /var -> /private/var) even if empty parents are cleaned.
  const plannedCanonical = new Map<string, string>(
    await Promise.all(
      plan.directories.map(
        async (d) => [d.path, await realEntryPath(d.path)] as const,
      ),
    ),
  );

  // When relocation is needed, pass the full RelocationInfo so executeRemoval
  // physically renames the real folder rather than deleting it and symlinking
  // to the original (which would have been the about-to-be-deleted path).
  let log: string[];
  try {
    log = await executeRemoval(
      plan,
      undefined,
      relocationInfo?.needed ? relocationInfo : undefined,
    );
  } catch (err) {
    // executeRemoval throws when a relocation rename/EXDEV-fallback fails.
    // Surface any partial log entries (including the failure message it
    // pushed before throwing) so the user sees what happened, then exit
    // non-zero — don't print "Done." for a half-finished uninstall.
    const rawLog = (err as { log?: unknown } | null)?.log;
    const partialLog: string[] = Array.isArray(rawLog) ? rawLog : [];
    for (const entry of partialLog) {
      console.error(entry);
    }
    error(errorMessage(err) || "Uninstall failed.");
    process.exit(1);
  }
  for (const entry of log) {
    console.error(entry);
  }

  // Lock-entry cleanup. The lock schema stores one entry per skill name,
  // keyed on a single provider field. On a full uninstall (no `-t`) we
  // drop the entry. On a partial uninstall (`-t <provider>`) with other
  // providers' instances still present, we MUST keep source-tracking
  // metadata (`source`, `commitHash`, `ref`) alive for the survivors:
  //
  //   • Real-folder relocation (a real folder was moved to a kept
  //     provider's slot) — repoint the lock entry's `provider` field at
  //     the new home so `asm list`/`asm update` use the right path.
  //   • Two-real-folders or repoint-only — at least one surviving
  //     provider has a real folder, so source-tracking metadata stays
  //     useful even if the entry's `provider` field is now stale
  //     relative to which install survived.
  //
  // Known limitation: in the two-real-folders case the lock points at
  // ONE provider only; that provider may not be the one that survived.
  // Per-provider lock entries are the long-term fix (tracked separately).
  // Confirm which planned targets are actually gone on disk before dropping
  // lock metadata: executeRemoval catches unlink/rm errors and skips linkOnly
  // paths that turned into real directories, leaving them on disk.
  const removedDirSet = new Set<string>();
  const remainingDirs: string[] = [];
  const removedScopes = new Set<"global" | "project">();
  for (const d of plan.directories) {
    const abs = resolve(d.path);
    const stillPresent = await lstat(d.path)
      .then(() => true)
      .catch(
        (err: NodeJS.ErrnoException) =>
          err.code !== "ENOENT" && err.code !== "ENOTDIR",
      );
    if (stillPresent) {
      remainingDirs.push(d.path);
    } else {
      removedDirSet.add(abs);
      const canon = plannedCanonical.get(d.path);
      if (canon) removedDirSet.add(canon);
      if (d.scope) removedScopes.add(d.scope);
    }
  }
  const survivingInstances = matchingSkills.filter(
    (s) => !removedDirSet.has(resolve(s.originalPath)),
  );
  const survivingDangling = matchingDanglingAll.filter(
    (d) => !removedDirSet.has(resolve(d.originalPath)),
  );
  const relocationCompleted = Boolean(
    targetProvider &&
    relocationInfo?.needed &&
    !relocationInfo.repointOnly &&
    removedDirSet.has(resolve(relocationInfo.fromPath)) &&
    survivingInstances.length > 0,
  );
  try {
    const lockSkills = (await readLockReadOnly()).skills;
    const lockEntry = Object.hasOwn(lockSkills, skillName)
      ? lockSkills[skillName]
      : undefined;
    if (lockEntry) {
      const lockScope = lockEntry.scope ?? "global";
      const lockTarget = resolveLockEntryTarget(skillName, lockEntry, config);
      const lockTargetCanonical = lockTarget
        ? await realEntryPath(lockTarget)
        : null;

      let relocationHandledLock = false;
      if (relocationCompleted && relocationInfo) {
        const relocatedFromDir = plan.directories.find(
          (d) => resolve(d.path) === resolve(relocationInfo.fromPath),
        );
        const relocatedFromScope = relocatedFromDir?.scope;
        const relocatedToScope = survivingInstances.find(
          (s) => resolve(s.originalPath) === resolve(relocationInfo.toPath),
        )?.scope;
        const relocatedFromCanonical =
          (relocatedFromDir
            ? plannedCanonical.get(relocatedFromDir.path)
            : undefined) ?? (await realEntryPath(relocationInfo.fromPath));
        const lockTracksRelocated =
          lockEntry.provider === relocationInfo.fromProvider &&
          (!relocatedFromScope || lockScope === relocatedFromScope) &&
          lockTarget !== null &&
          (resolve(lockTarget) === resolve(relocationInfo.fromPath) ||
            (lockTargetCanonical !== null &&
              lockTargetCanonical === relocatedFromCanonical));
        if (lockTracksRelocated) {
          // Record a completed real-folder relocation (including its new
          // scope if moved across scopes) even if a separate planned target
          // remains on disk (keeping the lock entry and non-zero exit).
          await setLockEntryProvider(
            skillName,
            relocationInfo.toProvider,
            relocationInfo.toPath,
            relocatedToScope ?? lockScope,
          );
          relocationHandledLock = true;
        } else if (
          lockScope === "project" &&
          !lockEntry.targetDir &&
          lockEntry.provider === relocationInfo.fromProvider &&
          (!relocatedFromScope || relocatedFromScope === "project")
        ) {
          // A legacy project lock entry without targetDir does not identify
          // which project folder it belongs to (#1021), so keep it untouched
          // to protect unrelated projects and warn explicitly.
          console.error(
            ansi.yellow(
              stripControlBytes(
                `Warning: lock entry for "${skillName}" is a project install from an older asm without targetDir, so asm cannot tell whether it belongs to the relocated folder. Kept its lock entry unchanged (${shortenPath(getLockPath())}).`,
              ),
            ),
          );
          relocationHandledLock = true;
        }
      }

      if (relocationHandledLock || remainingDirs.length > 0) {
        // Lock already reflects completed relocation (or preserved an
        // ambiguous legacy project entry), or retain lock metadata when any
        // planned target could not be removed.
      } else {
        const lockTargetRemoved =
          lockTarget !== null &&
          (removedDirSet.has(resolve(lockTarget)) ||
            (lockTargetCanonical !== null &&
              removedDirSet.has(lockTargetCanonical)));
        const lockTargetSurvivesOutsidePlan =
          !lockTargetRemoved &&
          (await isSurvivingLockInstall(
            lockTarget,
            lockScope,
            options.scopeFilter,
            removedScopes.has(lockScope),
          ));

        if (lockTargetSurvivesOutsidePlan) {
          // Preserve lock metadata when its recorded install survives outside
          // the removal scope/plan (for example, `-s project` removing a
          // project dangling link while a global install remains live).
        } else if (targetProvider && survivingInstances.length > 0) {
          if (lockTargetRemoved) {
            const lockProviderSurvives = survivingInstances.some(
              (s) => s.provider === lockEntry.provider && s.scope === lockScope,
            );
            if (!lockProviderSurvives) {
              // Drop the lock entry instead of repointing it onto an
              // independent copy in another tool, which may be hand-written
              // or from a different source and would be overwritten by
              // `asm update`.
              await removeLockEntry(skillName);
            }
          }
          // Otherwise keep the lock entry as-is: relocation updated it above,
          // or the lock already names a surviving install's provider.
        } else if (targetProvider && survivingDangling.length > 0) {
          if (lockEntry.provider === targetProvider) {
            await removeLockEntry(skillName);
          }
        } else {
          await removeLockEntry(skillName);
        }
      }
    }
  } catch {
    // Lock cleanup failure is non-fatal
  }

  if (remainingDirs.length > 0) {
    error(
      `Uninstall incomplete: ${remainingDirs.length} target(s) still present on disk.`,
    );
    process.exit(1);
  }

  console.error(ansi.green("\nDone."));
}
