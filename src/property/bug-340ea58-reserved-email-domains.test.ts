// Property test for 340ea58 (#780): the PII check flagged addresses at
// RFC 2606 / RFC 6761 reserved domains. Documented by isReservedEmailDomain:
// example.com/.org/.net and subdomains, any name under .example, .test,
// .invalid or .localhost, case-insensitive, on whole labels.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { isReservedEmailDomain } from "../evaluator-pii-lint";

const SEED = 780;
const label = fc.stringMatching(/^[a-z0-9]{1,8}$/);
const labels = fc.array(label, { maxLength: 3 });
const reserved = fc.oneof(
  fc
    .tuple(labels, fc.constantFrom("example.com", "example.org", "example.net"))
    .map(([sub, d]) => [...sub, d].join(".")),
  fc
    .tuple(labels, fc.constantFrom("example", "test", "invalid", "localhost"))
    .map(([sub, tld]) => [...sub, tld].join(".")),
);
const realTld = fc.constantFrom("io", "co", "dev", "fr", "com");
const mixCase = (s: string, mask: boolean[]) =>
  [...s].map((c, i) => (mask[i % mask.length] ? c.toUpperCase() : c)).join("");

describe("reserved email domains (340ea58, #780)", () => {
  it("treats every reserved domain as reserved, in any letter case", () => {
    fc.assert(
      fc.property(
        reserved,
        fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
        (domain, mask) => {
          expect(isReservedEmailDomain(domain)).toBe(true);
          expect(isReservedEmailDomain(mixCase(domain, mask))).toBe(true);
        },
      ),
      { seed: SEED },
    );
  });

  it("does not reserve a look-alike that only starts with a reserved name", () => {
    fc.assert(
      fc.property(reserved, label, realTld, (domain, extra, tld) => {
        fc.pre(!["example", "test", "invalid", "localhost"].includes(tld));
        expect(isReservedEmailDomain(`${domain}.${extra}x.${tld}`)).toBe(false);
      }),
      { seed: SEED },
    );
  });

  it("matches the documented examples", () => {
    expect(isReservedEmailDomain("example.com")).toBe(true);
    expect(isReservedEmailDomain("mail.dev.test")).toBe(true);
    expect(isReservedEmailDomain("example.com.evil.io")).toBe(false);
    expect(isReservedEmailDomain("notexample.com")).toBe(false);
    expect(isReservedEmailDomain("example.co")).toBe(false);
  });
});
