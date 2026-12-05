import {
  readFile,
  access,
  mkdir,
  rm,
  rename,
  realpath,
  stat,
  unlink,
  lstat,
  chmod,
  readdir,
  open,
  type FileHandle,
} from "fs/promises";
import { constants, type Stats } from "fs";
import { join, basename, dirname, isAbsolute, resolve } from "path";
import { resolveProviderPath, loadConfig, getLibraryDir } from "./config";
import { scanAllSkills } from "./scanner";
import { unifiedDiff } from "./evaluator";
import { walkSkillTree, type UnreadEntry } from "./exporter";
import {
  BINARY_EXTENSIONS,
  MAX_FILE_SIZE,
  createDirSymlink,
  isPathInside,
  readBoundedFile,
  type WalkedFile,
} from "./utils/fs";
import { debug } from "./logger";
import { errorMessage } from "./utils/errors";
import {
  applyImportCopy,
  notCopiedReason,
  planImportCopy,
  type ImportCopyPlan,
} from "./import-copy";
import type {
  ExportManifest,
  ExportedSkill,
  ImportConflict,
  ImportConflictChoice,
  ImportResult,
  ImportSummary,
  AppConfig,
  SkillInfo,
} from "./utils/types";
import {
  stringifyForOutput,
  stripControlBytes,
  stripControlBytesLine,
} from "./utils/control-chars";

// ─── Manifest Validation ────────────────────────────────────────────────────

export interface ManifestValidation {
  valid: boolean;
  errors: string[];
}

export function validateManifest(data: unknown): ManifestValidation {
  const errors: string[] = [];

  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { valid: false, errors: ["Manifest must be a JSON object."] };
  }

  const obj = data as Record<string, unknown>;

  if (obj.version !== 1) {
    errors.push(
      `Unsupported manifest version: ${stringifyForOutput(obj.version)}. Expected 1.`,
    );
  }

  if (typeof obj.exportedAt !== "string") {
    errors.push("Missing or invalid 'exportedAt' field.");
  }

  if (!Array.isArray(obj.skills)) {
    errors.push("Missing or invalid 'skills' array.");
    return { valid: false, errors };
  }

  for (let i = 0; i < obj.skills.length; i++) {
    const skill = obj.skills[i];
    if (typeof skill !== "object" || skill === null) {
      errors.push(`skills[${i}]: must be an object.`);
      continue;
    }
    const s = skill as Record<string, unknown>;
    if (typeof s.name !== "string" || !s.name) {
      errors.push(`skills[${i}]: missing or empty 'name'.`);
    }
    if (typeof s.dirName !== "string" || !s.dirName) {
      errors.push(`skills[${i}]: missing or empty 'dirName'.`);
    }
    if (typeof s.provider !== "string" || !s.provider) {
      errors.push(`skills[${i}]: missing or empty 'provider'.`);
    }
    if (s.scope !== "global" && s.scope !== "project") {
      errors.push(
        `skills[${i}]: invalid 'scope' ${stringifyForOutput(s.scope)}. Must be "global" or "project".`,
      );
    }
  }

  return { valid: errors.length === 0, errors };
}

// ─── Manifest Reading ───────────────────────────────────────────────────────

export async function readManifestFile(
  filePath: string,
): Promise<ExportManifest> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") {
      throw new Error(`Manifest file not found: ${filePath}`, { cause: err });
    }
    throw new Error(`Failed to read manifest file: ${errorMessage(err)}`, {
      cause: err,
    });
  }

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error("Manifest file is not valid JSON.");
  }

  const validation = validateManifest(data);
  if (!validation.valid) {
    throw new Error(`Invalid manifest:\n  ${validation.errors.join("\n  ")}`);
  }

  return data as ExportManifest;
}

// ─── Import Logic ───────────────────────────────────────────────────────────

/**
 * Check whether a skill already exists at the target directory.
 */
