/**
 * Whether two paths name the same folder, or one sits inside the other
 * (#1019). Shared by install, update and rollback, and meant for uninstall and
 * `asm link -f` (#1021): anything that removes or replaces a path must first
 * be sure that path is not, and does not hold, the folder it was given as a
 * source.
 */
import { lstat, readlink, realpath, stat } from "fs/promises";
import { homedir } from "os";
import { basename, dirname, isAbsolute, join, parse, resolve } from "path";
import { stripControlBytes } from "./control-chars";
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

/**
 * `dev:ino` of `path`, or null. Read as bigints, since NTFS file IDs exceed
 * 2^53 and nearby ones round to one Number; a `dev` or `ino` of 0 identifies
 * nothing (as in Node's `fs.cp`), so it is null too (#1021 item 3).
 */
async function idOf(path: string, follow: boolean): Promise<string | null> {
  try {
    const info = follow
      ? await stat(path, { bigint: true })
      : await lstat(path, { bigint: true });
    if (info.dev === 0n || info.ino === 0n) return null;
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

/** Path segments of `path` below its root. */
function segments(path: string): string[] {
  return path
    .slice(parse(path).root.length)
    .split(/[\\/]+/)
    .filter((part) => part !== "" && part !== ".");
}

/**
 * Whether resolving `path` follows the link `link` on the way, matched by the
 * link's own device and inode (#1021). Removing that link would cut `path`
 * off: `asm install ./skills/w5 -f` with `skills/w5 -> ../.claude/skills/w5`
 * must not unlink `.claude/skills/w5`. False when `link` is not a link.
 */
export async function resolvesThrough(
  path: string,
  link: string,
): Promise<boolean> {
  const target = await lstat(link, { bigint: true }).catch(() => null);
  if (!target?.isSymbolicLink() || target.ino === 0n) return false;
  const abs = resolve(path);
  let current = parse(abs).root;
  let rest = segments(abs);
  // Each folder in `current` is real: `..` steps up from it as the OS does.
  for (let hops = 0; rest.length > 0;) {
    const part = rest.shift()!;
    if (part === "..") {
      current = dirname(current);
      continue;
    }
    const next = join(current, part);
    const info = await lstat(next, { bigint: true }).catch(() => null);
    if (!info?.isSymbolicLink()) {
      if (!info) return false;
      current = next;
      continue;
    }
    if (info.dev === target.dev && info.ino === target.ino) return true;
    if (++hops > 64) return false;
    const to = await readlink(next).catch(() => null);
    if (to === null) return false;
    if (isAbsolute(to)) current = parse(to).root;
    rest = [...segments(to), ...rest];
  }
  return false;
}

/**
 * The nearest folder above `path` that is a link, or null (#1021). Every
 * ancestor up to the root is checked, except one that holds HOME: a linked
 * home (`/home -> /data/home`) does not count. A real folder below such a
 * link is not where its path says: deleting it deletes whatever the link
 * leads to, such as the user's own collection.
 *
 * For a `project` entry a link that holds the current folder does not count
 * either: project paths are built from it, and on Windows it keeps the
 * junction the user `cd`'d through. A `global` entry gets no such skip:
 * after `cd ~\.claude\skills` (a junction to the collection) the current
 * folder is the link itself, and skipping it would delete the source.
 */
export async function linkedAncestorOf(
  path: string,
  scope: "global" | "project" = "global",
): Promise<string | null> {
  const abs = resolve(path);
  const kept = [resolve(homedir())];
  if (scope === "project") kept.push(resolve(process.cwd()));
  for (let dir = dirname(abs); ; dir = dirname(dir)) {
    if (!kept.some((k) => isPathInside(dir, k))) {
      const info = await lstat(dir).catch(() => null);
      if (info?.isSymbolicLink()) return dir;
    }
    if (dirname(dir) === dir) return null;
  }
}

/**
 * Why asm will not delete the entry at `path`, decided from the disk alone
 * (#1021), or null. A link is never refused: only the link is removed. A real
 * folder reached through a linked ancestor is refused, whatever the lock says.
 * `scope` is the entry's install scope (see `linkedAncestorOf`). `replace`
 * words it for an install, reinstall or update over the entry (#1024): the
 * same rule, since replacing a folder deletes it first.
 */
export async function linkedRemovalRefusal(
  path: string,
  scope: "global" | "project" = "global",
  action: "delete" | "replace" = "delete",
): Promise<string | null> {
  const info = await lstat(path).catch(() => null);
  if (!info || info.isSymbolicLink()) return null;
  const link = await linkedAncestorOf(path, scope);
  if (!link) return null;
  const to = await readlink(link).catch(() => "?");
  const real = await realEntryPath(path);
  const rule =
    action === "replace"
      ? `asm does not replace folders reached through a link. Delete it ` +
        `yourself first if you want it replaced.`
      : `asm does not delete folders reached through a link. Delete it ` +
        `yourself if you want it gone.`;
  return (
    `${stripControlBytes(path)} is reached through the linked folder ` +
    `${stripControlBytes(link)} -> ${stripControlBytes(to)}: it really lives at ` +
    `${stripControlBytes(real)}. ${rule}`
  );
}
