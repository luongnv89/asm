// Property test for 029014d (#785): the licence scorer rejected compound and
// case-varied SPDX expressions. Documented by parseSpdxExpression: the SPDX
// Annex D grammar, operators case-sensitive, identifiers case-insensitive.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { parseSpdxExpression } from "../evaluator-scorers-policy";

const SEED = 785;
const mask = fc.array(fc.boolean(), { minLength: 1, maxLength: 6 });
const id = fc
  .tuple(
    fc.constantFrom("MIT", "Apache-2.0", "ISC", "BSD-3-Clause", "MPL-2.0"),
    mask,
  )
  .map(([name, m]) =>
    [...name]
      .map((c, i) => (m[i % m.length] ? c.toUpperCase() : c.toLowerCase()))
      .join(""),
  );
const { expr } = fc.letrec<{ expr: string }>((tie) => ({
  expr: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    id,
    fc
      .tuple(tie("expr"), fc.constantFrom("AND", "OR"), tie("expr"))
      .map(([a, op, b]) => `${a} ${op} ${b}`),
    tie("expr").map((e) => `(${e})`),
  ),
}));

describe("parseSpdxExpression (029014d, #785)", () => {
  it("accepts every well-formed expression of listed identifiers", () => {
    fc.assert(
      fc.property(expr, (text) => {
        const parsed = parseSpdxExpression(text);
        expect(parsed.ok).toBe(true);
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("rejects an expression that ends in an operator or opens a group it never closes", () => {
    fc.assert(
      fc.property(expr, fc.constantFrom(" OR", " AND", " WITH"), (text, op) => {
        expect(parseSpdxExpression(text + op).ok).toBe(false);
        expect(parseSpdxExpression("(" + text).ok).toBe(false);
      }),
      { seed: SEED },
    );
  });

  it("handles the reported expressions", () => {
    expect(parseSpdxExpression("MIT OR Apache-2.0").ok).toBe(true);
    expect(parseSpdxExpression("(mit AND apache-2.0)").ok).toBe(true);
    expect(parseSpdxExpression("MIT OR").ok).toBe(false);
  });
});
