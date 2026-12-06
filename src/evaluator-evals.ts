/**
 * Eval cases a skill ships in an `evals.json` (#900, #980).
 *
 * `asm eval` scores SKILL.md text against a static rubric; it never runs a
 * prompt. This module only counts the cases the skill keeps for a real
 * behavioural run, so the report can say how many exist, and how many of
 * them declare what should load (`expected_loads`, #952). It changes no
 * score.
 *
 * The file is looked for in two places, and the first that exists wins
 * (#980): `<skill>/evals/evals.json`, read from the confined
 * `listSkillFiles` walk; then `evals/evals.json` in the skill's docs folder.
 * The docs folder is chosen as skill-creator's `docs_folder.py` chooses it:
 * `<parent of parent>/meta/<name>/` when that is a folder (a link to one
 * counts for the choice, and is then reported, not read), otherwise
 * `<parent>/<name>-docs/`; a skill that is its git repository's top level
 * has none. Only that one outside location is ever read: an `evals.json` in
 * the other is named in `ignored`, never read. Reading it is the one
 * exception to the symlink rule (docs/security/symlink-rule.md): one fixed
 * path, each folder on the way a real folder, the file a regular file
 * opened without following a link and read bounded. Nothing else outside
 * the skill folder is read, and the walk is not widened.
 */

import { constants as fsConstants, type Stats } from "fs";
import { lstat, open, readlink, realpath, stat } from "fs/promises";
import { basename, dirname, join, resolve } from "path";
import { readSkillFile, type SkillFiles } from "./evaluator-files";
import { isOnDemandFile } from "./evaluator-scorers";
import type {
  EvalCases,
  EvalsLocation,
  EvalWarning,
  ExpectedLoads,
} from "./evaluator-types";
import { clipText, stripControlBytes } from "./utils/control-chars";
import { isPathInside, MAX_FILE_SIZE } from "./utils/fs";

/** Where the skill-creator schema keeps a skill's eval cases. */
export const EVALS_FILE = "evals/evals.json";

/** Warning code: an `expected_loads.files` path missing or outside (#952). */
export const MISSING_EXPECTED_LOAD = "missing-expected-load";

/** Path warnings listed one by one; the rest are summed in one more. */
export const MAX_EXPECTED_LOAD_WARNINGS = 20;

/** Characters of a path a warning prints. */
const MAX_PATH_CHARS = 120;

const NONE: EvalCases = {
  count: 0,
  negativeTrigger: 0,
  routing: 0,
  filesCovered: 0,
  filesTotal: 0,
};
const UNREADABLE: EvalCases = { ...NONE, unreadable: true };

/** Eval cases and the warnings their `expected_loads` paths raise. */
export interface EvalCasesReport {
  evalCases: EvalCases;
  warnings: EvalWarning[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

const has = (obj: Record<string, unknown>, key: string) =>
  Object.prototype.hasOwnProperty.call(obj, key);

/**
 * `expected_loads` is `{ skill?: string | null, files?: string[],
 * avoid?: string[] }`; other keys are ignored.
 */
export function isExpectedLoads(value: unknown): value is ExpectedLoads {
  if (!isPlainObject(value)) return false;
  if (
    has(value, "skill") &&
    value.skill !== null &&
    typeof value.skill !== "string"
  ) {
    return false;
  }
  if (has(value, "files") && !isStringArray(value.files)) return false;
  if (has(value, "avoid") && !isStringArray(value.avoid)) return false;
  return true;
}

const OUTSIDE = Symbol("outside");

/**
 * The folder-relative, `/`-separated form of an `expected_loads.files`
 * path, or {@link OUTSIDE} for an absolute path, a drive path or one whose
 * `..` climbs out of the folder. `""` names the folder itself.
 */
function normalizeLoadPath(path: string): string | typeof OUTSIDE {
  const p = path.split("\\").join("/");
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p)) return OUTSIDE;
  const out: string[] = [];
  for (const segment of p.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (out.length === 0) return OUTSIDE;
      out.pop();
    } else {
      out.push(segment);
    }
  }
  return out.join("/");
}

