/**
 * Advisory `portability` provider (#904).
 *
 * Flags three habits that break a skill once two sessions run it at once or
 * it leaves the author's machine:
 *
 *  - `shared-temp-file` — a fixed `/tmp/<name>` path in SKILL.md or a
 *    script. Two sessions write the same file and change each other's work.
 *  - `machine-specific-path` — a path under one user's home directory
 *    (`/home/<u>/`, `/Users/<u>/`, `C:\\Users\\<u>\\`).
 *  - `polling-without-timeout` — a `while true` / `while :` /
 *    `while True:` loop in a shell or Python script that sleeps and has no
 *    timeout, deadline, counter or elapsed-time check, so it can wait forever.
 *
 * The provider is **advisory** (`advisory: true`): its findings are warnings
 * only. It never moves the quality score, never feeds Gate 2, always reports
 * `passed: true`, and the ingester leaves it out of the committed index.
 *
 * Files are read through the confined skill walk (#825/#831), so nothing
 * outside the skill folder is opened. Detection is line-based and heuristic.
 */

import { stat } from "fs/promises";
import { join } from "path";
import type {
  ApplicableResult,
  EvalOpts,
  EvalProvider,
  EvalResult,
  Finding,
  FindingEvidence,
  SkillContext,
} from "../../../types";
import { listSkillFiles, readSkillFile } from "../../../../evaluator-files";

const PROVIDER_ID = "portability";
const PROVIDER_VERSION = "1.0.0";
const SCHEMA_VERSION = 1;
const CATEGORY_ID = "portability";

/** Stable finding codes, one per check. */
export const PORTABILITY_CHECK_IDS = [
  "shared-temp-file",
  "machine-specific-path",
  "polling-without-timeout",
] as const;
export type PortabilityCheckId = (typeof PORTABILITY_CHECK_IDS)[number];

/** Evidence entries kept per finding; the message still counts them all. */
const MAX_EVIDENCE = 20;

const SHELL_FILE_RE = /\.(?:sh|bash|zsh|ksh)$/i;
const PYTHON_FILE_RE = /\.py$/i;

/**
 * `/tmp/<name>`: not part of a longer path or URL (`/var/tmp`, `./tmp`,
 * `https://host/tmp`, `${TMPDIR:-/tmp}`). The name runs to whitespace, a
 * quote or a shell operator; `<>{}$%` stay in it so placeholders are seen.
 */
