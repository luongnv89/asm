import { licenseBucket, skillSource } from "./utils.js";

/**
 * Facet definitions — ported from `website/index.html`. Each facet is a
 * multi-select ANY-match filter. Display order is curated; values not in
 * `order` are appended at the end of a group.
 */
export const FACET_DEFS = [
  {
    key: "source",
    label: "Source",
    order: ["official", "verified", "community"],
    display: { verified: "basic checks" },
  },
  { key: "grade", label: "Grade", order: ["A", "B", "C", "D", "F"] },
  {
    key: "license",
    label: "License",
    order: [
      "MIT",
      "Apache-2.0",
      "BSD",
      "GPL",
      "CC",
      "CeCILL",
      "Other",
      "Unknown",
    ],
  },
  {
    key: "usesTools",
    label: "Tools",
    order: ["yes", "no"],
    display: { yes: "uses tools", no: "no tools" },
  },
  {
    key: "author",
    label: "Author",
    order: [],
  },
];

export function emptyFacetState() {
  return {
    license: new Set(),
    grade: new Set(),
    source: new Set(),
    usesTools: new Set(),
    author: new Set(),
    tags: new Set(),
  };
}

export function computeFacetCounts(skills) {
  const out = {
    license: {},
    grade: {},
    source: {},
    usesTools: { yes: 0, no: 0 },
    author: {},
    tags: {},
  };
  for (const s of skills) {
    const lb = licenseBucket(s.license);
    out.license[lb] = (out.license[lb] || 0) + 1;
    if (s.evalSummary && s.evalSummary.grade) {
      out.grade[s.evalSummary.grade] =
        (out.grade[s.evalSummary.grade] || 0) + 1;
    }
    const src = skillSource(s);
    out.source[src] = (out.source[src] || 0) + 1;
    const yes =
      s.hasTools === true || !!(s.allowedTools && s.allowedTools.length > 0);
    out.usesTools[yes ? "yes" : "no"]++;
    // Author facet — bucket by owner
    if (s.owner) {
      out.author[s.owner] = (out.author[s.owner] || 0) + 1;
    }
    const skillTags = new Set(
      (Array.isArray(s.tags) ? s.tags : [])
        .filter((tag) => typeof tag === "string")
        .map((tag) => tag.trim().toLowerCase())
        .filter(Boolean),
    );
    for (const tag of skillTags) {
      out.tags[tag] = (out.tags[tag] || 0) + 1;
    }
  }
  return out;
}
