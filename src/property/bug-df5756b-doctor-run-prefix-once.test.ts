// Property test for df5756b: formatDoctorReport printed "Run: Run:" when the fix already had the prefix.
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
const command = fc.stringMatching(/^[a-z][a-z0-9 ./-]{0,24}$/);

describe("doctor fix prefix (df5756b)", () => {
  it("prints a fix that already starts with Run: unchanged", () => {
    fc.assert(
      fc.property(command, status, (cmd, st) => {
        const line = fixLine(`Run: ${cmd}`, st);
        expect(line).toBe(`Run: ${cmd}`);
        expect(line.match(/Run: /g)?.length).toBe(1);
      }),
      { seed: 0xdf5756b },
    );
  });

  it("prefixes a bare command once", () => {
    fc.assert(
      fc.property(command, status, (cmd, st) => {
        expect(fixLine(cmd, st)).toBe(`Run: ${cmd}`);
      }),
      { seed: 0xdf5756b },
    );
  });
});
