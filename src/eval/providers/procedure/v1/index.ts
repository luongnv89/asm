/**
 * Advisory `procedure` provider (#901).
 *
 * Lints a skill's procedure against three practitioner rules: steps are
 * numbered with one objective each and a way to check it, each step runs a
 * concrete command whose result is checked before the next, and failures
 * have a recovery table whose fixes are more than "try again".
 *
 * The provider is **advisory** (`advisory: true`): it only reports. Its
 * findings are warnings with stable codes and per-step evidence; it never
 * moves the quality score, never feeds Gate 2 (`--min-score` /
 * `--min-category`), always reports `passed: true`, and the ingester
 * leaves it out of the committed skill index.
 *
 * Every check is gated on finding a procedure first, so a knowledge skill
 * with no procedural heading gets no warnings at all.
 */

import { stat } from "fs/promises";
import { join } from "path";
import { parse as parseYaml } from "yaml";
import type {
  ApplicableResult,
  EvalOpts,
  EvalProvider,
  EvalResult,
  Finding,
  FindingEvidence,
  SkillContext,
} from "../../../types";
import { readSkillMd } from "../../../../evaluator-files";
import { splitSkillMd } from "../../../../evaluator-scorers";

const PROVIDER_ID = "procedure";
const PROVIDER_VERSION = "1.0.0";
const SCHEMA_VERSION = 1;
const CATEGORY_ID = "procedure";

/** Stable finding codes, one per check. */
export const PROCEDURE_CHECK_IDS = [
  "steps-numbered",
  "step-verification",
  "step-command-check",
  "error-recovery-table",
  "retry-only-recovery",
] as const;
export type ProcedureCheckId = (typeof PROCEDURE_CHECK_IDS)[number];

/** Minimum numbered steps for a procedure to count as numbered. */
const MIN_STEPS = 3;
/** Minimum rows (header and separator excluded) for a recovery table. */
const MIN_TABLE_ROWS = 2;

/** A heading that opens a procedure (word-bounded: "Processing" is not one). */
const PROCEDURAL_HEADING_RE =
  /\b(?:steps?|workflows?|procedures?|instructions?|process(?:es)?|phases?)\b/i;
/** A `Step N` heading: each one is a step. */
const STEP_HEADING_RE = /^step\s+(\d{1,3})\b/i;
/** A heading that opens an error-recovery section. */
const RECOVERY_HEADING_RE = /\b(?:error|failure|troubleshoot|recover|pitfall)/i;
/** A top-level numbered list item (`1.` or `1)`, at most 3 spaces in). */
const NUMBERED_ITEM_RE = /^ {0,3}(\d{1,3})[.)]\s+\S/;
/**
 * An ATX heading's opening: up to 3 spaces, 1-6 `#`, then whitespace. Only
 * the opening is matched; the text is cut with string operations, because a
 * regex over the whole line backtracks super-linearly on long whitespace runs.
 */
