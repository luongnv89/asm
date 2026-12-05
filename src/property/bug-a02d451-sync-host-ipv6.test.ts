// Property test for a02d451 (#974, review item 5): validateHost accepted any
// run of IPv6-looking characters. Documented in validateHost: "A host part
// with a colon must be a real IPv6 literal, not just its characters".
import { isIPv6 } from "net";
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { validateHost } from "../sync";

const SEED = 974;
const hostPart = fc
  .array(fc.constantFrom(..."0123456789abcdefABCDEF:.::".split("")), {
    minLength: 2,
    maxLength: 24,
  })
  .map((chars) => chars.join(""))
  .filter((s) => s.includes(":"));
const host = fc
  .tuple(fc.constantFrom("", "me@", "u_1@"), hostPart, fc.boolean())
  .map(([user, part, brackets]) => ({
    part,
    text: user + (brackets ? `[${part}]` : part),
  }));

describe("sync host with a colon (a02d451, #974)", () => {
  it("is accepted only when the host part is an IPv6 address", () => {
    fc.assert(
      fc.property(host, ({ part, text }) => {
        if (validateHost(text) === null) expect(isIPv6(part)).toBe(true);
      }),
      { seed: SEED, numRuns: 500 },
    );
  });

  it("refuses the reviewed inputs and keeps the valid ones", () => {
    for (const bad of ["[.:.:]", ":::::::", "abc:def:1", "me@1:2:3", "[1:2]"]) {
      expect(validateHost(bad)).not.toBeNull();
    }
    for (const good of ["::", "::ffff:1.2.3.4", "[DEAD::BEEF]", "u@[::1]"]) {
      expect(validateHost(good)).toBeNull();
    }
  });
});
