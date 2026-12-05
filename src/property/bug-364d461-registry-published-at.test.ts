// Property test for 364d461: validateManifest accepted non-datetime
// published_at values such as "2026". Documented in validateManifest:
// "validate ISO 8601 date-time strictly ... Date.parse() is too lenient".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { validateManifest } from "../registry";

const SEED = 0x364d461;
const errorsFor = (published_at: string) =>
  validateManifest({ published_at }).filter((e) => e.field === "published_at");
const pad = (n: number, width = 2) => String(n).padStart(width, "0");
const dateTime = fc
  .tuple(
    fc.integer({ min: 1970, max: 2099 }),
    fc.integer({ min: 1, max: 12 }),
    fc.integer({ min: 1, max: 28 }),
    fc.integer({ min: 0, max: 23 }),
    fc.integer({ min: 0, max: 59 }),
    fc.integer({ min: 0, max: 59 }),
    fc.constantFrom("", ".0", ".123", ".123456"),
    fc.constantFrom("Z", "+00:00", "-07:00", "+05:30"),
  )
  .map(
    ([y, mo, d, h, mi, s, frac, zone]) =>
      `${pad(y, 4)}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}${frac}${zone}`,
  );

describe("registry published_at (364d461)", () => {
  it("accepts a full date-time with a time zone", () => {
    fc.assert(
      fc.property(dateTime, (value) => {
        expect(errorsFor(value)).toEqual([]);
      }),
      { seed: SEED },
    );
  });

  it("rejects a date-time cut short or without its time zone", () => {
    fc.assert(
      fc.property(
        dateTime,
        fc.constantFrom(4, 7, 10, 13, 16),
        (value, keep) => {
          expect(errorsFor(value.slice(0, keep))).not.toEqual([]);
          expect(
            errorsFor(value.replace(/(Z|[+-]\d{2}:\d{2})$/, "")),
          ).not.toEqual([]);
        },
      ),
      { seed: SEED },
    );
  });

  it("rejects the reported value", () => {
    expect(errorsFor("2026")).not.toEqual([]);
  });
});
