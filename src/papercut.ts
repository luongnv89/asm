/**
 * Local friction reports ("papercuts") per skill (#909).
 *
 * `asm papercut add` appends one JSON line per report to
 * `<configDir>/papercuts.jsonl`; `list` and `draft` only read it. Nothing
 * here touches the network, spawns a process or posts anything: `draft`
 * returns Markdown for the user to paste into an issue themselves.
 *
 * Privacy: every saved string goes through {@link scrubPaths}, and a record
 * holds only the keys in {@link PAPERCUT_FIELDS} — no cwd, hostname, user
 * name, install path or prompt text.
 */
import { appendFile, mkdir, readFile } from "fs/promises";
import { realpathSync } from "fs";
import { homedir } from "os";
import { dirname } from "path";
import { randomBytes } from "crypto";
import { getPapercutsPath } from "./config";
import { withFileMutationLock } from "./utils/atomic-file";
import {
  clipText,
  stripControlBytes,
  stripControlBytesLine,
} from "./utils/control-chars";
import { extractOwnerRepo } from "./updater-core";

/** Max length of each free-text field, at save and again at read/render. */
export const PAPERCUT_TEXT_MAX = 2000;
/** Max length of the skill name a report is filed under. */
export const PAPERCUT_SKILL_MAX = 128;
/** Appended where a value was cut to its bound. */
export const PAPERCUT_CLIP_MARKER = "… [truncated]";

/** The documented schema: a record holds these keys and nothing else. */
export const PAPERCUT_FIELDS = [
  "v",
  "id",
  "ts",
  "skill",
  "version",
  "commit",
  "source",
  "tried",
  "expected",
  "happened",
  "fix",
] as const;

export interface PapercutRecord {
  v: 1;
  /** Short random hex id, for referring to one report. */
  id: string;
  /** ISO-8601 time the report was added. */
  ts: string;
  skill: string;
  /** The installed skill's declared version, or null when unknown. */
  version: string | null;
  /** The lock's commitHash for the skill, or null when not tracked. */
  commit: string | null;
  /** The lock's source for the skill (path-scrubbed), or null. */
  source: string | null;
  tried: string;
  expected: string;
  happened: string;
  fix: string | null;
}

export interface PapercutInput {
  skill: string;
  version: string | null;
  commit: string | null;
  source: string | null;
  tried: string;
  expected: string;
  happened: string;
  fix: string | null;
}

export interface PapercutGroup {
  skill: string;
  count: number;
  papercuts: PapercutRecord[];
}

// ─── Path scrubbing ─────────────────────────────────────────────────────────

/** Left boundary: not inside a name or after a separator, except `://` + `/`. */
const LEFT = String.raw`(?:(?<![\w.~/\\-])|(?<=:\/\/))`;
/** What ends a URL: whitespace, a quote, `<`, `>`, a backtick or a comma. */
const URL_END = String.raw`\s"'<>` + "`,";
/** A `://` with a host after it; the lookahead leaves the host unconsumed. */
const URL_MARK = new RegExp(String.raw`:\/\/(?=[^/${URL_END}])`, "g");
const URL_END_CHAR = new RegExp(`[${URL_END}]`, "g");
const SCHEME_CHAR = /[A-Za-z0-9+.-]/;
const LETTER = /[A-Za-z]/;
/** Right boundary: the path ends here (a trailing `.` may end a sentence). */
const RIGHT = String.raw`(?![\w~-]|\.[\w.~-])`;
const USER_NAME = String.raw`[^/\\\s"'<>|:;,()\[\]{}` + "`]+?";
const OTHER_HOMES = [
  new RegExp(String.raw`${LEFT}/(?:Users|home)/${USER_NAME}${RIGHT}`, "g"),
  new RegExp(
    String.raw`${LEFT}[a-z]:[\\/]+Users[\\/]+${USER_NAME}${RIGHT}`,
    "gi",
  ),
];

