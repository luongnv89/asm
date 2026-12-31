/**
 * PII detection and script linting scorers for the skill evaluator.
 *
 * Issues #492 (PII detection) and #494 (script linting).
 * These scorers need filesystem access so they are async and called from
 * evaluateSkillContent via Promise.all.
 */

import type { CategoryResult } from "./evaluator-core";
import {
  absolutePathEntries,
  absolutePathEnv,
  runCommand,
  type RunCommandOptions,
} from "./utils/spawn";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  rm,
  stat,
  writeFile,
} from "fs/promises";
import { constants as fsConstants } from "fs";
import { tmpdir } from "os";
import { basename, join, resolve } from "path";
import {
  listSkillFiles,
  readSkillFile,
  readSkillFileBytes,
  type SkillFile,
  type SkillFiles,
} from "./evaluator-files";
import { stripControlBytes } from "./security-auditor-scan";

const MAX_DEPTH_LISTED = 5;

function formatDepthLimitNote(depthLimited: string[], target: string): string {
  const clean = depthLimited.map((p) => stripControlBytes(p));
  const listed = clean.slice(0, MAX_DEPTH_LISTED).join("; ");
  const more =
    clean.length > MAX_DEPTH_LISTED
      ? `; +${clean.length - MAX_DEPTH_LISTED} more`
      : "";
  return `Incomplete scan: walk stopped at maximum depth for ${clean.length} folder(s) (${listed}${more}); ${target} below were not checked.`;
}

// ─── PII detection scorer ──────────────────────────────────────────────────

/**
 * PII detection categories and their regex patterns.
 *
 * In-scope (detected):
 *   - Email addresses
 *   - Phone numbers (US / international formats)
 *   - Postal / mailing addresses (street, city, state, zip)
 *   - US Social Security Numbers
 *   - US / UK driver licence numbers
 *
 * Deliberately out of scope:
 *   - Full names (too many false positives from common words)
 *   - IP addresses / hostnames (infrastructure, not PII)
 *   - Credit-card numbers (handled by a separate secrets scan)
 *   - Passport / visa numbers (jurisdictional noise)
 *
 * Email addresses on domains reserved for documentation and testing
 * (RFC 2606 / RFC 6761) are placeholders, not personal data, and are ignored —
 * see isReservedEmailDomain (issue #772). Versioned file names and package
 * specs such as `web@0.4.1.js` share the `local@domain.tld` shape and are
 * ignored too — see isVersionSpecMatch (issue #841).
 *
 * Severity: "warning" — a PII hit does NOT block indexing; it warns the
 * author so they can scrub examples, transcripts, or fixture data before
 * publishing.
 */

/** Second-level domains reserved for documentation by RFC 2606 §3. */
const RESERVED_EMAIL_DOMAINS = ["example.com", "example.org", "example.net"];

/** Top-level domains reserved by RFC 2606 §2 and RFC 6761 §6. */
const RESERVED_EMAIL_TLDS = new Set([
  "example",
  "test",
  "invalid",
  "localhost",
]);

/**
 * True when `domain` is reserved for documentation or testing: example.com,
 * example.org, example.net or a subdomain of one, any name under the
 * .example, .test, .invalid or .localhost TLDs, or `localhost` itself.
 * Matching is case-insensitive and on whole labels, so look-alikes such as
 * `example.com.evil.io`, `notexample.com` and `example.co` are not reserved.
 */
export function isReservedEmailDomain(domain: string): boolean {
  // (?<!\.): one attempt per run of dots, not one per dot (#965).
  const d = domain.toLowerCase().replace(/(?<!\.)\.+$/, "");
  if (d === "localhost") return true;
  const tld = d.slice(d.lastIndexOf(".") + 1);
  if (RESERVED_EMAIL_TLDS.has(tld)) return true;
  return RESERVED_EMAIL_DOMAINS.some((r) => d === r || d.endsWith("." + r));
}

/** True when an email address's domain is reserved (see isReservedEmailDomain). */
export function isPlaceholderEmail(email: string): boolean {
  const at = email.lastIndexOf("@");
  return at >= 0 && isReservedEmailDomain(email.slice(at + 1));
}

/**
 * File extensions that end a versioned file name such as `web@0.js`. Only
 * consulted when the part after `@` is a single number, which on its own is
 * also the shape of real mail domains like `163.com`.
 */
const VERSIONED_FILE_EXTENSIONS = new Set([
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "tsx",
  "mts",
  "cts",
  "css",
  "scss",
  "less",
  "map",
  "json",
  "wasm",
  "html",
  "htm",
  "svg",
  "md",
  "txt",
  "tgz",
  "gz",
  "zip",
  "tar",
  "whl",
]);

/**
 * True when an email-shaped match is a versioned file name or package spec
 * (issue #841): the part after the last `@` starts with a version number that
 * ends at a `.`, `-`, `+` or the end of the match, and either
 *   - the version has two or more numeric parts (`web@0.4.1.js`,
 *     `lib@3.7.1.min.js`, `pkg@1.2.3-beta.rc`) — no mail domain starts with
 *     two all-digit labels, or
 *   - it is a single number and the last label is a file extension
 *     (`name@0.js`, `styles@2.css`).
 * Digit-led mail domains such as `user@163.com` or `ops@1and1.com` match
 * neither arm and are still reported.
 */
