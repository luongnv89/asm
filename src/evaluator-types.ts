// Split from evaluator-core.ts (issue #677).

import type { ExternalSymlink } from "./utils/types";

// ─── Types ──────────────────────────────────────────────────────────────────

export interface CategoryResult {
  /** Short, stable id for the category (e.g. "structure"). */
  id: string;
  /** Display name. */
  name: string;
  /** 0..max integer score. */
  score: number;
  /** Maximum attainable score for the category. Always 10 today. */
  max: number;
  /** Human-readable findings (positive and negative). */
  findings: string[];
  /** Concrete improvement suggestions a human author can act on. */
  suggestions: string[];
}

export interface EvaluationReport {
  /** Path to the evaluated skill directory. */
  skillPath: string;
  /** Path to the evaluated SKILL.md. */
  skillMdPath: string;
  /** ISO-8601 timestamp of evaluation. */
  evaluatedAt: string;
  /** Per-category results. */
  categories: CategoryResult[];
  /** Aggregate score in 0..100 (sum of category scores × 100 / sum of maxes). */
  overallScore: number;
  /** Letter grade for humans: A/B/C/D/F. */
  grade: "A" | "B" | "C" | "D" | "F";
  /** Top N improvement suggestions drawn from the lowest-scoring categories. */
  topSuggestions: string[];
  /** Parsed frontmatter (for follow-up tooling). */
  frontmatter: Record<string, string>;
  /**
   * Symlinks in the skill folder that leave it, dangle or loop, which eval
   * did not read or follow (#825). Present only when non-empty.
   */
  externalSymlinks?: ExternalSymlink[];
  /**
   * Folders inside the skill directory not walked because `maxDepth` was
   * reached (#961). Present only when non-empty.
   */
  depthLimited?: string[];
  /**
   * Eval cases in the skill's `evals.json` (#900, #980): in the skill
   * folder, its `<name>-docs/` folder or `meta/<name>/`. Set whenever the
   * folder was walked; they earn no score.
   */
  evalCases?: EvalCases;
  /**
   * Coded warnings that change no score (#903). Present only when non-empty.
   */
  warnings?: EvalWarning[];
}

/**
 * Where a skill's `evals.json` was found (#980): `skill` is
 * `<skill>/evals/evals.json`, `docs` is `<name>-docs/evals/evals.json` beside
 * the skill folder, `meta` is `meta/<name>/evals/evals.json` beside its
 * parent folder.
 */
export type EvalsLocation = "skill" | "docs" | "meta";

/** Eval cases a skill ships in an `evals.json` (#900, #980). */
export interface EvalCases {
  /** Cases in the file; 0 when there is none or it was not read. */
  count: number;
  /** Cases whose `kind` is `negative-trigger`. */
  negativeTrigger: number;
  /** Cases that declare `expected_loads`: routing cases (#952). */
  routing: number;
  /**
   * On-demand files (`references/`, `scripts/`, `templates/`, `assets/`)
   * named by at least one case's `expected_loads.files`; 0 when `routing`
   * is 0 (#952).
   */
  filesCovered: number;
  /** On-demand files in the folder; 0 when `routing` is 0 (#952). */
  filesTotal: number;
  /** The file exists but was not counted: malformed, too large, linked out. */
  unreadable?: true;
  /** Which location's file was used; absent when none exists (#980). */
  location?: EvalsLocation;
  /**
   * That file, relative to the skill folder and `/`-separated (#980). For a
   * linked skill (the path given is not its real folder) it is the file's
   * absolute real path instead, so it never names a different file.
   */
  file?: string;
  /** Why the file was not opened: a link, not a regular file, too large. */
  notRead?: string;
  /** The files looked for, in order, when none exists (#980). */
  searched?: string[];
  /**
   * An `evals/evals.json` in the other outside location, which is not this
   * skill's docs folder: it exists, and it was not read (#980).
   */
  ignored?: string[];
}

/**
 * An eval case's `expected_loads` (#952): the skill that should fire
 * (`null` when none should), the on-demand files it should read, and command
 * fragments that mark a workaround. Every key is optional.
 */
export interface ExpectedLoads {
  skill?: string | null;
  files?: string[];
  avoid?: string[];
}

/** A report-only warning: shown and serialised, never scored. */
export interface EvalWarning {
  /** Stable machine-readable code, e.g. `ships-mcp-config`. */
  code: string;
  /** One line for humans. */
  message: string;
  /** Path relative to the skill folder, when the warning is about a file. */
  file?: string;
  line?: number;
}

export interface FixPlanItem {
  /** Short id of the fix (e.g. "add-missing-version"). */
  id: string;
  /** Description of what will change. */
  description: string;
}

export interface FixResult {
  /** Evaluator report run after the fix (or before, in dry-run). */
  report: EvaluationReport;
  /** Items that would be / were applied. */
  applied: FixPlanItem[];
  /** Items skipped because they are out of scope for auto-fix. */
  skipped: FixPlanItem[];
  /** Unified diff between original and fixed SKILL.md. Empty when no changes. */
  diff: string;
  /** Whether this was a dry run (no writes). */
  dryRun: boolean;
  /** Path to the `.bak` created when writing (null on dry-run or no changes). */
  backupPath: string | null;
  /** Path to the (possibly modified) SKILL.md. */
  skillMdPath: string;
}