async function skillExists(targetDir: string): Promise<boolean> {
  try {
    await access(targetDir);
    return true;
  } catch {
    return false;
  }
}

/**
 * True when two on-disk paths refer to the same directory. Compares realpaths
 * so symlinked locations match, and compares case-insensitively on Windows.
 * Used to guard self-imports: a manifest exported on this machine resolves its
 * "source" to the very install it is about to overwrite, and removing the
 * target first would destroy the only copy.
 */
async function isSameDir(a: string, b: string): Promise<boolean> {
  let ra: string;
  let rb: string;
  try {
    [ra, rb] = await Promise.all([realpath(a), realpath(b)]);
  } catch {
    ra = resolve(a);
    rb = resolve(b);
  }
  if (process.platform === "win32") {
    return ra.toLowerCase() === rb.toLowerCase();
  }
  return ra === rb;
}

/**
 * A skill folder on asm's confined walk (`walkSkillTree`, the walk `asm sync`
 * and the skill digest use; docs/security/symlink-rule.md): its regular files
 * by `/`-separated relative path (an in-folder link counts as the file it
 * names), and, by name only, every entry that is not read — a link that
 * leaves the folder, dangles or loops, a FIFO, socket or device, a folder or
 * entry that could not be read. Nothing outside the folder is opened, read
 * or walked, and `.git` is passed over (#960).
 */
interface ConfinedTree {
  files: Map<string, WalkedFile>;
  unread: UnreadEntry[];
}

async function confinedTree(dir: string): Promise<ConfinedTree> {
  const { files, unread } = await walkSkillTree(dir);
  return { files: new Map(files.map((f) => [f.relPath, f])), unread };
}

/**
 * Largest single file the import compares byte for byte (per file, unlike
 * `asm sync`'s per-folder copy limit of the same size). A larger file is
 * never read: the folders are called different and the diff names it (#960).
 * Must stay at or above `MAX_FILE_SIZE`: `renderConflictDiff` relies on it.
 */
const MAX_COMPARE_BYTES = 64 * 1024 * 1024;

/**
 * A file the confined walk found, read through a descriptor that must still
 * be the regular file inside the folder, and at most the size the walk saw
 * (callers keep that under {@link MAX_COMPARE_BYTES}); null when it is not
 * (#960).
 */
function readConfined(file: WalkedFile): Promise<Buffer | null> {
  return readBoundedFile(file.fullPath, file.stats.size, file.root);
}

/**
 * Compare two skill directories file-by-file on the confined walk. Returns
 * true only when both trees contain the same relative paths with
 * byte-identical contents and neither holds an entry the walk does not read
 * (a link leaving the folder, a dangling or looping link, a FIFO or device,
 * an unreadable entry): such a folder is never called identical (#960). Any
 * read error is treated as "different" — the conservative answer, since a
 * difference only surfaces a conflict rather than touching data.
 */
