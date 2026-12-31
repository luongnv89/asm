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
import { basename, join, resolve, dirname, relative } from "path";
import { homedir } from "os";
import { legacyGlobalDir, resolveProviderPath } from "./config";
import { stripControlBytes } from "./utils/control-chars";
import { createDirSymlink } from "./utils/fs";
import {
  linkedAncestorOf,
  linkedRemovalRefusal,
  realEntryPath,
} from "./utils/path-overlap";
import type {
  SkillInfo,
  RemovalPlan,
  RemovalOptions,
  RelocationInfo,
  AppConfig,
  Scope,
  SkillsFolder,
} from "./utils/types";

const HOME = homedir();

/**
 * The skills folders, global and project, of every tool but the one `skill`
 * belongs to (#1104). A tool disabled in asm counts: it still reads its
 * folder. The skill's own tool does not: a project folder that links to the
 * same tool's global one is that global install (#806).
 */
function otherSkillsFolders(
  skill: SkillInfo,
  config: AppConfig,
): SkillsFolder[] {
  const folders: SkillsFolder[] = [];
  for (const p of config.providers) {
    if (p.name === skill.provider) continue;
    const add = (dir: string, scope: SkillsFolder["scope"]) =>
      folders.push({ dir, scope, toolLabel: p.label });
    add(resolveProviderPath(p.global), "global");
    const legacy = legacyGlobalDir(p);
    if (legacy) add(legacy, "global");
    add(resolveProviderPath(p.project), "project");
  }
  for (const custom of config.customPaths) {
    if (skill.provider === "custom" && custom.label === skill.providerLabel)
      continue;
    folders.push({
      dir: resolveProviderPath(custom.path),
      scope: custom.scope,
      toolLabel: custom.label,
    });
  }
  return folders;
}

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
    scope: skill.scope,
    otherFolders: otherSkillsFolders(skill, config),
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

