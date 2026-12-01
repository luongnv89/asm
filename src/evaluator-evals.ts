/**
 * Eval cases a skill ships in `evals/evals.json` (#900).
 *
 * `asm eval` scores SKILL.md text against a static rubric; it never runs a
 * prompt. This module only counts the cases the skill keeps for a real
 * behavioural run, so the report can say how many exist. The count is read
 * from the confined `listSkillFiles` walk, so a file outside the skill
 * folder (`meta/<n>/evals`, or a link out of it) is never seen. It changes
 * no score.
 */

import { readSkillFile, type SkillFiles } from "./evaluator-files";
import type { EvalCases } from "./evaluator-types";
import { MAX_FILE_SIZE } from "./utils/fs";

/** Where the skill-creator schema keeps a skill's eval cases. */
export const EVALS_FILE = "evals/evals.json";

const NONE: EvalCases = { count: 0, negativeTrigger: 0 };
const UNREADABLE: EvalCases = {
  count: 0,
  negativeTrigger: 0,
  unreadable: true,
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Count the cases in `evals/evals.json` (schema:
 * skills/skill-creator/references/schemas.md). A missing file is 0/0. A
 * file that is a link out of the folder, over the read cap, not valid JSON,
 * or not `{ evals: [ {…}, … ] }` is `unreadable` with 0/0: never a
 * partial count. Never throws.
 */
export async function countEvalCases(files: SkillFiles): Promise<EvalCases> {
  const linkedOut = files.externalSymlinks.some(
    (link) => link.path === EVALS_FILE || link.path === "evals",
  );
  if (linkedOut) return { ...UNREADABLE };
  const file = files.files.find((f) => f.relPath === EVALS_FILE);
  if (!file) return { ...NONE };
  if (file.size > MAX_FILE_SIZE) return { ...UNREADABLE };
  let data: unknown;
  try {
    const content = await readSkillFile(file);
    if (content === null) return { ...UNREADABLE };
    data = JSON.parse(content.replace(/^\uFEFF/, ""));
  } catch {
    return { ...UNREADABLE };
  }
  if (!isPlainObject(data) || !Array.isArray(data.evals)) {
    return { ...UNREADABLE };
  }
  const cases: unknown[] = data.evals;
  if (!cases.every(isPlainObject)) return { ...UNREADABLE };
  return {
    count: cases.length,
    negativeTrigger: cases.filter(
      (c) => (c as Record<string, unknown>).kind === "negative-trigger",
    ).length,
  };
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

/** The fixed testability finding for `cases`; it never moves the score. */
export function evalCasesFinding(cases: EvalCases): string {
  return `Static text cues only; ${describeEvalCases(cases)}. The score is not a behavioural test; ${OUTSIDE_NOT_SEEN}.`;
}
