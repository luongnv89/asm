import { constants as fsConstants } from "fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
} from "fs/promises";
import { dirname, isAbsolute, join, posix } from "path";
import { walkSkillTree } from "./exporter";
import { isPathInside, readdirInPlace } from "./utils/fs";

/**
 * The confined copy `asm import` installs a skill with (#973), instead of a
 * recursive `fs.cp`, which copied every link as a link (rewriting relative
 * ones into absolute links into the source) and so installed links to
 * anything the source folder pointed at.
 *
 * It copies folders, regular files (bounded, mode kept less the umask and
 * world write, never through a
 * link swapped in after the plan) and in-folder relative links (kept
 * relative). Like `asm sync`, a folder holding anything else is refused as
 * a whole and nothing is written: a link that leaves the folder, dangles or
 * loops, a FIFO, socket or device, an entry that cannot be read, and a link
 * whose text could not stay relative inside the copy (an absolute link, or
 * one that climbs above the folder or through another link). `.git` is
 * passed over, as on the confined walk.
 */

/** An entry the import does not copy, and why. */
export interface NotCopied {
  path: string;
  reason: string;
}

interface PlannedDir {
  type: "dir";
  rel: string;
  mode: number;
}

interface PlannedFile {
  type: "file";
  rel: string;
  mode: number;
  size: number;
  dev: number;
  ino: number;
}

interface PlannedLink {
  type: "link";
  rel: string;
  text: string;
  /** The link resolves to a folder (Windows needs the link type). */
  toDir: boolean;
}

type PlannedEntry = PlannedDir | PlannedFile | PlannedLink;

export interface ImportCopyPlan {
  /** The source folder's real path. */
  root: string;
  /** Folders first, parents before children; then files; then links. */
  entries: PlannedEntry[];
  /** Entries refused; the copy runs only when this is empty. */
  notCopied: NotCopied[];
}

// UNREAD_KIND in sync.ts is the same table with "the folder" for "the skill
// folder" in three entries; kept apart: each wording is what its command prints.
/** Reason words for each kind of entry `walkSkillTree` names but does not read. */
export const UNREAD_REASON: Record<string, string> = {
  file: "link to a file outside the skill folder",
  directory: "link to a folder outside the skill folder",
  special: "link to a special file outside the skill folder",
  dangling: "dangling link",
  loop: "looping link",
  other: "not a regular file",
  unreadable: "could not be read",
  limit: "folder reached through too many in-folder links",
  depth: "folder nested past the maximum depth",
};

const ABSOLUTE_LINK = "absolute link";
const STEPPING_LINK =
  "link that steps above the skill folder or through another link";
const GIT_LINK = "link into .git, which is not copied";

/** Passed over by name at every level, as `walkSkillTree` does. */
const IGNORED = (name: string) => name === ".git";

/**
 * Plan the confined copy of the skill folder `src`: the confined walk names
 * what it does not read, and a walk that never follows a link lists the
 * folders, files and links to recreate.
 */
