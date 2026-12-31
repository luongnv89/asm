/**
 * Replace a skill folder without losing the old one (#1082): shared by
 * install, import and update.
 */
import {
  access,
  chmod,
  cp,
  lstat,
  open,
  readdir,
  rename,
  rm,
  type FileHandle,
} from "fs/promises";
import { constants, type Stats } from "fs";
import { join } from "path";
import { errorMessage } from "./errors";

const backupSuffix = (tag: string): string => `.${tag}-${Date.now()}`;

/**
 * Replace the folder (or link) at `targetDir` by backup-and-swap: rename it
 * aside to `<targetDir>.<tag>-<time>`, run `apply` to put the replacement in
 * its place, then drop the backup. When `apply` fails, whatever it wrote is
 * removed, the old entry is renamed back untouched and its error is thrown;
 * if that fails too, the error says where the old copy is.
 *
 * Once `apply` is done, a backup that cannot be removed never rolls back over
 * the new copy (#978). It is a whole skill folder beside the install, which
 * agents load as a second skill, so it is returned as a warning for the
 * result rather than only logged.
 */
export async function replaceFolder(
  targetDir: string,
  tag: string,
  apply: () => Promise<void>,
): Promise<string | undefined> {
  const backupDir = targetDir + backupSuffix(tag);
  const moved = await moveAside(targetDir, backupDir);
  try {
    if (!moved) await removeFolder(targetDir);
    await apply();
  } catch (err) {
    try {
      await removeFolder(targetDir);
      await rename(backupDir, targetDir);
    } catch (restoreErr) {
      throw new Error(
        `${errorMessage(err)}. Restore also failed; backup preserved at ${backupDir}: ${errorMessage(restoreErr)}`,
        { cause: restoreErr },
      );
    }
    throw err;
  }
  try {
    await removeFolder(backupDir);
    return undefined;
  } catch (err) {
    return `The old copy could not be removed and is left at ${backupDir}; agents will load it as a second skill, so remove it by hand (${errorMessage(err)}).`;
  }
}

/**
 * Rename `path` to `backupDir`, or copy it there when it cannot be renamed:
 * overlayfs refuses that (EXDEV) for a folder from a lower image layer, such
 * as a skill baked into a Docker image. Returns false after a copy: `path` is
 * then still there. A failed copy is removed and `path` was not touched.
 */
async function moveAside(path: string, backupDir: string): Promise<boolean> {
  try {
    await rename(path, backupDir);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "EXDEV") throw err;
  }
  try {
    await copyFolderAsIs(path, backupDir);
    return false;
  } catch (err) {
    await removeFolder(backupDir).catch(() => {});
    throw err;
  }
}

/** Copy a folder with its links' own text, its modes and its times. */
export async function copyFolderAsIs(src: string, dest: string): Promise<void> {
  await cp(src, dest, {
    recursive: true,
    verbatimSymlinks: true,
    preserveTimestamps: true,
  });
}

/**
 * Remove `path` (nothing there is fine), making the folders in it writable
 * first so `rm` can empty them. Links are removed, never followed.
 */
export async function removeFolder(path: string): Promise<void> {
  const makeWritable = async (dir: string): Promise<void> => {
    if (!(await ownerRwx(dir))) return;
    for (const name of await readdir(dir)) await makeWritable(join(dir, name));
  };
  try {
    await lstat(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return;
    throw err;
  }
  await makeWritable(path);
  await rm(path, { recursive: true, force: true });
}

/**
 * What in the real folder `targetDir` would stop `removeFolder` once
 * `replaceFolder` has moved it aside under `tag`, as "<path> (<why>)", or null
 * (#1103). Only reads: no mode is changed, no link is followed. A folder of
 * the user's that must be made writable before it can be looked into counts
 * as removable, and so does what only a try can tell (an immutable file).
 * Windows is not checked: it has no owner to compare, nor this path limit.
 */
export async function findRemovalBlocker(
  targetDir: string,
  tag: string,
): Promise<string | null> {
  if (process.platform === "win32") return null;
  const euid = process.geteuid?.();
  const mine = (s: Stats): boolean => euid === 0 || s.uid === euid;
  // The backup's path is longer, so one that can be reached now may be over
  // the limit there. Repeated slashes give the same length and folder.
  const padded = targetDir + "/".repeat(backupSuffix(tag).length);

  const walk = async (rel: string, sticky: boolean): Promise<string | null> => {
    const path = padded + rel;
    const blocked = (why: string) => `${targetDir}${rel} (${why})`;
    // `hidden`: EACCES only says that removeFolder's chmod has to come first.
    const failed = (err: unknown, hidden: boolean): string | null => {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || (hidden && code === "EACCES")) return null;
      return blocked(code ?? errorMessage(err));
    };

    let info: Stats;
    try {
      info = await lstat(path);
    } catch (err) {
      return failed(err, true);
    }
    const owned = mine(info);
    if (sticky && !owned) return blocked("you do not own it");
    if (!info.isDirectory()) return null;
    // As in ownerRwx: only a folder without u+rwx is made writable.
    const needsChmod = (info.mode & 0o700) !== 0o700;
    if (needsChmod && !owned) return blocked("you do not own it");
    let names: string[];
    try {
      names = await readdir(path);
      if (names.length > 0 && !needsChmod)
        await access(path, constants.W_OK | constants.X_OK);
    } catch (err) {
      return failed(err, needsChmod);
    }
    // In a sticky folder of another user, only one's own entries can go.
    const stickyHere = !owned && (info.mode & 0o1000) !== 0;
    for (const name of names) {
      const found = await walk(`${rel}/${name}`, stickyHere);
      if (found) return found;
    }
    return null;
  };
  return walk("", false);
}

