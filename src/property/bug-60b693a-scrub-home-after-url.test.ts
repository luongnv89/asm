// Property test for 60b693a (#939): a home that followed a URL in the same
// whitespace-free text was left in place. Documented by scrubPaths: the
// current home is replaced wherever it appears "except in the path of a URL,
// which runs from scheme://host to the next whitespace, quote, <, >,
// backtick or comma".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { scrubPaths } from "../papercut";

const SEED = 939;
const HOME = "/var/home/me";
const word = fc.stringMatching(/^[bcdfg0-9]{1,6}$/);
const url = fc
  .tuple(
    fc.constantFrom("https", "http", "ftp", "git+ssh"),
    fc.array(word, { minLength: 1, maxLength: 3 }),
    fc.array(word, { maxLength: 3 }),
  )
  .map(
    ([scheme, host, path]) =>
      `${scheme}://${host.join(".")}${path.map((p) => `/${p}`).join("")}`,
  );
const urlEnd = fc.constantFrom(" ", "\n", '"', "'", "<", ">", "`", ",");
const rest = fc
  .array(word, { maxLength: 3 })
  .map((p) => p.map((s) => `/${s}`).join(""));

describe("scrubPaths around URLs (60b693a, #939)", () => {
  it("replaces a home that follows a URL once the URL has ended", () => {
    fc.assert(
      fc.property(url, urlEnd, rest, (u, end, tail) => {
        expect(scrubPaths(`${u}${end}${HOME}${tail}`, [HOME])).toBe(
          `${u}${end}~${tail}`,
        );
      }),
      { seed: SEED },
    );
  });

  it("keeps a home that is inside a URL path", () => {
    fc.assert(
      fc.property(url, rest, (u, tail) => {
        const text = `${u}${HOME}${tail}`;
        expect(scrubPaths(text, [HOME])).toBe(text);
      }),
      { seed: SEED },
    );
  });

  it("scrubs the reported value", () => {
    expect(
      scrubPaths('{"repo":"https://github.com/o/r","cwd":"/root/proj"}', [
        "/root",
      ]),
    ).toBe('{"repo":"https://github.com/o/r","cwd":"~/proj"}');
  });
});