export async function planImportCopy(src: string): Promise<ImportCopyPlan> {
  const notCopied: NotCopied[] = [];
  const named = new Set<string>();
  const refuse = (path: string, reason: string) => {
    if (named.has(path)) return;
    named.add(path);
    notCopied.push({ path, reason });
  };

  const { unread } = await walkSkillTree(src);
  for (const u of unread) refuse(u.path, UNREAD_REASON[u.kind] ?? u.kind);

  let root: string;
  try {
    root = await realpath(src);
  } catch {
    refuse(".", UNREAD_REASON.unreadable);
    return { root: src, entries: [], notCopied };
  }

  const dirs: PlannedDir[] = [];
  const files: PlannedFile[] = [];
  const links: PlannedLink[] = [];

  const visit = async (rel: string): Promise<void> => {
    const here = rel === "" ? root : join(root, ...rel.split("/"));
    // Listed only while it is still the real folder it was (#831).
    const names = await readdirInPlace(here);
    if (names === null) {
      refuse(rel || ".", UNREAD_REASON.unreadable);
      return;
    }
    for (const name of names.sort()) {
      if (IGNORED(name)) continue;
      const childRel = rel === "" ? name : `${rel}/${name}`;
      const full = join(here, name);
      let s;
      try {
        s = await lstat(full);
      } catch {
        refuse(childRel, UNREAD_REASON.unreadable);
        continue;
      }
      if (s.isSymbolicLink()) {
        const why = await linkRefusal(root, childRel);
        if (why !== null) {
          refuse(childRel, why);
          continue;
        }
        const text = await readlink(full);
        const toDir = await stat(full)
          .then((t) => t.isDirectory())
          .catch(() => false);
        links.push({ type: "link", rel: childRel, text, toDir });
      } else if (s.isDirectory()) {
        dirs.push({ type: "dir", rel: childRel, mode: s.mode & 0o777 });
        await visit(childRel);
      } else if (s.isFile()) {
        files.push({
          type: "file",
          rel: childRel,
          mode: s.mode & 0o777,
          size: s.size,
          dev: s.dev,
          ino: s.ino,
        });
      } else {
        refuse(childRel, UNREAD_REASON.other);
      }
    }
  };
  await visit("");

  return { root, entries: [...dirs, ...files, ...links], notCopied };
}

/**
 * Null when the link at `rel` (under the real folder `root`) is an in-folder
 * relative link that resolves the same in a copy of the folder: its text is
 * relative, never climbs above the folder, passes through real folders only,
 * and names an entry inside the folder (an in-folder link at the end is
 * checked on its own). Else the reason it is not copied. The confined walk
 * names links that leave, dangle or loop first, so their reason wins.
 */
async function linkRefusal(root: string, rel: string): Promise<string | null> {
  const full = join(root, ...rel.split("/"));
  let text: string;
  try {
    text = await readlink(full);
  } catch {
    return UNREAD_REASON.unreadable;
  }
  // Only the platform's own separators split a path: on POSIX `\` is an
  // ordinary filename character.
  const seps = process.platform === "win32" ? /[\\/]/ : /\//;
  if (isAbsolute(text) || seps.test(text.charAt(0))) return ABSOLUTE_LINK;
  const parts = text.split(seps).filter((p) => p !== "" && p !== ".");
  let current = posix.dirname(rel);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === "..") {
      if (current === ".") return STEPPING_LINK;
      current = posix.dirname(current);
      continue;
    }
    // `.git` is passed over, so a link into it would dangle in the copy.
    if (IGNORED(part)) return GIT_LINK;
    current = current === "." ? part : `${current}/${part}`;
    const last = i === parts.length - 1;
    try {
      const s = await lstat(join(root, ...current.split("/")));
      if (!last && !s.isDirectory()) return STEPPING_LINK;
    } catch {
      return UNREAD_REASON.dangling;
    }
  }
  // A link to the folder itself or to one holding it loops.
  if (current === ".") return UNREAD_REASON.loop;
  try {
    return isPathInside(root, await realpath(full)) ? null : UNREAD_REASON.file;
  } catch {
    return UNREAD_REASON.dangling;
  }
}

/** The `not copied: …` line naming every refused entry. */
export function notCopiedReason(notCopied: readonly NotCopied[]): string {
  const named = notCopied.map((n) => `${n.path} (${n.reason})`).join(", ");
  return `not copied: ${named}; asm import copies only folders, regular files and in-folder relative links inside the skill folder`;
}

const O_NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;
const O_NONBLOCK = fsConstants.O_NONBLOCK ?? 0;
const CHUNK = 64 * 1024;

/**
 * Write the planned copy to `dest`, which must not exist (its parent must).
 * Every source entry must still be what the plan saw: a file is opened
 * without following a link and must be the same regular file, inside the
 * folder, and no larger than planned; a folder must still be a real folder.
 * Modes are the source's permission bits less the umask, never world
 * writable. Anything else throws: `dest` is removed again, and the caller's
 * backup-and-swap restores the previous install. Each created link is
 * checked to resolve inside `dest`.
 */
