import { parse as parseYaml } from "yaml";
import { clipText, stripControlBytesLine } from "./control-chars";

function setFrontmatterValue(
  result: Record<string, string>,
  key: string,
  value: string,
): void {
  Object.defineProperty(result, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function parseDependencyScalar(raw: string): string {
  let parsed: unknown;
  try {
    parsed = parseYaml(raw);
  } catch (err) {
    throw new Error("Invalid dependencies metadata: malformed YAML scalar.", {
      cause: err,
    });
  }
  if (typeof parsed !== "string" || !parsed.trim()) {
    throw new Error(
      "Invalid dependencies metadata: entries must be non-empty scalar strings.",
    );
  }
  return parsed.trim();
}

export function parseFrontmatter(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = content.split("\n");

  let inFrontmatter = false;
  let foundFirst = false;
  let currentKey: string | null = null;
  let currentValue: string[] = [];
  let multilineMode: "none" | "literal" | "folded" = "none";
  let baseIndent = -1;
  let parentKey: string | null = null;

  function flushKey() {
    if (currentKey) {
      const joined = currentValue.join(" ").trim();
      if (joined) setFrontmatterValue(result, currentKey, joined);
      currentKey = null;
      currentValue = [];
      multilineMode = "none";
      baseIndent = -1;
    }
  }

  for (const line of lines) {
    if (line.trim() === "---") {
      if (!foundFirst) {
        foundFirst = true;
        inFrontmatter = true;
        continue;
      } else {
        flushKey();
        break;
      }
    }

    if (!inFrontmatter) continue;

    // Check if this is a continuation line (indented) for a multiline value
    if (multilineMode !== "none" && currentKey) {
      const stripped = line.replace(/^\s*/, "");
      const indent = line.length - stripped.length;

      // Continuation line: must be indented more than the key
      if (indent > 0 && stripped.length > 0) {
        if (baseIndent === -1) baseIndent = indent;
        currentValue.push(stripped);
        continue;
      } else if (stripped.length === 0) {
        // Blank line inside multiline — skip it
        continue;
      } else {
        // Not indented — end of multiline, fall through to parse as new key
        flushKey();
      }
    }

    // Handle nested sub-keys under a parent (one-level nesting with dot notation)
    if (parentKey !== null) {
      if (parentKey === "dependencies" && line.trim().startsWith("#")) {
        continue;
      }
      const listMatch = line.match(/^\s+-\s*(.*?)\s*$/);
      if (listMatch) {
        if (parentKey === "dependencies") {
          const dependencies = Object.hasOwn(result, parentKey)
            ? (JSON.parse(result[parentKey]) as string[])
            : [];
          dependencies.push(parseDependencyScalar(listMatch[1]));
          setFrontmatterValue(result, parentKey, JSON.stringify(dependencies));
          continue;
        }
        const cleaned = listMatch[1].replace(/^["']|["']$/g, "");
        if (cleaned) {
          const existing = Object.hasOwn(result, parentKey)
            ? result[parentKey]
            : undefined;
          setFrontmatterValue(
            result,
            parentKey,
            existing ? `${existing}\n${cleaned}` : cleaned,
          );
        }
        continue;
      }
      if (parentKey === "dependencies" && /^\s+\S/.test(line)) {
        throw new Error(
          "Invalid dependencies metadata: use a sequence of scalar strings, not a nested mapping.",
        );
      }
      const subMatch = line.match(/^\s+(\w[\w-]*):\s*(.*?)\s*$/);
      if (subMatch) {
        const subKey = subMatch[1];
        const rawSubValue = subMatch[2];
        const cleaned = rawSubValue.replace(/^["']|["']$/g, "");
        if (cleaned) {
          setFrontmatterValue(result, `${parentKey}.${subKey}`, cleaned);
        }
        continue;
      }
      // Non-indented or blank line — end of nested block
      if (line.trim().length > 0) {
        parentKey = null;
        // Fall through to parse as top-level key
      } else {
        continue;
      }
    }

    // Try to match a key: value line
    const match = line.match(/^(\w[\w-]*):\s*(.*?)\s*$/);
    if (match) {
      flushKey();
      const key = match[1];
      const rawValue = match[2];

      if (
        key === "dependencies" &&
        ["|", ">", "|+", ">+", "|-", ">-"].includes(rawValue)
      ) {
        throw new Error(
          "Invalid dependencies metadata: block scalars are unsupported; use a YAML sequence or a delimited scalar.",
        );
      }
      if (rawValue === "|" || rawValue === ">") {
        // Multiline block scalar
        currentKey = key;
        currentValue = [];
        multilineMode = rawValue === "|" ? "literal" : "folded";
      } else if (
        rawValue === "|+" ||
        rawValue === ">+" ||
        rawValue === "|-" ||
        rawValue === ">-"
      ) {
        currentKey = key;
        currentValue = [];
        multilineMode = rawValue.startsWith("|") ? "literal" : "folded";
      } else {
        // Single-line value — strip surrounding quotes
        const cleaned = rawValue.replace(/^["']|["']$/g, "");
        if (cleaned) {
          setFrontmatterValue(result, key, cleaned);
        } else {
          // Empty value — treat as parent key for potential nested block
          parentKey = key;
        }
      }
    }
  }

  flushKey();
  return result;
}

export function resolveVersion(fm: Record<string, string>): string {
  return fm["metadata.version"] || fm.version || "0.0.0";
}

/**
 * Tokens: whitespace-delimited runs, also split where `<` or `(` follows text,
 * so `Name<a@b.c>` and `[Alice](mailto:a@b.c)` keep their name part. `[` and
 * `{` do not split, so `a@[1.2.3.4]` and `a{b}@x.com` stay one token.
 */
const CREATOR_TOKEN = /[<(]*[^\s<(]+|[<(]+/g;

/** A double-quoted local part, `@`, and its domain: `"john doe"@x.com`. */
const QUOTED_LOCAL_EMAIL = /"[^"]*"[@\uFF20\uFE6B]\S*/g;

/** Opening wrapper characters ignored when deciding if a token is an email. */
const LEADING_WRAPPERS = /^[<([{`'"*]+/;

/** An `@` (or its fullwidth / small form) with a non-space character before it. */
const AT_AFTER_CHARACTER = /\S[@\uFF20\uFE6B]/;

const WRAPPER_PAIR: Record<string, string> = {
  "<": ">",
  "(": ")",
  "[": "]",
  "{": "}",
  ">": "<",
  ")": "(",
  "]": "[",
  "}": "{",
};

/**
 * A whitespace-delimited token is an email when, past any opening wrapper
 * characters, an `@` has a non-space character before it, or when it carries
 * `mailto:`. Whatever else it contains does not matter: `a@[1.2.3.4]`,
 * `a{b}@x.com` and `Contact:alice@x.org` all count. `@luongnv89`,
 * `(@luongnv89)` and the lone `@` in `Team @ Acme` do not.
 */
function isEmailToken(token: string): boolean {
  return (
    AT_AFTER_CHARACTER.test(token.replace(LEADING_WRAPPERS, "")) ||
    /mailto:/i.test(token)
  );
}

/**
 * Remove an email token but keep what belongs to the text around it: a
 * trailing `,` / `;`, and opening or closing brackets whose partner is
 * outside the token (`(maintainer, a@b.c)` keeps its `)`).
 */
function removeEmailToken(token: string): string {
  let start = 0;
  let end = token.length;
  while (
    start < end &&
    "<([{".includes(token[start]) &&
    !token.slice(start + 1, end).includes(WRAPPER_PAIR[token[start]])
  ) {
    start++;
  }
  while (
    end > start &&
    (",;".includes(token[end - 1]) ||
      (">)]}".includes(token[end - 1]) &&
        !token.slice(start, end - 1).includes(WRAPPER_PAIR[token[end - 1]])))
  ) {
    end--;
  }
  return `${token.slice(0, start)} ${token.slice(end)}`;
}

/** Tidy-ups after removing emails, applied in order until nothing changes. */
const CREATOR_TIDY: Array<[RegExp, string]> = [
  [/<[\s,;]*>|\([\s,;]*\)|\[[\s,;]*\]|\{[\s,;]*\}|`[\s,;]*`/g, " "], // emptied wrappers
  [/([(<[{])[\s,;]+/g, "$1"], // separator right after an opening bracket
  [/[\s,;]+([)>\]}])/g, "$1"], // separator right before a closing bracket
  [/\s+([,;])/g, "$1"], // space before a separator
  [/([,;])(?:\s*[,;])+/g, "$1"], // repeated separators
  [/\s{2,}/g, " "], // doubled spaces
  [/^[\s,;]+|[\s,;]+$/g, ""], // leading or trailing separators
];

/** One creator entry as a display name, with every email token removed. */
function creatorDisplayName(part: string): string {
  let name = part.trim();
  // Unwrap only a matching pair of quotes, so `'quoted' name` keeps both.
  const quoted = name.match(/^(["'])(.*)\1$/s);
  if (quoted) name = quoted[2].trim();
  for (let previous = ""; previous !== name;) {
    previous = name;
    // The quoted part may hold spaces, so remove it before splitting tokens;
    // keep any closer or separator after the domain that belongs outside it.
    name = name.replace(QUOTED_LOCAL_EMAIL, (match) =>
      removeEmailToken(match.slice(match.lastIndexOf('"') + 2)),
    );
    name = name.replace(CREATOR_TOKEN, (token) =>
      isEmailToken(token) ? removeEmailToken(token) : token,
    );
    for (const [pattern, replacement] of CREATOR_TIDY) {
      name = name.replace(pattern, replacement);
    }
  }
  // Nothing meaningful left (only punctuation): drop the entry.
  return /[\p{L}\p{N}]/u.test(name) ? name : "";
}

/** Split a raw creator value into entries: a flow list, else one per line. */
function creatorEntries(value: string): string[] {
  const flow = value.match(/^\[([^[\]]*)\]$/);
  return flow ? flow[1].split(",") : value.split(/\r?\n/);
}

/**
 * Resolve a skill's display creator from the first key that yields one:
 * `metadata.creator`, then `metadata.author` (the skill-creator standard),
 * then the legacy top-level `creator` / `author` keys the evaluator already
 * accepts. The creator is a display name only, so no email address reaches
 * the index or the public catalog: every whitespace-delimited token with an
 * `@` that has a character before it (or `mailto:`) is removed, as is a
 * quoted local part (`"john doe"@x.com`); wrappers left empty and separators
 * are tidied (`Name <user@host>` → `Name`, `Cocoon AI (hi@x.com), ported by
 * B` → `Cocoon AI, ported by B`). A key left with no name falls through to
 * the next one. List values (one entry per line, or a `[a, b]` flow list) are
 * joined with ", ", dropping empty entries. "" when no key yields a name.
 */
export function resolveCreator(fm: Record<string, string>): string {
  for (const key of [
    "metadata.creator",
    "metadata.author",
    "creator",
    "author",
  ]) {
    const creator = creatorEntries((fm[key] || "").trim())
      .map(creatorDisplayName)
      .filter(Boolean)
      .join(", ");
    if (creator) return creator;
  }
  return "";
}

/**
 * Compatibility note: top-level `compatibility` wins, then
 * `metadata.compatibility` (the plugin-directory form). Trimmed; "" when neither.
 */
export function resolveCompatibility(fm: Record<string, string>): string {
  return (
    (fm.compatibility || "").trim() ||
    (fm["metadata.compatibility"] || "").trim()
  );
}

export function resolveAllowedTools(fm: Record<string, string>): string[] {
  const raw = fm["allowed-tools"] || "";
  if (!raw.trim()) return [];
  return raw
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * Optional skill references acquired by a caller only when a run needs them.
 * Entries use the same names and explicit sources accepted by `asm get` and
 * `asm deps acquire`. Two forms are read; the top-level key wins when both
 * exist:
 *
 * - Top-level `dependencies` is strict: it supports only scalar-string YAML
 *   block/flow sequences and legacy comma/whitespace-delimited scalars, and
 *   throws on nested collections and non-string entries.
 * - `metadata.dependencies` is the form the Claude plugin directory accepts
 *   from community plugins: one free-form, comma-separated string. It is
 *   parsed leniently (split on commas only, each entry trimmed and kept as a
 *   string, empty entries dropped) and never throws, so an installed skill's
 *   free-form metadata value cannot break a scan.
 */
export function resolveSkillDependencies(fm: Record<string, string>): string[] {
  if (!fm.dependencies) {
    return dedupeDependencies((fm["metadata.dependencies"] || "").split(","));
  }
  const raw = fm.dependencies.trim();
  if (!raw) return [];

  let entries: string[];
  if (raw.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = parseYaml(raw);
    } catch (err) {
      throw new Error(
        "Invalid dependencies metadata: malformed YAML flow sequence.",
        { cause: err },
      );
    }
    if (
      !Array.isArray(parsed) ||
      parsed.some((entry) => typeof entry !== "string" || !entry.trim())
    ) {
      throw new Error(
        "Invalid dependencies metadata: flow sequences must contain only non-empty strings.",
      );
    }
    entries = parsed;
  } else {
    const tokens: string[] = [];
    let token = "";
    let quote: "'" | '"' | null = null;
    let escaped = false;
    const flush = () => {
      if (token.trim()) tokens.push(token.trim());
      token = "";
    };

    for (let i = 0; i < raw.length; i++) {
      const char = raw[i];
      if (quote) {
        token += char;
        if (escaped) {
          escaped = false;
        } else if (quote === '"' && char === "\\") {
          escaped = true;
        } else if (char === quote) {
          quote = null;
        }
        continue;
      }
      if (char === "'" || char === '"') {
        quote = char;
        token += char;
      } else if (char === "#" && (i === 0 || /\s/.test(raw[i - 1]))) {
        while (i + 1 < raw.length && raw[i + 1] !== "\n") i++;
        flush();
      } else if (char === "," || /\s/.test(char)) {
        flush();
      } else {
        token += char;
      }
    }
    if (quote) {
      throw new Error(
        "Invalid dependencies metadata: unterminated quoted string.",
      );
    }
    flush();
    entries = tokens.map(parseDependencyScalar);
  }

  return dedupeDependencies(entries);
}

/** Trim entries, dropping empty ones and duplicates in first-seen order. */
function dedupeDependencies(entries: string[]): string[] {
  const seen = new Set<string>();
  const dependencies: string[] = [];
  for (const entry of entries) {
    const normalized = entry.trim();
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      dependencies.push(normalized);
    }
  }
  return dependencies;
}

export function resolveTags(fm: Record<string, string>): string[] {
  const raw = (fm.tags || "").trim();
  if (!raw) return [];

  // Support both `tags: cli, testing` and the common inline YAML array form
  // `tags: [cli, testing]`. The frontmatter reader intentionally returns
  // strings, so normalize the lightweight array syntax here.
  const value =
    raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
  return normalizeTags(
    value.split(/[\s,]+/).map((tag) => tag.replace(/^['"]|['"]$/g, "")),
  );
}

const TAG_RE = /^[a-z0-9][a-z0-9_-]*$/;

export function normalizeTag(tag: string): string | null {
  const normalized = tag.trim().toLowerCase();
  if (!normalized || normalized.length > 32) return null;
  if (!TAG_RE.test(normalized)) return null;
  return normalized;
}

export function normalizeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const n = normalizeTag(raw);
    if (n && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

function normalizeFmBool(value: string | undefined): string {
  return (value || "").trim().toLowerCase();
}

function isTruthyFm(value: string | undefined): boolean {
  const v = normalizeFmBool(value);
  return v === "true" || v === "yes" || v === "1";
}

function isFalsyFm(value: string | undefined): boolean {
  const v = normalizeFmBool(value);
  return v === "false" || v === "no" || v === "0";
}

/** Agent Skills: `disable-model-invocation: true` turns off model invocation. Default on. */
export function resolveModelInvocable(fm: Record<string, string>): boolean {
  return !isTruthyFm(fm["disable-model-invocation"]);
}

/** Agent Skills: `user-invocable: false` turns off slash/user invocation. Default on. */
export function resolveUserInvocable(fm: Record<string, string>): boolean {
  if (!("user-invocable" in fm)) return true;
  return !isFalsyFm(fm["user-invocable"]);
}

/**
 * Deprecation signal a skill author sets in frontmatter (#907):
 * `metadata.deprecated: true` and, optionally, `metadata.superseded-by:
 * <installUrl>`. Both keys are absent on a skill that sets neither, so
 * index JSON and `--json` output for such a skill are unchanged.
 */
export interface SkillDeprecation {
  deprecated?: true;
  supersededBy?: string;
}

/** Longest `superseded-by` value accepted; longer values are dropped. */
export const SUPERSEDED_BY_MAX = 512;

/**
 * Display width a replacement is clipped to when printed. A valid value is
 * already at most {@link SUPERSEDED_BY_MAX}; this keeps a line readable.
 */
export const SUPERSEDED_BY_DISPLAY_MAX = 120;

/**
 * The token rule for `superseded-by`: one whitespace-free token in the
 * `github:owner/repo[#ref][:path]` form the index writes as `installUrl`.
 * Owner, repo, ref and path use a narrow character set, so control bytes,
 * quotes, spaces and markup never pass.
 */
const SUPERSEDED_BY_RE =
  /^github:[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}(?:#[A-Za-z0-9._/-]{1,200})?(?::[A-Za-z0-9._/-]{1,300})?$/;

/**
 * True when `value` is a string that passes the `superseded-by` token rule:
 * at most {@link SUPERSEDED_BY_MAX} characters (checked before any regex),
 * the installUrl grammar above, a repo that is not `.` / `..`, and no
 * `.` / `..` or empty ref or path segment.
 */
export function isValidSupersededBy(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > SUPERSEDED_BY_MAX) return false;
  if (!SUPERSEDED_BY_RE.test(value)) return false;
  const rest = value.slice("github:".length);
  const hash = rest.indexOf("#");
  const colon = rest.indexOf(":");
  const repoEnd = hash !== -1 ? hash : colon !== -1 ? colon : rest.length;
  const repo = rest.slice(rest.indexOf("/") + 1, repoEnd);
  if (repo === "." || repo === "..") return false;
  const tails: string[] = [];
  if (hash !== -1) {
    tails.push(rest.slice(hash + 1, colon === -1 ? undefined : colon));
  }
  if (colon !== -1) tails.push(rest.slice(colon + 1));
  return tails.every((tail) =>
    tail.split("/").every((seg) => seg !== "" && seg !== "." && seg !== ".."),
  );
}

/**
 * Read the deprecation signal from parsed frontmatter. Only a literal
 * `true` (any case) deprecates. `superseded-by` is kept only on a
 * deprecated skill and only when it passes {@link isValidSupersededBy};
 * otherwise it is dropped and the skill stays deprecated without one.
 */
export function resolveDeprecation(
  fm: Record<string, string>,
): SkillDeprecation {
  if (normalizeFmBool(fm["metadata.deprecated"]) !== "true") return {};
  const replacement = (fm["metadata.superseded-by"] || "").trim();
  return isValidSupersededBy(replacement)
    ? { deprecated: true, supersededBy: replacement }
    : { deprecated: true };
}

/**
 * The deprecation signal of an already-built record (a `SkillInfo`, an
 * index entry), re-checked: index files are untrusted input, so a
 * `supersededBy` that fails the token rule is dropped here too.
 */
export function readDeprecation(record: {
  deprecated?: unknown;
  supersededBy?: unknown;
}): SkillDeprecation {
  if (record.deprecated !== true) return {};
  return isValidSupersededBy(record.supersededBy)
    ? { deprecated: true, supersededBy: record.supersededBy }
    : { deprecated: true };
}

/**
 * Human label for a deprecation: `deprecated`, or `deprecated → <url>`
 * with the replacement control-stripped and clipped. Render-only.
 */
export function formatDeprecation(dep: SkillDeprecation): string {
  if (!dep.deprecated) return "";
  if (!dep.supersededBy) return "deprecated";
  const shown = clipText(
    stripControlBytesLine(dep.supersededBy),
    SUPERSEDED_BY_DISPLAY_MAX,
  );
  return `deprecated → ${shown}`;
}

export type InvocabilityLabel = "model" | "user" | "both" | "none";

export function formatInvocability(
  modelInvocable?: boolean,
  userInvocable?: boolean,
): InvocabilityLabel {
  const model = modelInvocable !== false;
  const user = userInvocable !== false;
  if (model && user) return "both";
  if (model) return "model";
  if (user) return "user";
  return "none";
}

export function matchesInvocabilityFilters(
  skill: { modelInvocable?: boolean; userInvocable?: boolean },
  filters: { modelInvocable?: boolean; userInvocable?: boolean },
): boolean {
  const model = skill.modelInvocable !== false;
  const user = skill.userInvocable !== false;
  if (filters.modelInvocable && !model) return false;
  if (filters.userInvocable && !user) return false;
  return true;
}
