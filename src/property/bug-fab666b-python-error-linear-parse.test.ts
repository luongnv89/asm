// Property test for fab666b (#967/#968): Python compile-error parsing used
// regexes whose trailing `\s*(.*)$` / `\s*(.+)$` backtracked quadratically on
// a long whitespace run followed by a line terminator `.` cannot consume. The
// parser must preserve exact line/message extraction while handling those
// adversarial lines in linear time.
import { describe, expect, test, vi } from "vitest";
import fc from "fast-check";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { runLinter } from "../evaluator-pii-lint";

const runCommandMock = vi.hoisted(() => vi.fn());

vi.mock("../utils/spawn", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/spawn")>()),
  runCommand: runCommandMock,
}));

const SEED = 968001;
const NUM_RUNS = 50;
const PY_FILE = "/tmp/asm-lint-prop/error.py";

type LintFindings = Exclude<
  Awaited<ReturnType<typeof runLinter>>,
  { skipped: string }
>;

/** Put an executable python3 placeholder on PATH; runCommand itself is mocked. */
async function withPython3OnPath<T>(fn: () => Promise<T>): Promise<T> {
  const base = await mkdtemp(join(tmpdir(), "asm-prop-fab666b-"));
  try {
    const bin = join(base, "bin");
    await mkdir(bin, { recursive: true });
    const python = join(bin, "python3");
    await writeFile(python, "#!/bin/sh\nexit 0\n");
    await chmod(python, 0o755);
    vi.stubEnv("PATH", bin);
    return await fn();
  } finally {
    vi.unstubAllEnvs();
    await rm(base, { recursive: true, force: true });
  }
}

function mockPythonStderr(stderr: string): void {
  runCommandMock.mockResolvedValue({ exitCode: 1, stdout: "", stderr });
}

async function findingsFor(stderr: string): Promise<LintFindings> {
  mockPythonStderr(stderr);
  const result = await runLinter(PY_FILE, ".py");
  if (!Array.isArray(result)) {
    throw new Error(`python3 placeholder was not resolved: ${result.skipped}`);
  }
  return result;
}

const leadingWhitespace = fc.stringMatching(/^[ \t]{0,8}$/);
const errorMessage = fc.stringMatching(
  /^[A-Za-z][A-Za-z0-9._'()-]{0,20}(?: [A-Za-z0-9._'()-]{1,10}){0,2}$/,
);

describe("python compile-error parsing is accurate and linear (fab666b, #968)", () => {
  test("located Python error lines preserve line number, class, and message", async () => {
    await withPython3OnPath(async () => {
      runCommandMock.mockReset();
      const locatedError = fc.record({
        lineNo: fc.integer({ min: 1, max: 99999 }),
        errorClass: fc.constantFrom(
          "SyntaxError",
          "IndentationError",
          "TabError",
          "ValueError",
        ),
        message: errorMessage,
        leading: leadingWhitespace,
      });

      await fc.assert(
        fc.asyncProperty(locatedError, async (error) => {
          // CPython reports TabError in its one-line "Sorry:" form; the other
          // classes use traceback lines. Both forms must keep the exact line.
          const stderr =
            error.errorClass === "TabError"
              ? `Sorry: TabError: ${error.message} (error.py, line ${error.lineNo})\n`
              : `  File "${PY_FILE}", line ${error.lineNo}\n` +
                "    invalid python source\n" +
                "           ^\n" +
                `${error.leading}${error.errorClass}: ${error.message}\n`;

          expect(await findingsFor(stderr)).toEqual([
            {
              file: PY_FILE,
              line: error.lineNo,
              severity: "error",
              message: `${error.errorClass}: ${error.message}`,
            },
          ]);
        }),
        { seed: SEED, numRuns: NUM_RUNS },
      );
    });
  });

  test("adversarial whitespace plus line terminators stays fast and produces no bogus location", async () => {
    await withPython3OnPath(async () => {
      runCommandMock.mockReset();
      const adversarial = fc.record({
        prefix: fc.constantFrom("", "Sorry: TabError:"),
        whitespace: fc.constantFrom(" ", "\t"),
        length: fc.integer({ min: 20_000, max: 50_000 }),
        terminator: fc.constantFrom("\r", "\n"),
      });

      await fc.assert(
        fc.asyncProperty(adversarial, async (input) => {
          // A non-whitespace payload before the terminator is the quadratic
          // case: the old greedy whitespace match tried every way to leave a
          // suffix that `.` could consume, then failed on the terminator.
          const stderr =
            input.prefix +
            input.whitespace.repeat(input.length) +
            "x" +
            input.terminator +
            "\n";

          const started = performance.now();
          const findings = await findingsFor(stderr);
          const elapsed = performance.now() - started;

          expect(elapsed).toBeLessThan(500);
          expect(findings.length).toBeLessThanOrEqual(1);
          for (const finding of findings) {
            expect(finding.line).toBe(0);
            if (finding.severity === "error") {
              // A line-feed terminates the stderr line before the parser sees
              // it, so the payload is a valid one-character message there. Any
              // structured result must be exactly the type/message present.
              expect(input.prefix).toBe("Sorry: TabError:");
              expect(input.terminator).toBe("\n");
              expect(finding.message).toBe("TabError: x");
            } else {
              expect(finding.message).toMatch(/^Linter exited with code 1: /);
            }
          }
        }),
        { seed: SEED, numRuns: NUM_RUNS },
      );
    });
  });

  test("explicit payload: 50,000 spaces followed by a newline remains bounded", async () => {
    await withPython3OnPath(async () => {
      runCommandMock.mockReset();
      for (const prefix of ["", "Sorry: TabError:"]) {
        const stderr = `${prefix}${" ".repeat(50_000)}\n`;
        const started = performance.now();
        const findings = await findingsFor(stderr);
        const elapsed = performance.now() - started;

        expect(elapsed).toBeLessThan(500);
        expect(findings.length).toBeLessThanOrEqual(1);
        expect(findings.every((finding) => finding.line === 0)).toBe(true);
      }
    });
  });

  test("real backtracking trigger: 50,000 spaces, payload, and an embedded carriage return", async () => {
    await withPython3OnPath(async () => {
      runCommandMock.mockReset();
      const stderr = `Sorry: TabError:${" ".repeat(50_000)}x\r\n`;

      const started = performance.now();
      const findings = await findingsFor(stderr);
      const elapsed = performance.now() - started;

      expect(elapsed).toBeLessThan(500);
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        file: PY_FILE,
        line: 0,
        severity: "warning",
      });
      expect(findings[0].message).toMatch(/^Linter exited with code 1: /);
    });
  });
});