export async function applyImportCopy(
  plan: ImportCopyPlan,
  dest: string,
): Promise<void> {
  if (plan.notCopied.length > 0)
    throw new Error(notCopiedReason(plan.notCopied));
  await mkdir(dest);
  try {
    await writeCopy(plan, dest);
  } catch (err) {
    // `dest` did not exist before the `mkdir` above, so it is ours to remove.
    await rm(dest, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

async function writeCopy(plan: ImportCopyPlan, dest: string): Promise<void> {
  const src = (rel: string) => join(plan.root, ...rel.split("/"));
  const out = (rel: string) => join(dest, ...rel.split("/"));
  // The bits the umask withheld from the folder `mkdir` just made (read
  // there, not with `process.umask()`, which sets the umask to read it).
  const umask = 0o777 & ~(await lstat(dest)).mode;
  const installed = (mode: number) => mode & ~(umask | 0o002);
  const dirs = plan.entries.filter((e): e is PlannedDir => e.type === "dir");
  for (const d of dirs) {
    const now = await lstat(src(d.rel));
    if (!now.isDirectory()) throw new Error(`${d.rel} changed during import`);
    await mkdir(out(d.rel));
  }
  for (const e of plan.entries) {
    if (e.type === "file") {
      await copyFile(src(e.rel), out(e.rel), e, plan.root, installed(e.mode));
    }
  }
  for (const e of plan.entries) {
    if (e.type !== "link") continue;
    const now = await lstat(src(e.rel));
    if (!now.isSymbolicLink() || (await readlink(src(e.rel))) !== e.text) {
      throw new Error(`${e.rel} changed during import`);
    }
    await symlink(e.text, out(e.rel), e.toDir ? "dir" : "file");
  }
  const destReal = await realpath(dest);
  for (const e of plan.entries) {
    if (e.type !== "link") continue;
    const real = await realpath(out(e.rel)).catch(() => null);
    if (real === null || !isPathInside(destReal, real)) {
      throw new Error(`${e.rel} does not resolve inside the copied skill`);
    }
  }
  // Folder modes last, deepest first, so a read-only folder is filled first.
  for (const d of [...dirs].reverse()) {
    await chmod(out(d.rel), installed(d.mode));
  }
  const top = await stat(plan.root);
  await chmod(dest, installed(top.mode & 0o777));
}

async function copyFile(
  from: string,
  to: string,
  planned: PlannedFile,
  root: string,
  mode: number,
): Promise<void> {
  const changed = () => new Error(`${planned.rel} changed during import`);
  const input = await open(
    from,
    fsConstants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK,
  ).catch((err: NodeJS.ErrnoException) => {
    // A file the user cannot read is not a file that changed.
    if (err?.code === "EACCES" || err?.code === "EPERM") {
      throw new Error(`${planned.rel} could not be read (${err.code})`);
    }
    throw changed();
  });
  try {
    const opened = await input.stat();
    if (
      !opened.isFile() ||
      opened.dev !== planned.dev ||
      opened.ino !== planned.ino
    ) {
      throw changed();
    }
    // A folder on the way swapped for a link: the path no longer names the
    // file inside the folder that was opened.
    const real = await realpath(from).catch(() => null);
    if (real !== from || !isPathInside(root, dirname(real))) throw changed();
    const output = await open(
      to,
      fsConstants.O_WRONLY |
        fsConstants.O_CREAT |
        fsConstants.O_EXCL |
        O_NOFOLLOW,
      mode,
    );
    try {
      const buf = Buffer.alloc(CHUNK);
      let total = 0;
      for (;;) {
        const { bytesRead } = await input.read(buf, 0, CHUNK, total);
        if (bytesRead === 0) break;
        total += bytesRead;
        if (total > planned.size) throw changed();
        await output.write(buf, 0, bytesRead);
      }
      await output.chmod(mode);
    } finally {
      await output.close();
    }
  } finally {
    await input.close().catch(() => {});
  }
}