function shown(path: string): string {
  return clipText(stripControlBytes(path), MAX_PATH_CHARS + 1, "…");
}

/** Where to look outside the skill folder (#980). */
export interface EvalsLookup {
  /**
   * The skill folder. Its real path's parent holds `<name>-docs/`, and that
   * parent's parent holds `meta/<name>/`; `<name>` is its real name.
   */
  skillDir: string;
  /** `skillDir` is the real path checked earlier (#831): not resolved again. */
  anchored?: boolean;
  /**
   * The folder as the user gave it, when `skillDir` is its anchored real
   * path. When it is not the real folder (a linked skill), an outside file
   * is reported by its absolute real path, never relative to the link.
   */
  shownAs?: string;
  /**
   * Read an outside location only when it lies inside this folder: the clone
   * of a remote source, which a skill at its root must not climb out of.
   */
  within?: string;
}

/** One place an `evals.json` may be, outside the skill folder. */
interface EvalsCandidate {
  location: Exclude<EvalsLocation, "skill">;
  /** How many folders above the skill folder the path starts. */
  up: number;
  /** The real folders under that start, then `evals.json`. */
  folders: string[];
}

/** The two outside locations: `<name>-docs/` and `meta/<name>/` (#980). */
function outsideCandidates(name: string): {
  docs: EvalsCandidate;
  meta: EvalsCandidate;
} {
  return {
    docs: { location: "docs", up: 1, folders: [`${name}-docs`, "evals"] },
    meta: { location: "meta", up: 2, folders: ["meta", name, "evals"] },
  };
}

/** A path as the report shows it: from the skill folder, `/`-separated. */
function shownPath(up: number, parts: string[]): string {
  return [...Array<string>(up).fill(".."), ...parts]
    .map((part) => stripControlBytes(part))
    .join("/");
}

/** What looking at one location found. */
type Located =
  | { kind: "absent" }
  | { kind: "notRead"; reason: string }
  | { kind: "read"; content: string };

const ABSENT: Located = { kind: "absent" };
const CHANGED: Located = {
  kind: "notRead",
  reason: "it changed while it was read",
};
const TOO_LARGE_REASON = "it is over 512 KiB";
const TOO_LARGE: Located = { kind: "notRead", reason: TOO_LARGE_REASON };

const errCode = (err: unknown) =>
  String((err as NodeJS.ErrnoException | null)?.code);
/**
 * readlink errors that mean the host has no usable /proc/self/fd: none
 * (ENOENT, ENOTDIR), denied (EACCES, EPERM, or Node's permission model), or
 * entries that are not links (EINVAL: illumos, where /proc/<pid>/fd/* are
 * aliases).
 */
const NO_FD_PATH = new Set([
  "ENOENT",
  "ENOTDIR",
  "EACCES",
  "EPERM",
  "EINVAL",
  "ERR_ACCESS_DENIED",
]);

