// Property test for a1b7a58 (#941): superseded-by accepted "." or ".." as
// the repo segment. Documented by isValidSupersededBy: "a repo that is not
// `.` / `..`, and no `.` / `..` or empty ref or path segment".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { isValidSupersededBy } from "../utils/frontmatter";

const SEED = 941;
const owner = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9-]{0,10}$/);
const segment = fc
  .stringMatching(/^[A-Za-z0-9._-]{1,12}$/)
  .filter((s) => s !== "." && s !== "..");
const tail = fc
  .array(segment, { minLength: 1, maxLength: 3 })
  .map((s) => s.join("/"));
const suffix = fc
  .tuple(
    fc.option(tail, { nil: undefined }),
    fc.option(tail, { nil: undefined }),
  )
  .map(([ref, path]) => (ref ? `#${ref}` : "") + (path ? `:${path}` : ""));

describe("superseded-by repo segment (a1b7a58, #941)", () => {
  it("never accepts a repo segment of . or ..", () => {
    fc.assert(
      fc.property(
        owner,
        fc.constantFrom(".", ".."),
        suffix,
        (o, repo, rest) => {
          expect(isValidSupersededBy(`github:${o}/${repo}${rest}`)).toBe(false);
        },
      ),
      { seed: SEED },
    );
  });

  it("still accepts every well-formed token", () => {
    fc.assert(
      fc.property(owner, segment, suffix, (o, repo, rest) => {
        expect(isValidSupersededBy(`github:${o}/${repo}${rest}`)).toBe(true);
      }),
      { seed: SEED },
    );
  });

  it("rejects the reported inputs", () => {
    expect(isValidSupersededBy("github:owner/.")).toBe(false);
    expect(isValidSupersededBy("github:owner/..")).toBe(false);
    expect(isValidSupersededBy("github:owner/..#main:skills/x")).toBe(false);
  });
});
