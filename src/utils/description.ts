/**
 * Strip trailing negative-trigger clauses from a skill description before
 * search matching or relevance scoring (issue #998).
 *
 * Skills routinely end their description with a negative-trigger clause
 * ("Don't use for …", "Do not use for …", "Not for …", "Skip for …") that
 * names adjacent domains the skill refuses. Without stripping those clauses,
 * queries for the refused domain falsely match and outrank real skills.
 *
 * Scans forward once in O(n) time and skips matches nested inside parentheses
 * so inline notes like `(plate-based; not for 10X)` do not cut later positive
 * sentences.
 */
const NEGATIVE_CLAUSE_RE =
  /(?:^|[.!?;:,\u2013\u2014]\s+|\s-\s+)(?:don['’]t\s+use\s+(?:for|when|if|on)|do\s+not\s+use\s+(?:for|when|if|on)|not\s+(?:for|intended\s+for|suitable\s+for|meant\s+for)|skip\s+(?:for|when|if)|never\s+(?:use\s+)?for|avoid\s+(?:using\s+)?(?:for|when|on))\b/gi;

export function stripNegativeTriggerClause(description: string): string {
  if (!description) return description;

  NEGATIVE_CLAUSE_RE.lastIndex = 0;
  let parenDepth = 0;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = NEGATIVE_CLAUSE_RE.exec(description)) !== null) {
    const start = match.index;
    for (let i = cursor; i < start; i++) {
      const ch = description.charCodeAt(i);
      if (ch === 40 /* ( */) parenDepth++;
      else if (ch === 41 /* ) */ && parenDepth > 0) parenDepth--;
    }
    cursor = start;

    if (parenDepth === 0) {
      return description.slice(0, start).trimEnd();
    }
  }

  return description;
}
