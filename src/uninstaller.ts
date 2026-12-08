import {
  rm,
  readFile,
  writeFile,
  access,
  lstat,
  rename,
  readdir,
  mkdir,
  unlink,
  readlink,
  realpath,
} from "fs/promises";
import { join, resolve, dirname, relative } from "path";
import { homedir } from "os";
import { resolveProviderPath } from "./config";
import { stripControlBytes } from "./utils/control-chars";
import { createDirSymlink, isPathInside } from "./utils/fs";
import { readLockReadOnly } from "./utils/lock";
import { findPathOverlap, realEntryPath } from "./utils/path-overlap";
import type {
  SkillInfo,
  RemovalPlan,
  RemovalOptions,
  RelocationInfo,
  AppConfig,
  Scope,
} from "./utils/types";

const HOME = homedir();

export function buildRemovalPlan(
  skill: SkillInfo,
  config: AppConfig,
): RemovalPlan {
  if (skill.isGhost) {
    return { directories: [], ruleFiles: [], agentsBlocks: [] };
  }

  const plan: RemovalPlan = {
    directories: [],
    ruleFiles: [],
    agentsBlocks: [],
  };

  // The skill directory itself
  plan.directories.push({
    path: skill.originalPath,
    isSymlink: skill.isSymlink,
  });

  const name = skill.dirName;

  // Check for tool-specific rule files (project scope only)
  if (skill.scope === "project") {
    plan.ruleFiles.push(
      resolve(".cursor", "rules", `${name}.mdc`),
      resolve(".windsurf", "rules", `${name}.md`),
      resolve(".github", "instructions", `${name}.instructions.md`),
    );
    plan.agentsBlocks.push({ file: resolve("AGENTS.md"), skillName: name });
  }

  if (skill.scope === "global") {
    // Check AGENTS.md for all enabled providers with global paths
    for (const provider of config.providers) {
      if (!provider.enabled) continue;
      const globalDir = resolveProviderPath(provider.global);
      const agentsMdPath = join(dirname(globalDir), "AGENTS.md");
      plan.agentsBlocks.push({ file: agentsMdPath, skillName: name });
    }
    // Also check ~/.codex/AGENTS.md explicitly (common location)
    const codexAgentsMd = join(HOME, ".codex", "AGENTS.md");
    const alreadyIncluded = plan.agentsBlocks.some(
      (b) => b.file === codexAgentsMd,
    );
    if (!alreadyIncluded) {
      plan.agentsBlocks.push({ file: codexAgentsMd, skillName: name });
    }
  }

  return plan;
}

