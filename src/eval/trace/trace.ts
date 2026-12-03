/**
 * `asm eval trace` (#953): routing and friction from one local agent
 * transcript.
 *
 * The quality score is a static rubric; it never runs a prompt. A
 * transcript is what a real run left behind, so it can say what the agent
 * actually did: which skills it loaded, which of their files it read, how
 * many tool calls failed, and what the run cost. With an eval case
 * (`expected_loads`, #952) each routing constraint becomes its own
 * pass/fail line. Nothing here is scored.
 *
 * Safety (AC3–AC5):
 * - Only the file named is read, through {@link readBoundedFile}: a regular
 *   file under {@link TRACE_MAX_BYTES}, whose real path stays in the folder
 *   the path names (a symlink out of it is refused, never followed).
 * - Every line is parsed before anything is reported: one malformed line, or
 *   a file no adapter recognises, is an error and no report at all.
 * - The report holds counts, tool names, skill names and file paths only.
 *   Prompts, tool output, file contents and commands never leave the
 *   adapter: a command is matched in memory against `expected_loads.avoid`
 *   and only the pattern and a count are reported.
 * - No network, no model call, no write.
 */

import { lstatSync } from "fs";
import { realpath, stat } from "fs/promises";
import { basename, dirname, join, resolve as resolvePath } from "path";
import { readBoundedFile, isPathInside } from "../../utils/fs";
import type { ExpectedLoads } from "../../evaluator-types";
import { claudeCodeAdapter } from "./claude-code-adapter";
import {
  TraceError,
  type TraceEvents,
  type TraceRecord,
  type TraceTokens,
  type TranscriptAdapter,
} from "./types";

export * from "./types";
export type { ExpectedLoads };

/** Largest transcript `asm eval trace` reads: 64 MiB. */
export const TRACE_MAX_BYTES = 64 * 1024 * 1024;

/** Every known format, tried in order. Claude Code first (#953). */
export const TRANSCRIPT_ADAPTERS: readonly TranscriptAdapter[] = [
  claudeCodeAdapter,
];

/** Per-skill routing: how often it loaded and which of its files were read. */
export interface TraceSkillReport {
  name: string;
  loads: number;
  /** The skill's folder, when the transcript names it or a read implies it. */
  dir: string | null;
  /** Folder-relative paths read inside `dir`, in first-read order. */
  filesRead: string[];
}

export interface TraceToolReport {
  name: string;
  calls: number;
  errors: number;
}

/** The report `asm eval trace` prints: counts, names and paths only. */
export interface TraceReport {
  transcript: string;
  format: string;
  turns: number;
  durationMs: number | null;
  startedAt: string | null;
  endedAt: string | null;
  tokens: TraceTokens;
  toolCalls: { total: number; errors: number; byTool: TraceToolReport[] };
  skills: TraceSkillReport[];
}

/** One `expected_loads` constraint and whether the run met it. */
export interface TraceConstraint {
  check:
    | "skill-loaded"
    | "no-other-skill"
    | "skill-not-loaded"
    | "file-read"
    | "avoid";
  /** The skill name, file path or avoid fragment the line is about. */
  target: string;
  passed: boolean;
  /** For `avoid`: tool calls whose command contains the fragment. */
  matches?: number;
}

export interface TraceGrade {
  constraints: TraceConstraint[];
  passed: number;
  failed: number;
}

/** A skill's short name: the part after a plugin namespace (`idd:foo` → `foo`). */
function shortName(name: string): string {
  const i = name.lastIndexOf(":");
  return i === -1 ? name : name.slice(i + 1);
}

/**
 * True when two skill names are the same skill. Both namespaced: compared
 * whole. Otherwise the short names are compared, so `foo` matches
 * `plugin:foo`.
 */
export function sameSkill(a: string, b: string): boolean {
  if (a.includes(":") && b.includes(":")) return a === b;
  return shortName(a) === shortName(b);
}

function formatBytes(n: number): string {
  return n >= 1024 * 1024 ? `${n / (1024 * 1024)} MiB` : `${n / 1024} KiB`;
}

/**
 * Read `path` as a bounded text file, refusing a file over `maxBytes`, a
 * non-regular file, and a symlink whose target leaves the folder `path`
 * names. `what` names the file in the error. Never follows the link out.
 */