/**
 * Each URL with a host in `text`, in order, as `[mark, end]`: `mark` is the
 * index of its `://` and `end` that of the first URL_END character after it
 * (or the text length). The scheme before `://` must hold a letter. One
 * pass: a scheme walk stops at the previous `://` or URL end, which are not
 * scheme characters, so a long whitespace-free value stays linear (#939).
 */
function urlSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  URL_MARK.lastIndex = 0;
  for (let match = URL_MARK.exec(text); match; match = URL_MARK.exec(text)) {
    const mark = match.index;
    let scheme = false;
    for (let i = mark - 1; i >= 0 && SCHEME_CHAR.test(text[i]); i--) {
      if (LETTER.test(text[i])) scheme = true;
    }
    if (!scheme) continue;
    URL_END_CHAR.lastIndex = mark + 3;
    const stop = URL_END_CHAR.exec(text);
    const end = stop ? stop.index : text.length;
    spans.push([mark, end]);
    URL_MARK.lastIndex = end;
  }
  return spans;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function trimSeparators(path: string): string {
  return path.replace(/[\\/]+$/, "");
}

/** The current user's home in every spelling asm can see, longest first. */
function currentHomes(): string[] {
  const seeds = [process.env.HOME, process.env.USERPROFILE, homedir()];
  const homes = new Set<string>();
  for (const seed of seeds) {
    if (!seed) continue;
    homes.add(trimSeparators(seed));
    try {
      homes.add(trimSeparators(realpathSync(seed)));
    } catch {
      // A home that does not exist has no other spelling to add.
    }
  }
  // An empty or root "home" would turn every absolute path into "~".
  return [...homes]
    .filter((home) => home.length > 1 && !/^[a-z]:$/i.test(home))
    .sort((a, b) => b.length - a.length);
}

/**
 * `text` with the current home (HOME, USERPROFILE, `os.homedir()` and their
 * real paths) and any other user-home path (`/Users/<n>`, `/home/<n>`,
 * `C:\\Users\\<n>`) that starts a path, not inside a longer one, replaced
 * by `~`. The current home is replaced wherever it appears (glued to a flag
 * as in `-I/home/me`, or inside a longer path) except in the path of a URL,
 * which runs from `scheme://host` to the next whitespace, quote, `<`, `>`,
 * backtick or comma. Other absolute paths (`/tmp`, `/opt`) are left as they
 * are, and another user's home whose name holds a space
 * (`/Users/John Smith`) is only replaced up to the space. `homes` lets a
 * caller resolve the homes once.
 */
export function scrubPaths(text: string, homes = currentHomes()): string {
  let out = text;
  for (const home of homes) {
    const flags = /^[a-z]:[\\/]/i.test(home) ? "gi" : "g";
    const spans = urlSpans(out);
    let next = 0;
    out = out.replace(
      new RegExp(`${escapeRegExp(home)}${RIGHT}`, flags),
      (match: string, offset: number) => {
        while (next < spans.length && spans[next][1] <= offset) next++;
        const span = spans[next];
        // A URL path starts after at least one host character.
        const inUrl = span && offset > span[0] + 3 && offset < span[1];
        return inUrl ? match : "~";
      },
    );
  }
  for (const pattern of OTHER_HOMES) out = out.replace(pattern, "~");
  return out;
}

// ─── Normalisation ──────────────────────────────────────────────────────────

/** The skill key a report is stored and looked up under. */
export function normalizePapercutSkill(
  name: string,
  homes = currentHomes(),
): string {
  return clipText(
    scrubPaths(name.trim(), homes),
    PAPERCUT_SKILL_MAX,
    PAPERCUT_CLIP_MARKER,
  );
}

function boundText(text: string, homes: string[]): string {
  return clipText(
    scrubPaths(text, homes),
    PAPERCUT_TEXT_MAX,
    PAPERCUT_CLIP_MARKER,
  );
}

function boundOptional(text: string | null, homes: string[]): string | null {
  return text === null ? null : boundText(text, homes);
}