// Linux's O_PATH, which fs.constants does not export: it opens a folder
// without read permission, so a 000 folder can be opened too.
const O_PATH_LINUX = 0o10000000;

/**
 * Give the owner rwx on one folder without following a link put in its
 * place. Returns false for anything that is not a real folder. A folder that
 * already has u+rwx is left alone, so the common case needs no handle and no
 * /proc. Otherwise the folder is opened with O_NOFOLLOW | O_DIRECTORY and
 * changed through that handle, so a link swapped in after the lstat is never
 * chmodded through (chmod(path) would follow it).
 *
 * When no such handle can change it — off Linux a folder without the read bit
 * cannot be opened O_RDONLY (EACCES), and on Linux /proc may be missing — it
 * falls back to chmod(path) for that folder only, between two lstats that
 * must each show the same real folder (dev and ino) as the first one. A link
 * swapped in between the second lstat and the chmod is still followed: the
 * folder it names gets this folder's mode plus u+rwx. The window is two
 * awaits wide, versus the whole cleanup for a bare chmod(path). If the link
 * is still there, the lstat after the chmod stops the cleanup and keeps the
 * backup with a warning. If the original folder was put back first, nothing
 * detects it.
 *
 * A link swapped in for a folder higher up still redirects the next open,
 * readdir or chmod by path; only someone who can already write the user's
 * skills folder, while asm runs, can do that.
 */
async function ownerRwx(path: string): Promise<boolean> {
  if (process.platform === "win32") {
    // No O_NOFOLLOW there, and chmod only flips the read-only attribute.
    const s = await lstat(path);
    if (!s.isDirectory()) return false;
    await chmod(path, (s.mode & 0o777) | 0o700);
    return true;
  }
  const first = await lstat(path);
  if (!first.isDirectory()) return false;
  if ((first.mode & 0o700) === 0o700) return true;
  const mode = (first.mode & 0o777) | 0o700;
  const linux = process.platform === "linux";
  let handle: FileHandle;
  try {
    handle = await open(
      path,
      (linux ? O_PATH_LINUX : constants.O_RDONLY) |
        constants.O_DIRECTORY |
        constants.O_NOFOLLOW,
    );
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOTDIR" || code === "ELOOP") return false;
    if (code !== "EACCES") throw err;
    await chmodSameFolder(path, first, mode);
    return true;
  }
  try {
    const s = await handle.stat();
    if (!s.isDirectory()) return false;
    const fdMode = (s.mode & 0o777) | 0o700;
    if (!linux) {
      await handle.chmod(fdMode);
      return true;
    }
    // An O_PATH handle cannot fchmod; its /proc/self/fd entry names the
    // opened folder itself, with no path to look up again. The fd is held,
    // so ENOENT there means /proc itself is missing.
    try {
      await chmod(`/proc/self/fd/${handle.fd}`, fdMode);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
      await chmodSameFolder(path, first, fdMode);
    }
    return true;
  } finally {
    await handle.close();
  }
}

/**
 * chmod(path) for the fallback in `ownerRwx`: path must be the same real
 * folder as `first` just before and just after, or the cleanup stops.
 */
async function chmodSameFolder(
  path: string,
  first: Stats,
  mode: number,
): Promise<void> {
  const check = async (): Promise<void> => {
    const s = await lstat(path);
    if (!s.isDirectory() || s.dev !== first.dev || s.ino !== first.ino) {
      throw new Error(`${path} was replaced while it was being made writable`);
    }
  };
  await check();
  await chmod(path, mode);
  await check();
}