export function buildFullRemovalPlan(
  dirName: string,
  allSkills: SkillInfo[],
  config: AppConfig,
  options?: RemovalOptions,
): RemovalPlan {
  const allMatching = allSkills.filter(
    (s) => s.dirName === dirName && !s.isGhost,
  );
  let matching = allMatching;
  if (options?.providerFilter) {
    matching = matching.filter((s) => s.provider === options.providerFilter);
  }
  if (options?.scopeFilter) {
    matching = matching.filter((s) => s.scope === options.scopeFilter);
  }
  if (matching.length === 0) {
    return { directories: [], ruleFiles: [], agentsBlocks: [] };
  }

  // Providers (per scope) that still have surviving instances after the
  // filter — their AGENTS.md must NOT be touched.
  const survivingKeys = new Set(
    allMatching
      .filter((s) => !matching.includes(s))
      .map((s) => `${s.provider}::${s.scope}`),
  );

  // Map an AGENTS.md path to the (provider, scope) it belongs to, so we
  // can decide whether the block is safe to strip.
  function classifyAgentsMd(
    file: string,
  ): { provider: string; scope: Scope } | null {
    // Project-scope AGENTS.md is at <cwd>/AGENTS.md
    if (file === resolve("AGENTS.md")) {
      // Belongs to whichever project provider the matching set covers.
      // For project scope, any surviving project instance keeps it alive.
      const projectSurvivor = Array.from(survivingKeys).find((k) =>
        k.endsWith("::project"),
      );
      if (projectSurvivor) {
        return { provider: projectSurvivor.split("::")[0], scope: "project" };
      }
      return null;
    }
    // Global AGENTS.md is at <providerGlobalDir>/../AGENTS.md
    for (const provider of config.providers) {
      const globalDir = resolveProviderPath(provider.global);
      const agentsMdPath = join(dirname(globalDir), "AGENTS.md");
      if (file === agentsMdPath) {
        return { provider: provider.name, scope: "global" };
      }
    }
    // Explicit codex fallback (~/.codex/AGENTS.md)
    if (file === join(HOME, ".codex", "AGENTS.md")) {
      return { provider: "codex", scope: "global" };
    }
    return null;
  }

  const combined: RemovalPlan = {
    directories: [],
    ruleFiles: [],
    agentsBlocks: [],
  };

  const seenDirs = new Set<string>();
  const seenRules = new Set<string>();
  const seenBlocks = new Set<string>();

  for (const skill of matching) {
    const plan = buildRemovalPlan(skill, config);

    for (const dir of plan.directories) {
      if (!seenDirs.has(dir.path)) {
        seenDirs.add(dir.path);
        combined.directories.push(dir);
      }
    }

    for (const rule of plan.ruleFiles) {
      if (!seenRules.has(rule)) {
        seenRules.add(rule);
        combined.ruleFiles.push(rule);
      }
    }

    for (const block of plan.agentsBlocks) {
      const key = `${block.file}::${block.skillName}`;
      if (seenBlocks.has(key)) continue;

      const classified = classifyAgentsMd(block.file);
      if (classified) {
        const survivorKey = `${classified.provider}::${classified.scope}`;
        if (survivingKeys.has(survivorKey)) continue;
      }

      seenBlocks.add(key);
      combined.agentsBlocks.push(block);
    }
  }

  return combined;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function removeAgentsMdBlock(
  filePath: string,
  skillName: string,
): Promise<void> {
  if (!(await fileExists(filePath))) return;

  let content = await readFile(filePath, "utf-8");
  let modified = false;

  // Try both new and old marker formats for backward compatibility
  for (const prefix of ["agent-skill-manager", "skill-manager", "pskills"]) {
    const startMarker = `<!-- ${prefix}: ${skillName} -->`;
    const endMarker = `<!-- /${prefix}: ${skillName} -->`;

    const startIdx = content.indexOf(startMarker);
    const endIdx = content.indexOf(endMarker);

    if (startIdx === -1 || endIdx === -1) continue;

    let removeStart = startIdx;
    if (removeStart > 0 && content[removeStart - 1] === "\n") {
      removeStart--;
    }

    const removeEnd = endIdx + endMarker.length;
    let actualEnd = removeEnd;
    if (actualEnd < content.length && content[actualEnd] === "\n") {
      actualEnd++;
    }

    content = content.slice(0, removeStart) + content.slice(actualEnd);
    modified = true;
  }

  if (!modified) return;
  await writeFile(filePath, content, "utf-8");
}

export function findRelocationTarget(
  skillInstances: SkillInfo[],
  removedProvider: string,
): { path: string; provider: string } | null {
  const remaining = skillInstances.filter(
    (s) => s.provider !== removedProvider,
  );
  if (remaining.length === 0) return null;

  const realFolder = remaining.find((s) => !s.isSymlink);
  if (realFolder) {
    return { path: realFolder.originalPath, provider: realFolder.provider };
  }

  return { path: remaining[0].originalPath, provider: remaining[0].provider };
}

export function buildRelocationInfo(
  plan: RemovalPlan,
  skillInstances: SkillInfo[],
  removedProvider: string,
): RelocationInfo | null {
  const hasRealFolder = plan.directories.some((d) => !d.isSymlink);
  if (!hasRealFolder) return null;

  const remaining = skillInstances.filter(
    (s) => s.provider !== removedProvider,
  );
  if (remaining.length === 0) return null;

  const target = findRelocationTarget(skillInstances, removedProvider);
  if (!target) return null;

  const realDir = plan.directories.find((d) => !d.isSymlink);
  const repointPaths = remaining
    .map((s) => s.originalPath)
    .filter((p) => p !== target.path);

  // If the relocation target is itself a real folder, the kept provider
  // already has the content — don't rename (that would destroy it). But
  // surviving symlinks may still point at the about-to-be-removed real
  // folder; without repointing they become dangling. Emit a repoint-only
  // plan when there's at least one symlink to fix; otherwise skip.
  const targetInstance = remaining.find((s) => s.originalPath === target.path);
  if (targetInstance && !targetInstance.isSymlink) {
    if (repointPaths.length === 0) return null;
    return {
      needed: true,
      fromProvider: removedProvider,
      fromPath: realDir?.path || "",
      toProvider: target.provider,
      toPath: target.path,
      repointPaths,
      repointOnly: true,
    };
  }

  return {
    needed: true,
    fromProvider: removedProvider,
    fromPath: realDir?.path || "",
    toProvider: target.provider,
    toPath: target.path,
    repointPaths,
  };
}

// ─── Never remove the source through a linked provider folder (#1021) ───────

/** A skill folder `asm uninstall` will not remove, and why. */
export interface RemovalRefusal {
  path: string;
  reason: string;
}

/**
 * The first link among the folders above `path`, up to the project or HOME
 * it lives in: a linked provider folder (`.claude/skills -> ../skills`,
 * `~/.claude/skills -> <collection>`). Links above the project or HOME
 * (`/home -> /data/home`) do not count. Null when there is none.
 */
async function linkedFolderOf(path: string): Promise<string | null> {
  const abs = resolve(path);
  const anchor =
    [process.cwd(), homedir()]
      .map((dir) => resolve(dir))
      .filter((dir) => dir !== abs && isPathInside(dir, abs))
      .sort((a, b) => b.length - a.length)[0] ?? dirname(dirname(abs));
  for (let dir = dirname(abs); dir !== anchor; dir = dirname(dir)) {
    if (!isPathInside(anchor, dir)) break;
    if ((await lstat(dir).catch(() => null))?.isSymbolicLink()) return dir;
  }
  return null;
}

/**
 * Whether the lock says asm put `path` there: the copy `asm install` made,
 * at the real location recorded when it was installed (`targetRealPath`),
 * or a `-p all` link that leads to such a copy. A recorded `targetDir` alone
 * proves nothing: a provider folder linked to a collection after the
 * install makes that path name the collection's own folder.
 */
async function installedByAsm(
  path: string,
  isLink: boolean,
  installs: Array<{ targetDir: string; targetRealPath: string }>,
): Promise<boolean> {
  const entry = await realEntryPath(path);
  const leadsTo = isLink ? await realpath(path).catch(() => null) : null;
  for (const { targetDir, targetRealPath } of installs) {
    if (targetRealPath === entry) return true;
    if (
      leadsTo &&
      (await realEntryPath(targetDir)) === targetRealPath &&
      (await realpath(targetDir).catch(() => null)) === leadsTo
    )
      return true;
  }
  return false;
}

/**
 * Each folder in `plan` that must not be removed (#1021):
 *
 * - one reached through a linked provider folder, unless the lock shows asm
 *   installed it there. That folder is the collection's own skill, the source;
 *   main deleted it, and the provider folder link with it;
 * - one that is or holds a local source asm installed from
 *   (`findPathOverlap`). A link that only leads there is fine: it is unlinked.
 *
 * Empty when the plan may run.
 */
export async function findRemovalRefusals(
  plan: RemovalPlan,
): Promise<RemovalRefusal[]> {
  const refusals: RemovalRefusal[] = [];
  if (plan.directories.length === 0) return refusals;
  const lock = await readLockReadOnly().catch(() => null);
  const entries = Object.values(lock?.skills ?? {});
  const installs = entries.flatMap((e) =>
    e.targetDir && e.targetRealPath
      ? [{ targetDir: e.targetDir, targetRealPath: e.targetRealPath }]
      : [],
  );
  const sources = entries.flatMap((e) =>
    e.source.startsWith("local:")
      ? [join(e.source.slice("local:".length), e.skillPath ?? "")]
      : [],
  );
  for (const dir of plan.directories) {
    const info = await lstat(dir.path).catch(() => null);
    if (!info) continue;
    const isLink = info.isSymbolicLink();
    const shown = stripControlBytes(dir.path);
    const linked = await linkedFolderOf(dir.path);
    if (linked && !(await installedByAsm(dir.path, isLink, installs))) {
      const to = await readlink(linked).catch(() => "?");
      const real = await realEntryPath(dir.path);
      refusals.push({
        path: dir.path,
        reason: `${shown} is reached through the linked folder ${stripControlBytes(linked)} -> ${stripControlBytes(to)}: it is ${stripControlBytes(real)}, the skill's source, not a copy asm installed`,
      });
      continue;
    }
    // A folder inside a source is not refused: a project's own
    // `.claude/skills/x` sits inside a repo-root skill installed from ".".
    for (const source of sources) {
      const o = await findPathOverlap(dir.path, source);
      if (!o || o.via === "followed" || o.relation === "a-inside-b") continue;
      refusals.push({
        path: dir.path,
        reason: `${shown} ${o.relation === "same" ? "is" : "holds"} the source ${stripControlBytes(source)} the skill was installed from`,
      });
      break;
    }
  }
  return refusals;
}

export async function cleanEmptyParentDirs(paths: string[]): Promise<string[]> {
  const cleaned: string[] = [];
  const seen = new Set<string>();

  for (const p of paths) {
    const parent = dirname(p);
    if (seen.has(parent)) continue;
    seen.add(parent);

    try {
      // A provider folder that is a link is the user's: never removed (#1021).
      if ((await lstat(parent)).isSymbolicLink()) continue;
      const entries = await readdir(parent);
      // .DS_Store is OS noise (macOS Finder); a checked-in .gitkeep is a
      // deliberate placeholder and must keep the directory alive.
      const filtered = entries.filter((e) => e !== ".DS_Store");
      if (filtered.length === 0) {
        await rm(parent, { recursive: true, force: true });
        cleaned.push(parent);
      }
    } catch {
      // directory doesn't exist or can't be read — skip
    }
  }

  return cleaned;
}

export async function executeRemoval(
  plan: RemovalPlan,
  symlinkTo?: string,
  relocation?: RelocationInfo,
): Promise<string[]> {
  const log: string[] = [];

  // Nothing runs when any folder is the source (#1021): `asm uninstall`
  // checks first and exits 1; other callers get the reasons in the log.
  const refusals = await findRemovalRefusals(plan);
  if (refusals.length > 0) {
    for (const r of refusals) log.push(`Refused to remove ${r.reason}.`);
    return log;
  }

  // When a relocation is requested, physically move the real folder to
  // the kept provider's slot BEFORE removing the source directory. This
  // is the only safe order: a delete-then-symlink-to-sibling sequence
  // would orphan the original symlink at the target slot and lose data
  // when symlinks were the surviving instances.
  //
  // In repoint-only mode, the target already holds a real folder — skip
  // the rename and only repoint surviving symlinks so they don't dangle
  // when the removed provider's real folder gets deleted below.
  if (relocation?.needed) {
    if (!relocation.repointOnly) {
      try {
        const targetParent = dirname(relocation.toPath);
        await mkdir(targetParent, { recursive: true });

        // The target slot is currently a symlink (or stale entry) pointing
        // back at fromPath. Unlink it so rename has a clean destination.
        try {
          await unlink(relocation.toPath);
        } catch (err: unknown) {
          if (
            !(err instanceof Error) ||
            !("code" in err) ||
            err.code !== "ENOENT"
          ) {
            // Best-effort: if it's a non-empty dir we can't move over, fall
            // back to a full remove so rename can proceed.
            await rm(relocation.toPath, { recursive: true, force: true });
          }
        }

        try {
          await rename(relocation.fromPath, relocation.toPath);
        } catch (err: unknown) {
          if (err instanceof Error && "code" in err && err.code === "EXDEV") {
            // Cross-device rename — fall back to recursive copy + remove.
            // Rare on a single-user machine but possible when ~/.claude and
            // ~/.codex live on different mounts (NFS, encrypted volumes).
            const { cp } = await import("fs/promises");
            try {
              await cp(relocation.fromPath, relocation.toPath, {
                recursive: true,
                preserveTimestamps: true,
              });
            } catch (cpErr: unknown) {
              // Partial copy at toPath if cp threw mid-way (disk full, perm
              // error on a specific file). Best-effort clean it up so the
              // user isn't left with a half-migrated skill; fromPath is still
              // intact because the rm below only runs after a successful cp,
              // so re-running uninstall remains safe. Surface the original
              // cp error so the outer catch wraps it as a relocation failure.
              try {
                await rm(relocation.toPath, { recursive: true, force: true });
              } catch (cleanupErr: unknown) {
                const msg =
                  cleanupErr instanceof Error
                    ? cleanupErr.message
                    : String(cleanupErr);
                log.push(
                  `Failed to clean up partial copy at ${relocation.toPath}: ${msg}`,
                );
              }
              throw cpErr;
            }
            await rm(relocation.fromPath, { recursive: true, force: true });
          } else {
            throw err;
          }
        }
        log.push(
          `Relocated real folder: ${relocation.fromPath} -> ${relocation.toPath}`,
        );
      } catch (err: unknown) {
        // Relocation is load-bearing: if the rename/EXDEV-fallback fails
        // we must NOT continue (repointing surviving symlinks at an empty
        // toPath would dangle them, and the standard removal loop would
        // delete the still-intact source). Push the human-readable log
        // entry so callers can surface it, then throw so cmdUninstall
        // exits non-zero rather than printing "Done."
        const msg = err instanceof Error ? err.message : String(err);
        log.push(`Failed to relocate real folder: ${msg}`);
        const wrapped: Error & { log?: string[] } = new Error(
          `Failed to relocate real folder: ${msg}`,
        );
        wrapped.log = log;
        throw wrapped;
      }
    }

    // Re-point any other surviving symlinks at the new canonical path.
    // Each repoint is isolated so one failure doesn't abort the rest;
    // failures log the from/to so the user can recreate the symlink.
    for (const repointPath of relocation.repointPaths || []) {
      const parentDir = dirname(repointPath);
      const relTarget = relative(parentDir, relocation.toPath);
      try {
        try {
          await unlink(repointPath);
        } catch (err: unknown) {
          if (
            !(err instanceof Error) ||
            !("code" in err) ||
            err.code !== "ENOENT"
          ) {
            await rm(repointPath, { recursive: true, force: true });
          }
        }
        await mkdir(parentDir, { recursive: true });
        await createDirSymlink(relTarget, repointPath);
        log.push(`Repointed symlink: ${repointPath} -> ${relTarget}`);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        log.push(
          `Failed to repoint symlink ${repointPath} -> ${relTarget}: ${msg}. To fix manually: ln -sfn ${relocation.toPath} ${repointPath}`,
        );
      }
    }
  }

  // Remove directories/symlinks. When a relocation just moved fromPath
  // away, skip removing it here — rename already consumed the entry. In
  // repoint-only mode no rename happened, so the source still needs to
  // be removed below.
  for (const dir of plan.directories) {
    try {
      if (
        relocation?.needed &&
        !relocation.repointOnly &&
        resolve(dir.path) === resolve(relocation.fromPath)
      ) {
        continue;
      }

      if (symlinkTo && resolve(dir.path) === resolve(symlinkTo)) {
        log.push(`Skipped same-path removal: ${dir.path}`);
        continue;
      }

      // lstat now, not the scan's view: unlink a link, never recurse through it.
      const now = await lstat(dir.path).catch(() => null);
      if (now ? now.isSymbolicLink() : dir.isSymlink) {
        await unlink(dir.path);
        log.push(`Removed symlink: ${dir.path}`);
      } else {
        await rm(dir.path, { recursive: true, force: true });
        log.push(`Removed directory: ${dir.path}`);
      }

      // Replace with symlink to kept instance (for duplicate removal).
      // Not used in the relocation flow — relocation already handled it.
      if (
        !relocation?.needed &&
        symlinkTo &&
        resolve(dir.path) !== resolve(symlinkTo)
      ) {
        const parentDir = dirname(dir.path);
        const relTarget = relative(parentDir, symlinkTo);
        await createDirSymlink(relTarget, dir.path);
        log.push(`Created symlink: ${dir.path} -> ${relTarget}`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      log.push(`Failed to remove ${dir.path}: ${msg}`);
    }
  }

  // Clean up empty parent directories
  const removedDirs = plan.directories.map((d) => d.path);
  const emptyDirs = await cleanEmptyParentDirs(removedDirs);
  for (const dir of emptyDirs) {
    log.push(`Removed empty parent directory: ${dir}`);
  }

  // Remove rule files
  for (const ruleFile of plan.ruleFiles) {
    if (await fileExists(ruleFile)) {
      try {
        await rm(ruleFile);
        log.push(`Removed rule file: ${ruleFile}`);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        log.push(`Failed to remove ${ruleFile}: ${msg}`);
      }
    }
  }

  // Remove AGENTS.md blocks
  for (const block of plan.agentsBlocks) {
    try {
      await removeAgentsMdBlock(block.file, block.skillName);
      log.push(`Cleaned AGENTS.md block in: ${block.file}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      log.push(`Failed to clean AGENTS.md block: ${msg}`);
    }
  }

  return log;
}

export async function getExistingTargets(plan: RemovalPlan): Promise<string[]> {
  const existing: string[] = [];

  for (const dir of plan.directories) {
    if (await fileExists(dir.path)) {
      const lstats = await lstat(dir.path);
      const type = lstats.isSymbolicLink() ? "symlink" : "directory";
      existing.push(`${dir.path} (${type})`);
    }
  }

  for (const ruleFile of plan.ruleFiles) {
    if (await fileExists(ruleFile)) {
      existing.push(ruleFile);
    }
  }

  for (const block of plan.agentsBlocks) {
    if (await fileExists(block.file)) {
      const content = await readFile(block.file, "utf-8");
      // Check both new and old marker formats
      if (
        content.includes(`<!-- agent-skill-manager: ${block.skillName} -->`) ||
        content.includes(`<!-- skill-manager: ${block.skillName} -->`) ||
        content.includes(`<!-- pskills: ${block.skillName} -->`)
      ) {
        existing.push(`${block.file} (AGENTS.md block)`);
      }
    }
  }

  return existing;
}