const isMissing = (err: unknown) => {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

const sameFile = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;

const NOT_REGULAR = "it is a FIFO, socket or device, not a regular file";

/**
 * `<start>/<folders…>` when each folder on the way is a real folder by
 * `lstat`. A link is reported and not followed; a missing folder, or a file
 * where a folder belongs, means the location is absent.
 */
async function realFolders(
  start: string,
  folders: string[],
  show: (parts: string[]) => string,
): Promise<string | Located> {
  let dir = start;
  for (let i = 0; i < folders.length; i++) {
    dir = join(dir, folders[i]);
    const shown = show(folders.slice(0, i + 1));
    let st: Stats;
    try {
      st = await lstat(dir);
    } catch (err) {
      if (isMissing(err)) return ABSENT;
      return { kind: "notRead", reason: `${shown} cannot be read` };
    }
    if (st.isSymbolicLink()) {
      return { kind: "notRead", reason: `${shown} is a link` };
    }
    if (!st.isDirectory()) return ABSENT;
  }
  return dir;
}

/**
 * Read `<start>/<folders…>/evals.json`, outside the skill folder, under the
 * one exception to the symlink rule (#980). Each folder on the way must be a
 * real folder by `lstat` ({@link realFolders}). The file must be a regular
 * file by `lstat`: a link, FIFO, socket or device is reported and never
 * opened, and one over `MAX_FILE_SIZE` is not read. It is opened
 * `O_NOFOLLOW | O_NONBLOCK`, and before any byte is read its descriptor must
 * be the inode `lstat` saw, the path must still resolve to itself, and the
 * path must still name that inode: so the descriptor is the file at this
 * fixed path, and a folder swapped for a link around the open reads
 * nothing. Then at most `MAX_FILE_SIZE + 1` bytes are read, and a file that
 * grew past `MAX_FILE_SIZE` is refused. `start` is a real path; `show`
 * names a folder on the way in a reason. Never throws.
 */
export async function readOutsideEvals(
  start: string,
  folders: string[],
  show: (parts: string[]) => string,
): Promise<Located> {
  const dir = await realFolders(start, folders, show);
  if (typeof dir !== "string") return dir;
  const path = join(dir, "evals.json");
  let seen: Stats;
  try {
    seen = await lstat(path);
  } catch (err) {
    if (isMissing(err)) return ABSENT;
    return { kind: "notRead", reason: "it cannot be read" };
  }
  if (seen.isSymbolicLink()) return { kind: "notRead", reason: "it is a link" };
  if (seen.isDirectory()) return ABSENT;
  if (!seen.isFile()) return { kind: "notRead", reason: NOT_REGULAR };
  if (seen.size > MAX_FILE_SIZE) return TOO_LARGE;
  let handle;
  try {
    handle = await open(
      path,
      fsConstants.O_RDONLY |
        (fsConstants.O_NOFOLLOW ?? 0) |
        (fsConstants.O_NONBLOCK ?? 0),
    );
  } catch {
    return CHANGED;
  }
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || !sameFile(opened, seen)) return CHANGED;
    // Before any byte is read: every folder on the way is still real and the
    // path still names the opened inode.
    if ((await realpath(path)) !== path) return CHANGED;
    if (!sameFile(await stat(path), opened)) return CHANGED;
    // The two checks above are two lookups: a folder swapped to a link, back,
    // and to a link again passes both. The kernel's own path for the
    // descriptor is one lookup no swap can fool. Linux only: without /proc
    // (or with it denied) the two checks above are the only guard. Any other
    // error is a change: ENAMETOOLONG means the open file's real path is
    // longer than PATH_MAX, so it is not `path`.
    const fdPath = await readlink(`/proc/self/fd/${handle.fd}`).catch(
      (err: unknown) => (NO_FD_PATH.has(errCode(err)) ? null : ""),
    );
    if (fdPath !== null && fdPath !== path) return CHANGED;
    const buf = Buffer.alloc(MAX_FILE_SIZE + 1);
    let total = 0;
    while (total < buf.length) {
      const { bytesRead } = await handle.read(buf, total, buf.length - total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total > MAX_FILE_SIZE) return TOO_LARGE;
    return { kind: "read", content: buf.subarray(0, total).toString("utf-8") };
  } catch {
    return CHANGED;
  } finally {
    await handle.close().catch(() => {});
  }
}

/** The file found for a skill, before it is parsed. */
interface FoundEvals {
  location: EvalsLocation;
  file: string;
  /** null when it was not read or could not be read. */
  content: string | null;
  notRead?: string;
}

/** What {@link findEvals} returns: the file, or the paths looked at. */
type FindResult = (FoundEvals | { searched: string[] }) & {
  ignored?: string[];
};

/** `levels` folders above `path`, or null when that climbs past the root. */
function ancestor(path: string, levels: number): string | null {
  let out = path;
  for (let i = 0; i < levels; i++) {
    const up = dirname(out);
    if (up === out) return null;
    out = up;
  }
  return out;
}

/**
 * `path` is a folder, as skill-creator's `Path.is_dir()` sees it: a link to
 * one counts. Only the choice of docs folder uses this; the read then refuses
 * the link and names it, so no byte is read through it.
 */
