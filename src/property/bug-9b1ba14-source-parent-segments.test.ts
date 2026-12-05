// Property test for 9b1ba14 (#426): a ".." hidden in a remote ref or subpath
// escaped the temp clone. Documented by assertNoParentSegments: both the
// parsed subpath and the ref are checked for a ".." path segment.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { assertNoParentSegments } from "../installer-core";

const SEED = 426;
const safeSegment = fc
  .stringMatching(/^[A-Za-z0-9._-]{1,8}$/)
  .filter((s) => s !== "..");
const sep = fc.constantFrom("/", "\\");
const safePath = fc
  .tuple(fc.array(safeSegment, { minLength: 1, maxLength: 4 }), sep)
  .map(([segs, s]) => segs.join(s));
const escapingPath = fc
  .tuple(
    fc.array(safeSegment, { maxLength: 3 }),
    fc.array(safeSegment, { maxLength: 3 }),
    sep,
  )
  .map(([before, after, s]) => [...before, "..", ...after].join(s));
const maybe = <T>(arb: fc.Arbitrary<T>) => fc.option(arb, { nil: null });

describe("parent segments in a source (9b1ba14, #426)", () => {
  it("throws when the ref or the subpath holds a .. segment", () => {
    fc.assert(
      fc.property(
        escapingPath,
        maybe(safePath),
        fc.boolean(),
        (bad, other, inRef) => {
          const source = inRef
            ? { ref: bad, subpath: other }
            : { ref: other, subpath: bad };
          expect(() => assertNoParentSegments(source, "input")).toThrow(
            /escapes the repository/,
          );
        },
      ),
      { seed: SEED },
    );
  });

  it("accepts a ref and subpath with no .. segment", () => {
    fc.assert(
      fc.property(maybe(safePath), maybe(safePath), (ref, subpath) => {
        expect(() =>
          assertNoParentSegments({ ref, subpath }, "input"),
        ).not.toThrow();
      }),
      { seed: SEED },
    );
  });

  it("refuses the reported form", () => {
    expect(() =>
      assertNoParentSegments(
        { ref: "main/../../x", subpath: null },
        "github:o/r#main/../../x",
      ),
    ).toThrow();
  });
});
