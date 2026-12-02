/**
 * Eval cases a skill ships in `evals/evals.json` (#900).
 *
 * `asm eval` scores SKILL.md text against a static rubric; it never runs a
 * prompt. This module only counts the cases the skill keeps for a real
 * behavioural run, so the report can say how many exist, and how many of
 * them declare what should load (`expected_loads`, #952). The count is read
 * from the confined `listSkillFiles` walk, so a file outside the skill
 * folder (`meta/<n>/evals`, or a link out of it) is never seen. It changes
 * no score.
 */

import { readSkillFile, type SkillFiles } from "./evaluator-files";
import { isOnDemandFile } from "./evaluator-scorers";
import type { EvalCases, EvalWarning, ExpectedLoads } from "./evaluator-types";
import { clipText, stripControlBytes } from "./utils/control-chars";
import { MAX_FILE_SIZE } from "./utils/fs";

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

/**
 * Count the cases in `evals/evals.json` (schema:
 * skills/skill-creator/references/schemas.md) and the routing cases among
 * them. A missing file is all 0. A file that is a link out of the folder,
 * over the read cap, not valid JSON, not `{ evals: [ {…}, … ] }`, or with
 * a malformed `expected_loads` is `unreadable` with all 0: never a
 * partial count. Each `expected_loads.files` path that is not in the
 * folder, or points outside it, is a `missing-expected-load` warning.
 * Never throws.
 */
export async function evalCasesReport(
  files: SkillFiles,
): Promise<EvalCasesReport> {
  const none = { evalCases: { ...NONE }, warnings: [] };
  const unreadable = { evalCases: { ...UNREADABLE }, warnings: [] };
  const linkedOut = files.externalSymlinks.some(
    (link) => link.path === EVALS_FILE || link.path === "evals",
  );
  if (linkedOut) return unreadable;
  const file = files.files.find((f) => f.relPath === EVALS_FILE);
  if (!file) return none;
  if (file.size > MAX_FILE_SIZE) return unreadable;
  let data: unknown;
  try {
    const content = await readSkillFile(file);
    if (content === null) return unreadable;
    data = JSON.parse(content.replace(/^\uFEFF/, ""));
  } catch {
    return unreadable;
  }
  if (!isPlainObject(data) || !Array.isArray(data.evals)) return unreadable;
  const cases: unknown[] = data.evals;
  if (!cases.every(isPlainObject)) return unreadable;
  const loads: ExpectedLoads[] = [];
  for (const c of cases as Record<string, unknown>[]) {
    if (!has(c, "expected_loads")) continue;
    if (!isExpectedLoads(c.expected_loads)) return unreadable;
    loads.push(c.expected_loads);
  }

  const evalCases: EvalCases = {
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
      message: `${EVALS_FILE}: ${message}`,
      file: EVALS_FILE,
    }));
  const rest = all.length - MAX_EXPECTED_LOAD_WARNINGS;
  if (rest > 0) {
    warnings.push({
      code: MISSING_EXPECTED_LOAD,
      message: `${EVALS_FILE}: ${rest} more expected_loads path(s) missing from or outside this folder, not listed`,
      file: EVALS_FILE,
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

/** Where evals outside the confined walk stand: never seen. */
export const OUTSIDE_NOT_SEEN =
  "evals kept outside this skill folder (e.g. meta/<n>/evals) are not seen";

/** What was found, for the finding and the human report. */
export function describeEvalCases(cases: EvalCases): string {
  if (cases.unreadable) {
    return `${EVALS_FILE} in this folder is unreadable and was not counted`;
  }
  if (cases.count === 0) {
    return `no eval cases found in this folder (${EVALS_FILE})`;
  }
  const noun = cases.count === 1 ? "eval case" : "eval cases";
  return `${cases.count} ${noun} found in ${EVALS_FILE} in this folder (${cases.negativeTrigger} negative-trigger)`;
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
  return `Static text cues only; ${describeEvalCases(cases)}. The score is not a behavioural test; ${OUTSIDE_NOT_SEEN}.`;
}
