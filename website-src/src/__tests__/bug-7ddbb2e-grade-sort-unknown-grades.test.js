// Property test for 7ddbb2e (#186): the grade sort ranked a grade outside A-F
// as undefined, so the comparator returned NaN and the order depended on the
// input order. The commit message documents the fix: "treat unknown grades as
// rank 99 (last) instead of relying on undefined-arithmetic NaN, which would
// have produced non-deterministic ordering".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { applyFilters } from "../lib/filter-sort.js";

const SEED = 186;
const RANK = { A: 0, B: 1, C: 2, D: 3, F: 4 };
const KNOWN = Object.keys(RANK);
// Grades the catalog does not define. A fixed list on purpose: only plain
// labels, as an index entry could carry.
const UNKNOWN = ["E", "S", "A+", "a", "?", ""];

const state = () => ({
  searchQuery: "",
  activeCategories: new Set(),
  activeRepo: "all",
  activeFacets: {
    license: new Set(),
    grade: new Set(),
    source: new Set(),
    usesTools: new Set(),
    author: new Set(),
    tags: new Set(),
  },
  sort: "grade",
});

const row = fc.record({
  name: fc.stringMatching(/^[a-z]{1,6}$/),
  featured: fc.boolean(),
  evalSummary: fc.option(
    fc.record({
      grade: fc.constantFrom(...KNOWN, ...UNKNOWN),
      overallScore: fc.integer({ min: 0, max: 100 }),
    }),
    { nil: undefined },
  ),
});
const toSkill = (r) => ({
  id: r.name,
  name: r.name,
  description: "",
  owner: "anon",
  repo: "repo",
  categories: ["general"],
  license: "",
  featured: r.featured,
  evalSummary: r.evalSummary,
});
// A list of rows with distinct names, and the same rows in another order.
const rowsAndShuffle = fc
  .uniqueArray(row, { selector: (r) => r.name, minLength: 2, maxLength: 12 })
  .chain((rows) =>
    fc.tuple(
      fc.constant(rows),
      fc.shuffledSubarray(rows, { minLength: rows.length }),
    ),
  );

const gradeRank = (s) =>
  s.evalSummary && KNOWN.includes(s.evalSummary.grade)
    ? RANK[s.evalSummary.grade]
    : 99;
// The documented order: featured first, then grade A-F with unknown and
// unscored last, then higher score, then name.
const key = (s) => [
  s.featured ? 0 : 1,
  gradeRank(s),
  s.evalSummary ? -s.evalSummary.overallScore : 1,
];
const byDocumentedOrder = (a, b) => {
  const ka = key(a);
  const kb = key(b);
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i]) return ka[i] - kb[i];
  }
  return a.name.localeCompare(b.name);
};
const ids = (list) => list.map((s) => s.id);

describe("grade sort with unknown grades (7ddbb2e, #186)", () => {
  it("gives the same order whatever order the rows arrive in", () => {
    fc.assert(
      fc.property(rowsAndShuffle, ([rows, shuffled]) => {
        const a = applyFilters(rows.map(toSkill), state());
        const b = applyFilters(shuffled.map(toSkill), state());
        expect(ids(b)).toEqual(ids(a));
        expect(a).toHaveLength(rows.length);
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("puts every unknown or missing grade after A-F, within the featured and the other rows", () => {
    fc.assert(
      fc.property(rowsAndShuffle, ([, shuffled]) => {
        const skills = shuffled.map(toSkill);
        const out = applyFilters(skills, state());
        expect(ids(out)).toEqual(ids(skills.slice().sort(byDocumentedOrder)));
        for (const featured of [true, false]) {
          const ranks = out
            .filter((s) => s.featured === featured)
            .map(gradeRank);
          expect(ranks).toEqual(ranks.slice().sort((x, y) => x - y));
        }
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("orders the reported mix of known and unknown grades the same way from both ends", () => {
    const rows = [
      {
        name: "x",
        featured: false,
        evalSummary: { grade: "E", overallScore: 50 },
      },
      {
        name: "a",
        featured: false,
        evalSummary: { grade: "A", overallScore: 90 },
      },
      { name: "m", featured: false, evalSummary: undefined },
      {
        name: "b",
        featured: false,
        evalSummary: { grade: "F", overallScore: 10 },
      },
    ].map(toSkill);
    const expected = ["a", "b", "x", "m"];
    expect(ids(applyFilters(rows, state()))).toEqual(expected);
    expect(ids(applyFilters(rows.slice().reverse(), state()))).toEqual(
      expected,
    );
  });
});