function isVersionSpecMatch(match: string): boolean {
  const domain = match.slice(match.lastIndexOf("@") + 1);
  const version = /^\d+(?:\.\d+)*(?=$|[.+-])/.exec(domain);
  if (!version) return false;
  if (version[0].includes(".")) return true;
  const ext = domain.slice(domain.lastIndexOf(".") + 1).toLowerCase();
  return VERSIONED_FILE_EXTENSIONS.has(ext);
}

/**
 * True when an email match may be exempted as a placeholder or a versioned
 * file name / package spec. The email pattern's `\b` and character classes
 * are ASCII-only, so a non-ASCII letter, combining mark (decomposed accents)
 * or digit ends the match early: `contact@team.testé.fr` matches as
 * `contact@team.test`. A match followed directly by one of those does not
 * show the real domain, so it is not exempted and stays flagged.
 */
function isIgnorableEmailMatch(match: string, nextChar: string): boolean {
  if (/[\p{L}\p{M}\p{N}]/u.test(nextChar)) return false;
  return isPlaceholderEmail(match) || isVersionSpecMatch(match);
}

/** The full code point at UTF-16 index `i` of `line` ("" past the end). */
function codePointAt(line: string, i: number): string {
  const cp = line.codePointAt(i);
  return cp === undefined ? "" : String.fromCodePoint(cp);
}

/** What the email check matches. findEmails runs it; see there. */
export const EMAIL_PATTERN =
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gi;

/** EMAIL_PATTERN tried at one position only (sticky). */
const EMAIL_AT = new RegExp(EMAIL_PATTERN.source, "iy");

/** A character of EMAIL_PATTERN's local-part class `[A-Za-z0-9._%+-]`. */
function isEmailLocalChar(c: number): boolean {
  return (
    (c >= 0x61 && c <= 0x7a) || // a-z
    (c >= 0x41 && c <= 0x5a) || // A-Z
    (c >= 0x30 && c <= 0x39) || // 0-9
    c === 0x2e || // .
    c === 0x5f || // _
    c === 0x25 || // %
    c === 0x2b || // +
    c === 0x2d // -
  );
}

/** A `\b` word character without the `u` flag: `[A-Za-z0-9_]`. */
function isWordChar(c: number): boolean {
  return (
    (c >= 0x61 && c <= 0x7a) ||
    (c >= 0x41 && c <= 0x5a) ||
    (c >= 0x30 && c <= 0x39) ||
    c === 0x5f
  );
}

/**
 * The matches `line.matchAll(EMAIL_PATTERN)` returns, in time linear in the
 * line's length (#965).
 *
 * matchAll tries EMAIL_PATTERN at every position, and every try at a word
 * boundary in a run of local-part characters scans to the run's end, so a
 * long run with no `@`
 * (`%2F` repeated) took quadratic time. Only a run that ends at an `@` can
 * match, and every start in that run reaches the same `@` and domain, so the
 * leftmost start where `\b` holds is the only one matchAll could report.
 * This tries EMAIL_PATTERN there, once per `@`, and resumes after each
 * match as matchAll does. Each `@` scans only back to the previous `@` and
 * ahead to the end of its domain run, which `@` also ends.
 */
export function findEmails(line: string): RegExpExecArray[] {
  const found: RegExpExecArray[] = [];
  let from = 0; // matchAll's lastIndex: where the next match may start
  for (
    let at = line.indexOf("@");
    at !== -1;
    at = line.indexOf("@", Math.max(at + 1, from))
  ) {
    let start = at;
    while (start > from && isEmailLocalChar(line.charCodeAt(start - 1))) {
      start--;
    }
    // charCodeAt(-1) is NaN, not a word character: `\b` at the line start.
    while (
      start < at &&
      isWordChar(line.charCodeAt(start - 1)) ===
        isWordChar(line.charCodeAt(start))
    ) {
      start++;
    }
    if (start === at) continue;
    EMAIL_AT.lastIndex = start;
    const m = EMAIL_AT.exec(line);
    if (!m) continue;
    found.push(m);
    from = start + m[0].length;
  }
  return found;
}

const PII_PATTERNS: {
  category: string;
  pattern: RegExp;
  /** Finds what `line.matchAll(pattern)` would, when that is too slow. */
  find?: (line: string) => RegExpExecArray[];
  /**
   * Matches for which this returns true are not reported. `nextChar` is the
   * code point right after the match ("" at end of line).
   */
  ignore?: (match: string, nextChar: string) => boolean;
}[] = [
  {
    category: "email",
    pattern: EMAIL_PATTERN,
    find: findEmails,
    ignore: isIgnorableEmailMatch,
  },
  {
    category: "phone",
    pattern: /\b(?:\+?1[-.]?)?\(?\d{3}\)?[\s-]?\d{3}[-.]?\d{4}\b/g,
  },
  {
    category: "ssn",
    pattern: /\b\d{3}-\d{2}-\d{4}\b/g,
  },
  {
    category: "address",
    pattern:
      /\b\d{1,5}\s+(?:[A-Z][a-z]+\s+){1,3}(?:Street|St|Avenue|Ave|Boulevard|Blvd|Drive|Dr|Lane|Ln|Road|Rd|Court|Ct|Place|Pl|Way|Circle|Cir)\b/gi,
  },
  {
    category: "license",
    pattern: /\b[A-Z]{2}\d{6,8}\b/g,
  },
];

