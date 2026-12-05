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
import { dirname, join } from "path";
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
import { stripControlBytes } from "../../../../security-auditor-scan";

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
const PY_COUNTER_RE = /(?<![\w.])[A-Za-z_][\w.]*\s*[+-]=\s*\d/;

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
  /** Folders not walked because `maxDepth` was reached (#961). */
  depthLimited?: string[];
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

/**
 * Longest line the lints read. A real path or loop header is far shorter;
 * the cap keeps every per-line regex cheap on a crafted file.
 */
const MAX_LINE = 4000;

function linesOf(content: string): string[] {
  return content
    .split("\n")
    .map((l) =>
      (l.length > MAX_LINE ? l.slice(0, MAX_LINE) : l).replace(/\r$/, ""),
    );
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

/**
 * A timeout on one call (`curl --max-time 5`, `timeout 10 cmd`,
 * `requests.get(url, timeout=10)`) bounds that call, not the loop around it.
 */
/** A long option (`--max-time 5`, `--timeout=10`); kept unless it names a time. */
const SHELL_LONG_OPTION_RE = /--[\w-]+(?:[= ][^\s;|&]+)?/g;
/** The `timeout` command bounding one call: `timeout 10 cmd`, `timeout -s KILL 5 cmd`. */
const SHELL_TIMEOUT_CMD_RE = /\btimeout\s+(?:-[\w=-]*\s+)*\d[\w.]*/g;
const PY_CALL_TIMEOUT_RE = /[(,]\s*\w*timeout\w*\s*=\s*[^,)]*/gi;
/** A shell line that tests something or leaves the loop. */
const SHELL_CHECK_LINE_RE =
  /\bif\b|\belif\b|\[|\(\(|\btest\b|\bbreak\b|\bexit\b|\breturn\b|&&|\|\|/;
/** A Python line that tests something or leaves the loop. */
const PY_CHECK_LINE_RE =
  /\bif\b|\belif\b|\bbreak\b|\braise\b|\breturn\b|\bsys\.exit\b|[<>]=?/;

interface LineFlags {
  sleep: boolean;
  bound: boolean;
}

/**
 * What one line says about a loop it sits in. A bound word or clock read
 * counts only on a line that tests or exits; a counter update counts anywhere.
 */
function shellFlags(code: string): LineFlags {
  const text = code
    .replace(SHELL_LONG_OPTION_RE, (m) => (/time/i.test(m) ? " " : m))
    .replace(SHELL_TIMEOUT_CMD_RE, " ");
  return {
    sleep: SHELL_SLEEP_RE.test(text),
    bound:
      SHELL_COUNTER_RE.test(text) ||
      (SHELL_CHECK_LINE_RE.test(text) &&
        (BOUND_WORD_RE.test(text) || SHELL_CLOCK_RE.test(text))),
  };
}

function pythonFlags(code: string): LineFlags {
  const text = code.replace(PY_CALL_TIMEOUT_RE, " ");
  return {
    sleep: PY_SLEEP_RE.test(text),
    bound:
      PY_COUNTER_RE.test(text) ||
      (PY_CHECK_LINE_RE.test(text) &&
        (BOUND_WORD_RE.test(text) || PY_CLOCK_RE.test(text))),
  };
}

/** Prefix counts, so any line range is checked in constant time. */
function prefix(flags: boolean[]): number[] {
  const out = [0];
  for (const f of flags) out.push(out[out.length - 1]! + (f ? 1 : 0));
  return out;
}

/**
 * `[start, end]` line ranges of the shell `while true` loops, from the
 * `while` line through its matching `done` (or the end of the file).
 * One pass with a stack of open `do`s, so the scan stays linear.
 */
function shellLoops(codes: string[]): [number, number][] {
  const loops: [number, number][] = [];
  const stack: (number | null)[] = [];
  let pending: number | null = null;
  codes.forEach((code, i) => {
    const bare = stripShellQuotes(code);
    if (SHELL_WHILE_TRUE_RE.test(bare)) pending = i;
    for (const m of bare.matchAll(/\b(do|done)\b/g)) {
      if (m[1] === "do") {
        stack.push(pending);
        pending = null;
      } else if (stack.length > 0) {
        const start = stack.pop();
        if (start !== null && start !== undefined) loops.push([start, i]);
      }
    }
  });
  for (const start of stack) {
    if (start !== null) loops.push([start, codes.length - 1]);
  }
  if (pending !== null) loops.push([pending, codes.length - 1]);
  return loops;
}

/**
 * `[start, end]` line ranges of the Python `while True:` loops: the
 * `while` line and every following line indented deeper. One pass with a
 * stack of open loops.
 */
function pythonLoops(lines: string[]): [number, number][] {
  const loops: [number, number][] = [];
  const open: { start: number; indent: number }[] = [];
  let last = -1;
  lines.forEach((text, i) => {
    if (text.trim() === "") return;
    const indent = text.length - text.trimStart().length;
    while (open.length > 0 && open[open.length - 1]!.indent >= indent) {
      loops.push([open.pop()!.start, last]);
    }
    if (PY_WHILE_TRUE_RE.test(text)) open.push({ start: i, indent });
    last = i;
  });
  while (open.length > 0) loops.push([open.pop()!.start, last]);
  return loops;
}

/** (c) `while true` loops that sleep with nothing to stop them. Scripts only. */
export function findUnboundedPolling(file: PortabilityFile): Hit[] {
  const shell = isShell(file.relPath);
  if (!shell && !isPython(file.relPath)) return [];
  const lines = linesOf(file.content);
  const codes = lines.map(shell ? stripShellComment : stripPythonComment);
  const flags = codes.map(shell ? shellFlags : pythonFlags);
  const sleeps = prefix(flags.map((f) => f.sleep));
  const bounds = prefix(flags.map((f) => f.bound));
  const loops = shell ? shellLoops(codes) : pythonLoops(lines);
  return loops
    .filter(
      ([s, e]) =>
        sleeps[e + 1]! - sleeps[s]! > 0 && bounds[e + 1]! - bounds[s]! === 0,
    )
    .sort((a, b) => a[0] - b[0])
    .map(([s]) => ({
      file: file.relPath,
      line: s + 1,
      detail:
        "polling loop sleeps with no timeout, deadline, counter or elapsed check",
    }));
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
export function lintPortability(
  files: PortabilityFile[],
  options: { depthLimited?: string[] } = {},
): {
  findings: Finding[];
  raw: PortabilityPayload;
} {
  const scanned = files.filter(
    (f) =>
      f.relPath === "SKILL.md" || isShell(f.relPath) || isPython(f.relPath),
  );
  const depthLimited = (options.depthLimited ?? []).map((p) =>
    stripControlBytes(p),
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
  if (depthLimited.length > 0) {
    findings.push({
      severity: "warning",
      code: "incomplete-scan",
      categoryId: CATEGORY_ID,
      message: `incomplete scan: walk stopped at maximum depth for ${plural(depthLimited.length, "folder", "folders")}; scripts below were not checked for portability issues.`,
      evidence: depthLimited.slice(0, MAX_EVIDENCE).map((dir) => ({
        missing: `${dir}: folder nested past the maximum walk depth`,
      })),
    });
  }
  return {
    findings,
    raw: {
      files: scanned.map((f) => f.relPath),
      ...(depthLimited.length > 0 ? { depthLimited } : {}),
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
    // and an anchored `skillDir` is never resolved again (#831). A direct
    // SKILL.md target's skillPath is only a label: walk its folder (#925).
    const { files, depthLimited = [] } = await listSkillFiles(
      ctx.skillDir ?? dirname(ctx.skillMdPath),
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
    const { findings, raw } = lintPortability(read, { depthLimited });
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
