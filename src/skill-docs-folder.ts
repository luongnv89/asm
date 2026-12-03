/**
 * Docs folders that repo-wide skill discovery passes over (#986).
 *
 * A skill's human and test material can live beside it instead of inside it:
 * `<name>-docs/` next to `<name>/`, or `meta/<name>/` in a collection laid out
 * as `skills/<name>/` (or `extras/<name>/`) plus `meta/<name>/`. Eval inputs
 * there may include fixture skills (`<name>-docs/evals/files/fixture/SKILL.md`).
 * Inside the skill folder a walk stopped at `<name>/SKILL.md` and never saw
 * them; beside it, nothing stops the walk, so they were listed and installed
 * as skills.
 *
 * Callers ask only about a folder they are about to descend into because it
 * holds no `SKILL.md` of its own: a `<x>-docs/` or `meta/<x>/` folder with its
 * own `SKILL.md` is a skill, not a docs folder, and is listed as before.
 */

import { lstat } from "fs/promises";
import { basename, dirname, join, resolve } from "path";
import { debug } from "./logger";

const DOCS_SUFFIX = "-docs";

/**
 * Collection folders whose `<name>/` owns `meta/<name>/` beside them: the
 * luongnv89/skills layout (`skills/<n>/`, `extras/<n>/` plus `meta/<n>/`).
 * Kept explicit so a `meta/` category folder is not hidden by a same-named
 * skill in an arbitrary sibling folder.
 */
const META_OWNER_FOLDERS = ["skills", "extras"];

/**
 * `base/<folders…>/SKILL.md` names a file or a link, reached only through
 * real folders. Only `lstat`: nothing is read, and no link on the way is
 * followed, so the check never leaves the tree being walked.
 */
async function hasSkillMd(base: string, folders: string[]): Promise<boolean> {
  let dir = base;
  try {
    for (const folder of folders) {
      dir = join(dir, folder);
      if (!(await lstat(dir)).isDirectory()) return false;
    }
    const st = await lstat(join(dir, "SKILL.md"));
    return st.isFile() || st.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Whether discovery should not descend into `parentDir/entry`, a folder with
 * no `SKILL.md` of its own, because it is a skill's docs folder:
 *
 * - `<name>-docs/` whose sibling `<name>/SKILL.md` exists;
 * - `meta/<name>/` where `<meta's parent>/skills/<name>/SKILL.md` or
 *   `<meta's parent>/extras/<name>/SKILL.md` exists. Only those two folders
 *   own `meta/<name>/`: a skill at `<meta's parent>/<name>/` keeps its docs
 *   one level higher, so a `meta/<name>/` beside it is a category of skills
 *   and is walked. The rule applies only when `meta/` is below `root`, so
 *   nothing outside the walked tree is checked.
 *
 * A `<name>-docs/` with no sibling skill is walked as before, and so is one
 * whose sibling is reached through a link.
 */
export async function isSkillDocsFolder(
  parentDir: string,
  entry: string,
  root: string,
): Promise<boolean> {
  if (entry.endsWith(DOCS_SUFFIX)) {
    const stem = entry.slice(0, -DOCS_SUFFIX.length);
    // "..-docs" must not send the check to the parent folder.
    if (
      stem &&
      stem !== "." &&
      stem !== ".." &&
      (await hasSkillMd(parentDir, [stem]))
    ) {
      debug(`discovery: skip ${join(parentDir, entry)} — docs of ${stem}/`);
      return true;
    }
  }
  if (basename(parentDir) === "meta" && resolve(parentDir) !== resolve(root)) {
    const base = dirname(parentDir);
    for (const owner of META_OWNER_FOLDERS.map((f) => [f, entry])) {
      if (await hasSkillMd(base, owner)) {
        debug(
          `discovery: skip ${join(parentDir, entry)} — docs of ${owner.join("/")}/`,
        );
        return true;
      }
    }
  }
  return false;
}
