/**
 * Whether two paths name the same folder, or one sits inside the other
 * (#1019). Shared by install, update and rollback, and meant for uninstall and
 * `asm link -f` (#1021): anything that removes or replaces a path must first
 * be sure that path is not, and does not hold, the folder it was given as a
 * source.
 */
import { lstat, realpath, stat } from "fs/promises";
import { basename, dirname, join, resolve } from "path";
import { isPathInside } from "./fs";

/**
 * How `a` overlaps `b`: the same folder, `a` inside `b`, or `b` inside `a`.
 * `via` says which form of `a` matched: `entry` is the entry `a` names (what
 * a removal or copy acts on), `followed` is where `a` leads when it is a link.
 */
export interface PathOverlap {
  relation: "same" | "a-inside-b" | "b-inside-a";
  via: "entry" | "followed";
}

interface PathForm {
  via: PathOverlap["via"];
  /** Real path of this form. */
  path: string;
  /** `dev:ino` of this form, or null when it does not exist. */
  id: string | null;
  /** `dev:ino` of every existing folder above this form. */
  ancestors: Set<string>;
}

/**
 * The real path of the entry `path` names, without following `path` itself:
 * its parent's real path and its own name. A parent that does not exist yet
 * resolves through its nearest existing ancestor.
 */
export async function realEntryPath(path: string): Promise<string> {
  const abs = resolve(path);
  const parent = dirname(abs);
  if (parent === abs) return abs;
  const parentReal = await realpath(parent).catch(() => realEntryPath(parent));
  return join(parentReal, basename(abs));
}

async function idOf(path: string, follow: boolean): Promise<string | null> {
  try {
    const info = follow ? await stat(path) : await lstat(path);
    return `${info.dev}:${info.ino}`;
  } catch {
    return null;
  }
}

async function ancestorIds(path: string): Promise<Set<string>> {
  const ids = new Set<string>();
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const id = await idOf(dir, true);
    if (id !== null) ids.add(id);
    if (dirname(dir) === dir) return ids;
  }
}

async function formsOf(path: string): Promise<PathForm[]> {
  const entry = await realEntryPath(path);
  const forms: PathForm[] = [
    {
      via: "entry",
      path: entry,
      id: await idOf(entry, false),
      ancestors: await ancestorIds(entry),
    },
  ];
  const followed = await realpath(path).catch(() => null);
  if (followed !== null && followed !== entry)
    forms.push({
      via: "followed",
      path: followed,
      id: await idOf(followed, true),
      ancestors: await ancestorIds(followed),
    });
  return forms;
}

/**
 * Whether `a` is `b`, sits inside it, or holds it. Each path is judged in two
 * forms, the entry it names (its linked parents resolved) and, when it is a
 * link, where it leads; and in each form both by real path and by device and
 * inode (of the folder itself and of every folder above it), so an alias the
 * real path cannot see through (a bind mount, a case-folded folder) still
 * matches. The entry form of `a` is tried first. Null when they are apart.
 */
export async function findPathOverlap(
  a: string,
  b: string,
): Promise<PathOverlap | null> {
  const bForms = await formsOf(b);
  for (const fa of await formsOf(a)) {
    for (const fb of bForms) {
      if (fa.path === fb.path || (fa.id !== null && fa.id === fb.id))
        return { relation: "same", via: fa.via };
      if (
        isPathInside(fb.path, fa.path) ||
        (fb.id !== null && fa.ancestors.has(fb.id))
      )
        return { relation: "a-inside-b", via: fa.via };
      if (
        isPathInside(fa.path, fb.path) ||
        (fa.id !== null && fb.ancestors.has(fa.id))
      )
        return { relation: "b-inside-a", via: fa.via };
    }
  }
  return null;
}