const isFolder = (path: string) =>
  stat(path)
    .then((st) => st.isDirectory())
    .catch(() => false);

/**
 * The skill folder is its git repository's top level: `.git` is a folder
 * holding a regular `HEAD`, or a gitfile (a worktree or submodule). A stray
 * or empty `.git` folder, or a link, does not count. skill-creator asks
 * `git rev-parse --show-toplevel`; this spawns nothing and reads no file.
 */
async function isRepoTopLevel(dir: string): Promise<boolean> {
  const st = await lstat(join(dir, ".git")).catch(() => null);
  if (st === null) return false;
  if (st.isFile()) return true;
  if (!st.isDirectory()) return false;
  return lstat(join(dir, ".git", "HEAD"))
    .then((h) => h.isFile())
    .catch(() => false);
}

/**
 * `evals/evals.json` in the skill folder when the confined walk did not list
 * it (N1, #980): a FIFO, socket or device stops the search, unread; a link
 * the walk did not follow, or a file it did not list, stops it too. Absent
 * or a folder: null.
 */
async function unlistedInSkill(skillDir: string): Promise<string | null> {
  let st: Stats;
  try {
    st = await lstat(join(skillDir, EVALS_FILE));
  } catch {
    return null;
  }
  if (st.isDirectory()) return null;
  if (st.isSymbolicLink()) return "it is a link";
  if (!st.isFile()) return NOT_REGULAR;
  return "it cannot be read";
}

/**
 * The in-folder file, else the file in the skill's docs folder (#980), or
 * the paths looked at when neither exists. The docs folder is chosen as
 * skill-creator's `docs_folder.py` does: `meta/<name>/` above the parent when
 * it is a folder by `stat` (a link to one counts for the choice only; the
 * read refuses it), otherwise `<name>-docs/` beside the skill; a skill whose
 * folder is its git repository's top level has none. Only that location is
 * read; an `evals.json` in the other one is named in `ignored`. Nothing
 * outside `lookup.within` is looked at.
 */
async function findEvals(
  files: SkillFiles,
  lookup: EvalsLookup | undefined,
): Promise<FindResult> {
  const inSkill = (fields: Omit<FoundEvals, "location" | "file">) => ({
    location: "skill" as const,
    file: EVALS_FILE,
    ...fields,
  });
  const linkedOut = files.externalSymlinks.some(
    (link) => link.path === EVALS_FILE || link.path === "evals",
  );
  if (linkedOut) {
    return inSkill({
      content: null,
      notRead: "it is a link out of the folder",
    });
  }
  const file = files.files.find((f) => f.relPath === EVALS_FILE);
  if (file) {
    if (file.size > MAX_FILE_SIZE) {
      return inSkill({ content: null, notRead: TOO_LARGE_REASON });
    }
    const content = await readSkillFile(file).catch(() => null);
    return inSkill({ content });
  }
  if (!lookup) return { searched: [EVALS_FILE] };

  let real: string;
  try {
    real = lookup.anchored ? lookup.skillDir : await realpath(lookup.skillDir);
  } catch {
    return { searched: [EVALS_FILE] };
  }
  const unlisted = await unlistedInSkill(real);
  if (unlisted !== null) return inSkill({ content: null, notRead: unlisted });
  // The skill is its repository's top level: its docs folder is itself.
  if (await isRepoTopLevel(real)) return { searched: [EVALS_FILE] };

  const within =
    lookup.within === undefined
      ? undefined
      : await realpath(lookup.within).catch(() => null);
  // A linked skill: a path relative to the folder given would name a file
  // beside the link, so the real path is shown instead (#980). Only a link
  // within the levels the path climbs matters: under a linked ancestor
  // further up (macOS's /var and /tmp), `../` from the folder as typed still
  // names the folder above the real one.
  const typed = resolve(lookup.shownAs ?? lookup.skillDir);
  const linkedAt = async (up: number) => {
    if (typed === real) return false;
    const above = ancestor(typed, up);
    if (above === null) return true;
    return (await realpath(above).catch(() => null)) !== ancestor(real, up);
  };
  const place = async (c: EvalsCandidate) => {
    const start = ancestor(real, c.up);
    if (start === null) return null;
    const linked = await linkedAt(c.up);
    const path = join(start, ...c.folders, "evals.json");
    if (
      within !== undefined &&
      (within === null || !isPathInside(within, path))
    )
      return null;
    const show = (parts: string[]) =>
      linked
        ? stripControlBytes(join(start, ...parts))
        : shownPath(c.up, parts);
    return { ...c, start, show, shown: show([...c.folders, "evals.json"]) };
  };

  const { docs, meta } = outsideCandidates(basename(real));
  const metaPlace = await place(meta);
  const metaIsDocs =
    metaPlace !== null &&
    (await isFolder(join(metaPlace.start, "meta", meta.folders[1])));
  const docsPlace = await place(docs);
  const chosen = metaIsDocs ? metaPlace : docsPlace;
  const other = metaIsDocs ? docsPlace : metaPlace;

  // Named, never read: the other location's file, through real folders only.
  let ignored: string[] | undefined;
  if (other !== null) {
    const dir = await realFolders(other.start, other.folders, other.show);
    if (
      typeof dir === "string" &&
      (await lstat(join(dir, "evals.json"))
        .then((st) => !st.isDirectory())
        .catch(() => false))
    ) {
      ignored = [other.shown];
    }
  }
  const withIgnored = <T extends object>(r: T): T & { ignored?: string[] } =>
    ignored ? { ...r, ignored } : r;

  if (chosen === null) return withIgnored({ searched: [EVALS_FILE] });
  const found = await readOutsideEvals(
    chosen.start,
    chosen.folders,
    chosen.show,
  );
  if (found.kind === "absent") {
    return withIgnored({ searched: [EVALS_FILE, chosen.shown] });
  }
  return withIgnored(
    found.kind === "read"
      ? {
          location: chosen.location,
          file: chosen.shown,
          content: found.content,
        }
      : {
          location: chosen.location,
          file: chosen.shown,
          content: null,
          notRead: found.reason,
        },
  );
}