/**
 * Scan all text files in a skill directory for PII patterns.
 *
 * Scans files with extensions: .md, .txt, .json, .yaml, .yml, .sh, .py, .bash,
 * .js, .ts, .jsx, .tsx, .html, .css, .log.
 *
 * Only files inside the skill folder are read (#825); `files` is the
 * folder's confined listing, computed here when the caller has none.
 *
 * Returns a CategoryResult with findings per-file:per-line.
 */
export async function scorePII(
  skillPath: string,
  files?: SkillFiles,
): Promise<CategoryResult> {
  const findings: string[] = [];
  const suggestions: string[] = [];
  let score = 10; // start perfect; deduct for each category found
  const categoryHits = new Set<string>();

  // Collect text files to scan
  const textExtensions = new Set([
    ".md",
    ".txt",
    ".json",
    ".yaml",
    ".yml",
    ".sh",
    ".py",
    ".bash",
    ".js",
    ".ts",
    ".jsx",
    ".tsx",
    ".html",
    ".css",
    ".log",
  ]);

  const walk = files ?? (await listSkillFiles(skillPath));
  const depthLimited = walk.depthLimited ?? [];

  for (const file of walk.files) {
    const entry = file.name;
    const ext = entry.includes(".") ? "." + entry.split(".").pop() : "";
    if (!textExtensions.has(ext)) continue;
    const content = await readSkillFile(file);
    if (content === null) continue; // Skip files we can't read
    const lines = content.split("\n");
    for (const pii of PII_PATTERNS) {
      pii.pattern.lastIndex = 0;
      let inFrontmatter = false;
      let inCodeFence = false;
      for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
        const line = lines[lineIdx];
        // Only a leading delimiter pair is frontmatter. A later --- line is
        // a Markdown horizontal rule, not a state toggle.
        if (lineIdx === 0 && line.trim() === "---") {
          inFrontmatter = true;
          continue;
        }
        if (inFrontmatter && line.trim() === "---") {
          inFrontmatter = false;
          continue;
        }
        // Toggle code fence blocks
        if (line.trim().startsWith("```")) {
          inCodeFence = !inCodeFence;
          continue;
        }
        // Skip lines inside frontmatter or code fences
        if (inFrontmatter || inCodeFence) continue;
        const matches = [...(pii.find?.(line) ?? line.matchAll(pii.pattern))]
          .filter(
            (m) =>
              !pii.ignore?.(m[0], codePointAt(line, m.index + m[0].length)),
          )
          .map((m) => m[0]);
        if (matches.length > 0) {
          if (!categoryHits.has(pii.category)) {
            categoryHits.add(pii.category);
            score -= 2;
          }
          findings.push(
            `[${pii.category}] ${file.relPath}:${lineIdx + 1} — found ${matches.length} match(es)`,
          );
        }
      }
    }
  }

  if (categoryHits.size === 0) {
    findings.push(
      depthLimited.length === 0
        ? "No PII detected in skill files."
        : "No PII detected in scanned skill files (scan incomplete).",
    );
  } else {
    findings.push(
      `PII detected in ${categoryHits.size} category/categories: ${[...categoryHits].join(", ")}.`,
    );
    suggestions.push(
      "Remove or redact personal data from examples, transcripts, and fixture files before publishing.",
    );
  }
  if (depthLimited.length > 0) {
    findings.push(formatDepthLimitNote(depthLimited, "files"));
  }

  return {
    id: "pii",
    name: "PII detection",
    score: Math.max(0, Math.min(10, Math.round(score))),
    max: 10,
    findings,
    suggestions,
  };
}

// ─── Script lint scorer ─────────────────────────────────────────────────────

/**
 * Script languages and their linter commands.
 *
 * In-scope:
 *   - Bash / shell scripts (.sh, .bash) → shellcheck
 *   - Python scripts (.py) → in-memory syntax check (PY_SYNTAX_CHECK)
 *
 * Deliberately out of scope:
 *   - JavaScript / TypeScript (handled by the build system)
 *   - Ruby, Perl, etc. (not commonly bundled with skills)
 *
 * Graceful degradation: when a linter is unavailable the scorer records a
 * "skipped" finding instead of silently passing, so the author knows the
 * check was not performed.
 */

const SCRIPT_EXTENSIONS = new Set([".sh", ".bash", ".py"]);

/**
 * Python syntax check that writes nothing (issue #823).
 *
 * `python3 -m py_compile <file>` writes `__pycache__/<name>.cpython-*.pyc`
 * next to the source and ignores PYTHONDONTWRITEBYTECODE, so linting
 * mutated the skill folder being evaluated. This runs the same compile step
 * as `py_compile.compile()` (SourceFileLoader.source_to_code), raises the
 * same `py_compile.PyCompileError`, and prints what `py_compile`'s CLI
 * prints (the same stderr text and exit code 1). It skips the bytecode
 * write, so the stderr parser below sees the same output as before.
 * Run with `-I -B -W ignore`: isolated mode keeps the skill folder off
 * `sys.path`, -B stops any stdlib import from writing bytecode, and
 * `-W ignore` keeps compile warnings (a SyntaxWarning echoes a source line)
 * out of the stderr the parser reads (#891). -I does not disable -W.
 */
