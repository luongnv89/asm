// Property test for 2523d17 (#965): the email PII search took quadratic time.
// Documented by findEmails: "The matches line.matchAll(EMAIL_PATTERN)
// returns, in time linear in the line's length".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { EMAIL_PATTERN, findEmails } from "../evaluator-pii-lint";

const SEED = 965;
const piece = fc.constantFrom(
  "a",
  "b",
  "Z",
  "1",
  ".",
  "..",
  "-",
  "+",
  "_",
  "%2F",
  "@",
  "@@",
  " ",
  "x.com",
  ".io",
  "é",
  "(",
  ")",
  "me@x.org",
  "a.b@c.de",
);
const line = fc.array(piece, { maxLength: 30 }).map((p) => p.join(""));
const shape = (m: RegExpExecArray | RegExpMatchArray) => [m.index, m[0]];

describe("findEmails (2523d17, #965)", () => {
  it("agrees with matchAll on the email pattern", () => {
    fc.assert(
      fc.property(line, (text) => {
        expect(findEmails(text).map(shape)).toEqual(
          [...text.matchAll(EMAIL_PATTERN)].map(shape),
        );
      }),
      { seed: SEED, numRuns: 1000 },
    );
  });

  it("reads the reported percent-escape run without a match", () => {
    const text = "](a" + "%2F".repeat(65_536) + "x)";
    const started = Date.now();
    expect(findEmails(text)).toEqual([]);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
