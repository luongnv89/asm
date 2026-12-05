/**
 * Strip negative-trigger clauses from a skill description before search
 * matching or relevance scoring (issue #998).
 *
 * Skills routinely include a negative-trigger clause ("Don't use for …",
 * "Do not use for …", "Not for …", "Skip for …") that names adjacent domains
 * the skill refuses. Only clauses starting at supported clause boundaries
 * outside parentheses are stripped; any independent positive sentences that
 * follow a leading or mid-description negative clause are preserved.
 *
 * Runs in O(n) time in a single forward pass.
 */
const NEGATIVE_MARKER_RE =
  /\b(?:don['’]t\s+use\s+(?:for|when|if|on)|do\s+not\s+use\s+(?:for|when|if|on)|not\s+(?:for|intended\s+for|suitable\s+for|meant\s+for)|skip\s+(?:for|when|if)|never\s+(?:use\s+)?for|avoid\s+(?:using\s+)?(?:for|when|on))\b/gi;

const CLAUSE_BOUNDARY_CHARS = new Set([
  ".",
  "!",
  "?",
  ";",
  ":",
  ",",
  "\u2013",
  "\u2014",
]);

const WHITESPACE_CHAR_RE = /\s/;

const NON_TERMINATING_ABBREVS = new Set([
  "e.g.",
  "i.e.",
  "vs.",
  "cf.",
  "approx.",
  "incl.",
  "excl.",
  "esp.",
]);

// Lowercase closed-class words that continue a negative clause after `etc.`
// without starting an independent sentence (unlike lowercase product names
// such as `draw.io` or CLI names such as `asm`).
const ETC_CONTINUATION_WORDS = new Set([
  "and",
  "or",
  "nor",
  "in",
  "on",
  "for",
  "of",
  "to",
  "from",
  "with",
  "without",
  "by",
  "as",
  "at",
]);

function isWhitespace(code: number): boolean {
  return (
    code === 32 ||
    (code >= 9 && code <= 13) ||
    (code >= 0x80 && WHITESPACE_CHAR_RE.test(String.fromCharCode(code)))
  );
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiAlphaNum(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57);
}

function isWordTokenChar(code: number): boolean {
  return (
    isAsciiAlphaNum(code) ||
    code === 46 /* . */ ||
    code === 45 /* - */ ||
    code === 95
  ); /* _ */
}

/**
 * Return true when the period at `dotIndex` belongs to a common mid-clause
 * abbreviation (such as `vs.`, `e.g.`, `i.e.`) rather than ending a sentence.
 */
function isAbbreviationPeriod(text: string, dotIndex: number): boolean {
  let start = dotIndex;
  const minStart = Math.max(0, dotIndex - 8);
  while (start > minStart) {
    const prev = text.charCodeAt(start - 1);
    if (isAsciiLetter(prev) || prev === 46 /* . */) {
      start--;
    } else {
      break;
    }
  }
  if (start === dotIndex) return false;
  if (start > 0 && isAsciiAlphaNum(text.charCodeAt(start - 1))) {
    return false;
  }

  const rawToken = text.slice(start, dotIndex + 1);
  const hasInternalDot = rawToken.indexOf(".") < rawToken.length - 1;
  // All-caps undotted tokens (e.g. `IE.`, `VS.`, `CF.`) are acronyms that end
  // a sentence rather than mid-clause abbreviations.
  if (!hasInternalDot && rawToken === rawToken.toUpperCase()) {
    return false;
  }

  const token = rawToken.toLowerCase();
  if (NON_TERMINATING_ABBREVS.has(token)) {
    return true;
  }
  // Treat `etc.` as mid-sentence only when followed by a lowercase
  // closed-class conjunction/preposition (e.g. `etc. or decks`), so
  // independent sentences starting with capitalized words or lowercase
  // product names (e.g. `etc. draw.io diagrams are supported.`) are kept.
  if (token === "etc.") {
    let next = dotIndex + 1;
    while (next < text.length && isWhitespace(text.charCodeAt(next))) next++;
    let end = next;
    const maxEnd = Math.min(text.length, next + 12);
    while (end < maxEnd && isWordTokenChar(text.charCodeAt(end))) end++;
    if (
      end > next &&
      (end === text.length || !isWordTokenChar(text.charCodeAt(end)))
    ) {
      return ETC_CONTINUATION_WORDS.has(text.slice(next, end));
    }
  }
  return false;
}

/**
 * If `markerStart` begins at a supported clause boundary relative to
 * `segmentStart`, return the index where the kept prefix should end (keeping
 * sentence-ending `.`, `!`, `?` and trimming connector punctuation like `,`,
 * `;`, `:`, `-`, `–`, `—`). Otherwise return `-1`.
 */
function findClauseBoundary(
  text: string,
  markerStart: number,
  segmentStart: number,
): number {
  let p = markerStart;
  while (p > segmentStart && isWhitespace(text.charCodeAt(p - 1))) {
    p--;
  }
  if (p === segmentStart) return segmentStart;
  // Require whitespace between punctuation and the marker so hyphenated words
  // or tokens without spaces are not split.
  if (p === markerStart) return -1;

  const prev = text[p - 1];
  if (CLAUSE_BOUNDARY_CHARS.has(prev)) {
    return prev === "." || prev === "!" || prev === "?" ? p : p - 1;
  }
  if (
    prev === "-" &&
    p - 2 >= segmentStart &&
    isWhitespace(text.charCodeAt(p - 2))
  ) {
    let q = p - 1;
    while (q > segmentStart && isWhitespace(text.charCodeAt(q - 1))) {
      q--;
    }
    return q;
  }
  return -1;
}

/**
 * Scan forward from `markerEnd` to the end of the negative-trigger sentence or
 * colon-introduced bullet list (`Don't use for: - ... . - ... .`).
 */
function findNegativeClauseEnd(text: string, markerEnd: number): number {
  const len = text.length;
  let i = markerEnd;
  while (i < len && isWhitespace(text.charCodeAt(i))) i++;
  let isBulletList = false;
  if (i < len && text[i] === ":") {
    let j = i + 1;
    while (j < len && isWhitespace(text.charCodeAt(j))) j++;
    if (
      j + 1 < len &&
      text[j] === "-" &&
      isWhitespace(text.charCodeAt(j + 1))
    ) {
      isBulletList = true;
    }
  }

  let depth = 0;
  for (let idx = markerEnd; idx < len; idx++) {
    const ch = text.charCodeAt(idx);
    if (ch === 40 /* ( */) {
      depth++;
      continue;
    }
    if (ch === 41 /* ) */) {
      if (depth > 0) depth--;
      continue;
    }
    if (depth !== 0) continue;

    if (ch === 46 /* . */ || ch === 33 /* ! */ || ch === 63 /* ? */) {
      const atEnd = idx + 1 === len;
      if (!atEnd && !isWhitespace(text.charCodeAt(idx + 1))) continue;

      if (ch === 46 && isAbbreviationPeriod(text, idx)) {
        continue;
      }

      let next = idx + 1;
      while (next < len && isWhitespace(text.charCodeAt(next))) next++;
      if (
        isBulletList &&
        next + 1 < len &&
        text[next] === "-" &&
        isWhitespace(text.charCodeAt(next + 1))
      ) {
        continue;
      }
      return next;
    }
  }

  return len;
}

export function stripNegativeTriggerClause(description: string): string {
  if (!description) return description;

  NEGATIVE_MARKER_RE.lastIndex = 0;
  const kept: string[] = [];
  let parenDepth = 0;
  let cursor = 0;
  let segmentStart = 0;
  let strippedAny = false;
  let match: RegExpExecArray | null;

  while ((match = NEGATIVE_MARKER_RE.exec(description)) !== null) {
    const markerStart = match.index;
    for (let i = cursor; i < markerStart; i++) {
      const ch = description.charCodeAt(i);
      if (ch === 40 /* ( */) parenDepth++;
      else if (ch === 41 /* ) */ && parenDepth > 0) parenDepth--;
    }
    cursor = markerStart;

    if (parenDepth !== 0) continue;

    const boundary = findClauseBoundary(description, markerStart, segmentStart);
    if (boundary === -1) continue;

    strippedAny = true;
    const prefix = description.slice(segmentStart, boundary).trim();
    if (prefix) kept.push(prefix);

    const clauseEnd = findNegativeClauseEnd(
      description,
      markerStart + match[0].length,
    );
    segmentStart = clauseEnd;
    cursor = clauseEnd;
    parenDepth = 0;
    NEGATIVE_MARKER_RE.lastIndex = clauseEnd;
  }

  if (!strippedAny) return description;

  const tail = description.slice(segmentStart).trim();
  if (tail) kept.push(tail);
  return kept.join(" ");
}