/** A complete record from user input: scrubbed, bounded, schema keys only. */
export function buildPapercut(input: PapercutInput): PapercutRecord {
  const homes = currentHomes();
  return {
    v: 1,
    id: randomBytes(4).toString("hex"),
    ts: new Date().toISOString(),
    skill: normalizePapercutSkill(input.skill, homes),
    version: boundOptional(input.version, homes),
    commit: boundOptional(input.commit, homes),
    source: boundOptional(input.source, homes),
    tried: boundText(input.tried, homes),
    expected: boundText(input.expected, homes),
    happened: boundText(input.happened, homes),
    fix: boundOptional(input.fix, homes),
  };
}

// ─── Storage ────────────────────────────────────────────────────────────────

export async function appendPapercut(record: PapercutRecord): Promise<void> {
  const path = getPapercutsPath();
  await withFileMutationLock(path, async () => {
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, JSON.stringify(record) + "\n", {
      encoding: "utf-8",
      mode: 0o600,
    });
  });
}

function optionalString(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

function clipRead(text: string): string {
  return clipText(text, PAPERCUT_TEXT_MAX, PAPERCUT_CLIP_MARKER);
}

/**
 * The record a parsed JSON line holds, with only the schema keys, or null
 * when a key is missing or has the wrong type. The file is hand-editable,
 * so values are bounded again here.
 */
export function parsePapercut(value: unknown): PapercutRecord | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const obj = value as Record<string, unknown>;
  const { v, id, ts, skill, tried, expected, happened } = obj;
  if (v !== 1) return null;
  if (typeof id !== "string" || typeof ts !== "string") return null;
  if (typeof skill !== "string" || skill.length === 0) return null;
  if (
    typeof tried !== "string" ||
    typeof expected !== "string" ||
    typeof happened !== "string"
  ) {
    return null;
  }
  const version = optionalString(obj.version);
  const commit = optionalString(obj.commit);
  const source = optionalString(obj.source);
  const fix = optionalString(obj.fix);
  if (
    version === undefined ||
    commit === undefined ||
    source === undefined ||
    fix === undefined
  ) {
    return null;
  }
  return {
    v: 1,
    id: clipText(id, 64, PAPERCUT_CLIP_MARKER),
    ts: clipText(ts, 64, PAPERCUT_CLIP_MARKER),
    skill: clipText(skill, PAPERCUT_SKILL_MAX, PAPERCUT_CLIP_MARKER),
    version: version === null ? null : clipRead(version),
    commit: commit === null ? null : clipRead(commit),
    source: source === null ? null : clipRead(source),
    tried: clipRead(tried),
    expected: clipRead(expected),
    happened: clipRead(happened),
    fix: fix === null ? null : clipRead(fix),
  };
}

/**
 * Every valid report in the store, newest first (reverse file order, since
 * the file is append-only). Malformed or invalid lines are skipped; a
 * missing file is an empty store.
 */
export async function readPapercuts(): Promise<PapercutRecord[]> {
  let raw: string;
  try {
    raw = await readFile(getPapercutsPath(), "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") return [];
    throw err;
  }
  const records: PapercutRecord[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue; // a torn or hand-broken line must not hide the others
    }
    const record = parsePapercut(parsed);
    if (record) records.push(record);
  }
  return records.reverse();
}

/** Reports grouped by skill, most reported first, then by name. */
export function groupPapercutsBySkill(
  records: PapercutRecord[],
): PapercutGroup[] {
  const groups = new Map<string, PapercutRecord[]>();
  for (const record of records) {
    const list = groups.get(record.skill);
    if (list) list.push(record);
    else groups.set(record.skill, [record]);
  }
  return [...groups]
    .map(([skill, papercuts]) => ({
      skill,
      count: papercuts.length,
      papercuts,
    }))
    .sort((a, b) =>
      b.count !== a.count
        ? b.count - a.count
        : a.skill < b.skill
          ? -1
          : a.skill > b.skill
            ? 1
            : 0,
    );
}