const PY_SYNTAX_CHECK = [
  "import sys, importlib.machinery, py_compile",
  "f = sys.argv[1]",
  "try:",
  "    loader = importlib.machinery.SourceFileLoader('<py_compile>', f)",
  "    data = loader.get_data(f)",
  "    try:",
  "        loader.source_to_code(data, f)",
  "    except Exception as err:",
  "        raise py_compile.PyCompileError(err.__class__, err, f)",
  "except py_compile.PyCompileError as e:",
  "    sys.stderr.write(e.msg)",
  "    sys.exit(1)",
  "except OSError as e:",
  "    sys.stderr.write(str(e))",
  "    sys.exit(1)",
].join("\n");

/**
 * PY_SYNTAX_CHECK for many files in one process (#1052). stdin holds a JSON
 * array of paths. For each one this writes a line of JSON to stdout, and
 * flushes it: the path's index (`i`), the exit code PY_SYNTAX_CHECK would
 * end with for that file (`code`) and the text it would write to stderr
 * (`stderr`). json.dumps escapes every non-ASCII and control character, so
 * no text from a script can start a line of its own.
 *
 * A file gets a record only where PY_SYNTAX_CHECK would end by its own
 * `sys.exit` or a clean return. Whatever would crash it there (a path that
 * cannot be encoded, an interrupt) is caught here so the later files are
 * still checked, and writes no record: scoreScriptLint runs each file
 * without a record through PY_SYNTAX_CHECK on its own.
 *
 * `wire` gives the characters Node reads from the real stderr: the text is
 * encoded as sys.stderr encodes it (encoding, error handler, newline
 * translation) and those bytes are decoded as UTF-8, as runCommand does.
 * The path is rebuilt as python decodes argv, so messages name it the same.
 */
const PY_SYNTAX_CHECK_BATCH = [
  "import sys, io, os, json, importlib.machinery, py_compile",
  "def wire(text):",
  "    raw = io.BytesIO()",
  "    out = io.TextIOWrapper(raw, encoding=sys.stderr.encoding,",
  "        errors=sys.stderr.errors,",
  "        newline=None if sys.platform == 'win32' else '\\n')",
  "    out.write(text)",
  "    out.flush()",
  "    return raw.getvalue().decode('utf-8', 'replace')",
  "paths = json.loads(sys.stdin.buffer.read().decode('utf-8'))",
  "for i, path in enumerate(paths):",
  "    try:",
  "        f = os.fsdecode(path.encode('utf-8'))",
  "        code, text = 0, ''",
  "        try:",
  "            loader = importlib.machinery.SourceFileLoader('<py_compile>', f)",
  "            data = loader.get_data(f)",
  "            try:",
  "                loader.source_to_code(data, f)",
  "            except Exception as err:",
  "                raise py_compile.PyCompileError(err.__class__, err, f)",
  "        except py_compile.PyCompileError as e:",
  "            code, text = 1, e.msg",
  "        except OSError as e:",
  "            code, text = 1, str(e)",
  "        record = json.dumps({'i': i, 'code': code, 'stderr': wire(text)})",
  "    except BaseException:",
  "        continue",
  "    sys.stdout.buffer.write(record.encode('ascii') + b'\\n')",
  "    sys.stdout.buffer.flush()",
].join("\n");

/** The python3 options both syntax checks run under; see PY_SYNTAX_CHECK. */
const PY_FLAGS = ["-I", "-B", "-W", "ignore", "-c"];

const LINTER_CONFIG: Record<
  string,
  {
    command: string;
    args: string[];
    language: string;
  }
> = {
  ".sh": {
    command: "shellcheck",
    // --norc: a .shellcheckrc in the skill folder or above it could turn on
    // external-sources and make shellcheck open files outside it (#825).
    args: ["--norc", "--format=json1"],
    language: "bash/shell",
  },
  ".bash": {
    command: "shellcheck",
    // --norc: a .shellcheckrc in the skill folder or above it could turn on
    // external-sources and make shellcheck open files outside it (#825).
    args: ["--norc", "--format=json1"],
    language: "bash/shell",
  },
  ".py": {
    command: "python3",
    args: [...PY_FLAGS, PY_SYNTAX_CHECK],
    language: "python",
  },
};

interface LintFinding {
  file: string;
  line: number;
  severity: "error" | "warning" | "info";
  message: string;
}

/** A lint that did not happen, and why (the text after "lint skipped — "). */
interface LintSkip {
  skipped: string;
}

const MAX_LINT_TEXT = 200;

/**
 * The first `max` code points of `s`, never splitting a surrogate pair.
 * The first 2*max UTF-16 units always hold those code points intact.
 */
function clip(s: string, max = MAX_LINT_TEXT): string {
  return Array.from(s.slice(0, 2 * max))
    .slice(0, max)
    .join("");
}

/**
 * `text` with the folder of the private copy `filePath` replaced by the
 * script's folder in the skill, so it names the script by `relPath` and not
 * by a path that is new on each run (#1069). Only the folder is replaced: a
 * linter may quote the name itself in an escaped form. Python's repr also
 * doubles the backslashes of a Windows path.
 */
function nameInSkill(text: string, filePath: string, relPath: string): string {
  const folderOf = (p: string) => p.slice(0, p.length - basename(p).length);
  const copyFolder = folderOf(filePath);
  const skillFolder = folderOf(relPath);
  return text
    .replaceAll(copyFolder.replaceAll("\\", "\\\\"), () => skillFolder)
    .replaceAll(copyFolder, () => skillFolder);
}

