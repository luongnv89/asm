import { lstat, mkdir, readdir, readFile, stat } from "fs/promises";
import { join } from "path";
import { stripControlBytes } from "./utils/control-chars";
import { parseFrontmatter, resolveVersion } from "./utils/frontmatter";
import { createDirSymlink } from "./utils/fs";
import {
  findPathOverlap,
  linkedRemovalRefusal,
  resolvesThrough,
} from "./utils/path-overlap";
import { findRemovalBlocker, replaceFolder } from "./utils/replace-folder";

export interface LinkableSkill {
  /** Absolute path to the skill directory */
  absPath: string;
  /** Directory name (basename) */
  dirName: string;
  /** Skill name from SKILL.md frontmatter */
  name: string;
  /** Skill version from SKILL.md frontmatter */
  version: string;
}

export async function validateLinkSource(
  absPath: string,
): Promise<{ name: string; version: string }> {
  // Check path exists and is a directory. Use `stat` (not `lstat`) so a
  // symlink that points at a directory is treated as a directory — this is
  // important when relinking an already-installed/symlinked skill. A broken
  // symlink throws ENOENT and falls into the "does not exist" branch.
  let stats;
  try {
    stats = await stat(absPath);
  } catch {
    throw new Error(`Path does not exist: ${absPath}`);
  }

  if (!stats.isDirectory()) {
    throw new Error(`Path is not a directory: ${absPath}`);
  }

  // Check for SKILL.md
  const skillMdPath = join(absPath, "SKILL.md");
  let content: string;
  try {
    content = await readFile(skillMdPath, "utf-8");
  } catch {
    throw new Error(`No SKILL.md found in ${absPath}`);
  }

  // Parse frontmatter
  const fm = parseFrontmatter(content);
  if (!fm.name) {
    throw new Error(
      `Invalid SKILL.md in ${absPath}: missing "name" in frontmatter`,
    );
  }

  return {
    name: fm.name,
    version: resolveVersion(fm),
  };
}

/**
 * Why a link at `targetPath` to `sourcePath` must not be made, or null
 * (#1021). With the provider folder linked to the collection
 * (`~/.claude/skills -> ~/R/skills`) the link path is the source itself:
 * replacing it deleted the source and left a link to itself. Checked with the
 * install's real-path and device/inode test (`findPathOverlap`). An existing
 * link is replaced (a relink), unless the source path resolves through it;
 * an existing real folder reached through a linked ancestor is refused.
 */
export async function findLinkRefusal(
  sourcePath: string,
  targetPath: string,
): Promise<string | null> {
  const target = stripControlBytes(targetPath);
  const source = stripControlBytes(sourcePath);
  const refuse = (what: string) =>
    `The link path ${target} ${what}. Nothing was removed or linked.`;
  if (await resolvesThrough(sourcePath, targetPath))
    return refuse(
      `is a link the source ${source} is reached through: replacing it would cut the source off`,
    );
  const o = await findPathOverlap(targetPath, sourcePath);
  if (o && o.via === "entry")
    return refuse(
      o.relation === "same"
        ? `is the source ${source} itself (its folder links to the source)`
        : o.relation === "a-inside-b"
          ? `is inside the source ${source}: the link would be written into the source tree`
          : `holds the source ${source}: replacing it would delete the source`,
    );
  // Any other real folder there is only replaced when no link leads to it:
  // the same rule as `asm uninstall`, from the disk alone.
  const linked = await linkedRemovalRefusal(targetPath);
  return linked ? `${linked} Nothing was removed or linked.` : null;
}

/**
 * Link `name` in `targetDir` to `sourcePath`. With `force`, what is there
 * (never followed when it is a link) is moved aside and removed only once
 * the link is made, and put back when it cannot be made (#1103). An old folder
 * that can be seen not to be removable is refused before anything is moved;
 * `replaceFolder`'s warning is returned when it still could not be removed.
 */
export async function createLink(
  sourcePath: string,
  targetDir: string,
  name: string,
  force: boolean,
): Promise<string | undefined> {
  const targetPath = join(targetDir, name);

  const refusal = await findLinkRefusal(sourcePath, targetPath);
  if (refusal) throw new Error(refusal);

  // Create symlink (a junction on Windows — see createDirSymlink)
  const link = () => createDirSymlink(sourcePath, targetPath);

  // An entry there, a dangling link included: lstat, never follow it.
  const existing = await lstat(targetPath).catch(() => null);
  if (existing) {
    if (!force) {
      throw new Error(
        `Target already exists: ${targetPath}. Use --force to overwrite.`,
      );
    }
    const tag = "link-backup";
    const blocker = existing.isDirectory()
      ? await findRemovalBlocker(targetPath, tag)
      : null;
    if (blocker) {
      throw new Error(
        `Cannot replace ${targetPath}, nothing was changed: asm could not remove ${blocker}.`,
      );
    }
    return replaceFolder(targetPath, tag, link);
  }

  // Ensure the parent directory exists before creating the symlink
  await mkdir(targetDir, { recursive: true });
  await link();
  return undefined;
}

/**
 * Scan immediate subdirectories of `absPath` for SKILL.md files.
 * Returns an array of linkable skills found. Only checks one level deep.
 */
export async function discoverLinkableSkills(
  absPath: string,
): Promise<LinkableSkill[]> {
  // Verify path exists and is a directory. Follow symlinks (see
  // validateLinkSource) so directory-symlinks work as link targets.
  let stats;
  try {
    stats = await stat(absPath);
  } catch {
    throw new Error(`Path does not exist: ${absPath}`);
  }

  if (!stats.isDirectory()) {
    throw new Error(`Path is not a directory: ${absPath}`);
  }

  const entries = await readdir(absPath);
  const skills: LinkableSkill[] = [];

  for (const entry of entries) {
    // Skip hidden directories and node_modules
    if (entry.startsWith(".") || entry === "node_modules") continue;

    const fullPath = join(absPath, entry);
    try {
      const s = await lstat(fullPath);
      if (!s.isDirectory()) continue;
    } catch {
      continue;
    }

    const skillMdPath = join(fullPath, "SKILL.md");
    try {
      const content = await readFile(skillMdPath, "utf-8");
      const fm = parseFrontmatter(content);
      if (fm.name) {
        skills.push({
          absPath: fullPath,
          dirName: entry,
          name: fm.name,
          version: resolveVersion(fm),
        });
      }
    } catch {
      // No SKILL.md or invalid — skip
    }
  }

  skills.sort((a, b) => a.name.localeCompare(b.name));
  return skills;
}
