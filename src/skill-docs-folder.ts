/**
 * Docs folders that repo-wide skill discovery passes over (#986).
 *
 * A skill's human and test material can live beside it instead of inside it:
 * `<name>-docs/` next to `<name>/`, or `meta/<name>/` in a collection laid out
 * as `skills/<name>/` plus `meta/<name>/`. Eval inputs there may include
 * fixture skills (`<name>-docs/evals/files/fixture/SKILL.md`). Inside the
 * skill folder a walk stopped at `<name>/SKILL.md` and never saw them; beside
 * it, nothing stops the walk, so they were listed and installed as skills.
 *
 * Callers ask only about a folder they are about to descend into because it
 * holds no `SKILL.md` of its own: a `<x>-docs/` or `meta/<x>/` folder with its
 * own `SKILL.md` is a skill, not a docs folder, and is listed as before.
 */

import type { Dirent } from "fs";
import { lstat, readdir } from "fs/promises";
import { basename, dirname, join, resolve } from "path";

const DOCS_SUFFIX = "-docs";

/**
 * `path` names a file or a link. Only `lstat`: the entry is never read, and a
 * link is never followed out of the tree being walked.
 */
async function hasEntry(path: string): Promise<boolean> {
  try {
    const st = await lstat(path);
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
 * - `meta/<name>/` where `<meta's parent>/skills/<name>/SKILL.md`,
 *   `<meta's parent>/<name>/SKILL.md`, or `<meta's parent>/<dir>/<name>/SKILL.md`
 *   for another real folder `<dir>` (such as `extras/`) exists. The rule
 *   applies only when `meta/` is below `root`, so nothing outside the walked
 *   tree is checked.
 *
 * A `<name>-docs/` with no sibling skill is walked as before.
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
      (await hasEntry(join(parentDir, stem, "SKILL.md")))
    ) {
      return true;
    }
  }
  if (basename(parentDir) === "meta" && resolve(parentDir) !== resolve(root)) {
    const base = dirname(parentDir);
    if (
      (await hasEntry(join(base, "skills", entry, "SKILL.md"))) ||
      (await hasEntry(join(base, entry, "SKILL.md")))
    ) {
      return true;
    }
    // `asm eval` reads `meta/<name>/` for a skill at `<base>/<any>/<name>/`
    // (#980), e.g. luongnv89/skills' `extras/<name>/`: real folders only.
    let siblings: Dirent[];
    try {
      siblings = await readdir(base, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const sibling of siblings) {
      if (
        sibling.isDirectory() &&
        !sibling.name.startsWith(".") &&
        sibling.name !== "meta" &&
        sibling.name !== "skills" &&
        (await hasEntry(join(base, sibling.name, entry, "SKILL.md")))
      ) {
        return true;
      }
    }
  }
  return false;
}