/** The cases in an `evals.json`'s content, or null when it is malformed. */
function parseEvals(
  content: string,
): { cases: Record<string, unknown>[]; loads: ExpectedLoads[] } | null {
  let data: unknown;
  try {
    data = JSON.parse(content.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
  if (!isPlainObject(data) || !Array.isArray(data.evals)) return null;
  const cases: unknown[] = data.evals;
  if (!cases.every(isPlainObject)) return null;
  const loads: ExpectedLoads[] = [];
  for (const c of cases as Record<string, unknown>[]) {
    if (!has(c, "expected_loads")) continue;
    if (!isExpectedLoads(c.expected_loads)) return null;
    loads.push(c.expected_loads);
  }
  return { cases: cases as Record<string, unknown>[], loads };
}

/**
 * Count the cases in the skill's `evals.json` (schema:
 * skills/skill-creator/references/schemas.md) and the routing cases among
 * them. The file is the first of `evals/evals.json`,
 * `../<name>-docs/evals/evals.json` and `../../meta/<name>/evals/evals.json`
 * that exists (#980); without `lookup` only the first is looked for. No
 * file is all 0, with `searched`. A file that is a link (out of the folder,
 * or anywhere on an outside path), a FIFO or device, over the read cap, not
 * valid JSON, not `{ evals: [ {…}, … ] }`, or with a malformed
 * `expected_loads` is `unreadable` with all 0: never a partial count. Each
 * `expected_loads.files` path resolves against the skill folder, wherever
 * the file was found; one that is not in the folder, or points outside it,
 * is a `missing-expected-load` warning. Never throws.
 */
export async function evalCasesReport(
  files: SkillFiles,
  lookup?: EvalsLookup,
): Promise<EvalCasesReport> {
  const found = await findEvals(files, lookup);
  const ignored = found.ignored ? { ignored: found.ignored } : {};
  if (!("location" in found)) {
    return {
      evalCases: { ...NONE, searched: found.searched, ...ignored },
      warnings: [],
    };
  }
  const where = { location: found.location, file: found.file, ...ignored };
  const parsed = found.content === null ? null : parseEvals(found.content);
  if (parsed === null) {
    return {
      evalCases: {
        ...UNREADABLE,
        ...where,
        ...(found.notRead ? { notRead: found.notRead } : {}),
      },
      warnings: [],
    };
  }
  const { cases, loads } = parsed;
  const evalCases: EvalCases = {
    ...where,
    count: cases.length,
    negativeTrigger: cases.filter(
      (c) => (c as Record<string, unknown>).kind === "negative-trigger",
    ).length,
    routing: loads.length,
    filesCovered: 0,
    filesTotal: 0,
  };
  if (loads.length === 0) return { evalCases, warnings: [] };

  // Every file and every folder that holds one, as walk-relative paths.
  const present = new Set<string>();
  for (const f of files.files) {
    const parts = f.relPath.split("/");
    for (let i = 1; i <= parts.length; i++) {
      present.add(parts.slice(0, i).join("/"));
    }
  }
  const fileSet = new Set(files.files.map((f) => f.relPath));
  const linked = files.externalSymlinks.map((link) => link.path);
  const viaLink = (rel: string) =>
    linked.some((l) => rel === l || rel.startsWith(`${l}/`));
  const depthLimited = files.depthLimited ?? [];
  const viaDepthLimit = (rel: string) =>
    depthLimited.some((d) => rel === d || rel.startsWith(`${d}/`));

  const covered = new Set<string>();
  const missing: string[] = [];
  const outside: string[] = [];
  const depthSkipped: string[] = [];
  const seen = new Set<string>();
  for (const load of loads) {
    for (const raw of (load.files as string[] | undefined) ?? []) {
      const rel = normalizeLoadPath(raw);
      // `./references/x.md` and `references/x.md` are one path.
      const key = rel === OUTSIDE ? raw : rel;
      if (seen.has(key)) continue;
      seen.add(key);
      if (rel === OUTSIDE || viaLink(rel)) outside.push(raw);
      else if (rel !== "" && viaDepthLimit(rel)) depthSkipped.push(raw);
      else if (rel === "" || !present.has(rel)) missing.push(raw);
      else if (fileSet.has(rel) && isOnDemandFile(rel)) covered.add(rel);
    }
  }
  evalCases.filesCovered = covered.size;
  evalCases.filesTotal = files.files.filter((f) =>
    isOnDemandFile(f.relPath),
  ).length;

  const all = [
    ...missing.map(
      (p) => `expected_loads names "${shown(p)}", which is not in this folder`,
    ),
    ...outside.map(
      (p) =>
        `expected_loads names "${shown(p)}", which points outside this folder`,
    ),
  ];
  const warnings: EvalWarning[] = all
    .slice(0, MAX_EXPECTED_LOAD_WARNINGS)
    .map((message) => ({
      code: MISSING_EXPECTED_LOAD,
      message: `${found.file}: ${message}`,
      file: found.file,
    }));
  const rest = all.length - MAX_EXPECTED_LOAD_WARNINGS;
  if (rest > 0) {
    warnings.push({
      code: MISSING_EXPECTED_LOAD,
      message: `${found.file}: ${rest} more expected_loads path(s) missing from or outside this folder, not listed`,
      file: found.file,
    });
  }
  for (const p of depthSkipped.slice(0, MAX_EXPECTED_LOAD_WARNINGS)) {
    warnings.push({
      code: "incomplete-scan",
      message: `${found.file}: expected_loads names "${shown(p)}", which could not be checked because the folder exceeds the maximum walk depth`,
      file: found.file,
    });
  }
  const depthRest = depthSkipped.length - MAX_EXPECTED_LOAD_WARNINGS;
  if (depthRest > 0) {
    warnings.push({
      code: "incomplete-scan",
      message: `${found.file}: ${depthRest} more expected_loads path(s) below the maximum walk depth, not listed`,
      file: found.file,
    });
  }
  return { evalCases, warnings };
}

/** One eval case, as `asm eval trace --case` grades a run against it (#953). */
export interface EvalCaseLookup {
  /** The case's `id`, as text. */
  id: string;
  /** `kind`, or `happy-path` when the case has none. */
  kind: string;
  expectedLoads: ExpectedLoads;
  /** The file's `skill_name`, when it is a non-empty string. */
  skillName: string | null;
}

/**
 * Find case `id` (compared as text) in the content of an `evals.json`. The
 * file is checked as {@link evalCasesReport} checks it, so a file it would
 * call unreadable is an error here too, never a partial answer. A case
 * without `expected_loads` has nothing to grade and is an error.
 */
export function findEvalCase(
  content: string,
  id: string,
): EvalCaseLookup | { error: string } {
  let data: unknown;
  try {
    data = JSON.parse(content.replace(/^\uFEFF/, ""));
  } catch {
    return { error: "not valid JSON" };
  }
  if (!isPlainObject(data) || !Array.isArray(data.evals)) {
    return { error: 'not an eval file: expected { "evals": [ … ] }' };
  }
  const cases: unknown[] = data.evals;
  if (!cases.every(isPlainObject)) {
    return { error: "an entry in evals is not an object" };
  }
  for (const c of cases as Record<string, unknown>[]) {
    if (has(c, "expected_loads") && !isExpectedLoads(c.expected_loads)) {
      return { error: "a case has a wrongly typed expected_loads" };
    }
  }
  const found = (cases as Record<string, unknown>[]).find(
    (c) =>
      (typeof c.id === "string" || typeof c.id === "number") &&
      String(c.id) === id,
  );
  if (!found) return { error: `no case with id "${shown(id)}"` };
  if (!has(found, "expected_loads")) {
    return {
      error: `case "${shown(id)}" declares no expected_loads, so there is nothing to grade`,
    };
  }
  return {
    id,
    kind: typeof found.kind === "string" ? found.kind : "happy-path",
    expectedLoads: found.expected_loads as ExpectedLoads,
    skillName:
      typeof data.skill_name === "string" && data.skill_name !== ""
        ? data.skill_name
        : null,
  };
}

/** The eval cases alone; see {@link evalCasesReport}. Never throws. */
export async function countEvalCases(files: SkillFiles): Promise<EvalCases> {
  return (await evalCasesReport(files)).evalCases;
}

/** How the report names each location (#980). */
const WHERE: Record<EvalsLocation, string> = {
  skill: "in this folder",
  docs: "in the docs folder",
  meta: "in the meta folder",
};

/** What was found, and where, for the finding and the human report. */
export function describeEvalCases(cases: EvalCases): string {
  // An evals.json outside the skill's docs folder is named, never read.
  const skipped = cases.ignored?.length
    ? `; ${cases.ignored.join(", ")} was not read: it is not this skill's docs folder`
    : "";
  return describeFound(cases) + skipped;
}

function describeFound(cases: EvalCases): string {
  const file = cases.file ?? EVALS_FILE;
  const where = WHERE[cases.location ?? "skill"];
  if (cases.unreadable) {
    return cases.notRead
      ? `${file} ${where} was not read (${cases.notRead}) and was not counted`
      : `${file} ${where} is unreadable and was not counted`;
  }
  if (cases.count === 0 && !cases.location) {
    const searched = cases.searched ?? [EVALS_FILE];
    return `no eval cases found (looked for ${searched.join(", then ")})`;
  }
  const noun = cases.count === 1 ? "eval case" : "eval cases";
  return `${cases.count} ${noun} found in ${file} ${where} (${cases.negativeTrigger} negative-trigger)`;
}

/**
 * The advisory routing line, or null when no case declares
 * `expected_loads`. It never moves the score (#952).
 */
export function describeRouting(cases: EvalCases): string | null {
  if (cases.unreadable || cases.routing === 0) return null;
  return `routing cases: ${cases.routing} · on-demand files with a routing case: ${cases.filesCovered} of ${cases.filesTotal}`;
}

/** The fixed testability finding for `cases`; it never moves the score. */
export function evalCasesFinding(cases: EvalCases): string {
  return `Static text cues only; ${describeEvalCases(cases)}. The score is not a behavioural test.`;
}