/**
 * The single warning for a linter that ran but exited non-zero without
 * output we could parse: reported, never counted as clean (#884). The text
 * is clipped after the copy's path is replaced, so where it is cut does not
 * depend on that path.
 */
function exitedWarning(
  filePath: string,
  result: { exitCode: number; stdout: string; stderr: string },
  relPath?: string,
): LintFinding[] {
  const raw = result.stderr || result.stdout;
  const output =
    relPath === undefined ? raw : nameInSkill(raw, filePath, relPath);
  return [
    {
      file: filePath,
      line: 0,
      severity: "warning",
      message: `Linter exited with code ${result.exitCode}: ${clip(output)}`,
    },
  ];
}

/**
 * The linter `cmd` resolved to an absolute path (#890), or null when it is
 * not installed.
 *
 * Only absolute PATH entries are searched: an empty, `.` or relative entry
 * names the current directory or a folder under it, which can be the skill
 * being evaluated, and spawning the bare name would run a file the skill
 * ships. Like execvp, the first executable regular file wins; when no entry
 * holds one, the first regular file found is returned so spawning it fails
 * with EACCES and #884's "could not be run" warning still applies.
 * Missing, unsearchable and non-directory entries are passed over. Unlike
 * execvp, a hit whose start fails with ENOENT (a shim whose interpreter is
 * gone) is not retried with a later entry: the lint is skipped as not
 * installed.
 *
 * Windows keeps the bare name: its lookup adds PATHEXT extensions, which
 * this search does not model, and starts in the spawn's cwd (see runLinter).
 */
export async function resolveLinter(cmd: string): Promise<string | null> {
  if (process.platform === "win32") return cmd;
  let fallback: string | null = null;
  for (const dir of absolutePathEntries()) {
    const candidate = join(dir, cmd);
    try {
      if (!(await stat(candidate)).isFile()) continue;
    } catch {
      continue; // Missing or unsearchable entry: not here.
    }
    try {
      await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      fallback ??= candidate;
    }
  }
  return fallback;
}

/**
 * How runLinter starts a linter: in `cwd` and, off Windows, with a PATH cut
 * down to its absolute entries (#890). A linter that looks up another
 * program (an `env bash` shebang, a version-manager shim) would otherwise
 * resolve an empty, `.`, relative or `..` entry against its cwd, and from a
 * TMPDIR inside the skill a `..` entry climbs back into the skill folder.
 * The rest of the environment is passed through unchanged.
 */
function linterSpawnOptions(cwd: string | undefined): RunCommandOptions {
  return { ...(cwd === undefined ? {} : { cwd }), env: absolutePathEnv() };
}

/** python3's one-line "Sorry: <Type>: …" compile error, up to its colon. */
const PY_SORRY_PREFIX = /^Sorry: (IndentationError|TabError|MemoryError):/;

/** A traceback's last line, "<Type>: …", up to its colon. */
const PY_ERROR_PREFIX =
  /^\s*(SyntaxError|IndentationError|ImportError|AttributeError|TypeError|ValueError):/;

/** The characters `.` does not match without the `s` flag. */
const LINE_TERMINATOR = /[\n\r\u2028\u2029]/;

/**
 * What `new RegExp(prefix.source + String.raw`\s*(.+)$`)` returns for
 * `line` (`\s*(.*)$` when `nonEmpty` is false), as [match, type, text]:
 * the prefix's first group, then the rest of the line after its leading
 * whitespace. Split here rather than by that regex, which backtracks
 * quadratically on a long whitespace run ending in a terminator `.` cannot
 * match, such as U+2028 in a source line python echoes (#967).
 *
 * `trimStart` drops exactly the characters `\s` matches. The text after them
 * must hold no line terminator. With `.+`, a line that is only whitespace
 * after the prefix gives back its last character, unless that is a
 * terminator.
 */
function matchErrorLine(
  line: string,
  prefix: RegExp,
  nonEmpty: boolean,
): [string, string, string] | null {
  const head = prefix.exec(line);
  if (!head) return null;
  const rest = line.slice(head[0].length);
  let text = rest.trimStart();
  if (LINE_TERMINATOR.test(text)) return null;
  if (!text && nonEmpty) {
    text = rest.slice(-1);
    if (!text || LINE_TERMINATOR.test(text)) return null;
  }
  return [line, head[1], text];
}

/**
 * The findings for a python syntax check of `filePath` that ended with a
 * non-zero exit code: one per compile error in its stderr, or the single
 * "Linter exited with code" warning when there is none. Shared by runLinter
 * and the batched check (#1052), so both report a file the same way.
 */
