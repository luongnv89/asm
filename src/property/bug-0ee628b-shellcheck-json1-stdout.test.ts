// Property test for 0ee628b (#663, PR #688): runLinter parsed stderr for
// shellcheck's json1 report, which shellcheck writes to stdout, so every
// finding collapsed into one "Linter exited with code" warning. Documented
// by the comment in runLinter ("emits the report on stdout as
// {"comments": [...]} (the legacy json format is a bare array)") and the #663 test.
import { chmod, mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import fc from "fast-check";
import { runLinter, scoreScriptLint } from "../evaluator-pii-lint";

const runCommandMock = vi.hoisted(() => vi.fn());

vi.mock("../utils/spawn", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/spawn")>()),
  runCommand: runCommandMock,
}));

const SEED = 663;
const SH_FILE = "/tmp/asm-prop-663/deploy.sh";

interface Comment {
  file: string;
  line: number;
  column: number;
  level: string;
  code: number;
  message: string;
}

const comment: fc.Arbitrary<Comment> = fc.record({
  file: fc.constant<string>("deploy.sh"),
  line: fc.integer({ min: 1, max: 5000 }),
  column: fc.integer({ min: 1, max: 200 }),
  level: fc.constantFrom<string>("error", "warning", "info", "style", "e", "w"),
  code: fc.integer({ min: 1000, max: 3999 }),
  message: fc.stringMatching(/^[A-Za-z][A-Za-z0-9 .,']{0,39}$/),
});
const comments = fc.array(comment, { maxLength: 6 });

function severity(level: string): "error" | "warning" | "info" {
  if (level === "error" || level === "e") return "error";
  if (level === "warning" || level === "w") return "warning";
  return "info";
}

function report(list: Comment[], legacy: boolean): string {
  return JSON.stringify(legacy ? list : { comments: list });
}

describe("shellcheck json1 report on stdout (0ee628b, #663)", () => {
  let base: string;
  let skill: string;

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-prop-663-"));
    skill = join(base, "skill");
    const bin = join(base, "bin");
    await mkdir(join(skill, "scripts"), { recursive: true });
    await mkdir(bin, { recursive: true });
    await writeFile(join(skill, "SKILL.md"), "# skill\n");
    await writeFile(join(skill, "scripts", "run.sh"), "#!/bin/sh\necho hi\n");
    // A stand-in the lookup can find; runCommand is stubbed, so it never runs.
    await writeFile(join(bin, "shellcheck"), "#!/bin/sh\nexit 0\n");
    await chmod(join(bin, "shellcheck"), 0o755);
  });

  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  beforeEach(() => {
    runCommandMock.mockReset();
    vi.stubEnv("PATH", join(base, "bin"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("turns each stdout comment into one finding, whatever stderr holds", async () => {
    await fc.assert(
      fc.asyncProperty(
        comments,
        fc.boolean(),
        fc.constantFrom("", "shellcheck: note on stderr\n"),
        fc.constantFrom(".sh", ".bash"),
        async (list: Comment[], legacy: boolean, stderr: string, e: string) => {
          runCommandMock.mockResolvedValue({
            exitCode: 1,
            stdout: report(list, legacy),
            stderr,
          });
          const findings = await runLinter(SH_FILE, e, {
            paths: new Map<string, Promise<string | null>>([
              ["shellcheck", Promise.resolve("/opt/asm-prop/shellcheck")],
            ]),
          });
          expect(findings).toEqual(
            list.map((c: Comment) => ({
              file: SH_FILE,
              line: c.line,
              severity: severity(c.level),
              message: c.message,
            })),
          );
        },
      ),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("scores a skill's script from the comments on stdout", async () => {
    await fc.assert(
      fc.asyncProperty(comments, async (list: Comment[]) => {
        runCommandMock.mockResolvedValue({
          exitCode: list.length > 0 ? 1 : 0,
          stdout: report(list, false),
          stderr: "",
        });
        const result = await scoreScriptLint(skill);
        const errors = list.filter((c) => severity(c.level) === "error");
        const warnings = list.filter((c) => severity(c.level) === "warning");
        expect(result.findings).toEqual([
          ...list.map(
            (c: Comment) =>
              `[${severity(c.level).toUpperCase()}] scripts/run.sh:${c.line} — ${c.message}`,
          ),
          list.length === 0
            ? "Linted 1 script(s) — no issues found."
            : `Found ${errors.length} error(s) and ${warnings.length} warning(s) across 1 script(s).`,
        ]);
        expect(result.score).toBe(
          Math.max(0, 10 - errors.length * 3 - warnings.length),
        );
      }),
      { seed: SEED, numRuns: 15 },
    );
  });

  it("reads the issue's report: error, warning and info, not one fallback warning", async () => {
    const list: Comment[] = [
      {
        file: "deploy.sh",
        line: 12,
        column: 5,
        level: "error",
        code: 2148,
        message: "Tips depend on target shell and yours is unknown.",
      },
      {
        file: "deploy.sh",
        line: 20,
        column: 10,
        level: "warning",
        code: 2086,
        message: "Double quote to prevent globbing and word splitting.",
      },
      {
        file: "deploy.sh",
        line: 30,
        column: 1,
        level: "info",
        code: 1091,
        message: "Not following: file not specified.",
      },
    ];
    runCommandMock.mockResolvedValue({
      exitCode: 1,
      stdout: report(list, false),
      stderr: "",
    });
    expect(await runLinter(SH_FILE, ".sh")).toEqual(
      list.map((c: Comment) => ({
        file: SH_FILE,
        line: c.line,
        severity: c.level,
        message: c.message,
      })),
    );
  });
});