/** Returns whether a block was removed from the file. */
async function removeAgentsMdBlock(
  filePath: string,
  skillName: string,
): Promise<boolean> {
  if (!(await fileExists(filePath))) return false;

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

  if (!modified) return false;
  await writeFile(filePath, content, "utf-8");
  return true;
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
  // Only links are repointed (#1049): a surviving real folder is another
  // tool's own copy and is never replaced.
  const repointPaths = remaining
    .filter((s) => s.isSymlink)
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

// ─── Never remove a folder reached through a link (#1021) ──────────────────

/** A skill folder `asm uninstall` will not remove, and why. */
export interface RemovalRefusal {
  path: string;
  reason: string;
}

/** The link that makes `other` the real folder `folder`, or null. */
async function linkToFolder(
  other: SkillsFolder,
  folder: string,
): Promise<string | null> {
  if ((await realpath(other.dir).catch(() => null)) !== folder) return null;
  return linkedAncestorOf(join(other.dir, "skill"), other.scope);
}

/**
 * Why the real folder `dir` must stay: another tool's skills folder is a link
 * to the folder it is in, so that tool would lose the skill too (#1104). Null
 * when no tool does, or when `dir` is a link: only the link is removed. Paths
 * in `planned` are skipped, since the plan already names that tool's entry.
 */
async function sharedFolderRefusal(
  dir: RemovalPlan["directories"][number],
  planned: ReadonlySet<string>,
): Promise<string | null> {
  const info = await lstat(dir.path).catch(() => null);
  if (!info || info.isSymbolicLink()) return null;
  const folder = await realpath(dirname(dir.path)).catch(() => null);
  if (folder === null) return null;

  const users = new Set<string>();
  for (const other of dir.otherFolders ?? []) {
    const entry = join(other.dir, basename(dir.path));
    if (planned.has(resolve(entry))) continue;
    const link = await linkToFolder(other, folder);
    if (!link) continue;
    const to = await readlink(link).catch(() => "?");
    users.add(`${other.toolLabel} through the linked folder ${link} -> ${to}`);
  }
  if (users.size === 0) return null;
  return stripControlBytes(
    `${dir.path} is also used by ${[...users].join(" and by ")}: it is the ` +
      `same folder. asm does not delete a skill another tool still uses. ` +
      `Delete it yourself if you want it gone from every tool.`,
  );
}

/** Whether both paths lead to the same place on disk. */
async function sameRealPath(a: string, b: string): Promise<boolean> {
  const [ra, rb] = await Promise.all(
    [a, b].map((p) => realpath(p).catch(() => resolve(p))),
  );
  return ra === rb;
}

/**
 * Each folder in `plan` that must not be removed, decided from the disk
 * alone; the lock is not trusted. An entry that is a link is never refused:
 * only the link is removed. Refused are:
 *
 * - a real folder reached through a linked ancestor (`.claude/skills ->
 *   ../skills`, `~/.claude -> ~/dot/claude`), even one asm installed there:
 *   deleting it deletes what the link leads to, such as the user's collection
 *   (#1021, `linkedRemovalRefusal`);
 * - a real folder another tool reaches through such a link
 *   (`~/.codex/skills -> ~/.claude/skills`): both tools would lose it (#1104).
 *   Not when `symlinkTo`, a copy elsewhere, takes its place: the other tool
 *   then finds that copy.
 *
 * Empty when the plan may run.
 */
export async function findRemovalRefusals(
  plan: RemovalPlan,
  symlinkTo?: string,
): Promise<RemovalRefusal[]> {
  const refusals: RemovalRefusal[] = [];
  const planned = new Set(plan.directories.map((d) => resolve(d.path)));
  for (const dir of plan.directories) {
    let reason = await linkedRemovalRefusal(dir.path, dir.scope);
    if (!reason && !(symlinkTo && !(await sameRealPath(symlinkTo, dir.path))))
      reason = await sharedFolderRefusal(dir, planned);
    if (reason) refusals.push({ path: dir.path, reason });
  }
  return refusals;
}

/**
 * Remove the emptied parent folder of each removed path. A bare string is
 * judged as a global entry; pass `{ path, scope }` for a project one (#1021).
 * A folder one of `otherFolders` links to stays, or that link dangles (#1104).
 */
export async function cleanEmptyParentDirs(
  paths: Array<string | Omit<RemovalPlan["directories"][number], "isSymlink">>,
): Promise<string[]> {
  const cleaned: string[] = [];
  const seen = new Set<string>();

  for (const item of paths) {
    const p = typeof item === "string" ? item : item.path;
    const scope = typeof item === "string" ? undefined : item.scope;
    const others = typeof item === "string" ? [] : (item.otherFolders ?? []);
    const parent = dirname(p);
    if (seen.has(parent)) continue;
    seen.add(parent);

    try {
      // A provider folder that is a link, or sits behind one, is the user's:
      // never removed (#1021).
      if ((await lstat(parent)).isSymbolicLink()) continue;
      if (await linkedAncestorOf(p, scope)) continue;
      const entries = await readdir(parent);
      // .DS_Store is OS noise (macOS Finder); a checked-in .gitkeep is a
      // deliberate placeholder and must keep the directory alive.
      const filtered = entries.filter((e) => e !== ".DS_Store");
      if (filtered.length === 0) {
        const folder = await realpath(parent);
        const links = await Promise.all(
          others.map((other) => linkToFolder(other, folder)),
        );
        if (links.some((link) => link !== null)) continue;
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

  // Nothing runs when any folder is reached through a link (#1021) or used by
  // another tool through one (#1104): `asm uninstall` and `asm audit -y` check
  // first; the TUI gets the log.
  const refusals = await findRemovalRefusals(plan, symlinkTo);
  if (refusals.length > 0) {
    for (const r of refusals) log.push(`Refused to remove: ${r.reason}`);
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

        // The target slot is a symlink pointing back at fromPath. Unlink it
        // so rename has a clean destination. lstat now, not the scan's view:
        // anything else found there is not asm's to remove (#1059).
        const slot = await lstat(relocation.toPath).catch((err: unknown) => {
          if (err instanceof Error && "code" in err && err.code === "ENOENT")
            return null;
          throw err;
        });
        if (slot && !slot.isSymbolicLink()) {
          throw new Error(
            `${relocation.toPath} is not a symlink, so it was not replaced`,
          );
        }
        if (slot) await unlink(relocation.toPath);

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
      // Between real locations: a link is read from the folder it is really
      // in, which a linked skills folder can put at another depth (#1104).
      const linkAt = await realEntryPath(repointPath);
      const relTarget = relative(
        dirname(linkAt),
        await realEntryPath(relocation.toPath),
      );
      try {
        // lstat now, not the scan's view: only a link is replaced. A real
        // folder here is another tool's own copy (#1049).
        const now = await lstat(repointPath).catch((err: unknown) => {
          if (err instanceof Error && "code" in err && err.code === "ENOENT")
            return null;
          throw err;
        });
        if (now && !now.isSymbolicLink()) {
          log.push(`Skipped repoint, not a symlink: ${repointPath}`);
          continue;
        }
        if (now) await unlink(repointPath);
        await mkdir(parentDir, { recursive: true });
        await createDirSymlink(relTarget, linkAt);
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
      if (dir.linkOnly) {
        if (!now || !now.isSymbolicLink()) {
          log.push(`Skipped non-symlink path: ${dir.path}`);
          continue;
        }
        await unlink(dir.path);
        log.push(`Removed symlink: ${dir.path}`);
      } else if (now ? now.isSymbolicLink() : dir.isSymlink) {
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

  // A link-only entry may be the last item in a folder shared with another tool.
  const emptyDirs = await cleanEmptyParentDirs(
    plan.directories.filter((dir) => !dir.linkOnly),
  );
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
      if (await removeAgentsMdBlock(block.file, block.skillName)) {
        log.push(`Cleaned AGENTS.md block in: ${block.file}`);
      }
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
    try {
      const lstats = await lstat(dir.path);
      if (lstats.isSymbolicLink()) {
        const dangling = !(await fileExists(dir.path));
        existing.push(
          `${dir.path} (${dangling ? "dangling symlink" : "symlink"})`,
        );
      } else {
        existing.push(`${dir.path} (directory)`);
      }
    } catch {
      // target does not exist on disk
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
