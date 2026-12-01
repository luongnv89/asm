/**
 * A minimal ustar writer, so `asm sync` (#919) can stream a local-only skill
 * folder to the remote's `tar -x` without a tar dependency or a local `tar`.
 * Regular files and directories only; every reader (GNU tar, bsdtar,
 * busybox) extracts ustar.
 */

const BLOCK = 512;

export interface TarEntry {
  /** Relative path with `/` separators; no `..`, no leading `/`. */
  path: string;
  type: "file" | "dir";
  /** File contents; ignored for directories. */
  data?: Uint8Array;
  /** Permission bits; defaults to 0o644 for files and 0o755 for folders. */
  mode?: number;
  /** Modification time in milliseconds; defaults to now. */
  mtimeMs?: number;
}

function octal(value: number, width: number): string {
  // width - 1 digits plus the NUL terminator.
  return value.toString(8).padStart(width - 1, "0") + "\0";
}

/** `name` / `prefix` fields for `path`, or null when ustar cannot hold it. */
function splitPath(path: string): { name: Buffer; prefix: Buffer } | null {
  const full = Buffer.from(path, "utf-8");
  if (full.length <= 100) return { name: full, prefix: Buffer.alloc(0) };
  // Split at a `/` so the prefix is at most 155 bytes and the name at most 100.
  for (let i = path.length - 1; i > 0; i--) {
    if (path[i] !== "/") continue;
    const prefix = Buffer.from(path.slice(0, i), "utf-8");
    const name = Buffer.from(path.slice(i + 1), "utf-8");
    if (prefix.length <= 155 && name.length <= 100 && name.length > 0) {
      return { name, prefix };
    }
  }
  return null;
}

function assertSafePath(path: string): void {
  const parts = path.split("/");
  if (
    path.length === 0 ||
    path.startsWith("/") ||
    parts.some((p) => p === ".." || p === "") ||
    path.includes("\0")
  ) {
    throw new Error(`Unsafe path for a tar archive: ${JSON.stringify(path)}`);
  }
}

function header(entry: TarEntry, size: number): Buffer {
  const split = splitPath(entry.path);
  if (!split) {
    throw new Error(
      `Path too long for a tar archive: ${JSON.stringify(entry.path)}`,
    );
  }
  const h = Buffer.alloc(BLOCK, 0);
  split.name.copy(h, 0);
  const mode = entry.mode ?? (entry.type === "dir" ? 0o755 : 0o644);
  h.write(octal(mode & 0o7777, 8), 100, "ascii");
  h.write(octal(0, 8), 108, "ascii"); // uid
  h.write(octal(0, 8), 116, "ascii"); // gid
  h.write(octal(size, 12), 124, "ascii");
  const mtime = Math.floor((entry.mtimeMs ?? Date.now()) / 1000);
  h.write(octal(Math.max(0, mtime), 12), 136, "ascii");
  h.write("        ", 148, "ascii"); // checksum placeholder: 8 spaces
  h.write(entry.type === "dir" ? "5" : "0", 156, "ascii");
  h.write("ustar\0", 257, "ascii");
  h.write("00", 263, "ascii");
  split.prefix.copy(h, 345);
  let sum = 0;
  for (const byte of h) sum += byte;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
  return h;
}

/**
 * A ustar archive of `entries`, in order, ending with the two zero blocks.
 * Throws for an unsafe path (absolute, `..`, empty segment) or one too long
 * for ustar (a folder's trailing "/" is dropped when only that does not
 * fit), or a file over 8 GiB.
 */
export function buildTar(entries: readonly TarEntry[]): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    assertSafePath(entry.path);
    const data =
      entry.type === "file"
        ? Buffer.from(entry.data ?? new Uint8Array(0))
        : Buffer.alloc(0);
    if (data.length > 0o77777777777) {
      throw new Error(`File too large for a tar archive: ${entry.path}`);
    }
    // A folder's name ends with "/" when it fits; typeflag 5 marks it a
    // folder either way, so a name that only fits without the "/" keeps it off.
    const path =
      entry.type === "dir" && splitPath(`${entry.path}/`)
        ? `${entry.path}/`
        : entry.path;
    chunks.push(header({ ...entry, path }, data.length));
    if (data.length > 0) {
      chunks.push(data);
      const pad = (BLOCK - (data.length % BLOCK)) % BLOCK;
      if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
    }
  }
  chunks.push(Buffer.alloc(BLOCK * 2, 0));
  return Buffer.concat(chunks);
}
