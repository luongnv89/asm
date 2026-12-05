// Property test for 7cba209 (#526): anyFilterActive ignored a non-default
// sort, so "Clear all" never appeared. Documented in anyFilterActive: "when
// sort differs from the search-aware default, the Clear all button should
// appear".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { anyFilterActive, defaultSort } from "../lib/filter-sort.js";

const SEED = 526;
const sort = fc.constantFrom(
  "stars",
  "relevance",
  "name",
  "grade",
  "tokens-asc",
  "tokens-desc",
);
const cleared = (sortMode) => ({
  searchQuery: "",
  activeCategories: new Set(),
  activeRepo: "all",
  activeFacets: { grade: new Set(), license: new Set() },
  sort: sortMode,
});

describe("anyFilterActive and sort (7cba209, #526)", () => {
  it("is active exactly when the sort differs from the default, with no other filter", () => {
    fc.assert(
      fc.property(sort, (mode) => {
        expect(anyFilterActive(cleared(mode))).toBe(mode !== defaultSort(""));
      }),
      { seed: SEED },
    );
  });

  it("uses the search-aware default while a query is typed", () => {
    fc.assert(
      fc.property(sort, fc.stringMatching(/^[a-z]{1,8}$/), (mode, query) => {
        // A query is itself a filter, so the state is active whatever the sort.
        expect(anyFilterActive({ ...cleared(mode), searchQuery: query })).toBe(
          true,
        );
        expect(defaultSort(query)).toBe("relevance");
      }),
      { seed: SEED },
    );
  });
});
