/**
 * Eval cases a skill ships in an `evals.json` (#900, #980).
 *
 * `asm eval` scores SKILL.md text against a static rubric; it never runs a
 * prompt. This module only counts the cases the skill keeps for a real
 * behavioural run, so the report can say how many exist, and how many of
 * them declare what should load (`expected_loads`, #952). It changes no
 * score.
 *
 * The file is looked for in three places, and the first that exists wins
 * (#980): `<skill>/evals/evals.json`, read from the confined
 * `listSkillFiles` walk; then `<parent>/<name>-docs/evals/evals.json`; then
 * `<parent of parent>/meta/<name>/evals/evals.json`. The last two are the one
 * exception to the symlink rule (docs/security/symlink-rule.md): only these
 * fixed paths, each folder on the way a real folder, the file a regular
 * file opened without following a link and read bounded. Nothing else
 * outside the skill folder is read, and the walk is not widened.
 */

import { constants as fsConstants, type Stats } from "fs";
import { lstat, open, realpath, stat } from "fs/promises";
import { basename, dirname, join } from "path";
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

/** The two outside locations, in lookup order (#980). */
function outsideCandidates(name: string): EvalsCandidate[] {
  return [
    { location: "docs", up: 1, folders: [`${name}-docs`, "evals"] },
    { location: "meta", up: 2, folders: ["meta", name, "evals"] },
  ];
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

const isMissing = (err: unknown) => {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

const sameFile = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;

/**
 * Read `<start>/<folders…>/evals.json`, outside the skill folder, under the
 * one exception to the symlink rule (#980). Each folder on the way must be a
 * real folder by `lstat`: a link is reported and not followed, and a
 * missing folder, or a file where a folder belongs, means the location is
 * absent. The file must be a regular file by `lstat`: a link, FIFO, socket
 * or device is reported and never opened, and one over `MAX_FILE_SIZE` is
 * not read. It is opened `O_NOFOLLOW | O_NONBLOCK`, its descriptor must be
 * the inode `lstat` saw, at most `MAX_FILE_SIZE + 1` bytes are read, and
 * afterwards the path must still resolve to itself and name that inode, so
 * a folder swapped for a link around the open reads nothing. `start` is a
 * real path. Never throws.
 */
export async function readOutsideEvals(
  start: string,
  up: number,
  folders: string[],
): Promise<Located> {
  let dir = start;
  for (let i = 0; i < folders.length; i++) {
    dir = join(dir, folders[i]);
    const shown = shownPath(up, folders.slice(0, i + 1));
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
  if (!seen.isFile()) {
    return {
      kind: "notRead",
      reason: "it is a FIFO, socket or device, not a regular file",
    };
  }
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
    const buf = Buffer.alloc(MAX_FILE_SIZE + 1);
    let total = 0;
    while (total < buf.length) {
      const { bytesRead } = await handle.read(buf, total, buf.length - total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total > MAX_FILE_SIZE) return TOO_LARGE;
    // Every folder on the way is still real and the path still names this
    // file: nothing was read through a folder swapped for a link.
    if ((await realpath(path)) !== path) return CHANGED;
    if (!sameFile(await stat(path), opened)) return CHANGED;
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
 * The first location that exists (#980), or the paths looked at when none
 * does. Location 1 comes from the confined walk; the other two are looked
 * at only when `lookup` names the skill folder.
 */
async function findEvals(
  files: SkillFiles,
  lookup: EvalsLookup | undefined,
): Promise<FoundEvals | { searched: string[] }> {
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
  const within =
    lookup.within === undefined
      ? undefined
      : await realpath(lookup.within).catch(() => null);
  const candidates = outsideCandidates(basename(real));
  const searched = [
    EVALS_FILE,
    ...candidates.map((c) => shownPath(c.up, [...c.folders, "evals.json"])),
  ];
  for (const c of candidates) {
    const start = ancestor(real, c.up);
    if (start === null) continue;
    if (
      within !== undefined &&
      (within === null ||
        !isPathInside(within, join(start, ...c.folders, "evals.json")))
    ) {
      continue;
    }
    const found = await readOutsideEvals(start, c.up, c.folders);
    if (found.kind === "absent") continue;
    const file = shownPath(c.up, [...c.folders, "evals.json"]);
    return found.kind === "read"
      ? { location: c.location, file, content: found.content }
      : { location: c.location, file, content: null, notRead: found.reason };
  }
  return { searched };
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
  if (!("location" in found)) {
    return { evalCases: { ...NONE, searched: found.searched }, warnings: [] };
  }
  const where = { location: found.location, file: found.file };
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

  const covered = new Set<string>();
  const missing: string[] = [];
  const outside: string[] = [];
  const seen = new Set<string>();
  for (const load of loads) {
    for (const raw of (load.files as string[] | undefined) ?? []) {
      const rel = normalizeLoadPath(raw);
      // `./references/x.md` and `references/x.md` are one path.
      const key = rel === OUTSIDE ? raw : rel;
      if (seen.has(key)) continue;
      seen.add(key);
      if (rel === OUTSIDE || viaLink(rel)) outside.push(raw);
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