function pythonFindings(
  filePath: string,
  result: { exitCode: number; stdout: string; stderr: string },
  relPath?: string,
): LintFinding[] {
  // Python compile errors are multi-line:
  //   File "path", line N
  //     code
  //           ^
  // SyntaxError: message
  // Any other compile error is one line at column 0 (#891), its line
  // number in a trailing "(<file basename>, line N)" when there is one:
  //   Sorry: TabError: inconsistent use of tabs ... (t.py, line 3)
  //   Sorry: MemoryError: Parser stack overflowed - ...
  // python prints one error, either form: once a "Sorry:" line or a
  // traceback has started, a later "Sorry: …" line comes from a file
  // name holding a newline, not a second error. The traceback's echoed
  // source line is indented, so a skill line never matches.
  // A traceback starts with `  File "<the path python was given>`; only
  // that path counts, since a warning python printed anyway (3.13+
  // echoes the source line two spaces in) can hold any other
  // `  File "…` text, but not the private copy's random folder. Up to
  // its first newline: a newline in the name splits the line.
  const lines = result.stderr.split("\n");
  const findings: LintFinding[] = [];
  const lineSuffix = ` (${basename(filePath)}, line `;
  const tracebackStart = `  File "${filePath.split("\n")[0]}`;
  let pendingLine = 0;
  let errorStarted = false;
  for (const line of lines) {
    if (line.startsWith(tracebackStart)) errorStarted = true;
    const fileMatch = line.match(/File "([^"]+)", line (\d+)/);
    if (fileMatch) {
      pendingLine = parseInt(fileMatch[2], 10);
      continue;
    }
    const sorryMatch = errorStarted
      ? null
      : matchErrorLine(line, PY_SORRY_PREFIX, false);
    if (sorryMatch) {
      errorStarted = true;
      let message = sorryMatch[2].trim();
      let lineNo = 0;
      const trailer = message.match(/, line (\d+)\)$/);
      if (trailer) {
        lineNo = parseInt(trailer[1], 10);
        // Drop the file name: it is the private copy's, not the skill's.
        const tail = `${lineSuffix}${trailer[1]})`;
        if (message.length > tail.length && message.endsWith(tail)) {
          message = message.slice(0, -tail.length);
        }
      }
      findings.push({
        file: filePath,
        line: lineNo,
        severity: "error",
        message: message ? `${sorryMatch[1]}: ${message}` : sorryMatch[1],
      });
      pendingLine = 0;
      continue;
    }
    const syntaxMatch = matchErrorLine(line, PY_ERROR_PREFIX, true);
    if (syntaxMatch) {
      findings.push({
        file: filePath,
        line: pendingLine || 0,
        severity: "error",
        message: `${syntaxMatch[1]}: ${syntaxMatch[2].trim()}`,
      });
      pendingLine = 0;
    }
  }
  // A bad flag (exit 2), a signal (-1) or a broken interpreter prints
  // no SyntaxError line; report it rather than call the file clean.
  return findings.length > 0
    ? findings
    : exitedWarning(filePath, result, relPath);
}

/** Spawn failures that mean the linter is there but this user cannot run it. */
const CANNOT_RUN = new Set(["EACCES", "EPERM", "ENOEXEC"]);

/** Per-run memo of resolveLinter results, keyed by command name. */
export type LinterPaths = Map<string, Promise<string | null>>;

export interface RunLinterOptions {
  /** Resolve each linter once per run (#890). */
  paths?: LinterPaths;
  /**
   * The linter's working directory. scoreScriptLint passes its private copy
   * folder so a linter that looks up another program (an `env bash` shebang,
   * a version-manager shim) through a relative PATH entry never finds one the
   * skill ships in the caller's cwd (#890). Omitted: the caller's cwd.
   */
  cwd?: string;
  /**
   * The script's path in the skill, when `filePath` is a private copy: the
   * "Linter exited with code" warning names this path instead (#1069).
   */
  relPath?: string;
}

/** resolveLinter(command), asked once per `paths` memo (#890). */
function linterPath(
  paths: LinterPaths,
  command: string,
): Promise<string | null> {
  let resolved = paths.get(command);
  if (!resolved) {
    resolved = resolveLinter(command);
    paths.set(command, resolved);
  }
  return resolved;
}

/**
 * Run a linter on a single script file and return structured findings, or
 * why it was skipped: the extension has no linter, the linter is not
 * installed, or it could not be started for a reason that says nothing
 * about the script (#884). The linter is spawned by the absolute path
 * resolveLinter finds (#890), never by its bare name.
 */
export async function runLinter(
  filePath: string,
  ext: string,
  { paths = new Map(), cwd, relPath }: RunLinterOptions = {},
): Promise<LintFinding[] | LintSkip> {
  const config = LINTER_CONFIG[ext];
  if (!config) return { skipped: `no linter for ${ext || "this file"}` };
  const notInstalled = { skipped: `${config.command} is not installed` };

  const linter = await linterPath(paths, config.command);
  if (linter === null) return notInstalled;

  try {
    const argv = [linter, ...config.args, filePath];
    const result = await runCommand(argv, linterSpawnOptions(cwd));

    // Not installed (#884): runCommand reports a missing binary (spawn
    // ENOENT) as exit 127 instead of rejecting, and 127 is also the shell's
    // "command not found". Skip it so the score does not depend on the host;
    // any other non-zero exit is still reported below.
    if (result.exitCode === 127) return notInstalled;
    if (result.exitCode !== 0) {
      // Parse output based on linter type
      if (ext === ".py") return pythonFindings(filePath, result, relPath);

      // Shellcheck JSON output — shellcheck --format=json1 emits the report
      // on stdout as {"comments": [...]} (the legacy json format is a bare
      // array); runCommand keeps stdout and stderr separate.
      try {
        const parsed: unknown = JSON.parse(result.stdout);
        const issues = Array.isArray(parsed)
          ? parsed
          : (parsed as { comments?: unknown }).comments;
        const findings: LintFinding[] = [];
        if (Array.isArray(issues)) {
          for (const issue of issues) {
            if (issue && typeof issue === "object") {
              const i = issue as Record<string, unknown>;
              findings.push({
                file: filePath,
                line: Number(i.line) || 0,
                severity:
                  i.level === "error" || i.level === "e"
                    ? "error"
                    : i.level === "warning" || i.level === "w"
                      ? "warning"
                      : "info",
                message: (i.message as string) || "Unknown issue",
              });
            }
          }
        }
        // Exit 1 means shellcheck checked the script. Any other failing exit
        // means it did not (2: it could not read it), and its report is then
        // empty: say so rather than call the script clean (#1069).
        return findings.length > 0 || result.exitCode === 1
          ? findings
          : exitedWarning(filePath, result, relPath);
      } catch {
        // If JSON parsing fails, fall back to stderr text
        return exitedWarning(filePath, result, relPath);
      }
    }
    return [];
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") return notInstalled;
    // Installed (resolveLinter found it) but this user cannot run it.
    if (typeof code === "string" && CANNOT_RUN.has(code)) {
      return [
        {
          file: filePath,
          line: 0,
          severity: "warning",
          message: `Linter could not be run: ${code}`,
        },
      ];
    }
    // Anything else (EMFILE, ENOMEM, an asm-internal failure) is about this
    // host or run, not the script: skip without a deduction.
    return {
      skipped: `could not start ${config.command}: ${clip(typeof code === "string" ? code : String(err))}`,
    };
  }
}

