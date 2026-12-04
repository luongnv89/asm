// Property test for 1e1f87c: formatDoctorReport put a misleading "Run:" before fixes that are not commands.
// Documented by formatDoctorReport and src/doctor.test.ts: a fix that is a
// command is shown after "Run:", any other fix after "Fix:", and the prefix
// is never doubled.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { formatDoctorReport, type DoctorReport } from "../doctor";

const report = (fix: string, status: "warn" | "fail"): DoctorReport => ({
  checks: [{ name: "Check", status, message: "m", fix }],
  passed: 0,
  warnings: status === "warn" ? 1 : 0,
  failures: status === "fail" ? 1 : 0,
});
const fixLine = (fix: string, status: "warn" | "fail") =>
  formatDoctorReport(report(fix, status))
    .split("\n")
    .filter((l) => l.startsWith("      "))[0]
    .replace(/^\s+\S+\s/, "");
const status = fc.constantFrom("warn", "fail") as fc.Arbitrary<"warn" | "fail">;
const sentence = fc
  .tuple(
    fc.constantFrom("Install", "Upgrade", "Check", "Set", "Free"),
    fc.stringMatching(/^[a-z ]{0,20}$/),
  )
  .map(([verb, rest]) => `${verb} ${rest}`.trim());
const command = fc.stringMatching(/^[a-z/~][a-z0-9 ./-]{0,24}$/);

describe("doctor fix label (1e1f87c)", () => {
  it("labels a sentence Fix: and a command Run:", () => {
    fc.assert(
      fc.property(sentence, command, status, (text, cmd, st) => {
        expect(fixLine(text, st)).toBe(`Fix: ${text}`);
        expect(fixLine(cmd, st)).toBe(`Run: ${cmd}`);
      }),
      { seed: 0x1e1f87c },
    );
  });

  it("shows no fix line for a passing check", () => {
    const text = formatDoctorReport({
      checks: [
        { name: "Check", status: "pass", message: "m", fix: "Install git" },
      ],
      passed: 1,
      warnings: 0,
      failures: 0,
    });
    expect(text).not.toContain("Install git");
  });
});
