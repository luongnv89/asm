/**
 * Shared helpers ported from `website/index.html`. Keep behaviour identical
 * so search, sort, filter, and rendering produce the same results as the
 * legacy UI. Where a helper is a pure copy, the comment notes the origin.
 */

// License bucketing — group near-duplicate license strings into canonical
// buckets so the facet pill row stays readable. Display-only transformation;
// raw strings are still shown in the detail view.
export function licenseBucket(raw) {
  if (!raw) return "Unknown";
  const s = String(raw).toLowerCase();
  if (/\bmit\b/.test(s)) return "MIT";
  if (/apache/.test(s)) return "Apache-2.0";
  if (/\bbsd\b/.test(s)) return "BSD";
  if (/\bgpl|gnu general public/.test(s)) return "GPL";
  if (/\bcc[- ]?by|creative commons/.test(s)) return "CC";
  if (/\bcecill\b/.test(s)) return "CeCILL";
  if (/^license$/.test(s.trim())) return "Unknown";
  return "Other";
}

// Tooltip for the "basic checks" badge; the index field stays `verified`.
export const BASIC_CHECKS_TITLE =
  "Passed basic checks: name and description in the frontmatter, at least 20 characters of body text, no known malicious pattern. Not a quality review.";

// Tooltip for the "basic checks failed" badge (#931); `verified: false` also
// covers skills never checked, so it must not claim a pass.
export const BASIC_CHECKS_FAILED_TITLE =
  "Did not pass basic checks: name and description in the frontmatter, at least 20 characters of body text, no known malicious pattern. Not a quality review.";

// Tooltip for the "deprecated" badge (#907).
export const DEPRECATED_TITLE =
  "Deprecated by its author (metadata.deprecated: true in SKILL.md).";