/**
 * Check `files` with one python3 process (PY_SYNTAX_CHECK_BATCH) and return
 * the findings of each file it reported, keyed by the file's index.
 * `relPaths` holds each file's path in the skill (see RunLinterOptions).
 *
 * A file is in the map only when stdout holds a complete, valid record for
 * its index, whatever the exit code. A process that did not start, was
 * killed, exited early or printed something else leaves files out, and the
 * caller lints each of those on its own. Only whole lines count (a record
 * cut short by a kill has no newline), and the first record for an index
 * wins.
 */
async function runPythonBatch(
  linter: string,
  files: string[],
  relPaths: string[],
  cwd: string,
): Promise<Map<number, LintFinding[]>> {
  const reported = new Map<number, LintFinding[]>();
  let stdout: string;
  try {
    ({ stdout } = await runCommand(
      [linter, ...PY_FLAGS, PY_SYNTAX_CHECK_BATCH],
      { ...linterSpawnOptions(cwd), input: JSON.stringify(files) },
    ));
  } catch {
    // Not started: no file is reported, so runLinter decides each one.
    return reported;
  }
  for (const line of stdout.split("\n").slice(0, -1)) {
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue; // Not a record: its file, if any, is linted on its own.
    }
    if (record === null || typeof record !== "object") continue;
    const { i, code, stderr } = record as Record<string, unknown>;
    if (
      typeof i !== "number" ||
      !Number.isInteger(i) ||
      i < 0 ||
      i >= files.length ||
      reported.has(i) ||
      typeof code !== "number" ||
      !Number.isInteger(code) ||
      typeof stderr !== "string"
    ) {
      continue;
    }
    reported.set(
      i,
      code === 0
        ? []
        : pythonFindings(
            files[i],
            { exitCode: code, stdout: "", stderr },
            relPaths[i],
          ),
    );
  }
  return reported;
}

/**
 * Run `task` on each of `items`, at most SCRIPT_LINT_CONCURRENCY at a time.
 */
async function forEachPooled<T>(
  items: readonly T[],
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from(
    { length: Math.min(SCRIPT_LINT_CONCURRENCY, items.length) },
    async () => {
      while (next < items.length) await task(items[next++]);
    },
  );
  await Promise.all(workers);
}

let lintCopies = 0;

/**
 * Copy `file`'s bytes, read where the walk found it, into its own folder
 * under `dir` with the same name (linters read the name's extension and
 * shebang only). Returns the copy's path, or null when it was not read.
 * A script the user cannot read becomes an empty copy nobody can read, so
 * the linter reports it as it always did.
 */
async function lintCopy(file: SkillFile, dir: string): Promise<string | null> {
  const bytes = await readSkillFileBytes(file);
  const unreadable = bytes === null && (await isUnreadable(file.fullPath));
  if (bytes === null && !unreadable) return null;
  const folder = join(dir, String(lintCopies++));
  await mkdir(folder);
  const copy = join(folder, file.name);
  await writeFile(copy, bytes ?? "");
  if (unreadable) await chmod(copy, 0o000);
  return copy;
}

/** True when `path` exists but this process may not read it. */
async function isUnreadable(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.R_OK);
    return false;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EACCES" || code === "EPERM";
  }
}

/**
 * Lint executable scripts bundled with a skill.
 *
 * Scans for .sh, .bash, and .py files. Runs shellcheck for shell scripts
 * and an in-memory Python compile (no __pycache__) for Python scripts. When a linter is
 * unavailable the check is marked as "skipped". Only scripts inside the
 * skill folder are linted (#825); `files` is as for `scorePII`.
 *
 * The linter never opens the script by its path (#831): it lints a private
 * copy of the bytes read from the folder the walk was confined to, so a
 * folder swapped for a link after the walk is never read through.
 */
const SCRIPT_LINT_CONCURRENCY = 8;