export async function readConfinedFile(
  path: string,
  maxBytes: number,
  what: string,
): Promise<string> {
  const abs = resolvePath(path);
  let root: string;
  let real: string;
  try {
    root = await realpath(dirname(abs));
    real = await realpath(abs);
  } catch {
    throw new TraceError(`${what} not found: ${path}`);
  }
  if (!isPathInside(root, real)) {
    throw new TraceError(
      `${what} is a link that leaves its folder; it was not read: ${path}`,
    );
  }
  const info = await stat(real);
  if (!info.isFile()) throw new TraceError(`${what} is not a file: ${path}`);
  if (info.size > maxBytes) {
    throw new TraceError(
      `${what} is larger than the ${formatBytes(maxBytes)} cap; it was not read: ${path}`,
    );
  }
  // Size the read to the file as checked: a file that grew since, or was
  // swapped for a link out of the folder, reads as null.
  const buf = await readBoundedFile(abs, info.size, root);
  if (buf === null) {
    throw new TraceError(
      `${what} changed while it was read, or could not be read: ${path}`,
    );
  }
  return buf.toString("utf-8");
}

/**
 * Parse JSONL text into records. Every non-blank line must be a JSON
 * object; the first that is not stops the parse with its line number.
 */
export function parseJsonl(text: string): TraceRecord[] {
  const records: TraceRecord[] = [];
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lines = body.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!.trim();
    if (raw === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new TraceError(
        `malformed transcript: line ${i + 1} is not valid JSON`,
      );
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new TraceError(
        `malformed transcript: line ${i + 1} is not a JSON object`,
      );
    }
    records.push({ line: i + 1, value: value as Record<string, unknown> });
  }
  if (records.length === 0)
    throw new TraceError("empty transcript: no records");
  return records;
}

/** The adapter that recognises `records`, or a {@link TraceError}. */
export function detectAdapter(
  records: readonly TraceRecord[],
  adapters: readonly TranscriptAdapter[] = TRANSCRIPT_ADAPTERS,
): TranscriptAdapter {
  const adapter = adapters.find((a) => a.detect(records));
  if (!adapter) {
    throw new TraceError(
      `unknown transcript format: no reader recognises it (known: ${adapters.map((a) => a.id).join(", ")})`,
    );
  }
  return adapter;
}

/** `/`-separated, with no trailing separator. */
function slashed(path: string): string {
  return path.split("\\").join("/").replace(/\/+$/, "");
}

/**
 * The folder of skill `name` implied by a read path: the path up to a
 * `skills/<name>/` pair, the layout every agent installs skills in.
 */
function dirFromPath(path: string, name: string): string | null {
  const parts = path.split("/");
  const want = shortName(name);
  for (let i = parts.length - 2; i >= 1; i--) {
    if (parts[i] === want && parts[i - 1] === "skills") {
      return parts.slice(0, i + 1).join("/");
    }
  }
  return null;
}

/** Build the report from the events an adapter extracted. */
export function buildTraceReport(
  transcript: string,
  format: string,
  events: TraceEvents,
  onlySkill: string | null = null,
): TraceReport {
  const byTool = new Map<string, TraceToolReport>();
  for (const call of events.toolCalls) {
    const t = byTool.get(call.name) ?? { name: call.name, calls: 0, errors: 0 };
    t.calls++;
    if (call.isError) t.errors++;
    byTool.set(call.name, t);
  }
  const reads = events.toolCalls
    .map((c) => c.filePath)
    .filter((p): p is string => typeof p === "string")
    .map(slashed);

  const skills: TraceSkillReport[] = [];
  for (const load of events.skillLoads) {
    let s = skills.find((k) => k.name === load.name);
    if (!s) {
      s = { name: load.name, loads: 0, dir: null, filesRead: [] };
      skills.push(s);
    }
    s.loads++;
    if (s.dir === null && load.dir) s.dir = slashed(load.dir);
  }
  if (onlySkill !== null && !skills.some((s) => sameSkill(s.name, onlySkill))) {
    skills.push({ name: onlySkill, loads: 0, dir: null, filesRead: [] });
  }
  for (const s of skills) {
    if (s.dir === null) {
      for (const p of reads) {
        s.dir = dirFromPath(p, s.name);
        if (s.dir) break;
      }
    }
    if (s.dir === null) continue;
    const prefix = `${s.dir}/`;
    for (const p of reads) {
      if (!p.startsWith(prefix)) continue;
      const rel = p.slice(prefix.length);
      if (!s.filesRead.includes(rel)) s.filesRead.push(rel);
    }
  }

  const durationMs =
    events.startedMs !== null && events.endedMs !== null
      ? events.endedMs - events.startedMs
      : null;
  const iso = (ms: number | null) =>
    ms === null ? null : new Date(ms).toISOString();
  return {
    transcript,
    format,
    turns: events.turns,
    durationMs,
    startedAt: iso(events.startedMs),
    endedAt: iso(events.endedMs),
    tokens: { ...events.tokens },
    toolCalls: {
      total: events.toolCalls.length,
      errors: events.toolCalls.filter((c) => c.isError).length,
      byTool: [...byTool.values()].sort(
        (a, b) => b.calls - a.calls || a.name.localeCompare(b.name),
      ),
    },
    skills:
      onlySkill === null
        ? skills
        : skills.filter((s) => sameSkill(s.name, onlySkill)),
  };
}