const HEADING_OPEN_RE = /^ {0,3}(#{1,6})\s/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
const SHELL_LANG_RE =
  /^(?:bash|sh|shell|zsh|fish|ksh|console|terminal|shell-session|shellsession|sh-session|pwsh|powershell|ps1|cmd|bat)$/i;
/** Words that say how to tell a step worked. */
const CHECK_CUE_RE =
  /\b(?:verify|verifies|verified|verification|confirm(?:s|ed)?|check(?:s|ed)?|ensure(?:s|d)?|validat(?:e|es|ed|ion)|assert(?:s|ion)?|expect(?:s|ed)?|should (?:now )?(?:see|show|print|return|output|contain|pass|succeed|exist)|must (?:pass|succeed|return|exist)|succeed(?:s|ed)?|passes|exits? (?:code|status|with)|returns? (?:0|zero)|until|look for|you(?:'ll| will) see)\b/i;
/** An inline code span that looks like a command: a word, then arguments. */
const INLINE_COMMAND_RE = /`[a-z][\w./-]*(?:\s+[^`\s][^`]*)`/i;
/** Header cells that name the fix column of a recovery table. */
const FIX_HEADER_RE =
  /\b(?:fix|fixes|solution|resolution|resolve|remed|recover|action|what to do|workaround|response)/i;
const RETRY_PHRASE_RE =
  /\b(?:try (?:it |this )?again|re-?try(?:ing)?|re-?run(?:ning)?|run (?:it |this |that )?again|restart|repeat)\b/g;
const RETRY_FILLER_RE =
  /\b(?:just|simply|then|and|or|please|it|this|that|the|a|step|command|operation|request|task|tool|later|again|once|more|wait|few|couple|of|times?|seconds?|minutes?)\b/g;

interface ScannedLine {
  /** 1-based line number in SKILL.md (frontmatter included). */
  line: number;
  text: string;
  /** Inside a fenced block, or one of its fence lines. */
  fenced: boolean;
  /** Set on the line that opens a fence. */
  fenceLang?: string;
  heading?: { level: number; text: string };
}

interface Section {
  heading: { level: number; text: string; line: number };
  /** Index of the heading line in `lines`. */
  start: number;
  /** Index one past the section's last line. */
  end: number;
}

interface StepBlock {
  step: number;
  line: number;
  hasCheck: boolean;
  hasCommand: boolean;
}

interface ProcedureCheck {
  id: ProcedureCheckId;
  label: string;
  passed: boolean;
  severity: "warning";
  message: string;
}

interface ProcedurePayload {
  procedureFound: boolean;
  procedureHeading: { text: string; line: number } | null;
  shellContext: boolean;
  steps: StepBlock[];
  checkCount: number;
  passedChecks: number;
  checks: ProcedureCheck[];
}

/** A heading's text: trimmed, without its closing run of `#`. */
function headingText(rest: string): string {
  const text = rest.trim();
  let end = text.length;
  while (end > 0 && text[end - 1] === "#") end--;
  return text.slice(0, end).trimEnd();
}

/** Split a body into lines, tracking ``` and ~~~ fences and ATX headings. */
function scanLines(body: string, lineOffset: number): ScannedLine[] {
  const out: ScannedLine[] = [];
  let fence: { char: string; len: number } | null = null;
  body.split("\n").forEach((raw, i) => {
    const text = raw.replace(/\r$/, "");
    const line = lineOffset + i + 1;
    if (fence) {
      const close = new RegExp(`^ {0,3}\\${fence.char}{${fence.len},}\\s*$`);
      if (close.test(text)) fence = null;
      out.push({ line, text, fenced: true });
      return;
    }
    const open = FENCE_OPEN_RE.exec(text);
    if (open) {
      const marker = open[1]!;
      // A backtick fence's info string may not contain a backtick.
      if (!(
        marker[0] === "`" &&
        text.slice(text.indexOf(marker) + marker.length).includes("`")
      )) {
        fence = { char: marker[0]!, len: marker.length };
        out.push({ line, text, fenced: true, fenceLang: open[2] ?? "" });
        return;
      }
    }
    const heading = HEADING_OPEN_RE.exec(text);
    out.push(
      heading
        ? {
            line,
            text,
            fenced: false,
            heading: {
              level: heading[1]!.length,
              text: headingText(text.slice(heading[0].length)),
            },
          }
        : { line, text, fenced: false },
    );
  });
  return out;
}

/** Every heading's section: up to the next heading of the same or a higher level. */
function sectionsOf(lines: ScannedLine[], skipTitle: number): Section[] {
  const sections: Section[] = [];
  lines.forEach((l, i) => {
    if (!l.heading || i === skipTitle) return;
    let end = lines.length;
    for (let j = i + 1; j < lines.length; j++) {
      const h = lines[j]!.heading;
      if (h && h.level <= l.heading.level) {
        end = j;
        break;
      }
    }
    sections.push({
      heading: { ...l.heading, line: l.line },
      start: i,
      end,
    });
  });
  return sections;
}

function blockText(lines: ScannedLine[], from: number, to: number): string {
  return lines
    .slice(from, to)
    .filter((l) => !l.fenced)
    .map((l) => l.text)
    .join("\n");
}

function hasCommandIn(lines: ScannedLine[], from: number, to: number): boolean {
  const slice = lines.slice(from, to);
  return (
    slice.some((l) => l.fenceLang !== undefined) ||
    slice.some((l) => !l.fenced && INLINE_COMMAND_RE.test(l.text))
  );
}

function toBlock(
  lines: ScannedLine[],
  step: number,
  from: number,
  to: number,
): StepBlock {
  return {
    step,
    line: lines[from]!.line,
    hasCheck: CHECK_CUE_RE.test(blockText(lines, from, to)),
    hasCommand: hasCommandIn(lines, from, to),
  };
}

/**
 * The procedure's steps: `Step N` headings when the skill has any,
 * otherwise top-level numbered items under a procedural heading. A
 * numbered item runs to the next one, the next heading, or the end of
 * its procedural section.
 */
function findSteps(
  lines: ScannedLine[],
  sections: Section[],
): { procedural: Section[]; steps: StepBlock[] } {
  const stepSections = sections.filter((s) =>
    STEP_HEADING_RE.test(s.heading.text),
  );
  const procedural = sections.filter(
    (s) =>
      PROCEDURAL_HEADING_RE.test(s.heading.text) &&
      !RECOVERY_HEADING_RE.test(s.heading.text),
  );
  if (stepSections.length > 0) {
    return {
      procedural,
      steps: stepSections.map((s) =>
        toBlock(
          lines,
          Number(STEP_HEADING_RE.exec(s.heading.text)![1]),
          s.start,
          s.end,
        ),
      ),
    };
  }
  const inProcedure = new Array<boolean>(lines.length).fill(false);
  for (const s of procedural) {
    for (let i = s.start; i < s.end; i++) inProcedure[i] = true;
  }
  const starts: { index: number; step: number }[] = [];
  lines.forEach((l, i) => {
    if (!inProcedure[i] || l.fenced) return;
    const m = NUMBERED_ITEM_RE.exec(l.text);
    if (m) starts.push({ index: i, step: Number(m[1]) });
  });
  const steps = starts.map(({ index, step }, k) => {
    let end = k + 1 < starts.length ? starts[k + 1]!.index : lines.length;
    for (let j = index + 1; j < end; j++) {
      if (lines[j]!.heading || !inProcedure[j]) {
        end = j;
        break;
      }
    }
    return toBlock(lines, step, index, end);
  });
  return { procedural, steps };
}

function splitRow(text: string): string[] {
  let row = text.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  return row.split(/(?<!\\)\|/).map((c) => c.trim());
}

/**
 * A table's separator row, such as `|---|:-:|`. Checked cell by cell: a single
 * regex over the row backtracks super-linearly on long whitespace runs.
 */
function isSeparatorRow(text: string): boolean {
  let row = text.trim();
  if (!row.includes("|")) return false;
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|")) row = row.slice(0, -1);
  return row.split("|").every((c) => /^:?-+:?$/.test(c.trim()));
}

interface RecoveryTable {
  heading: string;
  rows: { line: number; failure: string; fix: string }[];
}

/** Pipe tables in a section: header, separator, then body rows. */
function tablesIn(lines: ScannedLine[], section: Section): RecoveryTable[] {
  const tables: RecoveryTable[] = [];
  for (let i = section.start + 1; i < section.end - 1; i++) {
    const header = lines[i]!;
    const sep = lines[i + 1]!;
    if (header.fenced || sep.fenced || !header.text.includes("|")) continue;
    if (!isSeparatorRow(sep.text)) continue;
    const cells = splitRow(header.text);
    let fixCol = cells.findIndex((c) => FIX_HEADER_RE.test(c));
    if (fixCol < 0) fixCol = cells.length - 1;
    const failCol = fixCol === 0 ? 1 : 0;
    const rows: RecoveryTable["rows"] = [];
    let j = i + 2;
    for (; j < section.end; j++) {
      const l = lines[j]!;
      if (l.fenced || l.heading || !l.text.includes("|")) break;
      const row = splitRow(l.text);
      rows.push({
        line: l.line,
        failure: row[failCol] ?? "",
        fix: row[fixCol] ?? "",
      });
    }
    tables.push({ heading: section.heading.text, rows });
    i = j - 1;
  }
  return tables;
}

/** True when a fix cell says only "retry", "try again", "re-run" or the like. */
export function isRetryOnly(cell: string): boolean {
  const s = cell.toLowerCase().replace(/[`*_~]/g, " ");
  if (!new RegExp(RETRY_PHRASE_RE.source).test(s)) return false;
  return (
    s
      .replace(RETRY_PHRASE_RE, " ")
      .replace(RETRY_FILLER_RE, " ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim() === ""
  );
}

function stepList(steps: number[]): string {
  return steps.length === 1 ? `step ${steps[0]}` : `steps ${steps.join(", ")}`;
}

/** Shorten a table cell for a one-line message. */
function clip(text: string): string {
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

function shellContextOf(
  rawFrontmatter: string | null,
  lines: ScannedLine[],
): boolean {
  if (lines.some((l) => l.fenceLang && SHELL_LANG_RE.test(l.fenceLang))) {
    return true;
  }
  if (rawFrontmatter === null) return false;
  let parsed: unknown;
  try {
    parsed = parseYaml(rawFrontmatter);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return false;
  }
  const tools = (parsed as Record<string, unknown>)["allowed-tools"];
  const text = Array.isArray(tools)
    ? tools.map(String).join(" ")
    : typeof tools === "string"
      ? tools
      : "";
  return /\bBash\b/.test(text);
}

interface CheckOutcome {
  check: ProcedureCheck;
  finding: Finding | null;
}

function outcome(
  id: ProcedureCheckId,
  label: string,
  passed: boolean,
  message: string,
  evidence: FindingEvidence[],
): CheckOutcome {
  return {
    check: { id, label, passed, severity: "warning", message },
    finding: passed
      ? null
      : {
          severity: "warning",
          message,
          code: id,
          categoryId: CATEGORY_ID,
          evidence,
        },
  };
}

/** Run the five checks over SKILL.md content. Exported for tests. */
export function lintProcedure(content: string): {
  findings: Finding[];
  raw: ProcedurePayload;
} {
  const { rawFrontmatter, body } = splitSkillMd(content);
  const lineOffset = content.split("\n").length - body.split("\n").length;
  const lines = scanLines(body, lineOffset);
  // The document's first heading, when it is an H1, is its title: a title
  // such as "Deploy Workflow" does not make the whole skill a procedure.
  const first = lines.findIndex((l) => l.heading);
  const title = first >= 0 && lines[first]!.heading!.level === 1 ? first : -1;
  const sections = sectionsOf(lines, title);
  const { procedural, steps } = findSteps(lines, sections);
  const stepHeading = sections.find((s) =>
    STEP_HEADING_RE.test(s.heading.text),
  );
  const anchor = procedural[0] ?? stepHeading;
  const procedureFound = anchor !== undefined;
  const shellContext = shellContextOf(rawFrontmatter, lines);

  const outcomes: CheckOutcome[] = [];
  if (procedureFound) {
    const where = `"${anchor.heading.text}"`;
    outcomes.push(
      outcome(
        "steps-numbered",
        "Steps are numbered (3 or more)",
        steps.length >= MIN_STEPS,
        steps.length >= MIN_STEPS
          ? `The procedure has ${steps.length} numbered steps.`
          : `The procedure under ${where} has ${steps.length} numbered step(s); number each step (${MIN_STEPS} or more), one objective per step.`,
        [
          {
            line: anchor.heading.line,
            missing: `numbered steps: found ${steps.length}, need ${MIN_STEPS} or more`,
          },
        ],
      ),
    );

    if (steps.length > 0) {
      const unchecked = steps.filter((s) => !s.hasCheck);
      const checked = steps.length - unchecked.length;
      const ok = checked * 2 >= steps.length;
      outcomes.push(
        outcome(
          "step-verification",
          "At least half the steps say how to check them",
          ok,
          ok
            ? `${checked} of ${steps.length} steps say how to check the step worked.`
            : `${checked} of ${steps.length} steps say how to check the step worked (need at least half); ${stepList(unchecked.map((s) => s.step))} have no check.`,
          unchecked.map((s) => ({
            step: s.step,
            line: s.line,
            missing: "no check that the step worked",
          })),
        ),
      );

      if (shellContext) {
        const short = steps.filter((s) => !(s.hasCommand && s.hasCheck));
        const good = steps.length - short.length;
        const okCmd = good * 2 >= steps.length;
        outcomes.push(
          outcome(
            "step-command-check",
            "At least half the steps run a command and check its result",
            okCmd,
            okCmd
              ? `${good} of ${steps.length} steps run a command and check its result.`
              : `${good} of ${steps.length} steps run a concrete command and check its result before the next step (need at least half); ${stepList(short.map((s) => s.step))} fall short.`,
            short.map((s) => ({
              step: s.step,
              line: s.line,
              missing: s.hasCommand
                ? "the command's result is not checked"
                : "no concrete command to run",
            })),
          ),
        );
      }
    }

    const recoverySections = sections.filter((s) =>
      RECOVERY_HEADING_RE.test(s.heading.text),
    );
    const tables = recoverySections
      .flatMap((s) => tablesIn(lines, s))
      .filter((t) => t.rows.length >= MIN_TABLE_ROWS);
    outcomes.push(
      outcome(
        "error-recovery-table",
        "Errors have a recovery table",
        tables.length > 0,
        tables.length > 0
          ? `Found a table of failures and fixes under "${tables[0]!.heading}".`
          : recoverySections.length > 0
            ? `"${recoverySections[0]!.heading.text}" has no table of failures and fixes with ${MIN_TABLE_ROWS} or more rows.`
            : `No error-recovery table: add a section such as "Troubleshooting" with a table of failures and their fixes (${MIN_TABLE_ROWS} or more rows).`,
        recoverySections.length > 0
          ? recoverySections.map((s) => ({
              line: s.heading.line,
              missing: `a table of failures and fixes (${MIN_TABLE_ROWS}+ rows)`,
            }))
          : [
              {
                missing:
                  "an error-recovery section with a table of failures and fixes",
              },
            ],
      ),
    );

    if (tables.length > 0) {
      const retryOnly = tables.filter((t) =>
        t.rows.every((r) => isRetryOnly(r.fix)),
      );
      outcomes.push(
        outcome(
          "retry-only-recovery",
          "Recovery fixes are more than a retry",
          retryOnly.length === 0,
          retryOnly.length === 0
            ? "Every recovery table names a fix other than retrying."
            : `Every fix in the recovery table under "${retryOnly[0]!.heading}" is only a retry; name what to change before trying again.`,
          retryOnly.flatMap((t) =>
            t.rows.map((r) => ({
              line: r.line,
              missing: `a real fix for "${clip(r.failure)}" (only "${clip(r.fix)}")`,
            })),
          ),
        ),
      );
    }
  }

  const checks = outcomes.map((o) => o.check);
  return {
    findings: outcomes
      .map((o) => o.finding)
      .filter((f): f is Finding => f !== null),
    raw: {
      procedureFound,
      procedureHeading: anchor
        ? { text: anchor.heading.text, line: anchor.heading.line }
        : null,
      shellContext,
      steps,
      checkCount: checks.length,
      passedChecks: checks.filter((c) => c.passed).length,
      checks,
    },
  };
}

export const procedureProviderV1: EvalProvider = {
  id: PROVIDER_ID,
  version: PROVIDER_VERSION,
  schemaVersion: SCHEMA_VERSION,
  advisory: true,
  description:
    "Advisory procedure lint: numbered steps, per-step checks, error-recovery table. Warnings only; not scored or indexed.",

  async applicable(ctx: SkillContext): Promise<ApplicableResult> {
    try {
      const file = await stat(
        ctx.skillDir ? join(ctx.skillDir, "SKILL.md") : ctx.skillMdPath,
      );
      if (!file.isFile()) {
        return { ok: false, reason: `${ctx.skillMdPath} is not a file` };
      }
      return { ok: true };
    } catch {
      return { ok: false, reason: `SKILL.md not found at ${ctx.skillMdPath}` };
    }
  },

  async run(ctx: SkillContext, _opts: EvalOpts): Promise<EvalResult> {
    // Never reads a SKILL.md that links outside the skill folder (#825), nor
    // one outside the folder `asm eval` checked (#831).
    const content = await readSkillMd(
      ctx.skillDir ? join(ctx.skillDir, "SKILL.md") : ctx.skillMdPath,
      ctx.skillDir
        ? { root: ctx.skillDir, shownAs: ctx.skillMdPath }
        : undefined,
    );
    if (content === null) {
      throw new Error(`SKILL.md not found at ${ctx.skillMdPath}`);
    }
    const { findings, raw } = lintProcedure(content);
    return {
      providerId: PROVIDER_ID,
      providerVersion: PROVIDER_VERSION,
      schemaVersion: SCHEMA_VERSION,
      advisory: true,
      score:
        raw.checkCount === 0
          ? 100
          : Math.round((raw.passedChecks / raw.checkCount) * 100),
      // Advisory: a procedure warning never fails an eval.
      passed: true,
      categories: [
        {
          id: CATEGORY_ID,
          name: "Procedure (advisory)",
          score: raw.passedChecks,
          max: raw.checkCount,
          findings: findings.length > 0 ? findings : undefined,
        },
      ],
      findings,
      raw,
      startedAt: "",
      durationMs: 0,
    };
  },
};

export default procedureProviderV1;
