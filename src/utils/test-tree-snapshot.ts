// Test helper (#1019): a byte-exact picture of a folder tree, to prove an
// install, update or rollback left a source or checkout untouched.
import { lstat, readdir, readFile, readlink } from "fs/promises";
import { createHash } from "crypto";
import { join } from "path";

/**
 * Every entry under `root`, keyed by its path relative to `root` ("." for
 * the root): a folder's mode, a file's mode and SHA-256, a link's own text.
 * A link is recorded, never followed.
 */
export async function snapshotTree(
  root: string,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string): Promise<void> => {
    const path = rel === "" ? root : join(root, rel);
    const info = await lstat(path);
    const key = rel === "" ? "." : rel;
    const mode = (info.mode & 0o7777).toString(8);
    if (info.isSymbolicLink()) {
      out[key] = `link ${await readlink(path)}`;
    } else if (info.isDirectory()) {
      out[key] = `dir ${mode}`;
      for (const name of (await readdir(path)).sort())
        await walk(rel === "" ? name : join(rel, name));
    } else if (info.isFile()) {
      const sha = createHash("sha256")
        .update(await readFile(path))
        .digest("hex");
      out[key] = `file ${mode} ${sha}`;
    } else {
      out[key] = "other";
    }
  };
  await walk("");
  return out;
}