/** Read, detect and parse `path`, all before anything is reported. */
export async function traceTranscript(
  path: string,
  onlySkill: string | null = null,
): Promise<{ report: TraceReport; events: TraceEvents }> {
  const text = await readConfinedFile(path, TRACE_MAX_BYTES, "transcript");
  const records = parseJsonl(text);
  const adapter = detectAdapter(records);
  const events = adapter.parse(records);
  return {
    report: buildTraceReport(path, adapter.id, events, onlySkill),
    events,
  };
}

/** A folder-relative `expected_loads` path, or null when it leaves the folder. */
function normalizeRel(path: string): string | null {
  const p = path.split("\\").join("/");
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p)) return null;
  const out: string[] = [];
  for (const segment of p.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(segment);
    }
  }
  return out.length === 0 ? null : out.join("/");
}

/**
 * Grade a run against one eval case's `expected_loads`. `subject` is the
 * skill the case is about: `expected_loads.skill` when it names one, else
 * the skill the case's file belongs to. Only the constraints the case
 * declares produce a line; there is no overall score.
 */
export function gradeTrace(
  events: TraceEvents,
  expected: ExpectedLoads,
  subject: string,
): TraceGrade {
  const constraints: TraceConstraint[] = [];
  const loaded = [...new Set(events.skillLoads.map((l) => l.name))];
  const has = (name: string) => loaded.some((l) => sameSkill(l, name));

  if (typeof expected.skill === "string") {
    const want = expected.skill;
    constraints.push({
      check: "skill-loaded",
      target: want,
      passed: has(want),
    });
    constraints.push({
      check: "no-other-skill",
      target: want,
      passed: loaded.every((l) => sameSkill(l, want)),
    });
  } else if (expected.skill === null) {
    constraints.push({
      check: "skill-not-loaded",
      target: subject,
      passed: !has(subject),
    });
  }

  if (expected.files && expected.files.length > 0) {
    const report = buildTraceReport("", "", events, subject);
    const read = new Set(report.skills[0]?.filesRead ?? []);
    for (const file of expected.files) {
      const rel = normalizeRel(file);
      constraints.push({
        check: "file-read",
        target: file,
        passed: rel !== null && read.has(rel),
      });
    }
  }

  for (const fragment of expected.avoid ?? []) {
    if (fragment.trim() === "") continue;
    const matches = events.toolCalls.filter(
      (c) => typeof c.command === "string" && c.command.includes(fragment),
    ).length;
    constraints.push({
      check: "avoid",
      target: fragment,
      passed: matches === 0,
      matches,
    });
  }

  const passed = constraints.filter((c) => c.passed).length;
  return { constraints, passed, failed: constraints.length - passed };
}

/**
 * The skill an eval file belongs to, from its path (#953, #980):
 * `<skill>/evals/evals.json`, `<name>-docs/evals/evals.json` or
 * `meta/<name>/evals/evals.json`. A `<x>-docs` folder that holds a
 * `SKILL.md` is a skill of that name, not a docs folder.
 */
export function skillFromEvalsPath(path: string): string | null {
  const dir = dirname(resolvePath(path));
  if (basename(dir) !== "evals") return null;
  const owner = dirname(dir);
  const name = basename(owner);
  if (!name) return null;
  const docsOf = name.endsWith("-docs") ? name.slice(0, -"-docs".length) : "";
  if (docsOf && !isFileNoFollow(join(owner, "SKILL.md"))) return docsOf;
  return name;
}

/** `path` is a regular file or a link (only `lstat`: nothing is read). */
function isFileNoFollow(path: string): boolean {
  try {
    const st = lstatSync(path);
    return st.isFile() || st.isSymbolicLink();
  } catch {
    return false;
  }
}
