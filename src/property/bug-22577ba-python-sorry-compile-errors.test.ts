// Property test for 22577ba (#891): python3's one-line compile errors
// ("Sorry: TabError: ... (t.py, line 3)") fell through to the generic
// "Linter exited with code 1" warning. Documented in runLinter: "Any other
// compile error is one line at column 0 (#891), its line number in a trailing
// (<file basename>, line N)" and by the #891 cases in evaluator-pii-lint.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { runLinter } from "../evaluator-pii-lint";

const runCommandMock = vi.hoisted(() => vi.fn());

vi.mock("../utils/spawn", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/spawn")>()),
  runCommand: runCommandMock,
}));

const SEED = 891;
const errorType = fc.constantFrom(
  "IndentationError",
  "TabError",
  "MemoryError",
);
const text = fc
  .array(fc.stringMatching(/^[A-Za-z0-9-]{1,8}$/), {
    minLength: 1,
    maxLength: 6,
  })
  .map((words) => words.join(" "));
const fileName = fc.stringMatching(/^[a-z0-9_]{1,8}\.py$/);
const lineNo = fc.integer({ min: 1, max: 99999 });

// The linter is resolved up front, so no PATH lookup and no real spawn.
function lint(pyFile: string, stderr: string) {
  runCommandMock.mockResolvedValue({ exitCode: 1, stdout: "", stderr });
  return runLinter(pyFile, ".py", {
    paths: new Map([["python3", Promise.resolve("/opt/fake/bin/python3")]]),
  });
}

describe("python3 'Sorry:' compile errors (22577ba, #891)", () => {
  beforeEach(() => {
    runCommandMock.mockReset();
  });

  it("reports a 'Sorry:' line as one error at its line, without the file name", async () => {
    await fc.assert(
      fc.asyncProperty(
        errorType,
        text,
        fileName,
        fc.option(lineNo, { nil: undefined }),
        async (type, message, name, line) => {
          const pyFile = `/tmp/asm-lint-x/0/${name}`;
          const trailer = line === undefined ? "" : ` (${name}, line ${line})`;
          const findings = await lint(
            pyFile,
            `Sorry: ${type}: ${message}${trailer}`,
          );
          expect(findings).toEqual([
            {
              file: pyFile,
              line: line ?? 0,
              severity: "error",
              message: `${type}: ${message}`,
            },
          ]);
        },
      ),
      { seed: SEED },
    );
  });

  it("parses only the first 'Sorry:' line", async () => {
    await fc.assert(
      fc.asyncProperty(
        errorType,
        errorType,
        text,
        text,
        fileName,
        lineNo,
        lineNo,
        async (
          type,
          laterType,
          message,
          laterMessage,
          name,
          line,
          laterLine,
        ) => {
          const pyFile = `/tmp/asm-lint-x/0/${name}`;
          const findings = await lint(
            pyFile,
            `Sorry: ${type}: ${message} (${name}, line ${line})\n` +
              `Sorry: ${laterType}: ${laterMessage} (${name}, line ${laterLine})\n`,
          );
          expect(findings).toEqual([
            {
              file: pyFile,
              line,
              severity: "error",
              message: `${type}: ${message}`,
            },
          ]);
        },
      ),
      { seed: SEED },
    );
  });

  it("parses the reported stderr lines", async () => {
    const cases: [string, string, number, string][] = [
      [
        "tab.py",
        "Sorry: TabError: inconsistent use of tabs and spaces in indentation (tab.py, line 3)",
        3,
        "TabError: inconsistent use of tabs and spaces in indentation",
      ],
      [
        "ind.py",
        "Sorry: IndentationError: unexpected indent (ind.py, line 2)",
        2,
        "IndentationError: unexpected indent",
      ],
      [
        "deep.py",
        "Sorry: MemoryError: Parser stack overflowed - Python source too complex to parse",
        0,
        "MemoryError: Parser stack overflowed - Python source too complex to parse",
      ],
      ["deep.py", "Sorry: MemoryError: ", 0, "MemoryError"],
    ];
    for (const [name, stderr, line, message] of cases) {
      const pyFile = `/tmp/asm-lint-x/0/${name}`;
      expect(await lint(pyFile, stderr)).toEqual([
        { file: pyFile, line, severity: "error", message },
      ]);
    }
  });
});