export async function scoreScriptLint(
  skillPath: string,
  files?: SkillFiles,
): Promise<CategoryResult> {
  const findings: string[] = [];
  const suggestions: string[] = [];
  let score = 10;
  let lintedCount = 0;
  const skips: string[] = [];
  const allFindings: LintFinding[] = [];
  let copies: string | null = null;
  const linterPaths: LinterPaths = new Map();

  const walk = files ?? (await listSkillFiles(skillPath));
  const depthLimited = walk.depthLimited ?? [];

  try {
    const scriptEntries: Array<{ file: SkillFile; ext: string }> = [];
    for (const file of walk.files) {
      const entry = file.name;
      const ext = entry.includes(".") ? "." + entry.split(".").pop() : "";
      if (SCRIPT_EXTENSIONS.has(ext)) scriptEntries.push({ file, ext });
    }

    if (scriptEntries.length > 0) {
      // Absolute even under a relative TMPDIR: the linter runs with `copies`
      // as its cwd (#890), so a relative copy path would not resolve there.
      copies = await mkdtemp(join(resolve(tmpdir()), "asm-lint-"));
      const results: Array<LintFinding[] | LintSkip | null> = new Array(
        scriptEntries.length,
      ).fill(null);
      const dir = copies;
      const lintOne = async (idx: number): Promise<void> => {
        const { file, ext } = scriptEntries[idx];
        const copy = await lintCopy(file, dir);
        // Not read (it changed, or is not a regular file): nothing to lint.
        if (copy === null) return;
        results[idx] = await runLinter(copy, ext, {
          paths: linterPaths,
          cwd: dir,
          relPath: file.relPath,
        });
      };
      // Two or more python scripts share one python3 process (#1052); a
      // file that process gives no record for is linted on its own, as is
      // every script when python3 is not installed (runLinter's skip).
      const pyIdx = scriptEntries.flatMap((e, idx) =>
        e.ext === ".py" ? [idx] : [],
      );
      const python =
        pyIdx.length >= 2 ? await linterPath(linterPaths, "python3") : null;
      const batched = new Set(python === null ? [] : pyIdx);
      const lintBatch = async (linter: string): Promise<void> => {
        const copied: Array<{ idx: number; copy: string }> = [];
        await forEachPooled(pyIdx, async (idx) => {
          const copy = await lintCopy(scriptEntries[idx].file, dir);
          if (copy !== null) copied.push({ idx, copy });
        });
        if (copied.length === 0) return;
        const reported = await runPythonBatch(
          linter,
          copied.map((c) => c.copy),
          copied.map((c) => scriptEntries[c.idx].file.relPath),
          dir,
        );
        const unreported: typeof copied = [];
        copied.forEach((c, i) => {
          const found = reported.get(i);
          if (found) results[c.idx] = found;
          else unreported.push(c);
        });
        await forEachPooled(unreported, async ({ idx, copy }) => {
          results[idx] = await runLinter(copy, ".py", {
            paths: linterPaths,
            cwd: dir,
            relPath: scriptEntries[idx].file.relPath,
          });
        });
      };
      await Promise.all([
        forEachPooled(
          scriptEntries.flatMap((_, idx) => (batched.has(idx) ? [] : [idx])),
          lintOne,
        ),
        python === null ? undefined : lintBatch(python),
      ]);

      for (let i = 0; i < scriptEntries.length; i++) {
        const linterResult = results[i];
        if (linterResult === null) continue;
        const { file, ext } = scriptEntries[i];
        const relPath = file.relPath;
        if (!Array.isArray(linterResult)) {
          skips.push(linterResult.skipped);
          const lang = LINTER_CONFIG[ext]?.language || ext;
          findings.push(
            `[${lang}] ${relPath}: lint skipped — ${linterResult.skipped}`,
          );
        } else {
          lintedCount++;
          allFindings.push(...linterResult);
          for (const f of linterResult) {
            const sev = f.severity.toUpperCase();
            findings.push(
              `[${sev}] ${relPath}:${f.line || "*"} — ${f.message}`,
            );
          }
        }
      }
    }
  } finally {
    if (copies) await rm(copies, { recursive: true, force: true });
  }

  if (lintedCount === 0 && skips.length === 0) {
    findings.push(
      depthLimited.length === 0
        ? "No bundled scripts found to lint."
        : "No bundled scripts found to lint in scanned folders (scan incomplete).",
    );
  } else if (lintedCount === 0) {
    findings.push(
      skips.every((r) => r.endsWith(" is not installed"))
        ? "No script was linted: no linter is installed for these scripts."
        : "No script was linted: see the skipped scripts above.",
    );
  } else if (allFindings.length === 0) {
    findings.push(
      depthLimited.length === 0
        ? `Linted ${lintedCount} script(s) — no issues found.`
        : `Linted ${lintedCount} scanned script(s) — no issues found (scan incomplete).`,
    );
  } else {
    const errors = allFindings.filter((f) => f.severity === "error").length;
    const warnings = allFindings.filter((f) => f.severity === "warning").length;
    score = Math.max(0, 10 - errors * 3 - warnings);
    findings.push(
      `Found ${errors} error(s) and ${warnings} warning(s) across ${lintedCount} script(s).`,
    );
    suggestions.push(
      "Fix lint errors in bundled scripts — quoting issues, undefined variables, and syntax errors can cause runtime failures.",
    );
  }
  if (depthLimited.length > 0) {
    findings.push(formatDepthLimitNote(depthLimited, "scripts"));
  }

  return {
    id: "script-lint",
    name: "Script linting",
    score: Math.max(0, Math.min(10, Math.round(score))),
    max: 10,
    findings,
    suggestions,
  };
}
