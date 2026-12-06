import { createHash } from "crypto";
import { stat } from "fs/promises";
import type { SkillInfo, ExportManifest, ExportedSkill } from "./utils/types";
import { hashBoundedFile, walkFiles, type WalkedFile } from "./utils/fs";

/**
 * The `digest` scheme `asm export --digest` writes (#919). SHA-256 over the
 * skill folder as {@link walkSkillTree} sees it:
 * - one line per regular file inside the folder: its path, whether the owner
 *   may execute it (`x` or `-`; other mode bits depend on the umask and are
 *   left out), and the SHA-256 of its bytes (line endings are bytes too);
 * - one line per entry the walk does not read, by name and kind only: a link
 *   leaving the folder, a dangling or looping link, a FIFO, socket or device.
 *   Nothing outside the folder and nothing but regular files is opened.
 * Paths are `/`-separated, Unicode-normalised to NFC (macOS may store NFD)
 * and sorted by UTF-16 code unit, so the same tree hashes the same on every
 * platform. `.git` is skipped. A new scheme gets a new name; `asm sync`
 * refuses a remote whose scheme differs.
 */
export const DIGEST_SCHEME = "sha256-tree-v2";

export function buildManifest(skills: SkillInfo[]): ExportManifest {
  // Skills discovered via plugin-marketplace scanning live inside editor-managed
  // plugin directories and are not installable via `asm import` — their lifecycle
  // is owned by the host editor's plugin manager. Exclude them from the manifest.
  const exportedSkills: ExportedSkill[] = skills
    .filter((s) => s.provider !== "plugin")
    .map((s) => ({
      name: s.name,
      version: s.version,
      dirName: s.dirName,
      provider: s.provider,
      scope: s.scope,
      path: s.path,
      isSymlink: s.isSymlink,
      symlinkTarget: s.symlinkTarget,
      effort: s.effort,
    }));

  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    skills: exportedSkills,
  };
}

/** An entry {@link walkSkillTree} names but never reads. */
export interface UnreadEntry {
  /** Path inside the skill folder, `/`-separated. */
  path: string;
  /**
   * `file`/`directory`/`special` (a link leaving the folder), `dangling`,
   * `loop`, `other` (FIFO, socket, device), `unreadable` (a folder or entry
   * that could not be read), `limit` (a folder past {@link MAX_FOLDER_VISITS}),
   * or `depth` (a folder nested past the maximum walk depth).
   */
  kind: string;
}

/**
 * Kinds that mean part of the tree was not seen: a digest of it would
 * describe a partial folder, so there is none, and it is never copied.
 */
const PARTIAL_KINDS: ReadonlySet<string> = new Set([
  "unreadable",
  "limit",
  "depth",
]);

/**
 * How many paths may lead into one real folder inside the skill (an in-folder
 * link to a folder is walked again through it, up to this bound).
 */
const MAX_FOLDER_VISITS = 8;

/**
 * The skill folder `dir` on asm's confined walk (docs/security/symlink-rule.md):
 * regular files inside the folder (in-folder links followed), and, by name
 * only, every entry that is not read: a link leaving the folder, a dangling
 * or looping link, a FIFO, socket or device; also a folder or entry that
 * could not be read and a folder past the visit bound, so a partial walk
 * is never taken for the whole folder. Nothing outside the folder is
 * opened, read or walked. `.git` is passed over by name, even as a link.
 */
export async function walkSkillTree(
  dir: string,
): Promise<{ files: WalkedFile[]; unread: UnreadEntry[] }> {
  const files: WalkedFile[] = [];
  const unread: UnreadEntry[] = [];
  await walkFiles(dir, (f) => void files.push(f), {
    onExternalSymlink: (link) =>
      unread.push({ path: link.path, kind: link.kind }),
    onOtherEntry: (path) => unread.push({ path, kind: "other" }),
    onUnreadable: (path) => unread.push({ path, kind: "unreadable" }),
    onVisitLimit: (path) => unread.push({ path, kind: "limit" }),
    onDepthLimit: (path) => unread.push({ path, kind: "depth" }),
    ignore: (name) => name === ".git",
    skip: () => false,
    maxFolderVisits: MAX_FOLDER_VISITS,
  });
  return { files, unread };
}

const nfc = (path: string) => path.normalize("NFC");
const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The {@link DIGEST_SCHEME} digest of the skill folder `dir`, or null when
 * it cannot be walked whole (a folder or entry it could not read, a folder
 * past the visit bound) or a file cannot be read (a null never equals
 * another digest).
 */
export async function skillTreeDigest(dir: string): Promise<string | null> {
  try {
    if (!(await stat(dir)).isDirectory()) return null;
    const { files, unread } = await walkSkillTree(dir);
    if (unread.some((u) => PARTIAL_KINDS.has(u.kind))) return null;
    const lines: string[] = [];
    for (const f of files) {
      // Hashed in 1 MiB chunks: memory does not grow with the file.
      const hash = await hashBoundedFile(f.fullPath, f.stats.size, f.root);
      if (hash === null) return null;
      const exec = f.stats.mode & 0o100 ? "x" : "-";
      lines.push(`F\0${nfc(f.relPath)}\0${exec}\0${hash}\n`);
    }
    for (const u of unread) lines.push(`U\0${nfc(u.path)}\0${u.kind}\n`);
    lines.sort(byCodeUnit);
    const tree = createHash("sha256");
    for (const line of lines) tree.update(line);
    return tree.digest("hex");
  } catch {
    return null;
  }
}

/**
 * Latest edit (ms) of a regular file inside the skill folder, on the same
 * confined walk; the folder's own mtime when it holds none; 0 when it
 * cannot be read or was walked only partially (so sync falls back to
 * unknown instead of deriving direction from partial files, #961).
 */
async function skillTreeModified(dir: string): Promise<number> {
  try {
    const { files, unread } = await walkSkillTree(dir);
    if (unread.some((u) => PARTIAL_KINDS.has(u.kind))) return 0;
    let latest = 0;
    for (const f of files) latest = Math.max(latest, f.stats.mtimeMs);
    return latest > 0 ? latest : (await stat(dir)).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * `manifest` with `digest` and `modified` (latest file edit) on every
 * skill, and the manifest's `digest` field naming the scheme. `asm export
 * --digest` and `asm sync` compare machines on these.
 */
export async function addContentDigests(
  manifest: ExportManifest,
): Promise<ExportManifest> {
  const skills = await mapLimit(
    manifest.skills,
    DIGEST_CONCURRENCY,
    async (skill) => {
      const digest = await skillTreeDigest(skill.path);
      const mtimeMs = await skillTreeModified(skill.path);
      return {
        ...skill,
        digest,
        modified: mtimeMs > 0 ? new Date(mtimeMs).toISOString() : null,
      };
    },
  );
  return { ...manifest, digest: DIGEST_SCHEME, skills };
}

/** How many skills `addContentDigests` hashes at once. */
const DIGEST_CONCURRENCY = 4;

/** `items.map(fn)` with at most `limit` calls running, results in order. */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return out;
}
