// Property test for 61aae77 (#884, PR #888): a linter that is not installed
// (runCommand's exit 127, "spawn shellcheck ENOENT") cost every script a
// point. Documented by runLinter's doc comment (not installed means skipped)
// and by exitedWarning: a non-zero exit without output we could parse is
// "reported, never counted as clean".
import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { runLinter } from "../evaluator-pii-lint";

const runCommandMock = vi.hoisted(() => vi.fn());

vi.mock("../utils/spawn", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/spawn")>()),
  runCommand: runCommandMock,
}));

const SEED = 884;
const ext = fc.constantFrom(".sh", ".bash", ".py");
const commandOf = (e: string): string =>
  e === ".py" ? "python3" : "shellcheck";
const scriptName = fc.stringMatching(/^[a-z][a-z0-9_-]{0,8}$/);
// Never JSON (shellcheck's report) and never a python error line.
const noise = fc.oneof(
  fc.constant(""),
  fc.stringMatching(/^linter said [a-z ]{0,30}$/),
);
// Any failing exit code but 127: a status, or -1 for a signal.
const failingExit = fc
  .oneof(fc.integer({ min: 1, max: 255 }), fc.constant(-1))
  .filter((code: number) => code !== 127);

function installed(e: string): {
  paths: Map<string, Promise<string | null>>;
} {
  const command = commandOf(e);
  return {
    paths: new Map<string, Promise<string | null>>([
      [command, Promise.resolve(`/opt/asm-prop/bin/${command}`)],
    ]),
  };
}

describe("runLinter when the linter is missing or fails (61aae77, #884)", () => {
  beforeEach(() => {
    runCommandMock.mockReset();
  });

  it("skips, with no finding, when the spawn reports exit 127", async () => {
    await fc.assert(
      fc.asyncProperty(
        ext,
        scriptName,
        noise,
        noise,
        async (e: string, name: string, stdout: string, stderr: string) => {
          runCommandMock.mockResolvedValue({ exitCode: 127, stdout, stderr });
          expect(
            await runLinter(`/tmp/asm-prop-884/${name}${e}`, e, installed(e)),
          ).toEqual({ skipped: `${commandOf(e)} is not installed` });
        },
      ),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("skips when the spawn rejects with ENOENT or nothing resolves", async () => {
    await fc.assert(
      fc.asyncProperty(
        ext,
        scriptName,
        fc.boolean(),
        async (e: string, name: string, unresolved: boolean) => {
          runCommandMock.mockReset();
          runCommandMock.mockRejectedValue(
            Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }),
          );
          const options = unresolved
            ? {
                paths: new Map<string, Promise<string | null>>([
                  [commandOf(e), Promise.resolve(null)],
                ]),
              }
            : installed(e);
          expect(
            await runLinter(`/tmp/asm-prop-884/${name}${e}`, e, options),
          ).toEqual({ skipped: `${commandOf(e)} is not installed` });
          if (unresolved) expect(runCommandMock).not.toHaveBeenCalled();
        },
      ),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("never calls any other failing exit clean: one warning names the code", async () => {
    await fc.assert(
      fc.asyncProperty(
        ext,
        scriptName,
        failingExit,
        noise,
        noise,
        async (
          e: string,
          name: string,
          exitCode: number,
          stdout: string,
          stderr: string,
        ) => {
          const file = `/tmp/asm-prop-884/${name}${e}`;
          runCommandMock.mockResolvedValue({ exitCode, stdout, stderr });
          expect(await runLinter(file, e, installed(e))).toEqual([
            {
              file,
              line: 0,
              severity: "warning",
              message: `Linter exited with code ${exitCode}: ${stderr || stdout}`,
            },
          ]);
        },
      ),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("skips the issue's case: shellcheck missing, 'spawn shellcheck ENOENT'", async () => {
    runCommandMock.mockResolvedValue({
      exitCode: 127,
      stdout: "",
      stderr: "spawn shellcheck ENOENT",
    });
    expect(
      await runLinter("/tmp/asm-prop-884/wait.sh", ".sh", installed(".sh")),
    ).toEqual({ skipped: "shellcheck is not installed" });
  });
});