const TMP_PATH_RE = /(?<![\w.~$}/-])\/tmp\/([^\s'"`;|&()]*)/g;
/** A name built at run time, or a placeholder: never a fixed file. */
const TMP_DYNAMIC_RE = /[$%{}<>*[\]…]|XXX|\.\.\./;
/** A line that makes its own temp file. */
const TMP_TOOL_RE = /\bmktemp\b|\btempfile\b/;

/**
 * `/home/<u>/` and `/Users/<u>/`, not inside a longer path, a URL or a
 * `C:/Users/` path (which the Windows pattern reports).
 */
const UNIX_HOME_RE =
  /(?<![\w.~$}/-])(?<!(?<![\w$])[A-Za-z]:)\/(home|Users)\/([^/\s'"`;|&()]+)\//g;
/** `C:\\Users\\<u>\\` (also `C:\\\\Users\\\\` escaped, or `C:/Users/`). */
const WINDOWS_HOME_RE =
  /(?<![A-Za-z0-9_])[A-Za-z]:(\\{1,2}|\/)users\1([^\\/\s'"`;|&()]+)\1/gi;
/** Home-directory names that are not one person's machine (#904). */
const HOME_ALLOWLIST = new Set([
  "me",
  "user",
  "username",
  "you",
  "runner",
  "linuxbrew",
]);
/** `<user>`, `{user}`, `$USER`, `${USER}`, `%USERNAME%`, `*`, `...`. */
const HOME_PLACEHOLDER_RE = /[$%{}<>[\]*~…]|^\.+$/;
/** An all-caps name such as `YOUR_NAME` is a placeholder too. */
const CAPS_PLACEHOLDER_RE = /^[A-Z][A-Z0-9_]*$/;

/** `while true` / `while :` in shell, after quotes and comments are cut. */
const SHELL_WHILE_TRUE_RE = /(?:^|[\s;&|(])while\s+(?:true|:)\s*(?:;|$|do\b)/;
/** `while True:` / `while 1:` in Python; group 1 is the indent. */
const PY_WHILE_TRUE_RE = /^(\s*)while\s+(?:True|1)\s*:(.*)$/;
const SHELL_SLEEP_RE = /\bsleep\b/;
const PY_SLEEP_RE = /\bsleep\s*\(/;
/**
 * Words that bound a loop: a timeout, deadline, elapsed time, expiry or an
 * attempt limit. Matched as a whole word or an `_`-joined part of a name
 * (`MAX_POLLS`, `$deadline`, `retries_left`).
 */
const BOUND_WORD_RE =
  /(?<![A-Za-z])(?:timeout|deadline|elapsed|expir(?:e|es|ed|y)|max|attempt|tries|retries|retry|counter|limit)s?(?![a-z])/i;
/** Bash's own elapsed-seconds counter, and `date +%s` arithmetic. */
const SHELL_CLOCK_RE = /\bSECONDS\b|\bdate\s+\+%s\b/;
/** Python clock reads that an elapsed check is built from. */
const PY_CLOCK_RE =
  /\btime\.(?:time|monotonic|perf_counter)\s*\(|\b(?:datetime\.)?(?:now|utcnow)\s*\(/;
/** Shell counter increments: `((i++))`, `i=$((i+1))`, `let i+=1`, `expr $i + 1`. */
const SHELL_COUNTER_RE =
  /\(\(\s*(?:(?:\+\+|--)[A-Za-z_]\w*|[A-Za-z_]\w*\s*(?:\+\+|--|[+-]=))|\b[A-Za-z_]\w*=\$\(\(\s*\$?[A-Za-z_]\w*\s*[+-]|\blet\s+"?[A-Za-z_]\w*\s*(?:\+\+|--|[+-]=)|\bexpr\s+\$[A-Za-z_]\w*\s*[+-]/;
/** Python counter updates: `n += 1`, `left -= 1`. */
const PY_COUNTER_RE = /\b[A-Za-z_][\w.]*\s*[+-]=\s*\d/;

interface PortabilityCheck {
  id: PortabilityCheckId;
  label: string;
  passed: boolean;
  severity: "warning";
  message: string;
}

interface PortabilityPayload {
  /** Files scanned, relative to the skill folder. */
  files: string[];
  checkCount: number;
  passedChecks: number;
  checks: PortabilityCheck[];
}

/** One place a lint fired. */
interface Hit {
  file: string;
  /** 1-based line number in `file`. */
  line: number;
  detail: string;
}

/** A file to lint, with its text. */
export interface PortabilityFile {
  /** Path relative to the skill folder, `/`-separated. */
  relPath: string;
  content: string;
}

/** Shorten an author string for a one-line message. */
function clip(text: string): string {
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

function isShell(relPath: string): boolean {
  return SHELL_FILE_RE.test(relPath);
}

function isPython(relPath: string): boolean {
  return PYTHON_FILE_RE.test(relPath);
}

function linesOf(content: string): string[] {
  return content.split("\n").map((l) => l.replace(/\r$/, ""));
}

/** (a) Fixed `/tmp/<name>` paths, one hit per distinct path per file. */
export function findSharedTempFiles(file: PortabilityFile): Hit[] {
  const hits: Hit[] = [];
  const seen = new Set<string>();
  linesOf(file.content).forEach((text, i) => {
    if (!text.includes("/tmp/") || TMP_TOOL_RE.test(text)) return;
    for (const m of text.matchAll(TMP_PATH_RE)) {
      // Sentence punctuation after a path in prose is not part of it.
      const name = m[1]!.replace(/[.,:!?]+$/, "");
      if (name === "" || TMP_DYNAMIC_RE.test(name)) continue;
      const path = `/tmp/${name}`;
      if (seen.has(path)) continue;
      seen.add(path);
      hits.push({
        file: file.relPath,
        line: i + 1,
        detail: `${clip(path)} has a fixed name`,
      });
    }
  });
  return hits;
}

function isPlaceholderUser(name: string): boolean {
  return (
    HOME_ALLOWLIST.has(name.toLowerCase()) ||
    HOME_PLACEHOLDER_RE.test(name) ||
    CAPS_PLACEHOLDER_RE.test(name)
  );
}

/** (b) Paths under one user's home directory, one hit per distinct path per file. */
export function findMachineSpecificPaths(file: PortabilityFile): Hit[] {
  const hits: Hit[] = [];
  const seen = new Set<string>();
  const add = (line: number, user: string, shown: string): void => {
    if (isPlaceholderUser(user) || seen.has(shown)) return;
    seen.add(shown);
    hits.push({
      file: file.relPath,
      line,
      detail: `${clip(shown)} is one machine's home directory`,
    });
  };
  linesOf(file.content).forEach((text, i) => {
    for (const m of text.matchAll(UNIX_HOME_RE)) {
      add(i + 1, m[2]!, `/${m[1]}/${m[2]}/`);
    }
    for (const m of text.matchAll(WINDOWS_HOME_RE)) {
      add(i + 1, m[2]!, m[0]);
    }
  });
  return hits;
}

/** Drop a shell comment: a `#` at the start of a word. */
function stripShellComment(text: string): string {
  return text.replace(/(^|\s)#.*$/, "$1");
}

/** Blank out quoted strings so their words are not read as shell keywords. */
function stripShellQuotes(text: string): string {
  return text.replace(/'[^']*'/g, "''").replace(/"(?:[^"\\]|\\.)*"/g, '""');
}

function stripPythonComment(text: string): string {
  return text.replace(/(^|\s)#.*$/, "$1");
}

function isBoundedShell(body: string): boolean {
  return (
    BOUND_WORD_RE.test(body) ||
    SHELL_CLOCK_RE.test(body) ||
    SHELL_COUNTER_RE.test(body)
  );
}

function isBoundedPython(body: string): boolean {
  return (
    BOUND_WORD_RE.test(body) ||
    PY_CLOCK_RE.test(body) ||
    PY_COUNTER_RE.test(body)
  );
}

/**
 * A shell `while true` loop's text, from the `while` line through its
 * matching `done` (nested `do`/`done` counted), comments removed.
 */
function shellLoopAt(lines: string[], start: number): string {
  const body: string[] = [];
  let depth = 0;
  let opened = false;
  for (let i = start; i < lines.length; i++) {
    const code = stripShellComment(lines[i]!);
    body.push(code);
    for (const m of stripShellQuotes(code).matchAll(/\b(do|done)\b/g)) {
      if (m[1] === "do") {
        depth++;
        opened = true;
      } else if (opened) {
        depth--;
        if (depth === 0) return body.join("\n");
      }
    }
  }
  return body.join("\n");
}

/**
 * A Python `while True:` loop's text: the rest of its line, then every
 * following line indented deeper than the `while` (blank lines included).
 */
function pythonLoopAt(lines: string[], start: number, indent: number): string {
  const body = [stripPythonComment(PY_WHILE_TRUE_RE.exec(lines[start]!)![2]!)];
  for (let i = start + 1; i < lines.length; i++) {
    const text = lines[i]!;
    if (text.trim() === "") continue;
    const depth = text.length - text.trimStart().length;
    if (depth <= indent) break;
    body.push(stripPythonComment(text));
  }
  return body.join("\n");
}

/** (c) `while true` loops that sleep with nothing to stop them. Scripts only. */
export function findUnboundedPolling(file: PortabilityFile): Hit[] {
  const shell = isShell(file.relPath);
  if (!shell && !isPython(file.relPath)) return [];
  const lines = linesOf(file.content);
  const hits: Hit[] = [];
  lines.forEach((text, i) => {
    let loop: string;
    if (shell) {
      const code = stripShellQuotes(stripShellComment(text));
      if (!SHELL_WHILE_TRUE_RE.test(code)) return;
      loop = shellLoopAt(lines, i);
      if (!SHELL_SLEEP_RE.test(loop) || isBoundedShell(loop)) return;
    } else {
      const m = PY_WHILE_TRUE_RE.exec(text);
      if (!m) return;
      loop = pythonLoopAt(lines, i, m[1]!.length);
      if (!PY_SLEEP_RE.test(loop) || isBoundedPython(loop)) return;
    }
    hits.push({
      file: file.relPath,
      line: i + 1,
      detail:
        "polling loop sleeps with no timeout, deadline, counter or elapsed check",
    });
  });
  return hits;
}

/**
 * Evidence for a hit. `FindingEvidence.line` is a SKILL.md line, so a hit in
 * another file leaves it out and names `file:line` in the text instead.
 */
function toEvidence(hit: Hit): FindingEvidence {
  return hit.file === "SKILL.md"
    ? { line: hit.line, missing: hit.detail }
    : { missing: `${hit.file}:${hit.line}: ${hit.detail}` };
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

interface CheckSpec {
  id: PortabilityCheckId;
  label: string;
  hits: Hit[];
  fail: (n: number) => string;
  pass: string;
}

/**
 * Run the three lints over a skill's files. Only `SKILL.md` and shell or
 * Python scripts are read; the polling lint applies only when a script
 * exists. Exported for tests.
 */
export function lintPortability(files: PortabilityFile[]): {
  findings: Finding[];
  raw: PortabilityPayload;
} {
  const scanned = files.filter(
    (f) =>
      f.relPath === "SKILL.md" || isShell(f.relPath) || isPython(f.relPath),
  );
  const scripts = scanned.filter((f) => f.relPath !== "SKILL.md");
  const specs: CheckSpec[] = [
    {
      id: "shared-temp-file",
      label: "Temp files get a unique name",
      hits: scanned.flatMap(findSharedTempFiles),
      fail: (n) =>
        `shared temp file; concurrent sessions collide: ${plural(n, "fixed /tmp path", "fixed /tmp paths")}. Create temp files with mktemp, or build the name from $$ or a variable.`,
      pass: "No fixed /tmp paths.",
    },
    {
      id: "machine-specific-path",
      label: "No paths under one machine's home directory",
      hits: scanned.flatMap(findMachineSpecificPaths),
      fail: (n) =>
        `machine-specific path: ${plural(n, "path points", "paths point")} into one user's home directory. Use $HOME, ~ or a placeholder such as <user>.`,
      pass: "No paths under one machine's home directory.",
    },
  ];
  if (scripts.length > 0) {
    specs.push({
      id: "polling-without-timeout",
      label: "Polling loops have a timeout",
      hits: scripts.flatMap(findUnboundedPolling),
      fail: (n) =>
        `polling loop without timeout: ${plural(n, "loop sleeps", "loops sleep")} with no timeout, deadline, counter or elapsed check, so it can wait forever. Stop it after a time or a number of tries.`,
      pass: "Every polling loop has a timeout, deadline, counter or elapsed check.",
    });
  }

  const findings: Finding[] = [];
  const checks: PortabilityCheck[] = specs.map((s) => {
    const passed = s.hits.length === 0;
    const message = passed ? s.pass : s.fail(s.hits.length);
    if (!passed) {
      findings.push({
        severity: "warning",
        message,
        code: s.id,
        categoryId: CATEGORY_ID,
        evidence: s.hits.slice(0, MAX_EVIDENCE).map(toEvidence),
      });
    }
    return { id: s.id, label: s.label, passed, severity: "warning", message };
  });
  return {
    findings,
    raw: {
      files: scanned.map((f) => f.relPath),
      checkCount: checks.length,
      passedChecks: checks.filter((c) => c.passed).length,
      checks,
    },
  };
}

export const portabilityProviderV1: EvalProvider = {
  id: PROVIDER_ID,
  version: PROVIDER_VERSION,
  schemaVersion: SCHEMA_VERSION,
  advisory: true,
  description:
    "Advisory portability lint: fixed /tmp paths, author home paths, polling loops without a timeout. Warnings only; not scored or indexed.",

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
    // The confined walk (#825): nothing outside the skill folder is read,
    // and an anchored `skillDir` is never resolved again (#831).
    const { files } = await listSkillFiles(
      ctx.skillDir ?? ctx.skillPath,
      ctx.skillDir ? { anchored: true, shownAs: ctx.skillPath } : {},
    );
    const toRead = files.filter(
      (f) =>
        f.relPath === "SKILL.md" || isShell(f.relPath) || isPython(f.relPath),
    );
    const read: PortabilityFile[] = [];
    for (const f of toRead) {
      const content = await readSkillFile(f);
      if (content !== null) read.push({ relPath: f.relPath, content });
    }
    const { findings, raw } = lintPortability(read);
    return {
      providerId: PROVIDER_ID,
      providerVersion: PROVIDER_VERSION,
      schemaVersion: SCHEMA_VERSION,
      advisory: true,
      score:
        raw.checkCount === 0
          ? 100
          : Math.round((raw.passedChecks / raw.checkCount) * 100),
      // Advisory: a portability warning never fails an eval.
      passed: true,
      categories: [
        {
          id: CATEGORY_ID,
          name: "Portability (advisory)",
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

export default portabilityProviderV1;
