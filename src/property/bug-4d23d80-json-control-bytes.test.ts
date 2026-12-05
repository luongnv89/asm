// Property test for 4d23d80 (#833): --json output carried raw DEL, C1 and
// bidi control characters from author data. Documented by stringifyForOutput:
// those characters appear as escapes and "decode to the same values".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { formatAuditReportJSON } from "../auditor";
import type { AuditReport } from "../utils/types";

const SEED = 833;
/** DEL, C1 and the bidi controls JSON.stringify leaves raw. */
function isRawControl(code: number): boolean {
  return (
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x61c ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}
const hasRawControl = (s: string) =>
  [...s].some((ch) => isRawControl(ch.charCodeAt(0)));
const CONTROLS = [
  0x7f, 0x80, 0x85, 0x9f, 0x61c, 0x200e, 0x202e, 0x2066, 0x2069,
].map((code) => String.fromCharCode(code));
const text = fc
  .array(
    fc.constantFrom(
      ...CONTROLS,
      "a",
      "Z",
      "é",
      '"',
      "\\",
      "\n",
      "\t",
      " ",
      "😀",
    ),
    {
      maxLength: 12,
    },
  )
  .map((chars) => chars.join(""));
const report = fc
  .array(
    fc.record({
      key: text,
      reason: fc.constantFrom(
        "same-dirName",
        "same-frontmatterName",
        "same-content",
      ),
      instances: fc.array(
        fc.record({ name: text, description: text, path: text }),
        {
          maxLength: 3,
        },
      ),
    }),
    { maxLength: 3 },
  )
  .map(
    (duplicateGroups) =>
      ({
        scannedAt: "2026-01-01T00:00:00.000Z",
        totalSkills: duplicateGroups.length,
        duplicateGroups,
        totalDuplicateInstances: 0,
      }) as unknown as AuditReport,
  );

describe("audit --json control bytes (4d23d80, #833)", () => {
  it("prints no raw control character and parses back to the same report", () => {
    fc.assert(
      fc.property(report, (r) => {
        const out = formatAuditReportJSON(r);
        expect(hasRawControl(out)).toBe(false);
        expect(JSON.parse(out)).toEqual(r);
      }),
      { seed: SEED },
    );
  });

  it("escapes a right-to-left override and a DEL", () => {
    const key =
      "a" + String.fromCharCode(0x202e) + "b" + String.fromCharCode(0x7f);
    const r = {
      scannedAt: "",
      totalSkills: 1,
      duplicateGroups: [{ key, reason: "same-dirName", instances: [] }],
      totalDuplicateInstances: 0,
    } as unknown as AuditReport;
    const out = formatAuditReportJSON(r);
    expect(out).toContain("a\\" + "u202eb\\" + "u007f");
    expect(JSON.parse(out)).toEqual(r);
  });
});