// Replacement installUrl of a deprecated skill (#907), as display text: the
// catalog build already token-checks it, and this strips control and bidi
// characters and clips it again at render. "" when the skill names none.
const CONTROL_CHARS =
  // eslint-disable-next-line no-control-regex
  /[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
export const SUPERSEDED_BY_DISPLAY_MAX = 120;
export function supersededByText(skill) {
  const raw = skill && skill.deprecated === true ? skill.supersededBy : null;
  if (typeof raw !== "string" || raw === "") return "";
  const clean = raw.replace(CONTROL_CHARS, "?");
  return clean.length > SUPERSEDED_BY_DISPLAY_MAX
    ? clean.slice(0, SUPERSEDED_BY_DISPLAY_MAX - 3) + "..."
    : clean;
}

// Source bucketing — derive from owner/verified flag.
export function skillSource(s) {
  if (s.owner === "anthropics") return "official";
  if (s.verified === true) return "verified";
  return "community";
}

// Extract the in-repo relPath from an installUrl formatted as
// `github:owner/repo:relPath`. Returns an empty string when the URL has no
// path segment (top-level SKILL.md in the repo root).
export function skillRelPath(installUrl) {
  if (!installUrl || typeof installUrl !== "string") return "";
  const idx = installUrl.indexOf(":");
  if (idx === -1) return "";
  const rest = installUrl.slice(idx + 1);
  const idx2 = rest.indexOf(":");
  if (idx2 === -1) return "";
  return rest.slice(idx2 + 1);
}

// Format a star count for display: "1200" → "1.2k". Shared across
// SkillListItem, SkillDetail, and Header.
export function formatStars(n) {
  if (typeof n !== "number" || n <= 0) return null;
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "k";
  return String(n);
}

// Format an estimated token count as "~N tokens" / "~1.2k tokens" /
// "~12k tokens". Mirrors src/utils/token-count.ts:formatTokenCount so the
// website + CLI agree.
export function formatTokens(count) {
  if (typeof count !== "number" || !isFinite(count) || count < 0)
    return "~0 tokens";
  if (count < 1000) return "~" + count + " tokens";
  if (count < 10000) {
    const k = (count / 1000).toFixed(1).replace(/\.0$/, "");
    return "~" + k + "k tokens";
  }
  return "~" + Math.round(count / 1000) + "k tokens";
}

// Pick a CSS class suffix for a 0..100 eval score so the badge colour
// reflects quality. Returns "eval-a", "eval-b", ..., "eval-f".
export function evalScoreClass(score) {
  if (typeof score !== "number") return "";
  if (score >= 90) return "eval-a";
  if (score >= 80) return "eval-b";
  if (score >= 65) return "eval-c";
  if (score >= 50) return "eval-d";
  return "eval-f";
}

export function setToCsv(set) {
  return Array.from(set).join(",");
}

export function csvToSet(csv) {
  if (!csv) return new Set();
  return new Set(
    csv
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

// Tokenize a query the same way MiniSearch does (roughly) so the highlight
// matcher finds the same word boundaries the search did.
function tokenizeQuery(query) {
  return query
    .trim()
    .toLowerCase()
    .split(/[\s\-_.,;:()[\]{}"']+/)
    .filter((t) => t.length >= 2);
}

const escapeHtmlEl =
  typeof document !== "undefined" ? document.createElement("span") : null;

// Escape HTML for use in dangerouslySetInnerHTML. Only called by the
// highlighter — normal React text rendering escapes for us automatically.
function escapeHtml(str) {
  if (!escapeHtmlEl) {
    // jsdom-less test environment shouldn't hit this path, but fall back
    // to a manual escape so a unit test doesn't crash.
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }
  escapeHtmlEl.textContent = str || "";
  return escapeHtmlEl.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * Wrap matching tokens in `<mark class="hl">`. Returns an HTML string that
 * must be rendered via `dangerouslySetInnerHTML`. Safe because escapeHtml()
 * is applied before any replacement, so only `<mark>` tags are introduced.
 *
 * Regex compilation is memoized by a stable key derived from the token list
 * so that repeated calls with the same query/terms reuse the compiled RegExp.
 *
 * @param {string} text Plain text to highlight.
 * @param {string} query Raw search query.
 * @param {string[] | null | undefined} terms Optional MiniSearch term list.
 */
const regexCache = new Map();

export function highlightMatches(text, query, terms) {
  const escaped = escapeHtml(text);
  let tokens;
  if (terms && terms.length) {
    tokens = terms
      .map((t) => String(t).toLowerCase())
      .filter((t) => t.length >= 2);
  } else {
    if (!query || !query.trim()) return escaped;
    tokens = tokenizeQuery(query);
  }
  if (!tokens.length) return escaped;
  // Dedupe + sort by length (longest first) so overlapping matches prefer
  // the most specific token, and escape regex metacharacters.
  const uniq = Array.from(new Set(tokens)).sort((a, b) => b.length - a.length);
  const key = uniq.join("|");
  let re = regexCache.get(key);
  if (!re) {
    const pattern = uniq
      .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|");
    re = new RegExp("(" + pattern + ")", "gi");
    regexCache.set(key, re);
  }
  const entitySplitRe = /(&(?:#\d+|#x[a-f0-9]+|[a-z0-9]+);)/gi;
  const entityPartRe = /^&(?:#\d+|#x[a-f0-9]+|[a-z0-9]+);$/i;
  return escaped
    .split(entitySplitRe)
    .map((part) =>
      entityPartRe.test(part)
        ? part
        : part.replace(re, '<mark class="hl">$1</mark>'),
    )
    .join("");
}

// Encode a skill id for safe use in a URL path segment. Slashes, colons,
// and double-colons must survive round-trip through react-router. Kept as a
// wrapper: with decodeSkillId it is the one place the id encoding is chosen.
export function encodeSkillId(id) {
  return encodeURIComponent(id);
}

export function decodeSkillId(encoded) {
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

// Copy a string to the clipboard with a `document.execCommand` fallback
// for ancient browsers / non-secure contexts. Returns a promise that
// resolves regardless of the path used.
export async function copyToClipboard(text) {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to the legacy path
    }
  }
  if (typeof document === "undefined") return false;
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    // ok is already false — no reassignment needed
  }
  document.body.removeChild(ta);
  return ok;
}