// ─── Draft rendering ────────────────────────────────────────────────────────

const OWNER_REPO_PART = /^[A-Za-z0-9._-]+$/;

/** `owner/repo` when `source` is a GitHub lock source, else null. */
export function papercutRepo(source: string | null): string | null {
  if (source === null) return null;
  const parsed = extractOwnerRepo(source);
  if (!parsed) return null;
  const owner = parsed.owner;
  const repo = parsed.repo.split(":")[0].replace(/\.git$/, "");
  if (!OWNER_REPO_PART.test(owner) || !OWNER_REPO_PART.test(repo)) return null;
  if (owner === "." || owner === ".." || repo === "." || repo === "..") {
    return null;
  }
  return `${owner}/${repo}`;
}

function longestBacktickRun(text: string): number {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) {
    longest = Math.max(longest, run.length);
  }
  return longest;
}

/**
 * One-line value as an inline code span: no control bytes, and a delimiter
 * longer than any backtick run inside, so the value can neither close the
 * span nor be rendered as Markdown or an @mention.
 */
function inlineCode(text: string, max = 200): string {
  const value = clipText(
    stripControlBytesLine(text),
    max,
    PAPERCUT_CLIP_MARKER,
  );
  const fence = "`".repeat(longestBacktickRun(value) + 1);
  const pad = value.startsWith("`") || value.endsWith("`") ? " " : "";
  return `${fence}${pad}${value}${pad}${fence}`;
}

/**
 * Multi-line user text as a fenced block longer than any backtick run it
 * holds, each line stripped of control bytes, so nothing inside is rendered
 * as Markdown, closes the fence or notifies anyone.
 */
function fencedText(text: string): string {
  const lines = clipText(text, PAPERCUT_TEXT_MAX, PAPERCUT_CLIP_MARKER)
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map(stripControlBytes);
  const fence = "`".repeat(
    Math.max(3, longestBacktickRun(lines.join("\n")) + 1),
  );
  return [`${fence}text`, ...lines, fence].join("\n");
}

export interface PapercutDraft {
  skill: string;
  /** `owner/repo` of the skill's GitHub source, or null. */
  repo: string | null;
  title: string;
  body: string;
}

/**
 * A Markdown issue draft for `skill` from its reports (newest first). The
 * environment block uses the newest report's version, commit and source.
 */
export function renderPapercutDraft(
  skill: string,
  records: PapercutRecord[],
  asmVersion: string,
): PapercutDraft {
  const newest = records[0];
  const count = records.length;
  const title = clipText(
    stripControlBytesLine(
      `Papercuts: ${skill} (${count} report${count === 1 ? "" : "s"})`,
    ),
    120,
    PAPERCUT_CLIP_MARKER,
  );
  const none = "unknown";
  const lines: string[] = [
    `<!-- Drafted locally by asm papercut draft; review before filing. -->`,
    "",
    "## Environment",
    "",
    `- Skill: ${inlineCode(skill)}`,
    `- Version: ${newest?.version ? inlineCode(newest.version) : none}`,
    `- Commit: ${newest?.commit ? inlineCode(newest.commit) : none}`,
    `- Source: ${newest?.source ? inlineCode(newest.source) : none}`,
    `- asm: ${inlineCode(asmVersion)}`,
  ];
  records.forEach((record, index) => {
    lines.push(
      "",
      `## Report ${index + 1} (${inlineCode(record.ts, 64)})`,
      "",
      "**Tried**",
      "",
      fencedText(record.tried),
      "",
      "**Expected**",
      "",
      fencedText(record.expected),
      "",
      "**Happened**",
      "",
      fencedText(record.happened),
    );
    if (record.fix !== null) {
      lines.push("", "**What would fix it**", "", fencedText(record.fix));
    }
  });
  return {
    skill,
    repo: papercutRepo(newest?.source ?? null),
    title,
    body: lines.join("\n") + "\n",
  };
}