export async function skillDirsIdentical(
  dirA: string,
  dirB: string,
): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([confinedTree(dirA), confinedTree(dirB)]);
    if (a.unread.length > 0 || b.unread.length > 0) return false;
    if (a.files.size !== b.files.size) return false;
    for (const [rel, fileA] of a.files) {
      const fileB = b.files.get(rel);
      if (!fileB || fileA.stats.size !== fileB.stats.size) return false;
      if (fileA.stats.size > MAX_COMPARE_BYTES) return false;
      const [bufA, bufB] = await Promise.all([
        readConfined(fileA),
        readConfined(fileB),
      ]);
      if (bufA === null || bufB === null || !bufA.equals(bufB)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Latest file mtime (ms) in a tree — the timestamp of the most recent edit,
 * from regular files inside the folder on the confined walk only (#960).
 * Falls back to the directory's own mtime for empty trees, and to 0 when the
 * tree cannot be read completely (any unread entry or read error; callers
 * treat 0 as "no reliable timestamp", #961).
 */
async function latestMtimeMs(dir: string): Promise<number> {
  try {
    const { files, unread } = await confinedTree(dir);
    if (unread.length > 0) return 0;
    let latest = 0;
    for (const f of files.values()) {
      if (f.stats.mtimeMs > latest) latest = f.stats.mtimeMs;
    }
    if (latest === 0) {
      const s = await stat(dir);
      latest = s.mtimeMs;
    }
    return latest;
  } catch {
    return 0;
  }
}

/**
 * Build the conflict record for a skill that exists locally with different
 * content than the imported source. Timestamps within 2s are
 * reported as "same" to absorb filesystem mtime granularity; incomplete walks
 * report "unknown" rather than claiming either side is newer (#961).
 */
export async function buildImportConflict(
  skill: ExportedSkill,
  sourcePath: string,
  targetDir: string,
): Promise<ImportConflict> {
  const [localMs, importedMs] = await Promise.all([
    latestMtimeMs(targetDir),
    latestMtimeMs(sourcePath),
  ]);
  const EPSILON_MS = 2000;
  // A 0 from latestMtimeMs means the tree could not be walked completely —
  // mark newer as "unknown" instead of guessing which side is newer.
  const newer: ImportConflict["newer"] =
    localMs === 0 || importedMs === 0
      ? "unknown"
      : Math.abs(localMs - importedMs) <= EPSILON_MS
        ? "same"
        : localMs > importedMs
          ? "local"
          : "imported";
  return {
    skillName: skill.name,
    provider: skill.provider,
    scope: skill.scope,
    targetDir,
    sourcePath,
    localModified: localMs > 0 ? new Date(localMs).toISOString() : "unknown",
    importedModified:
      importedMs > 0 ? new Date(importedMs).toISOString() : "unknown",
    newer,
  };
}

/** Reason words for each kind of entry `walkSkillTree` names but does not read. */
const UNREAD_KIND: Record<string, string> = {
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

/** True when `rel` is `unreadPath` or lies under it (`.` covers everything). */
function isUnder(rel: string, unreadPath: string): boolean {
  return (
    unreadPath === "." || rel === unreadPath || rel.startsWith(`${unreadPath}/`)
  );
}

/**
 * Render a unified diff between the local and imported versions of a
 * conflicting skill: per-file hunks for changed text files, one-line notes
 * for added/removed/binary/oversized files. Direction is local -> imported,
 * i.e. the change that choosing "use imported" would apply.
 *
 * Both folders are read on the confined walk (#960): an entry it does not
 * read (a link that leaves the folder, dangles or loops, a FIFO or device,
 * an unreadable entry) is named on a `not read` line and its content is
 * never opened or printed. Every file read is bounded. Entry names have
 * their control bytes replaced, so a name cannot drive the terminal or
 * forge a diff line.
 */
export async function renderConflictDiff(
  conflict: ImportConflict,
): Promise<string> {
  const [local, imported] = await Promise.all([
    confinedTree(conflict.targetDir),
    confinedTree(conflict.sourcePath),
  ]);
  const localFiles = local.files;
  const importedFiles = imported.files;
  const allPaths = Array.from(
    new Set([...localFiles.keys(), ...importedFiles.keys()]),
  ).sort();
  const name = (rel: string) => stripControlBytesLine(rel);

  const sections: string[] = [];
  for (const [side, tree] of [
    ["local", local],
    ["imported", imported],
  ] as const) {
    for (const u of [...tree.unread].sort((x, y) =>
      x.path < y.path ? -1 : x.path > y.path ? 1 : 0,
    )) {
      sections.push(
        `not read in ${side} (${UNREAD_KIND[u.kind] ?? u.kind}): ${name(u.path)}`,
      );
    }
  }
  const unreadIn = (tree: ConfinedTree, rel: string) =>
    tree.unread.some((u) => isUnder(rel, u.path));

  for (const rel of allPaths) {
    const localFile = localFiles.get(rel);
    const importedFile = importedFiles.get(rel);
    if (!importedFile) {
      // Named above when the imported side holds it as an unread entry.
      if (!unreadIn(imported, rel)) {
        sections.push(`only in local: ${name(rel)}`);
      }
      continue;
    }
    if (!localFile) {
      if (!unreadIn(local, rel)) {
        sections.push(`only in imported: ${name(rel)}`);
      }
      continue;
    }

    const ext = rel.includes(".")
      ? `.${rel.split(".").pop()!.toLowerCase()}`
      : "";
    const sizeLocal = localFile.stats.size;
    const sizeImported = importedFile.stats.size;
    const tooLarge = sizeLocal > MAX_FILE_SIZE || sizeImported > MAX_FILE_SIZE;
    // Decided from the sizes the walk saw, so a large file is never read.
    if (
      sizeLocal !== sizeImported &&
      (tooLarge || BINARY_EXTENSIONS.has(ext))
    ) {
      sections.push(
        BINARY_EXTENSIONS.has(ext)
          ? `differs (binary): ${name(rel)}`
          : `differs (too large to diff): ${name(rel)}`,
      );
      continue;
    }
    if (Math.max(sizeLocal, sizeImported) > MAX_COMPARE_BYTES) {
      sections.push(`not compared (larger than 64 MiB): ${name(rel)}`);
      continue;
    }
    try {
      const [bufLocal, bufImported] = await Promise.all([
        readConfined(localFile),
        readConfined(importedFile),
      ]);
      if (bufLocal === null || bufImported === null) {
        sections.push(`differs (unreadable): ${name(rel)}`);
        continue;
      }
      if (bufLocal.equals(bufImported)) continue;
      if (BINARY_EXTENSIONS.has(ext)) {
        sections.push(`differs (binary): ${name(rel)}`);
        continue;
      }
      if (
        bufLocal.length > MAX_FILE_SIZE ||
        bufImported.length > MAX_FILE_SIZE
      ) {
        sections.push(`differs (too large to diff): ${name(rel)}`);
        continue;
      }
      const diff = unifiedDiff(
        bufLocal.toString("utf-8"),
        bufImported.toString("utf-8"),
        name(rel),
      );
      if (diff) sections.push(diff);
    } catch {
      sections.push(`differs (unreadable): ${name(rel)}`);
    }
  }
  // The diff shows file contents, which an author controls: each line has its
  // control bytes replaced with `?` (a CRLF line ending is dropped first, as
  // the `eval --fix` diff does), so a file cannot drive the terminal (#834;
  // docs/security/control-bytes.md).
  return sections
    .join("\n")
    .split("\n")
    .map((line) => stripControlBytes(line.replace(/\r$/, "")))
    .join("\n");
}

/**
 * Replace the existing target directory via backup-and-swap: rename the
 * current version aside, run `apply` to produce the replacement, then drop
 * the backup. On any failure the backup is restored, so the previous install
 * survives. This replaces the old remove-then-copy sequence, which deleted
 * the target before knowing the copy could succeed — and destroyed the skill
 * outright when the copy source was the target itself.
 */
async function replaceTarget(
  targetDir: string,
  apply: () => Promise<void>,
): Promise<string | undefined> {
  const backupDir = `${targetDir}.import-backup-${Date.now()}`;
  await rename(targetDir, backupDir);
  try {
    await apply();
  } catch (err) {
    try {
      await rm(targetDir, { recursive: true, force: true });
      await rename(backupDir, targetDir);
    } catch {
      // Rollback failed — surface the original error; the backup dir still
      // holds the previous version for manual recovery.
    }
    throw err;
  }
  // The new install is in place: a backup that cannot be removed must never
  // roll back over it (#978). It is a whole skill folder beside the install,
  // which agents load as a second skill, so it is returned as a warning for
  // the result rather than only logged.
  try {
    await removeBackup(backupDir);
    return undefined;
  } catch (err) {
    return `The old copy could not be removed and is left at ${backupDir}; agents will load it as a second skill, so remove it by hand (${errorMessage(err)}).`;
  }
}

/** Remove a backup, making its folders writable first so `rm` can empty them. */
async function removeBackup(dir: string): Promise<void> {
  const makeWritable = async (path: string): Promise<void> => {
    if (!(await ownerRwx(path))) return;
    for (const name of await readdir(path))
      await makeWritable(join(path, name));
  };
  await makeWritable(dir);
  await rm(dir, { recursive: true, force: true });
}

// Linux's O_PATH, which fs.constants does not export: it opens a folder
// without read permission, so a 000 folder can be opened too.
const O_PATH_LINUX = 0o10000000;

/**
 * Give the owner rwx on one backup folder without following a link put in its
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
 * skills folder, while the import runs, can do that.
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

/**
 * Find a provider config by name from the app config.
 */
function findProvider(config: AppConfig, providerName: string) {
  return config.providers.find((p) => p.name === providerName && p.enabled);
}

/**
 * Resolve the target directory for a skill based on provider and scope.
 */
function resolveTargetDir(
  config: AppConfig,
  providerName: string,
  scope: "global" | "project",
  dirName: string,
): string | null {
  const provider = findProvider(config, providerName);
  if (!provider) return null;

  const pathTemplate = scope === "global" ? provider.global : provider.project;
  const baseDir = resolveProviderPath(pathTemplate);

  // Sanitize dirName to prevent path traversal (e.g., "../../.bashrc")
  const safeDirName = basename(dirName);
  if (!safeDirName || safeDirName === "." || safeDirName === "..") {
    return null;
  }
  return join(baseDir, safeDirName);
}

/**
 * Find the source directory for a skill in the currently installed skills.
 */
function findInstalledSkill(
  installedSkills: SkillInfo[],
  exportedSkill: ExportedSkill,
): SkillInfo | null {
  // Match by dirName and provider
  const match = installedSkills.find(
    (s) =>
      s.dirName === exportedSkill.dirName &&
      s.provider === exportedSkill.provider,
  );
  if (match) return match;

  // Match by dirName only (different provider is still a valid source)
  return (
    installedSkills.find((s) => s.dirName === exportedSkill.dirName) || null
  );
}

/**
 * The folders a linked install may point into (#973): every configured
 * provider's global and project skills folder, each custom path, and the
 * asm library. Real paths of those that exist.
 */
async function knownSkillRoots(config: AppConfig): Promise<string[]> {
  const templates = [
    ...config.providers.flatMap((p) => [p.global, p.project]),
    ...config.customPaths.map((c) => c.path),
  ];
  // A folder resolved from the cwd (a project's `.agents/skills`) counts only
  // while its real path stays inside the project: a cloned repo can commit
  // `.agents/skills -> /`, which would make every folder a known location.
  const cwdReal = await realpath(process.cwd()).catch(() => null);
  const roots = await Promise.all(
    templates.map(async (t) => {
      const real = await realpath(resolveProviderPath(t)).catch(() => null);
      if (real === null) return null;
      const fromCwd = !t.startsWith("~/") && !isAbsolute(t);
      if (fromCwd && (cwdReal === null || !isPathInside(cwdReal, real))) {
        return null;
      }
      return real;
    }),
  );
  roots.push(await realpath(getLibraryDir()).catch(() => null));
  return roots.filter((r): r is string => r !== null);
}

/**
 * What a manifest's `symlinkTarget` may become at `targetDir` (#973). The
 * text is resolved as the link will resolve it (against the link's own
 * folder). `missing`: nothing there on this machine, so the skill is copied
 * instead, as before. `link`: a skill folder (it holds a `SKILL.md`) inside a
 * known skill location, not the target itself. Anything else is refused
 * with a reason: a shared manifest must not choose where an installed skill
 * points (`~/.ssh`, `/`, a file, a folder outside the known locations).
 */
type LinkedInstall =
  | { kind: "missing" }
  | { kind: "link"; real: string }
  | { kind: "refused"; reason: string };

async function checkLinkedInstall(
  symlinkTarget: string,
  targetDir: string,
  config: AppConfig,
): Promise<LinkedInstall> {
  const refused = (why: string): LinkedInstall => ({
    kind: "refused",
    reason: `Refused link to ${symlinkTarget}: ${why}. asm import links only to a skill folder (one holding SKILL.md) inside a known skill location; to link another folder, run: asm link <path>`,
  });
  let real: string;
  try {
    real = await realpath(resolve(dirname(targetDir), symlinkTarget));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "missing" };
    return refused("the path cannot be resolved");
  }
  const roots = await knownSkillRoots(config);
  if (!roots.some((root) => root !== real && isPathInside(root, real))) {
    return refused("it is outside the known skill locations");
  }
  const targetParent = await realpath(dirname(targetDir)).catch(() => null);
  if (
    targetParent !== null &&
    isPathInside(join(targetParent, basename(targetDir)), real)
  ) {
    return refused("it is the import target itself");
  }
  try {
    if (!(await stat(real)).isDirectory()) return refused("it is not a folder");
    const skillMd = join(real, "SKILL.md");
    const skillMdReal = await realpath(skillMd);
    if (
      !isPathInside(real, skillMdReal) ||
      !(await stat(skillMdReal)).isFile()
    ) {
      return refused("it holds no SKILL.md");
    }
  } catch {
    return refused("it holds no SKILL.md");
  }
  return { kind: "link", real };
}

/** A linked install whose created link does not lead to the checked folder. */
class RefusedLinkError extends Error {}

/** The failed result for a skill whose folder holds entries not copied. */
function refusedCopy(
  skill: ExportedSkill,
  plan: ImportCopyPlan,
  conflict?: ImportConflict,
): ImportResult {
  return {
    skillName: skill.name,
    provider: skill.provider,
    scope: skill.scope,
    status: "failed",
    reason: notCopiedReason(plan.notCopied),
    ...(conflict ? { conflict } : {}),
  };
}

/**
 * Import skills from a manifest into the local environment.
 *
 * Strategy:
 * - For each skill in the manifest, check if it already exists at the target location.
 * - If it exists with identical content (or the manifest resolves to this very
 *   install), skip — nothing to do.
 * - If it exists with different content, that is a conflict:
 *   ask `onConflict` when provided, otherwise skip and report which side is
 *   newer. `force` overwrites without asking.
 * - Overwrites go through a backup-and-swap so a failed copy never destroys
 *   the existing install.
 * - The copy is confined (#973): folders, regular files and in-folder
 *   relative links only. A source folder holding a link that leaves it,
 *   dangles or loops, a FIFO, socket or device, or an unreadable entry is
 *   refused as a whole, as `asm sync` refuses it, and each such entry is
 *   named in the reason; nothing is written.
 * - A manifest `symlinkTarget` is recreated only when it is a skill folder
 *   inside a known skill location; otherwise the skill is refused.
 * - If a matching skill is found in any installed location, copy it to the target.
 * - If no source is found, report as failed with guidance.
 */
export async function importSkills(
  manifest: ExportManifest,
  options: {
    force: boolean;
    dryRun: boolean;
    scopeFilter: "global" | "project" | "both";
    /**
     * Called for each conflict (existing target with different content).
     * Absent -> conflicts are skipped and reported.
     */
    onConflict?: (conflict: ImportConflict) => Promise<ImportConflictChoice>;
  },
  /** @internal – dependency overrides for testing */
  _deps?: {
    config: AppConfig;
    installedSkills: SkillInfo[];
  },
): Promise<ImportSummary> {
  const config = _deps?.config ?? (await loadConfig());
  const installedSkills =
    _deps?.installedSkills ?? (await scanAllSkills(config, "both"));
  const results: ImportResult[] = [];

  for (const skill of manifest.skills) {
    // Apply scope filter
    if (options.scopeFilter !== "both" && skill.scope !== options.scopeFilter) {
      debug(
        `import: skipping "${skill.name}" — scope "${skill.scope}" filtered out`,
      );
      continue;
    }

    const targetDir = resolveTargetDir(
      config,
      skill.provider,
      skill.scope,
      skill.dirName,
    );

    if (!targetDir) {
      results.push({
        skillName: skill.name,
        provider: skill.provider,
        scope: skill.scope,
        status: "failed",
        reason: `Provider "${skill.provider}" not found or not enabled.`,
      });
      continue;
    }

    // Check if already installed at target
    const exists = await skillExists(targetDir);

    // Existing target without --force: compare against the resolved source
    // to distinguish "same skill, nothing to do" from a real conflict
    //. Dry-run keeps the legacy skip below unchanged.
    if (exists && !options.force && !options.dryRun) {
      const source = findInstalledSkill(installedSkills, skill);
      // Nothing to compare against (no source), the manifest resolves to
      // this very install (self-import), or contents are identical: the
      // skill is already here — skip as before.
      if (
        !source ||
        (await isSameDir(source.realPath, targetDir)) ||
        (await skillDirsIdentical(source.realPath, targetDir))
      ) {
        results.push({
          skillName: skill.name,
          provider: skill.provider,
          scope: skill.scope,
          status: "skipped",
          reason: "Already installed.",
          path: targetDir,
        });
        continue;
      }

      // Same skill, different content — a conflict.
      const conflict = await buildImportConflict(
        skill,
        source.realPath,
        targetDir,
      );
      const choice: ImportConflictChoice = options.onConflict
        ? await options.onConflict(conflict)
        : "skip";

      if (choice === "use-imported") {
        const plan = await planImportCopy(source.realPath);
        if (plan.notCopied.length > 0) {
          results.push(refusedCopy(skill, plan, conflict));
          continue;
        }
        try {
          const warning = await replaceTarget(targetDir, () =>
            applyImportCopy(plan, targetDir),
          );
          debug(
            `import: conflict resolved, copied "${skill.name}" from ${source.realPath} to ${targetDir}`,
          );
          results.push({
            skillName: skill.name,
            provider: skill.provider,
            scope: skill.scope,
            status: "installed",
            reason: "Conflict resolved: used imported version.",
            path: targetDir,
            conflict,
            ...(warning ? { warning } : {}),
          });
        } catch (err) {
          results.push({
            skillName: skill.name,
            provider: skill.provider,
            scope: skill.scope,
            status: "failed",
            reason: `Copy failed: ${errorMessage(err)}`,
            conflict,
          });
        }
      } else {
        const reason =
          choice === "keep-local"
            ? "Conflict: kept local version."
            : options.onConflict
              ? "Conflict: skipped."
              : conflict.newer === "local"
                ? "Conflict: local version is newer. Use --force to overwrite."
                : conflict.newer === "imported"
                  ? "Conflict: imported version is newer. Use --force to overwrite."
                  : conflict.newer === "unknown"
                    ? "Conflict: contents differ (could not determine which version is newer; timestamps incomplete). Use --force to overwrite."
                    : "Conflict: contents differ. Use --force to overwrite.";
        results.push({
          skillName: skill.name,
          provider: skill.provider,
          scope: skill.scope,
          status: "skipped",
          reason,
          path: targetDir,
          conflict,
        });
      }
      continue;
    }

    if (exists && !options.force) {
      results.push({
        skillName: skill.name,
        provider: skill.provider,
        scope: skill.scope,
        status: "skipped",
        reason: "Already installed.",
        path: targetDir,
      });
      continue;
    }

    // Dry run: report what would happen
    if (options.dryRun) {
      results.push({
        skillName: skill.name,
        provider: skill.provider,
        scope: skill.scope,
        status: "dry-run",
        reason: exists ? "Would overwrite (--force)." : "Would install.",
        path: targetDir,
      });
      continue;
    }

    // Try to find a source to copy from
    const source = findInstalledSkill(installedSkills, skill);
    if (!source) {
      results.push({
        skillName: skill.name,
        provider: skill.provider,
        scope: skill.scope,
        status: "failed",
        reason:
          "No installed source found. Install the skill first with: asm install <source>",
      });
      continue;
    }

    // Self-import guard: the manifest's source is the target itself.
    // The old remove-then-copy sequence deleted the only copy here.
    if (exists && (await isSameDir(source.realPath, targetDir))) {
      results.push({
        skillName: skill.name,
        provider: skill.provider,
        scope: skill.scope,
        status: "skipped",
        reason: "Already installed.",
        path: targetDir,
      });
      continue;
    }

    // Recreate the symlink when the manifest names an acceptable one, else
    // copy. Both are decided before the existing install is touched.
    let linked: { text: string; real: string } | null = null;
    if (skill.isSymlink && skill.symlinkTarget) {
      const check = await checkLinkedInstall(
        skill.symlinkTarget,
        targetDir,
        config,
      );
      if (check.kind === "refused") {
        results.push({
          skillName: skill.name,
          provider: skill.provider,
          scope: skill.scope,
          status: "failed",
          reason: check.reason,
        });
        continue;
      }
      if (check.kind === "link") {
        linked = { text: skill.symlinkTarget, real: check.real };
      }
      // "missing": the link target is not on this machine — copy instead.
    }
    let plan: ImportCopyPlan | null = null;
    if (linked === null) {
      plan = await planImportCopy(source.realPath);
      if (plan.notCopied.length > 0) {
        results.push(refusedCopy(skill, plan));
        continue;
      }
    }

    try {
      await mkdir(join(targetDir, ".."), { recursive: true });

      const apply = async () => {
        if (linked !== null) {
          await createDirSymlink(linked.text, targetDir);
          // The link must lead where it was checked to lead: the check
          // resolves `..` in the text lexically, the kernel after a link.
          if ((await realpath(targetDir).catch(() => null)) !== linked.real) {
            await unlink(targetDir);
            throw new RefusedLinkError(
              `Refused link to ${linked.text}: it does not lead to ${linked.real}, the skill folder that was checked (a ".." after a link in the path, or a change during import)`,
            );
          }
          debug(
            `import: symlinked "${skill.name}" -> ${linked.text} at ${targetDir}`,
          );
        } else {
          await applyImportCopy(plan!, targetDir);
          debug(
            `import: copied "${skill.name}" from ${source.realPath} to ${targetDir}`,
          );
        }
      };

      let warning: string | undefined;
      if (exists) {
        // Overwrite via backup-and-swap so a failed copy can't destroy the
        // existing install (the old code removed it first).
        warning = await replaceTarget(targetDir, apply);
      } else {
        await apply();
      }

      results.push({
        skillName: skill.name,
        provider: skill.provider,
        scope: skill.scope,
        status: "installed",
        path: targetDir,
        ...(warning ? { warning } : {}),
      });
    } catch (err) {
      results.push({
        skillName: skill.name,
        provider: skill.provider,
        scope: skill.scope,
        status: "failed",
        reason:
          err instanceof RefusedLinkError
            ? err.message
            : `${linked !== null ? "Link failed" : "Copy failed"}: ${errorMessage(err)}`,
      });
    }
  }

  const installed = results.filter((r) => r.status === "installed").length;
  const skipped = results.filter((r) => r.status === "skipped").length;
  const failed = results.filter((r) => r.status === "failed").length;
  const conflicts = results.filter((r) => r.conflict !== undefined).length;

  return {
    total: results.length,
    installed,
    skipped,
    failed,
    conflicts,
    results,
  };
}
