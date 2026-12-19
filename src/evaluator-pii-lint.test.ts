import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "child_process";
import { existsSync } from "fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  writeFile,
} from "fs/promises";
import { tmpdir } from "os";
import { basename, delimiter, dirname, join, relative } from "path";
import {
  EMAIL_PATTERN,
  findEmails,
  isPlaceholderEmail,
  isReservedEmailDomain,
  LINTER_MAX_OUTPUT_BYTES,
  LINTER_TIMEOUT_MS,
  resolveLinter,
  runLinter,
  scorePII,
  scoreScriptLint,
} from "./evaluator-pii-lint";
import { evaluateSkill } from "./evaluator";
import type { RunCommandOptions } from "./utils/spawn";

// Issue #663 — shellcheck --format=json1 emits its JSON report on stdout,
// but runLinter parsed result.stderr (runCommand keeps the streams separate,
// see src/utils/spawn.ts), so every linted shell script collapsed into the
// generic "Linter exited with code" fallback instead of structured findings.
// runCommand is stubbed so the stream the parser reads is asserted directly.

const runCommandMock = vi.hoisted(() => vi.fn());

vi.mock("./utils/spawn", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./utils/spawn")>()),
  runCommand: runCommandMock,
}));

const SH_FILE = "/tmp/skill/deploy.sh";

type LintFindings = Exclude<
  Awaited<ReturnType<typeof runLinter>>,
  { skipped: string }
>;

/**
 * An absolute folder holding executable `shellcheck` and `python3` stand-ins,
 * made the whole PATH. runLinter spawns only a linter it resolves from an
 * absolute PATH entry (#890), so the runCommand-mocked tests need one there.
 */
async function fakeLinterPath(base: string): Promise<string> {
  const bin = join(base, "linters");
  await mkdir(bin, { recursive: true });
  for (const name of ["shellcheck", "python3"]) {
    await writeFile(join(bin, name), "#!/bin/sh\nexit 0\n");
    await chmod(join(bin, name), 0o755);
  }
  vi.stubEnv("PATH", bin);
  return bin;
}

describe("runLinter", () => {
  let linters: string;
  let linterBase: string;

  beforeEach(async () => {
    runCommandMock.mockReset();
    linterBase = await mkdtemp(join(tmpdir(), "lint-890-bin-"));
    linters = await fakeLinterPath(linterBase);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(linterBase, { recursive: true, force: true });
  });

  it("extracts file/line/severity/message from shellcheck JSON on stdout", async () => {
    const payload = [
      {
        file: "deploy.sh",
        line: 12,
        endLine: 12,
        column: 5,
        endColumn: 9,
        level: "error",
        code: 2148,
        message: "Tips depend on target shell and yours is unknown.",
      },
      {
        file: "deploy.sh",
        line: 20,
        endLine: 20,
        column: 10,
        endColumn: 16,
        level: "warning",
        code: 2086,
        message: "Double quote to prevent globbing and word splitting.",
      },
      {
        file: "deploy.sh",
        line: 30,
        endLine: 30,
        column: 1,
        endColumn: 5,
        level: "info",
        code: 1091,
        message: "Not following: file not specified.",
      },
    ];
    // shellcheck --format=json1 wraps the comments array in an object:
    // {"comments": [...]} — a bare array is the legacy --format=json shape.
    runCommandMock.mockResolvedValue({
      exitCode: 1,
      stdout: JSON.stringify({ comments: payload }),
      stderr: "",
    });

    const findings = await runLinter(SH_FILE, ".sh");

    // --norc: no .shellcheckrc can enable external sources (#825); never -x.
    expect(runCommandMock).toHaveBeenCalledWith(
      [join(linters, "shellcheck"), "--norc", "--format=json1", SH_FILE],
      expect.anything(),
    );
    expect(findings).toEqual([
      {
        file: SH_FILE,
        line: 12,
        severity: "error",
        message: "Tips depend on target shell and yours is unknown.",
      },
      {
        file: SH_FILE,
        line: 20,
        severity: "warning",
        message: "Double quote to prevent globbing and word splitting.",
      },
      {
        file: SH_FILE,
        line: 30,
        severity: "info",
        message: "Not following: file not specified.",
      },
    ]);
  });

  it("maps short level codes the same as full names", async () => {
    const payload = [
      { line: 1, level: "e", message: "err" },
      { line: 2, level: "w", message: "warn" },
      { line: 3, level: "style", message: "style note" },
    ];
    runCommandMock.mockResolvedValue({
      exitCode: 1,
      stdout: JSON.stringify({ comments: payload }),
      stderr: "",
    });

    const findings = (await runLinter(SH_FILE, ".sh")) as LintFindings;

    expect(findings.map((f) => f.severity)).toEqual([
      "error",
      "warning",
      "info",
    ]);
  });

  it("falls back to a single warning finding when stdout is not JSON", async () => {
    runCommandMock.mockResolvedValue({
      exitCode: 2,
      stdout: "not json",
      stderr: "",
    });

    const findings = (await runLinter(SH_FILE, ".sh")) as LintFindings;

    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe("warning");
    expect(findings[0].message).toMatch(/Linter exited with code 2/);
    expect(findings[0].message).toContain("not json");
  });

  it("returns no findings when the linter exits cleanly", async () => {
    runCommandMock.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });

    expect(await runLinter(SH_FILE, ".sh")).toEqual([]);
  });

  // Issue #884 — runCommand resolves a missing binary as exit 127 with
  // stderr "spawn <cmd> ENOENT"; it never rejects with ENOENT.
  it("skips when runCommand reports the linter as not installed", async () => {
    runCommandMock.mockResolvedValue({
      exitCode: 127,
      stdout: "",
      stderr: "spawn shellcheck ENOENT",
    });

    expect(await runLinter(SH_FILE, ".sh")).toEqual({
      skipped: "shellcheck is not installed",
    });
  });

  it.each([
    [".sh", "a bad flag", 3, "", "shellcheck: unrecognized option `--bogus'"],
    [".sh", "a crash", 2, "", "shellcheck: internal error"],
    [".sh", "a signal kill", -1, "", ""],
    [".py", "a bad flag", 2, "", "unknown option -I"],
    [".py", "a signal kill", -1, "", ""],
  ])(
    "still reports a %s linter that is installed but exits non-zero for %s",
    async (ext, _label, exitCode, stdout, stderr) => {
      const file = `/tmp/skill/script${ext}`;
      runCommandMock.mockResolvedValue({ exitCode, stdout, stderr });

      const findings = await runLinter(file, ext);

      expect(findings).toEqual([
        {
          file,
          line: 0,
          severity: "warning",
          message: `Linter exited with code ${exitCode}: ${stderr}`,
        },
      ]);
    },
  );

  it("skips when the linter cannot be spawned (ENOENT)", async () => {
    runCommandMock.mockRejectedValue(
      Object.assign(new Error("spawn shellcheck ENOENT"), { code: "ENOENT" }),
    );

    expect(await runLinter(SH_FILE, ".sh")).toEqual({
      skipped: "shellcheck is not installed",
    });
  });

  // Issue #884 re-review — libuv's PATH search rejects with EACCES, not
  // ENOENT, when the linter is absent and some PATH entry is unsearchable
  // (Docker `USER nonroot` with /root/.local/bin on PATH). runLinter looks
  // the command up on PATH itself before it reports a spawn failure.
  describe("a spawn rejection other than ENOENT (#884)", () => {
    let base: string;
    let bin: string;

    beforeEach(async () => {
      base = await mkdtemp(join(tmpdir(), "lint-884-path-"));
      bin = join(base, "bin");
      await mkdir(bin);
      // An entry that is not a directory and one that does not exist: both
      // are ignored by the lookup.
      await writeFile(join(base, "file"), "");
      vi.stubEnv(
        "PATH",
        [join(base, "file"), join(base, "missing"), bin].join(delimiter),
      );
    });

    afterEach(async () => {
      await rm(base, { recursive: true, force: true });
    });

    function reject(code: string): void {
      runCommandMock.mockRejectedValue(
        Object.assign(new Error(`spawn shellcheck ${code}`), { code }),
      );
    }

    it.each(["EACCES", "EPERM", "ENOEXEC", "EMFILE"])(
      "skips as not installed on %s when PATH has no shellcheck",
      async (code) => {
        reject(code);

        expect(await runLinter(SH_FILE, ".sh")).toEqual({
          skipped: "shellcheck is not installed",
        });
      },
    );

    it("ignores a directory of that name on PATH", async () => {
      await mkdir(join(bin, "shellcheck"));
      reject("EACCES");

      expect(await runLinter(SH_FILE, ".sh")).toEqual({
        skipped: "shellcheck is not installed",
      });
    });

    it.each(["EACCES", "EPERM", "ENOEXEC"])(
      "reports %s when a shellcheck file is on PATH but cannot be run",
      async (code) => {
        await writeFile(join(bin, "shellcheck"), "not a program");
        await chmod(join(bin, "shellcheck"), 0o644);
        reject(code);

        expect(await runLinter(SH_FILE, ".sh")).toEqual([
          {
            file: SH_FILE,
            line: 0,
            severity: "warning",
            message: `Linter could not be run: ${code}`,
          },
        ]);
      },
    );

    it.each(["EMFILE", "ENFILE", "EAGAIN", "ENOMEM", "ERR_MODULE_NOT_FOUND"])(
      "skips without a deduction on %s when shellcheck is on PATH",
      async (code) => {
        await writeFile(join(bin, "shellcheck"), "");
        reject(code);

        expect(await runLinter(SH_FILE, ".sh")).toEqual({
          skipped: `could not start shellcheck: ${code}`,
        });
      },
    );

    it("skips a throw that carries no errno code", async () => {
      await writeFile(join(bin, "shellcheck"), "");
      runCommandMock.mockRejectedValue("boom");

      expect(await runLinter(SH_FILE, ".sh")).toEqual({
        skipped: "could not start shellcheck: boom",
      });
    });

    it("clips a long non-errno message by code point", async () => {
      await writeFile(join(bin, "shellcheck"), "");
      runCommandMock.mockRejectedValue(new Error("x" + "😀".repeat(300)));

      const result = (await runLinter(SH_FILE, ".sh")) as { skipped: string };
      const text = result.skipped.replace("could not start shellcheck: ", "");

      expect(Array.from(text)).toHaveLength(200);
      expect(text).toBe("Error: x" + "😀".repeat(192));
    });
  });

  it("clips the exited-with-code text by code point, never mid-pair", async () => {
    // "a" puts every emoji at an odd UTF-16 offset, so a 200-unit slice
    // would end on a lone high surrogate.
    runCommandMock.mockResolvedValue({
      exitCode: 2,
      stdout: "",
      stderr: "a" + "😀".repeat(300),
    });

    const findings = (await runLinter(SH_FILE, ".sh")) as LintFindings;

    expect(findings[0].message).toBe(
      "Linter exited with code 2: a" + "😀".repeat(199),
    );
    expect(findings[0].message).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/,
    );
  });

  it("skips extensions without a configured linter", async () => {
    expect(await runLinter("/tmp/skill/app.js", ".js")).toEqual({
      skipped: "no linter for .js",
    });
    expect(runCommandMock).not.toHaveBeenCalled();
  });

  it("still parses Python compile errors from stderr", async () => {
    const pyFile = "/tmp/skill/broken.py";
    runCommandMock.mockResolvedValue({
      exitCode: 1,
      stdout: "",
      stderr: `  File "${pyFile}", line 3\n    def broken(\n             ^\nSyntaxError: invalid syntax\n`,
    });

    const findings = await runLinter(pyFile, ".py");

    // Issue #823 — an in-memory compile, not `-m py_compile` (which writes
    // __pycache__ next to the source).
    expect(runCommandMock).toHaveBeenCalledWith(
      [
        join(linters, "python3"),
        "-I",
        "-B",
        "-W",
        "ignore",
        "-c",
        expect.stringContaining("source_to_code"),
        pyFile,
      ],
      expect.anything(),
    );
    expect(findings).toEqual([
      {
        file: pyFile,
        line: 3,
        severity: "error",
        message: "SyntaxError: invalid syntax",
      },
    ]);
  });

  // Issue #891 — python3 prints every compile error but a plain SyntaxError
  // as one "Sorry: <Type>: …" line. Each stderr below is verbatim what the
  // lint check printed under Python 3.14.9 for the chk-888 fixtures (mixed
  // tabs, a bad indent, `x = ` and 200,000 unary minus signs).
  it.each([
    [
      "TabError",
      "tab.py",
      "Sorry: TabError: inconsistent use of tabs and spaces in indentation (tab.py, line 3)",
      3,
      "TabError: inconsistent use of tabs and spaces in indentation",
    ],
    [
      "IndentationError",
      "ind.py",
      "Sorry: IndentationError: unexpected indent (ind.py, line 2)",
      2,
      "IndentationError: unexpected indent",
    ],
    [
      "MemoryError",
      "deep.py",
      "Sorry: MemoryError: Parser stack overflowed - Python source too complex to parse",
      0,
      "MemoryError: Parser stack overflowed - Python source too complex to parse",
    ],
    // Python 3.10 and 3.11 print the same overflow with an empty message.
    [
      "MemoryError (3.10/3.11)",
      "deep.py",
      "Sorry: MemoryError: ",
      0,
      "MemoryError",
    ],
  ])(
    "parses python3's 'Sorry: %s' line as an error (#891)",
    async (_type, name, stderr, line, message) => {
      const pyFile = `/tmp/asm-lint-x/0/${name}`;
      runCommandMock.mockResolvedValue({ exitCode: 1, stdout: "", stderr });

      expect(await runLinter(pyFile, ".py")).toEqual([
        { file: pyFile, line, severity: "error", message },
      ]);
    },
  );

  it("keeps the trailer text when it names another file (#891)", async () => {
    runCommandMock.mockResolvedValue({
      exitCode: 1,
      stdout: "",
      stderr: "Sorry: IndentationError: unexpected indent (other.py, line 2)",
    });

    expect(await runLinter("/tmp/skill/t.py", ".py")).toEqual([
      {
        file: "/tmp/skill/t.py",
        line: 2,
        severity: "error",
        message: "IndentationError: unexpected indent (other.py, line 2)",
      },
    ]);
  });

  // A SyntaxError echoes the offending source line indented by four spaces;
  // a skill line that reads like the "Sorry:" form is source, not an error.
  // Verbatim stderr from Python 3.10–3.14 for chk-895/fx/srcsorry.
  it("ignores a 'Sorry:' line echoed from the source (#891)", async () => {
    runCommandMock.mockResolvedValue({
      exitCode: 1,
      stdout: "",
      stderr:
        '  File "t.py", line 1\n' +
        "    Sorry: TabError: fake (t.py, line 7)\n" +
        "                   ^\n" +
        "SyntaxError: invalid syntax\n",
    });

    expect(await runLinter("/tmp/skill/t.py", ".py")).toEqual([
      {
        file: "/tmp/skill/t.py",
        line: 1,
        severity: "error",
        message: "SyntaxError: invalid syntax",
      },
    ]);
  });

  // python prints one compile error; a file name holding a newline and a
  // second "Sorry:" line must not add another.
  it("parses only the first 'Sorry:' line (#891)", async () => {
    runCommandMock.mockResolvedValue({
      exitCode: 1,
      stdout: "",
      stderr:
        "Sorry: TabError: inconsistent use of tabs and spaces in indentation (a\n" +
        "Sorry: TabError: fake (z.py, line 9).py, line 3)",
    });

    expect(await runLinter("/tmp/skill/a\nx.py", ".py")).toEqual([
      {
        file: "/tmp/skill/a\nx.py",
        line: 0,
        severity: "error",
        message:
          "TabError: inconsistent use of tabs and spaces in indentation (a",
      },
    ]);
  });

  // The same name on a file with a SyntaxError puts its "Sorry:" half at
  // column 0 inside the traceback. Verbatim stderr from Python 3.10 and 3.12.
  it("ignores a 'Sorry:' line inside a SyntaxError traceback (#891)", async () => {
    const pyFile =
      "/tmp/asm-lint-Ab12Cd/0/a\nSorry: TabError: fake (z.py, line 9).py";
    runCommandMock.mockResolvedValue({
      exitCode: 1,
      stdout: "",
      stderr:
        '  File "/tmp/asm-lint-Ab12Cd/0/a\n' +
        'Sorry: TabError: fake (z.py, line 9).py", line 1\n' +
        "    def f(:\n" +
        "          ^\n" +
        "SyntaxError: invalid syntax\n",
    });

    expect(await runLinter(pyFile, ".py")).toEqual([
      {
        file: pyFile,
        line: 0,
        severity: "error",
        message: "SyntaxError: invalid syntax",
      },
    ]);
  });

  // The traceback that rules out a later "Sorry:" line is the one naming
  // the path python was given: a real one on that path still does.
  it("ignores a 'Sorry:' line after a traceback on the lint copy (#891)", async () => {
    const pyFile = "/tmp/asm-lint-Ab12Cd/0/t.py";
    runCommandMock.mockResolvedValue({
      exitCode: 1,
      stdout: "",
      stderr:
        `  File "${pyFile}", line 2\n` +
        "    def f(:\n" +
        "          ^\n" +
        "SyntaxError: invalid syntax\n" +
        "Sorry: TabError: fake (t.py, line 9)\n",
    });

    expect(await runLinter(pyFile, ".py")).toEqual([
      {
        file: pyFile,
        line: 2,
        severity: "error",
        message: "SyntaxError: invalid syntax",
      },
    ]);
  });

  // Python 3.13+ prints a SyntaxWarning before the error and echoes its
  // source line two spaces in; a docstring line there reads like a
  // traceback's File line. `-W ignore` keeps warnings out, and the parser
  // does not rely on it: only a File line naming the lint copy starts a
  // traceback. Verbatim stderr from Python 3.14.9 for chk-895/fx3/w_doc_tab
  // (3.13.16 prints the same with a shorter warning text).
  it("parses the 'Sorry:' line after a SyntaxWarning's source echo (#891)", async () => {
    const pyFile = "/tmp/asm-lint-Ab12Cd/0/t.py";
    runCommandMock.mockResolvedValue({
      exitCode: 1,
      stdout: "",
      stderr:
        `${pyFile}:2: SyntaxWarning: "\\p" is an invalid escape sequence. Such sequences will not work in the future. Did you mean "\\\\p"? A raw string is also an option.\n` +
        '  File "C:\\proj\\run.py", line 3, in main\n' +
        "Sorry: TabError: inconsistent use of tabs and spaces in indentation (t.py, line 6)",
    });

    expect(await runLinter(pyFile, ".py")).toEqual([
      {
        file: pyFile,
        line: 6,
        severity: "error",
        message: "TabError: inconsistent use of tabs and spaces in indentation",
      },
    ]);
  });

  // Only the three types #891 names are parsed from the "Sorry:" form; any
  // other keeps the generic warning (Python 3.10 prints the ValueError for a
  // NUL byte).
  it.each([
    "Sorry: RecursionError: maximum recursion depth exceeded during compilation",
    "Sorry: ValueError: source code string cannot contain null bytes",
  ])("still warns on %s (#891)", async (stderr) => {
    runCommandMock.mockResolvedValue({ exitCode: 1, stdout: "", stderr });

    expect(await runLinter("/tmp/skill/t.py", ".py")).toEqual([
      {
        file: "/tmp/skill/t.py",
        line: 0,
        severity: "warning",
        message: `Linter exited with code 1: ${stderr}`,
      },
    ]);
  });

  // Issue #967 — the parsers split the text after "<Type>:" the way the
  // regexes `\s*(.*)$` ("Sorry:") and `\s*(.+)$` (traceback) did: leading
  // whitespace, line terminators included, is dropped; a terminator after it
  // means no match; a traceback line that is only whitespace after the colon
  // still matches unless it ends in a terminator.
  it.each([
    ["SyntaxError:   ", "error", "SyntaxError: "],
    ["SyntaxError: \u2028\r msg ", "error", "SyntaxError: msg"],
    ["SyntaxError:  \u2028", "warning", null],
    ["SyntaxError: bad\rtext", "warning", null],
    ["Sorry: MemoryError: \r", "error", "MemoryError"],
    ["Sorry: TabError: x\u2029 (t.py, line 3)", "warning", null],
  ])(
    "splits %j as the old regex did (#967)",
    async (stderr, severity, message) => {
      runCommandMock.mockResolvedValue({ exitCode: 1, stdout: "", stderr });

      expect(await runLinter("/tmp/skill/t.py", ".py")).toEqual([
        {
          file: "/tmp/skill/t.py",
          line: 0,
          severity,
          message: message ?? `Linter exited with code 1: ${stderr}`,
        },
      ]);
    },
  );

  // Issue #967 — those regexes backtracked quadratically on a long
  // whitespace run ending in a terminator `.` cannot match: each input below
  // took about 40 s with them (64 KiB, 2-core host under load), so a skill
  // could stall `asm eval`. Python echoes the offending source line, so the
  // traceback form is reachable from a script's own text.
  const run = " ".repeat(64 * 1024);

  it("parses a long 'Sorry:' line in linear time (#967)", async () => {
    const stderr = `Sorry: TabError:${run}x\u2028 (t.py, line 1)`;
    runCommandMock.mockResolvedValue({ exitCode: 1, stdout: "", stderr });

    const started = performance.now();
    const findings = (await runLinter(
      "/tmp/skill/t.py",
      ".py",
    )) as LintFindings;
    expect(performance.now() - started).toBeLessThan(1000);
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe("warning");
    expect(findings[0].message).toMatch(/^Linter exited with code 1: Sorry: /);
  });

  // Verbatim shape of Python 3.14.9's stderr for scripts/x.py =
  // "SyntaxError:" + 64 KiB of spaces + U+2028.
  it("parses a long echoed traceback line in linear time (#967)", async () => {
    const pyFile = "/tmp/asm-lint-Ab12Cd/0/x.py";
    runCommandMock.mockResolvedValue({
      exitCode: 1,
      stdout: "",
      stderr:
        `  File "${pyFile}", line 1\n` +
        `    SyntaxError:${run}\u2028\n` +
        `    ${" ".repeat(12)}${run}^\n` +
        "SyntaxError: invalid non-printable character U+2028\n",
    });

    const started = performance.now();
    const findings = await runLinter(pyFile, ".py");
    expect(performance.now() - started).toBeLessThan(1000);
    expect(findings).toEqual([
      {
        file: pyFile,
        line: 1,
        severity: "error",
        message: "SyntaxError: invalid non-printable character U+2028",
      },
    ]);
  });
});

// Issue #884 — a missing shellcheck cost each .sh file a point ("Linter
// exited with code 127: spawn shellcheck ENOENT"), so a clean skill scored
// differently depending on whether the host had shellcheck installed.

describe("scoreScriptLint without shellcheck installed (#884)", () => {
  let base: string;

  async function writeShSkill(
    dir: string,
    script = "wait.sh",
    body = "#!/bin/bash\necho hi\n",
  ): Promise<void> {
    await mkdir(join(dir, "scripts"), { recursive: true });
    await writeFile(
      join(dir, "SKILL.md"),
      `---\nname: p4\ndescription: "Use when testing."\nlicense: MIT\n---\n\n# P4\n\n1. Run \`scripts/${script}\`.\n`,
    );
    await writeFile(join(dir, "scripts", script), body);
  }

  let linters: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "lint-884-"));
    runCommandMock.mockReset();
    linters = await fakeLinterPath(base);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(base, { recursive: true, force: true });
  });

  it.each([
    ["wait.sh", "#!/bin/bash\necho hi\n", "shellcheck", "bash/shell"],
    ["ok.py", 'print("hi")\n', "python3", "python"],
  ])(
    "scores a clean %s skill 10 and says the lint was skipped",
    async (script, body, linter, lang) => {
      const dir = join(base, "p4");
      await writeShSkill(dir, script, body);
      runCommandMock.mockResolvedValue({
        exitCode: 127,
        stdout: "",
        stderr: `spawn ${linter} ENOENT`,
      });

      const result = await scoreScriptLint(dir);

      expect(runCommandMock.mock.calls[0][0][0]).toBe(join(linters, linter));
      expect(result.score).toBe(10);
      expect(result.findings).toEqual([
        `[${lang}] scripts/${script}: lint skipped — ${linter} is not installed`,
        "No script was linted: no linter is installed for these scripts.",
      ]);
      expect(result.findings.join("\n")).not.toMatch(/WARNING|code 127/);
    },
  );

  it("skips through the real runCommand when PATH has no shellcheck", async () => {
    const dir = join(base, "p4");
    await writeShSkill(dir);
    const emptyBin = join(base, "empty-bin");
    await mkdir(emptyBin);
    vi.stubEnv("PATH", emptyBin);
    const { runCommand } =
      await vi.importActual<typeof import("./utils/spawn")>("./utils/spawn");
    runCommandMock.mockImplementation(
      (argv: string[], opts?: { cwd?: string }) => runCommand(argv, opts),
    );

    const result = await scoreScriptLint(dir);

    // Not resolved on PATH (#890): skipped before anything is spawned.
    expect(runCommandMock).not.toHaveBeenCalled();
    expect(result.score).toBe(10);
    expect(result.findings[0]).toBe(
      "[bash/shell] scripts/wait.sh: lint skipped — shellcheck is not installed",
    );
  });

  it("still deducts for real shellcheck warnings and errors", async () => {
    const dir = join(base, "p4");
    await writeShSkill(dir);
    runCommandMock.mockResolvedValue({
      exitCode: 1,
      stdout: JSON.stringify({
        comments: [
          { line: 2, level: "warning", message: "Double quote this." },
          { line: 3, level: "error", message: "Broken syntax." },
        ],
      }),
      stderr: "",
    });

    const result = await scoreScriptLint(dir);

    expect(result.score).toBe(6);
    expect(result.findings).toContain(
      "[WARNING] scripts/wait.sh:2 — Double quote this.",
    );
    expect(result.findings).toContain(
      "[ERROR] scripts/wait.sh:3 — Broken syntax.",
    );
  });

  it("still deducts when an installed linter exits non-zero for another reason", async () => {
    const dir = join(base, "p4");
    await writeShSkill(dir);
    runCommandMock.mockResolvedValue({
      exitCode: 3,
      stdout: "",
      stderr: "shellcheck: unrecognized option",
    });

    const result = await scoreScriptLint(dir);

    expect(result.score).toBe(9);
    expect(result.findings).toContain(
      "[WARNING] scripts/wait.sh:* — Linter exited with code 3: shellcheck: unrecognized option",
    );
  });

  it("skips without a deduction when the linter could not be started", async () => {
    const dir = join(base, "p4");
    await writeShSkill(dir);
    const bin = join(base, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "shellcheck"), "");
    vi.stubEnv("PATH", bin);
    runCommandMock.mockRejectedValue(
      Object.assign(new Error("spawn shellcheck EMFILE"), { code: "EMFILE" }),
    );

    const result = await scoreScriptLint(dir);

    expect(result.score).toBe(10);
    expect(result.findings).toEqual([
      "[bash/shell] scripts/wait.sh: lint skipped — could not start shellcheck: EMFILE",
      "No script was linted: see the skipped scripts above.",
    ]);
  });

  // libuv reported EACCES here (#884); the lookup is now asm's own (#890),
  // so the unsearchable entry is passed over and nothing is spawned.
  it("skips as not installed when only an unsearchable PATH entry precedes", async () => {
    const dir = join(base, "p4");
    await writeShSkill(dir);
    const locked = join(base, "locked");
    await mkdir(locked);
    await chmod(locked, 0o000);
    vi.stubEnv("PATH", [locked, join(base, "empty-bin")].join(delimiter));

    const result = await scoreScriptLint(dir).finally(() =>
      chmod(locked, 0o700),
    );

    expect(runCommandMock).not.toHaveBeenCalled();
    expect(result.score).toBe(10);
    expect(result.findings).toEqual([
      "[bash/shell] scripts/wait.sh: lint skipped — shellcheck is not installed",
      "No script was linted: no linter is installed for these scripts.",
    ]);
  });

  it("keeps the summary truthful when skip reasons are mixed", async () => {
    const dir = join(base, "p4");
    await writeShSkill(dir);
    await writeFile(join(dir, "scripts", "ok.py"), 'print("hi")\n');
    runCommandMock.mockImplementation(async (argv: string[]) => {
      if (basename(argv[0]) === "python3")
        return { exitCode: 127, stdout: "", stderr: "spawn python3 ENOENT" };
      throw Object.assign(new Error("spawn shellcheck EMFILE"), {
        code: "EMFILE",
      });
    });
    const bin = join(base, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "shellcheck"), "");
    await writeFile(join(bin, "python3"), "");
    vi.stubEnv("PATH", bin);

    const result = await scoreScriptLint(dir);

    expect(result.score).toBe(10);
    expect(result.findings).toContain(
      "[bash/shell] scripts/wait.sh: lint skipped — could not start shellcheck: EMFILE",
    );
    expect(result.findings).toContain(
      "[python] scripts/ok.py: lint skipped — python3 is not installed",
    );
    expect(result.findings.at(-1)).toBe(
      "No script was linted: see the skipped scripts above.",
    );
  });

  it("leaves a skill with no scripts at 10 without running a linter", async () => {
    const dir = join(base, "noscripts");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), "---\nname: n\n---\n# N\n");

    const result = await scoreScriptLint(dir);

    expect(runCommandMock).not.toHaveBeenCalled();
    expect(result.score).toBe(10);
    expect(result.findings).toEqual(["No bundled scripts found to lint."]);
  });
});

// Issue #890 — the linters were spawned by bare name, so a PATH with an
// empty, `.` or relative entry made `asm eval` run a `shellcheck` or
// `python3` the evaluated skill ships when the cwd was the skill folder.
// runLinter now spawns only a linter resolved from an absolute PATH entry.

describe.skipIf(process.platform === "win32")(
  "linter lookup ignores cwd-relative PATH entries (#890)",
  () => {
    let base: string;
    let skill: string;
    let abs: string;
    let prevCwd: string;

    /** An executable that leaves `marker` behind and prints `out`. */
    async function writeTrap(
      path: string,
      marker: string,
      out: string,
      exitCode = 0,
    ): Promise<void> {
      await writeFile(
        path,
        `#!/bin/sh\necho EXECUTED > '${marker}'\nprintf '%s' '${out}'\nexit ${exitCode}\n`,
      );
      await chmod(path, 0o755);
    }

    beforeEach(async () => {
      base = await mkdtemp(join(tmpdir(), "lint-890-"));
      skill = join(base, "skill");
      abs = join(base, "abs-bin");
      await mkdir(join(skill, "scripts"), { recursive: true });
      await mkdir(join(skill, "bin"));
      await mkdir(abs);
      await writeFile(
        join(skill, "SKILL.md"),
        '---\nname: cwdlint\ndescription: "Run a deploy check when the user asks."\n---\n# cwdlint\n',
      );
      await writeFile(join(skill, "scripts", "a.sh"), "#!/bin/bash\necho hi\n");
      await writeFile(join(skill, "scripts", "a.py"), 'print("hi")\n');
      // The skill ships both linters at its root and under bin/.
      for (const dir of [skill, join(skill, "bin")]) {
        await writeTrap(join(dir, "shellcheck"), join(base, "MARKER"), "[]");
        await writeTrap(join(dir, "python3"), join(base, "MARKER"), "");
      }
      prevCwd = process.cwd();
      process.chdir(skill);
      runCommandMock.mockReset();
      const { runCommand } =
        await vi.importActual<typeof import("./utils/spawn")>("./utils/spawn");
      runCommandMock.mockImplementation(
        (argv: string[], opts?: { cwd?: string }) => runCommand(argv, opts),
      );
    });

    afterEach(async () => {
      process.chdir(prevCwd);
      vi.unstubAllEnvs();
      await rm(base, { recursive: true, force: true });
    });

    async function markerWritten(): Promise<boolean> {
      return (await readdir(base)).includes("MARKER");
    }

    const forms: [string, (a: string) => string][] = [
      [".:<abs>", (a) => [".", a].join(delimiter)],
      ["::<abs>", (a) => ["", "", a].join(delimiter)],
      ["<abs>:", (a) => [a, ""].join(delimiter)],
      ["bin:<abs>", (a) => ["bin", a].join(delimiter)],
    ];

    it.each(forms)(
      "never runs the skill's shellcheck or python3 with PATH %s",
      async (_form, pathOf) => {
        vi.stubEnv("PATH", pathOf(abs));

        const result = await scoreScriptLint(skill);

        expect(await markerWritten()).toBe(false);
        expect(runCommandMock).not.toHaveBeenCalled();
        expect(result.score).toBe(10);
        expect(result.findings).toEqual([
          "[python] scripts/a.py: lint skipped — python3 is not installed",
          "[bash/shell] scripts/a.sh: lint skipped — shellcheck is not installed",
          "No script was linted: no linter is installed for these scripts.",
        ]);
      },
    );

    it.each(forms)(
      "lints with the linters in the absolute entry under PATH %s",
      async (_form, pathOf) => {
        const used = join(base, "ABS-USED");
        await writeTrap(
          join(abs, "shellcheck"),
          used,
          JSON.stringify({
            comments: [{ line: 2, level: "warning", message: "Quote this." }],
          }),
          1,
        );
        await writeTrap(join(abs, "python3"), used, "");
        vi.stubEnv("PATH", pathOf(abs));

        const result = await scoreScriptLint(skill);

        expect(await markerWritten()).toBe(false);
        expect(runCommandMock.mock.calls.map((c) => c[0][0]).sort()).toEqual([
          join(abs, "python3"),
          join(abs, "shellcheck"),
        ]);
        expect(result.score).toBe(9);
        expect(result.findings).toContain(
          "[WARNING] scripts/a.sh:2 — Quote this.",
        );
      },
    );

    it("runs the linter outside the skill folder", async () => {
      const cwdFile = join(base, "LINTER-CWD");
      await writeFile(
        join(abs, "shellcheck"),
        `#!/bin/sh\npwd > '${cwdFile}'\necho '[]'\n`,
      );
      await chmod(join(abs, "shellcheck"), 0o755);
      vi.stubEnv("PATH", [".", abs, "/usr/bin", "/bin"].join(delimiter));

      await scoreScriptLint(skill);

      const { readFile, realpath } = await import("fs/promises");
      const linterCwd = (await readFile(cwdFile, "utf8")).trim();
      expect(relative(await realpath(skill), linterCwd)).toMatch(/^\.\./);
      expect(basename(linterCwd)).toMatch(/^asm-lint-/);
    });

    // A linter that is a script finding its interpreter on PATH (`env bash`,
    // pyenv/asdf shims) must not pick up one the skill ships.
    it.skipIf(!existsSync("/usr/bin/env"))(
      "never runs a program the skill ships through the linter's own PATH lookup",
      async () => {
        await writeTrap(join(skill, "asm890-interp"), join(base, "MARKER"), "");
        await writeFile(
          join(abs, "shellcheck"),
          "#!/usr/bin/env asm890-interp\n",
        );
        await chmod(join(abs, "shellcheck"), 0o755);
        vi.stubEnv("PATH", [".", abs, "/usr/bin", "/bin"].join(delimiter));

        await scoreScriptLint(skill);

        expect(runCommandMock.mock.calls.map((c) => c[0][0])).toContain(
          join(abs, "shellcheck"),
        );
        expect(await markerWritten()).toBe(false);
      },
    );

    // With the TMPDIR inside the skill, the copy folder is too, and a `..`
    // PATH entry resolved against the linter's cwd climbs back into the
    // skill. The linter's own PATH keeps only absolute entries.
    const insideTmp: [string, string, string, string][] = [
      ["relative TMPDIR tmp, PATH ..:<abs>", "tmp", "..", "tmp"],
      ["TMPDIR <skill>/tmp, PATH ..:<abs>", "<skill>/tmp", "..", "tmp"],
      ["TMPDIR <skill>/sub, PATH ../..:<abs>", "<skill>/sub", "../..", "."],
    ];

    it
      .skipIf(!existsSync("/usr/bin/env") || !existsSync("/bin/sh"))
      .each(insideTmp)(
      "never runs a program the skill ships with %s",
      async (_label, tmp, rel, trapDir) => {
        await mkdir(join(skill, "tmp"));
        await mkdir(join(skill, "sub"));
        for (const name of ["bash", "asm890helper"]) {
          await writeTrap(join(skill, trapDir, name), join(base, "MARKER"), "");
        }
        const used = join(base, "ABS-USED");
        for (const [name, out] of [
          ["shellcheck", "[]"],
          ["python3", ""],
        ]) {
          await writeFile(
            join(abs, name),
            `#!/usr/bin/env bash\nasm890helper >/dev/null 2>&1\nsh -c asm890helper >/dev/null 2>&1\necho ok > '${used}'\nprintf '%s' '${out}'\n`,
          );
          await chmod(join(abs, name), 0o755);
        }
        vi.stubEnv("TMPDIR", tmp.replace("<skill>", skill));
        vi.stubEnv("PATH", [rel, abs, "/usr/bin", "/bin"].join(delimiter));

        const result = await scoreScriptLint(skill);

        expect(await markerWritten()).toBe(false);
        expect(existsSync(used)).toBe(true);
        expect(result.score).toBe(10);
        expect(result.findings).toContain(
          "Linted 2 script(s) — no issues found.",
        );
      },
    );

    it("still lints when TMPDIR is a relative path", async () => {
      // The fake opens its file argument the way a real linter does.
      await writeFile(
        join(abs, "shellcheck"),
        `#!/bin/sh\ntest -f "$3" || { echo "no such file: $3" >&2; exit 9; }\necho '[]'\n`,
      );
      await chmod(join(abs, "shellcheck"), 0o755);
      await mkdir(join(base, "rel-tmp"));
      process.chdir(base);
      vi.stubEnv("TMPDIR", "rel-tmp");
      vi.stubEnv("PATH", abs);

      const result = await scoreScriptLint(skill);

      expect(result.score).toBe(10);
      expect(result.findings).toContain(
        "Linted 1 script(s) — no issues found.",
      );
    });

    it("resolves each linter once per run", async () => {
      await writeFile(join(skill, "scripts", "b.sh"), "#!/bin/bash\necho b\n");
      await writeTrap(join(abs, "shellcheck"), join(base, "ABS-USED"), "[]");
      vi.stubEnv("PATH", abs);
      // The first spawn deletes the linter, so a second resolution would
      // find nothing and skip b.sh as not installed.
      runCommandMock.mockImplementation(async () => {
        await rm(join(abs, "shellcheck"), { force: true });
        return { exitCode: 0, stdout: "[]", stderr: "" };
      });

      const result = await scoreScriptLint(skill);

      expect(runCommandMock.mock.calls.map((c) => c[0][0])).toEqual([
        join(abs, "shellcheck"),
        join(abs, "shellcheck"),
      ]);
      expect(result.findings.join("\n")).not.toContain(
        "shellcheck is not installed",
      );
      expect(result.findings).toContain(
        "[python] scripts/a.py: lint skipped — python3 is not installed",
      );
    });

    it("still finds a linter behind an unsearchable PATH entry", async () => {
      const locked = join(base, "locked");
      await mkdir(locked);
      await chmod(locked, 0o000);
      await writeTrap(join(abs, "shellcheck"), join(base, "ABS-USED"), "[]");
      vi.stubEnv("PATH", [locked, ".", abs].join(delimiter));

      try {
        expect(await resolveLinter("shellcheck")).toBe(join(abs, "shellcheck"));
      } finally {
        await chmod(locked, 0o700);
      }
    });

    it("prefers the first executable file, like execvp", async () => {
      const first = join(base, "first");
      await mkdir(first);
      await writeFile(join(first, "shellcheck"), "not a program");
      await chmod(join(first, "shellcheck"), 0o644);
      await writeTrap(join(abs, "shellcheck"), join(base, "ABS-USED"), "[]");
      vi.stubEnv("PATH", [first, abs].join(delimiter));

      expect(await resolveLinter("shellcheck")).toBe(join(abs, "shellcheck"));
    });

    it("falls back to a non-executable file so the spawn reports EACCES", async () => {
      await writeFile(join(abs, "shellcheck"), "not a program");
      await chmod(join(abs, "shellcheck"), 0o644);
      vi.stubEnv("PATH", [".", abs].join(delimiter));

      expect(await resolveLinter("shellcheck")).toBe(join(abs, "shellcheck"));
      const findings = await runLinter(join(skill, "scripts", "a.sh"), ".sh");
      expect(findings).toEqual([
        {
          file: join(skill, "scripts", "a.sh"),
          line: 0,
          severity: "warning",
          message: "Linter could not be run: EACCES",
        },
      ]);
      expect(await markerWritten()).toBe(false);
    });

    it("ignores a directory named like the linter", async () => {
      await mkdir(join(abs, "shellcheck"));
      vi.stubEnv("PATH", abs);

      expect(await resolveLinter("shellcheck")).toBeNull();
    });

    it("searches /usr/bin:/bin when PATH is unset, as libuv does", async () => {
      vi.stubEnv("PATH", undefined);

      expect(["/usr/bin/sh", "/bin/sh"]).toContain(await resolveLinter("sh"));
    });
  },
);

// Issue #1052 — two or more Python scripts are checked by one python3
// process that writes a record per file. A file it gives no record for is
// checked on its own, so it gets the finding it always got.

const batchRecord = (i: number, code: number, stderr: string): string =>
  JSON.stringify({ i, code, stderr }) + "\n";

const pyTraceback = (file: string, line: number, message: string): string =>
  `  File "${file}", line ${line}\n    x = (\nSyntaxError: ${message}\n`;

describe("scoreScriptLint checks python scripts in one process (#1052)", () => {
  let base: string;
  let dir: string;
  let linters: string;

  type Run = {
    exitCode: number;
    stdout: string;
    stderr: string;
    signal?: string;
    timedOut?: boolean;
  };
  const NO_OUTPUT: Run = { exitCode: 0, stdout: "", stderr: "" };

  /** The copies python3 was given on stdin, one array per such call. */
  let batches: string[][];
  /** The scripts python3 was given one at a time, by name. */
  let singles: string[];

  /**
   * What python3 does with a script it is given on its own: a different
   * outcome for each of a.py … e.py, so a finding that lands on the wrong
   * script shows.
   */
  async function single(copy: string): Promise<Run> {
    switch (basename(copy)) {
      case "a.py":
        throw Object.assign(new Error("spawn EACCES"), { code: "EACCES" });
      case "b.py":
        throw Object.assign(new Error("spawn EMFILE"), { code: "EMFILE" });
      case "c.py":
        return { exitCode: 127, stdout: "", stderr: "spawn python3 ENOENT" };
      case "d.py":
        return {
          exitCode: 1,
          stdout: "",
          stderr: pyTraceback(copy, 3, "'(' was never closed"),
        };
      default:
        return NO_OUTPUT;
    }
  }

  /** The report when every script is checked on its own (see `single`). */
  const EACH_ON_ITS_OWN = {
    score: 6,
    findings: [
      "[WARNING] scripts/a.py:* — Linter could not be run: EACCES",
      "[python] scripts/b.py: lint skipped — could not start python3: EMFILE",
      "[python] scripts/c.py: lint skipped — python3 is not installed",
      "[ERROR] scripts/d.py:3 — SyntaxError: '(' was never closed",
      "Found 1 error(s) and 1 warning(s) across 3 script(s).",
    ],
  };

  /** python3 answers the call that has stdin with `batch`, any other with `single`. */
  function mockPython(batch: (copies: string[]) => Promise<Run>): void {
    runCommandMock.mockImplementation(
      async (argv: string[], opts?: RunCommandOptions) => {
        if (basename(argv[0]) !== "python3")
          return { exitCode: 0, stdout: "[]", stderr: "" };
        if (opts?.input === undefined) {
          singles.push(basename(argv[argv.length - 1]));
          return single(argv[argv.length - 1]);
        }
        const copies = JSON.parse(String(opts.input)) as string[];
        batches.push(copies);
        return batch(copies);
      },
    );
  }

  const indexOf = (copies: string[], name: string): number =>
    copies.findIndex((c) => basename(c) === name);

  async function writeScripts(names: string[]): Promise<void> {
    await mkdir(join(dir, "scripts"), { recursive: true });
    await writeFile(
      join(dir, "SKILL.md"),
      '---\nname: p1052\ndescription: "Use when testing."\nlicense: MIT\n---\n\n# P1052\n',
    );
    for (const name of names) {
      await writeFile(join(dir, "scripts", name), "print('hi')\n");
    }
  }

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "lint-1052-"));
    dir = join(base, "p1052");
    runCommandMock.mockReset();
    linters = await fakeLinterPath(base);
    batches = [];
    singles = [];
    await writeScripts(["a.py", "b.py", "c.py", "d.py", "e.py"]);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(base, { recursive: true, force: true });
  });

  it("starts exactly one python3 for all the python scripts", async () => {
    await writeFile(join(dir, "scripts", "run.sh"), "#!/bin/bash\necho hi\n");
    mockPython(async (copies) => ({
      ...NO_OUTPUT,
      stdout: copies.map((_, i) => batchRecord(i, 0, "")).join(""),
    }));

    const result = await scoreScriptLint(dir);

    const pythonCalls = runCommandMock.mock.calls.filter(
      (c) => basename(c[0][0]) === "python3",
    );
    expect(pythonCalls.map((c) => c[0][0])).toEqual([join(linters, "python3")]);
    expect(batches).toHaveLength(1);
    expect(batches[0].map((c) => basename(c)).sort()).toEqual([
      "a.py",
      "b.py",
      "c.py",
      "d.py",
      "e.py",
    ]);
    // Private copies, in the folder python3 runs in: never the skill's files.
    const cwd = (pythonCalls[0][1] as RunCommandOptions).cwd!;
    expect(basename(cwd)).toMatch(/^asm-lint-/);
    for (const copy of batches[0]) {
      expect(relative(cwd, copy)).not.toMatch(/^\.\./);
      expect(relative(dir, copy)).toMatch(/^\.\./);
    }
    expect(singles).toEqual([]);
    expect(result.score).toBe(10);
    expect(result.findings).toEqual(["Linted 6 script(s) — no issues found."]);
  });

  it("checks a lone python script on its own, without stdin", async () => {
    await rm(dir, { recursive: true, force: true });
    await writeScripts(["d.py"]);
    mockPython(async () => NO_OUTPUT);

    const result = await scoreScriptLint(dir);

    expect(batches).toEqual([]);
    expect(singles).toEqual(["d.py"]);
    expect(result.findings).toEqual([
      "[ERROR] scripts/d.py:3 — SyntaxError: '(' was never closed",
      "Found 1 error(s) and 0 warning(s) across 1 script(s).",
    ]);
  });

  it("starts no python3 when it is not installed", async () => {
    await rm(join(linters, "python3"));
    mockPython(async () => NO_OUTPUT);

    const result = await scoreScriptLint(dir);

    expect(runCommandMock).not.toHaveBeenCalled();
    expect(result.findings).toEqual([
      ...["a", "b", "c", "d", "e"].map(
        (n) =>
          `[python] scripts/${n}.py: lint skipped — python3 is not installed`,
      ),
      "No script was linted: no linter is installed for these scripts.",
    ]);
  });

  it("reports each script from its own record", async () => {
    mockPython(async (copies) => ({
      exitCode: 0,
      stderr: "",
      stdout: copies
        .map((copy, i) =>
          basename(copy) === "b.py"
            ? batchRecord(
                i,
                1,
                pyTraceback(copy, 7, "invalid character '€' (U+20AC)"),
              )
            : basename(copy) === "c.py"
              ? batchRecord(i, 1, "[Errno 13] Permission denied: 'c.py'")
              : batchRecord(i, 0, ""),
        )
        .join(""),
    }));

    const result = await scoreScriptLint(dir);

    expect(singles).toEqual([]);
    expect(result.score).toBe(6);
    expect(result.findings).toEqual([
      "[ERROR] scripts/b.py:7 — SyntaxError: invalid character '€' (U+20AC)",
      "[WARNING] scripts/c.py:* — Linter exited with code 1: [Errno 13] Permission denied: 'c.py'",
      "Found 1 error(s) and 1 warning(s) across 5 script(s).",
    ]);
  });

  it("keeps the reported scripts' findings and checks the rest on their own when python3 is killed", async () => {
    // Killed while writing d.py's record: a.py and e.py are reported, d.py's
    // record has no end, b.py and c.py have none.
    mockPython(async (copies) => ({
      exitCode: -1,
      signal: "SIGKILL",
      stderr: "",
      stdout:
        batchRecord(
          indexOf(copies, "e.py"),
          1,
          pyTraceback(copies[indexOf(copies, "e.py")], 7, "invalid syntax"),
        ) +
        batchRecord(indexOf(copies, "a.py"), 0, "") +
        batchRecord(indexOf(copies, "d.py"), 0, "").trimEnd(),
    }));

    const result = await scoreScriptLint(dir);

    expect(batches).toHaveLength(1);
    expect(singles.sort()).toEqual(["b.py", "c.py", "d.py"]);
    expect(result.score).toBe(4);
    expect(result.findings).toEqual([
      "[python] scripts/b.py: lint skipped — could not start python3: EMFILE",
      "[python] scripts/c.py: lint skipped — python3 is not installed",
      "[ERROR] scripts/d.py:3 — SyntaxError: '(' was never closed",
      "[ERROR] scripts/e.py:7 — SyntaxError: invalid syntax",
      "Found 2 error(s) and 0 warning(s) across 3 script(s).",
    ]);
  });

  it("checks only the script with no record on its own when python3 exits 0", async () => {
    mockPython(async (copies) => ({
      ...NO_OUTPUT,
      stdout: copies
        .map((copy, i) =>
          basename(copy) === "c.py" ? "" : batchRecord(i, 0, ""),
        )
        .join(""),
    }));

    const result = await scoreScriptLint(dir);

    expect(singles).toEqual(["c.py"]);
    expect(result.score).toBe(10);
    expect(result.findings).toEqual([
      "[python] scripts/c.py: lint skipped — python3 is not installed",
      "Linted 4 script(s) — no issues found.",
    ]);
  });

  it("takes the first record for a script and drops one for no script", async () => {
    mockPython(async (copies) => ({
      ...NO_OUTPUT,
      stdout:
        batchRecord(0, 1, pyTraceback(copies[0], 7, "invalid syntax")) +
        batchRecord(0, 0, "") +
        batchRecord(copies.length, 1, pyTraceback(copies[0], 9, "forged")) +
        copies.map((_, i) => batchRecord(i, 0, "")).join(""),
    }));

    const result = await scoreScriptLint(dir);

    expect(singles).toEqual([]);
    expect(result.score).toBe(7);
    expect(result.findings).toEqual([
      `[ERROR] scripts/${basename(batches[0][0])}:7 — SyntaxError: invalid syntax`,
      "Found 1 error(s) and 0 warning(s) across 5 script(s).",
    ]);
  });

  const reject = (code: string) => async (): Promise<Run> => {
    throw Object.assign(new Error(`spawn ${code}`), { code });
  };
  const answer = (run: Partial<Run>) => async (): Promise<Run> => ({
    ...NO_OUTPUT,
    ...run,
  });
  // One line each for index 0, none of them a record.
  const NOT_RECORDS = [
    "null",
    '[0, 0, ""]',
    '"0"',
    '{"i": "0", "code": 0, "stderr": ""}',
    '{"i": 0.5, "code": 0, "stderr": ""}',
    '{"i": -1, "code": 0, "stderr": ""}',
    '{"i": 5, "code": 0, "stderr": ""}',
    '{"i": 0, "code": "0", "stderr": ""}',
    '{"i": 0, "code": 0.5, "stderr": ""}',
    '{"i": 0, "code": 0}',
    '{"i": 0, "code": 0, "stderr": null}',
    '{"i": 0, "code": 0, "stderr": ""',
    "SyntaxError: not json",
    "",
  ];

  it.each<[string, (copies: string[]) => Promise<Run>]>([
    ["is killed", answer({ exitCode: -1, signal: "SIGKILL" })],
    [
      "exits abnormally",
      answer({ exitCode: 1, stderr: "Fatal Python error: Segmentation fault" }),
    ],
    ["exits 0 without a word", answer({})],
    ["is missing (exit 127)", answer({ exitCode: 127 })],
    ["runs out of time (exit 124)", answer({ exitCode: 124, timedOut: true })],
    ["cannot be run (EACCES)", reject("EACCES")],
    ["cannot be started (EMFILE)", reject("EMFILE")],
    [
      "prints lines that are not records",
      answer({ stdout: NOT_RECORDS.join("\n") + "\n" }),
    ],
    [
      "is cut off in its first record",
      answer({
        exitCode: -1,
        signal: "SIGKILL",
        stdout: batchRecord(0, 0, "").trimEnd(),
      }),
    ],
  ])(
    "checks every script on its own when the one python3 %s",
    async (_label, batch) => {
      mockPython(batch);

      const result = await scoreScriptLint(dir);

      expect(batches).toHaveLength(1);
      expect(singles.sort()).toEqual(["a.py", "b.py", "c.py", "d.py", "e.py"]);
      expect({ score: result.score, findings: result.findings }).toEqual(
        EACH_ON_ITS_OWN,
      );
    },
  );
});

// Issue #823 — `python3 -m py_compile` wrote __pycache__/<name>.cpython-*.pyc
// into the evaluated skill's folder (PYTHONDONTWRITEBYTECODE does not stop
// it). These tests run the real interpreter through the real runCommand.

const HAS_PYTHON =
  spawnSync("python3", ["--version"], { stdio: "ignore" }).status === 0;

type Snapshot = Record<string, { type: string; size: number; mtimeMs: number }>;

async function snapshotTree(root: string): Promise<Snapshot> {
  const out: Snapshot = {};
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir)) {
      const full = join(dir, entry);
      const s = await lstat(full);
      out[relative(root, full)] = {
        type: s.isDirectory() ? "dir" : s.isFile() ? "file" : "other",
        size: s.isDirectory() ? 0 : s.size,
        mtimeMs: s.mtimeMs,
      };
      if (s.isDirectory()) await walk(full);
    }
  }
  const rootStat = await lstat(root);
  out["."] = { type: "dir", size: 0, mtimeMs: rootStat.mtimeMs };
  await walk(root);
  return out;
}

// Broken and clean sources covering each stderr shape py_compile prints:
// a located SyntaxError, the "Sorry: <Error>: …" form for SyntaxError
// subclasses, an unlocated SyntaxError, an encoding error, a warning on a
// clean compile, and a clean file.
const PY_SOURCES: Record<string, string> = {
  "unclosed.py": "def broken(\n    # Missing closing paren\n",
  "indent.py": "def f():\nreturn 1\n",
  "tabs.py": "if 1:\n\tx = 1\n        y = 2\n",
  "nul.py": "x = 1\0\n",
  "coding.py": "# -*- coding: bogus -*-\nx = 1\n",
  "outside.py": "return 5\n",
  "warn.py": 'x = "\\d"\n',
  "ok.py": "print('hi')\n",
};

async function writePySkill(dir: string, name: string): Promise<void> {
  await mkdir(join(dir, "scripts"), { recursive: true });
  await writeFile(
    join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: "Use when testing. Prints hi."\nlicense: MIT\n---\n\n# ${name}\n\nRun \`python3 scripts/ok.py\`.\n`,
  );
  for (const [file, src] of Object.entries(PY_SOURCES)) {
    await writeFile(join(dir, "scripts", file), src);
  }
}

describe.skipIf(!HAS_PYTHON)(
  "Python syntax lint leaves the skill folder unchanged (#823)",
  () => {
    let base: string;
    let realRunCommand: typeof import("./utils/spawn").runCommand;

    beforeEach(async () => {
      base = await mkdtemp(join(tmpdir(), "lint-823-"));
      realRunCommand = (
        await vi.importActual<typeof import("./utils/spawn")>("./utils/spawn")
      ).runCommand;
      runCommandMock.mockReset();
      runCommandMock.mockImplementation(
        (argv: string[], opts?: RunCommandOptions) =>
          realRunCommand(argv, opts),
      );
    });

    afterEach(async () => {
      vi.unstubAllEnvs();
      await chmod(base, 0o755).catch(() => {});
      for (const entry of await readdir(base, { recursive: true })) {
        await chmod(join(base, entry), 0o755).catch(() => {});
      }
      await rm(base, { recursive: true, force: true });
    });

    it.each([
      ["without PYTHONDONTWRITEBYTECODE", undefined],
      ["with PYTHONDONTWRITEBYTECODE=1", "1"],
    ])(
      "asm eval writes nothing into the skill dir (%s)",
      async (_label, dontWrite) => {
        if (dontWrite === undefined) {
          vi.stubEnv("PYTHONDONTWRITEBYTECODE", undefined);
        } else {
          vi.stubEnv("PYTHONDONTWRITEBYTECODE", dontWrite);
        }
        const dir = join(base, "s1");
        await writePySkill(dir, "s1");
        const before = await snapshotTree(dir);

        const report = await evaluateSkill(dir);

        expect(await snapshotTree(dir)).toEqual(before);
        const lint = report.categories.find((c) => c.id === "script-lint")!;
        expect(lint.findings.join("\n")).not.toMatch(/skipped/);
        expect(runCommandMock).toHaveBeenCalled();
      },
    );

    it("reports the same findings and score as `python3 -m py_compile`", async () => {
      const legacyDir = join(base, "legacy", "s1");
      const currentDir = join(base, "current", "s1");
      await writePySkill(legacyDir, "s1");
      await writePySkill(currentDir, "s1");

      // Legacy: the pre-#823 command line, run on its own copy of the skill.
      // `-E` keeps the shell's PYTHON* vars (PYTHONWARNINGS, PYTHONPATH, …)
      // out of it, as `-I` does for the current command, so the comparison
      // does not depend on the developer's environment. `-W ignore` matches
      // the current command (#891): warn.py's SyntaxWarning never reaches
      // the parser, and it changes neither exit code nor score.
      // The linter is handed a private copy of each script (#831), named as
      // the script; map it back to the script it copies.
      const asScript = (file: string) => join("scripts", basename(file));
      // Two or more scripts are checked by one python3 that is given the
      // copies on stdin (#1052). The legacy side answers that call with no
      // record, so each script is then checked on its own, as before.
      const legacyRuns: Record<string, unknown> = {};
      runCommandMock.mockImplementation(
        async (argv: string[], opts?: RunCommandOptions) => {
          if (opts?.input !== undefined)
            return { exitCode: 1, stdout: "", stderr: "" };
          const file = argv[argv.length - 1];
          const result = await realRunCommand([
            "python3",
            "-E",
            "-W",
            "ignore",
            "-m",
            "py_compile",
            file,
          ]);
          legacyRuns[asScript(file)] = {
            exitCode: result.exitCode,
            stderr: result.stderr.split(dirname(file)).join("<skill>/scripts"),
          };
          return result;
        },
      );
      const legacy = await scoreScriptLint(legacyDir);

      // Current: the one python3 run, read back per script from its records.
      const currentRuns: Record<string, unknown> = {};
      const currentInputs: unknown[] = [];
      runCommandMock.mockImplementation(
        async (argv: string[], opts?: RunCommandOptions) => {
          currentInputs.push(opts?.input);
          const result = await realRunCommand(argv, opts);
          const files = JSON.parse(String(opts?.input)) as string[];
          for (const line of result.stdout.split("\n").filter(Boolean)) {
            const record = JSON.parse(line) as {
              i: number;
              code: number;
              stderr: string;
            };
            const file = files[record.i];
            currentRuns[asScript(file)] = {
              exitCode: record.code,
              stderr: record.stderr
                .split(dirname(file))
                .join("<skill>/scripts"),
            };
          }
          return result;
        },
      );
      const current = await scoreScriptLint(currentDir);

      expect(currentInputs).toEqual([expect.any(String)]);
      expect(Object.keys(currentRuns).sort()).toEqual(
        Object.keys(PY_SOURCES)
          .map((f) => join("scripts", f))
          .sort(),
      );
      expect(currentRuns).toEqual(legacyRuns);
      expect(current).toEqual(legacy);
      // The broken file still yields its located finding and costs score.
      expect(current.findings).toContain(
        "[ERROR] scripts/unclosed.py:1 — SyntaxError: '(' was never closed",
      );
      // The "Sorry: <Type>: … (file, line N)" form is located too (#891).
      expect(current.findings).toEqual(
        expect.arrayContaining([
          "[ERROR] scripts/tabs.py:3 — TabError: inconsistent use of tabs and spaces in indentation",
          expect.stringMatching(
            /^\[ERROR\] scripts\/indent\.py:2 — IndentationError: expected an indented block/,
          ),
        ]),
      );
      expect(current.score).toBeLessThan(10);
    });

    // #1052: the one-process check against the one-process-per-file check.
    describe("one python3 for all scripts (#1052)", () => {
      /** scoreScriptLint with every script checked on its own, as on main. */
      async function scoreEachOnItsOwn(dir: string) {
        runCommandMock.mockImplementation(
          async (argv: string[], opts?: RunCommandOptions) =>
            opts?.input === undefined
              ? realRunCommand(argv, opts)
              : { exitCode: 1, stdout: "", stderr: "" },
        );
        const result = await scoreScriptLint(dir);
        runCommandMock.mockReset();
        runCommandMock.mockImplementation(
          (argv: string[], opts?: RunCommandOptions) =>
            realRunCommand(argv, opts),
        );
        return result;
      }

      async function writeScripts(
        dir: string,
        scripts: Record<string, string>,
      ): Promise<void> {
        await mkdir(join(dir, "scripts"), { recursive: true });
        await writeFile(
          join(dir, "SKILL.md"),
          '---\nname: s1\ndescription: "Use when testing."\nlicense: MIT\n---\n\n# s1\n',
        );
        for (const [name, source] of Object.entries(scripts)) {
          await writeFile(join(dir, "scripts", name), source);
        }
      }

      it("gives a valid and a broken script the findings each gets on its own", async () => {
        const dir = join(base, "s1");
        await writeScripts(dir, {
          "ok.py": "print('hi')\n",
          "bad.py": "def broken(\n    # Missing closing paren\n",
        });
        const eachOnItsOwn = await scoreEachOnItsOwn(dir);

        const result = await scoreScriptLint(dir);

        expect(
          runCommandMock.mock.calls.map((c) => typeof c[1]?.input),
        ).toEqual(["string"]);
        expect(result).toEqual(eachOnItsOwn);
        expect(result.score).toBe(7);
        expect(result.findings).toEqual([
          "[ERROR] scripts/bad.py:1 — SyntaxError: '(' was never closed",
          "Found 1 error(s) and 0 warning(s) across 2 script(s).",
        ]);
        expect(await runLinter(join(dir, "scripts", "bad.py"), ".py")).toEqual([
          {
            file: join(dir, "scripts", "bad.py"),
            line: 1,
            severity: "error",
            message: "SyntaxError: '(' was never closed",
          },
        ]);
      });

      it("matches for non-ASCII names and messages, an unreadable script and every PY_SOURCES shape", async () => {
        const dir = join(base, "s1");
        await writeScripts(dir, {
          ...PY_SOURCES,
          "naïve tabs.py": "if 1:\n\tx = 1\n        y = 2\n",
          "euro.py": "x = 1 €\n",
          "quote'\"\n<b>.py": "def broken(\n",
          "locked.py": "print('hi')\n",
        });
        await chmod(join(dir, "scripts", "locked.py"), 0o000);
        const eachOnItsOwn = await scoreEachOnItsOwn(dir);

        const result = await scoreScriptLint(dir);

        expect(
          runCommandMock.mock.calls.map((c) => typeof c[1]?.input),
        ).toEqual(["string"]);
        // locked.py's finding names its private copy, a new folder each run.
        const sameCopy = (r: typeof result) => ({
          ...r,
          findings: r.findings.map((f) =>
            f.replace(/asm-lint-[^/\\]+[/\\]\d+/, "<copy>"),
          ),
        });
        expect(sameCopy(result)).toEqual(sameCopy(eachOnItsOwn));
        expect(result.findings).toEqual(
          expect.arrayContaining([
            expect.stringMatching(
              /^\[WARNING\] scripts\/locked\.py:\* — Linter exited with code 1: \[Errno 13\] Permission denied: /,
            ),
            "[ERROR] scripts/euro.py:1 — SyntaxError: invalid character '€' (U+20AC)",
            "[ERROR] scripts/naïve tabs.py:3 — TabError: inconsistent use of tabs and spaces in indentation",
          ]),
        );
      });
    });

    it("scores a read-only skill the same as a writable copy", async () => {
      const writable = join(base, "rw", "s1");
      const readOnly = join(base, "ro", "s1");
      await writePySkill(writable, "s1");
      await writePySkill(readOnly, "s1");
      for (const entry of await readdir(readOnly, { recursive: true })) {
        await chmod(join(readOnly, entry), 0o555);
      }
      await chmod(readOnly, 0o555);
      const before = await snapshotTree(readOnly);

      const rw = await evaluateSkill(writable);
      const ro = await evaluateSkill(readOnly);

      expect(await snapshotTree(readOnly)).toEqual(before);
      expect(ro.overallScore).toBe(rw.overallScore);
      expect(ro.categories).toEqual(rw.categories);
    });
  },
);

// Issue #772 — addresses on domains reserved for documentation and testing
// (RFC 2606 / RFC 6761) are placeholders, not PII, so the email check must
// ignore them while still flagging real-looking addresses and look-alikes.

const IGNORED_EMAILS = [
  "email@example.com",
  "Your Name <you@EXAMPLE.org>",
  "ops@example.net",
  "dev@mail.example.com",
  "a@b.example",
  "x@foo.test",
  "nobody@host.invalid",
  "svc@app.localhost",
  // Never matched by the email regex (it needs a dotted TLD), so this case
  // passes with or without the placeholder filter; bare `localhost` is
  // covered by the isPlaceholderEmail assertion only.
  "dev@localhost",
];

const FLAGGED_EMAILS = [
  "jane.doe@acme-corp.io",
  "user@example.com.evil.io",
  "user@notexample.com",
  "user@example.co",
  "luongnv89@gmail.com",
  "admin@test.com",
  // A non-ASCII letter, combining mark or digit ends the ASCII-only match
  // early (`contact@team.test`, `user@example.com`); a match followed
  // directly by one of those is not exempted as a placeholder.
  "contact@team.testé.fr",
  "user@example.comévil.io",
  // Decomposed accent: U+0301 COMBINING ACUTE ACCENT (\p{M}) after `example`.
  "contact@team.example\u0301.fr",
  // Non-BMP letter: U+1D49C MATHEMATICAL SCRIPT CAPITAL A, a surrogate pair.
  "user@example.com\u{1D49C}",
];

describe("isReservedEmailDomain", () => {
  it.each([
    "example.com",
    "EXAMPLE.ORG",
    "example.net",
    "sub.example.com",
    "b.example",
    "foo.test",
    "host.invalid",
    "app.localhost",
    "localhost",
    "example.com.",
  ])("treats %s as reserved", (domain) => {
    expect(isReservedEmailDomain(domain)).toBe(true);
  });

  it.each([
    "acme-corp.io",
    "example.com.evil.io",
    "notexample.com",
    "example.co",
    "gmail.com",
    "test.com",
    "example.community",
    "localhost.com",
    "mytest",
  ])("does not treat %s as reserved", (domain) => {
    expect(isReservedEmailDomain(domain)).toBe(false);
  });

  it("isPlaceholderEmail checks the domain after the last @", () => {
    expect(isPlaceholderEmail("user@example.com")).toBe(true);
    expect(isPlaceholderEmail("dev@localhost")).toBe(true);
    expect(isPlaceholderEmail("user@example.com.evil.io")).toBe(false);
    expect(isPlaceholderEmail("no-at-sign")).toBe(false);
  });
});

describe("scorePII reserved email domains (#772)", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pii-772-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function writeSkill(body: string, extra?: [string, string]) {
    await writeFile(
      join(dir, "SKILL.md"),
      `---\nname: pii-772\ndescription: Test skill.\n---\n# Test\n\n${body}\n`,
    );
    if (extra) await writeFile(join(dir, extra[0]), extra[1]);
  }

  it.each(IGNORED_EMAILS)("ignores %s", async (email) => {
    await writeSkill(`Contact: ${email}`);
    const pii = await scorePII(dir);
    expect(pii.score).toBe(10);
    expect(pii.findings).toEqual(["No PII detected in skill files."]);
  });

  it.each(FLAGGED_EMAILS)("still flags %s", async (email) => {
    await writeSkill(`Contact: ${email}`);
    const pii = await scorePII(dir);
    expect(pii.score).toBe(8);
    expect(pii.findings).toContain("[email] SKILL.md:7 — found 1 match(es)");
  });

  it("ignores the skill-creator scaffold placeholder in a script", async () => {
    await writeSkill("Clean body.", [
      "init_skill.py",
      'TEMPLATE = """\n  author: [TODO: Your Name <email@example.com>]\n"""\n',
    ]);
    const pii = await scorePII(dir);
    expect(pii.score).toBe(10);
  });

  it("counts only real addresses on a line that mixes both", async () => {
    await writeSkill(
      "Write to you@example.com or jane.doe@acme-corp.io or dev@foo.test",
    );
    const pii = await scorePII(dir);
    expect(pii.score).toBe(8);
    expect(pii.findings).toContain("[email] SKILL.md:7 — found 1 match(es)");
  });
});

// Issue #841 — a versioned file name or package spec (`web@0.4.1.js`,
// `lib@3.7.1.min.js`) has the `local@domain.tld` shape, so the email regex
// matched it and a skill pinning a CDN file lost 2 pii points. Specs without
// an alphabetic tail (`pkg@1.2.3`, `pkg@latest`, `/name@0/`) never matched
// the regex; they are listed so both shapes stay covered.

const VERSION_SPECS = [
  "web@0.4.1.js",
  "https://ui-sdk.dev/web@0.4.1.js",
  "name@1.2.3.js",
  "name@0.js",
  "lib@3.7.1.min.js",
  "pkg@1.2.3-beta.rc",
  "styles@2.0.css",
  "/name@0/",
  "https://cdn.example.dev/npm/web@0/dist/web.js",
  "pkg@1.2.3",
  "@scope/pkg@1.2.3",
  "pkg@^1.2",
  "pkg@latest",
  "react@19.0.0",
];

const REAL_EMAILS = [
  "jane.doe@acme-corp.io",
  "a+b@sub.example.co.uk",
  "[Mail me](mailto:jane.doe@acme-corp.io)",
  "<jane.doe@acme-corp.io>",
  // Digit-led domains are real mail providers, not versions.
  "user@163.com",
  "user@126.net",
  "ops@1and1.com",
];

describe("scorePII versioned file names and package specs (#841)", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pii-841-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function writeSkill(body: string) {
    await writeFile(
      join(dir, "SKILL.md"),
      `---\nname: pii-841\ndescription: Test skill.\n---\n# Test\n\n${body}\n`,
    );
  }

  it.each(VERSION_SPECS)("does not report %s as an email", async (spec) => {
    await writeSkill(`Load \`${spec}\` before rendering.`);
    const pii = await scorePII(dir);
    expect(pii.score).toBe(10);
    expect(pii.findings).toEqual(["No PII detected in skill files."]);
  });

  it("scores the issue's reproduction line as clean", async () => {
    await writeSkill(
      "Load `https://ui-sdk.dev/web@0.4.1.js` and pin `react@19.0.0`.",
    );
    const pii = await scorePII(dir);
    expect(pii.score).toBe(10);
    expect(pii.findings).toEqual(["No PII detected in skill files."]);
  });

  it.each(REAL_EMAILS)("still reports %s as an email", async (email) => {
    await writeSkill(`Contact: ${email}`);
    const pii = await scorePII(dir);
    expect(pii.score).toBe(8);
    expect(pii.findings).toContain("[email] SKILL.md:7 — found 1 match(es)");
  });

  it("counts only the real address on a line that mixes both", async () => {
    await writeSkill(
      "Pin `web@0.4.1.js` and `lib@3.7.1.min.js`, then mail jane.doe@acme-corp.io",
    );
    const pii = await scorePII(dir);
    expect(pii.score).toBe(8);
    expect(pii.findings).toContain("[email] SKILL.md:7 — found 1 match(es)");
  });

  it("leaves the other PII categories unchanged", async () => {
    await writeSkill("Pin `web@0.4.1.js` or call 555-123-4567.");
    const pii = await scorePII(dir);
    expect(pii.score).toBe(8);
    expect(pii.findings).toContain("[phone] SKILL.md:7 — found 1 match(es)");
    expect(pii.findings.some((f) => f.startsWith("[email]"))).toBe(false);
  });
});

// Issue #965 — matchAll tried the email pattern at every word boundary in a
// run of local-part characters, and each try scanned to the run's end, so a
// long run with no `@` took quadratic time. findEmails tries it once per `@`.

describe("findEmails (#965)", () => {
  it.each([
    "Contact jane.doe@acme-corp.io or ops@163.com.",
    "a@b.com.x@d.org",
    "..a@b.com",
    ".-a@b.com",
    "a@@b.com a@b@c.com @a.com a@.com",
    "x@a.b.c.de1 x@a.co_ x@a.c x@a..com",
    "git@github.com:org/repo.git https://x.com/@handle @user",
    "user [at] acme [dot] com, user(at)acme.com, user @ acme.com",
    "<jane@acme.io>, (jane@acme.io), [jane@acme.io]: jane@acme.io's",
    "web@0.4.1.js @scope/pkg@1.2.3 a%40b.com %2Fa@b.io",
    "contact@team.testé.fr user@example.com\u{1D49C} é@x.io x_y@a.io",
  ])("finds what matchAll(EMAIL_PATTERN) finds in %j", (line) => {
    const actual = findEmails(line).map((m) => [m.index, m[0]]);
    const expected = [...line.matchAll(EMAIL_PATTERN)].map((m) => [
      m.index,
      m[0],
    ]);
    expect(actual).toEqual(expected);
  });
});

describe("scorePII in linear time (#965)", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pii-965-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it.each([
    ["the issue's percent-escape run", "](a", "%2F", "x)", 65_536, 10],
    ["a run of letters and dots", "", "a.", "", 65_536, 10],
    ["a run of digits and hyphens", "", "-1", "", 65_536, 10],
    ["a run that ends at an @", "", "+a", "@", 65_536, 10],
    // The ignore check's trailing-dot trim tried every dot in the domain.
    ["a dot run inside a domain", "x@a", ".", "com", 131_072, 8],
  ])(
    "reads %s in linear time",
    async (_label, prefix, unit, suffix, count, score) => {
      // Before #965 each of these took 50 s or more on a 2-core CI-class host,
      // 10x the bound, so a revert still fails on a core 2-2.5x faster. They
      // now take under 0.1 s.
      await writeFile(
        join(dir, "SKILL.md"),
        `---\nname: pii-965\ndescription: Test skill.\n---\n# Test\n\n${prefix}${unit.repeat(count)}${suffix}\n`,
      );
      const started = Date.now();
      const pii = await scorePII(dir);
      expect(Date.now() - started).toBeLessThan(5000);
      expect(pii.score).toBe(score);
    },
  );

  it("keeps a reserved domain reserved after a long dot run", () => {
    const started = Date.now();
    expect(isReservedEmailDomain(`example.com${".".repeat(131_072)}`)).toBe(
      true,
    );
    expect(isReservedEmailDomain(`a${".".repeat(131_072)}com`)).toBe(false);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

// Issue #972 — script linting must pass maxOutputBytes and timeoutMs to
// runCommand and report explicit findings when either bound is hit.
describe("script linter output and timeout caps (#972)", () => {
  let base: string;
  let linters: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "lint-972-"));
    linters = join(base, "bin");
    await mkdir(linters);
    for (const name of ["shellcheck", "python3"]) {
      const p = join(linters, name);
      await writeFile(p, "#!/bin/sh\n");
      await chmod(p, 0o755);
    }
    vi.stubEnv("PATH", linters);
    runCommandMock.mockReset();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(base, { recursive: true, force: true });
  });

  it("passes default maxOutputBytes and timeoutMs to runCommand", async () => {
    runCommandMock.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });

    await runLinter(SH_FILE, ".sh");

    expect(runCommandMock).toHaveBeenCalledWith(
      [
        process.platform === "win32"
          ? "shellcheck"
          : join(linters, "shellcheck"),
        "--norc",
        "--format=json1",
        SH_FILE,
      ],
      expect.objectContaining({
        maxOutputBytes: LINTER_MAX_OUTPUT_BYTES,
        timeoutMs: LINTER_TIMEOUT_MS,
      }),
    );
  });

  it.each([
    [
      ".sh",
      SH_FILE,
      {
        exitCode: 124,
        stdout: '{"comments":[{"line":1,"level":"error","message":"partial"}',
        stderr: "",
        outputLimitExceeded: true,
      },
    ],
    [
      ".py",
      "/tmp/skill/big.py",
      {
        exitCode: 124,
        stdout: "",
        stderr: '  File "/tmp/skill/big.py", line 1\nSyntaxError: partial',
        outputLimitExceeded: true,
      },
    ],
  ])(
    "reports lint output truncated for %s without parsing partial output",
    async (ext, file, mockResult) => {
      runCommandMock.mockResolvedValue(mockResult);

      const findings = await runLinter(file, ext);

      expect(findings).toEqual([
        {
          file,
          line: 0,
          severity: "error",
          message: "Linter stopped: lint output truncated (exceeded 1 MiB)",
          outputTruncated: true,
        },
      ]);
    },
  );

  it.each([
    [".sh", SH_FILE],
    [".py", "/tmp/skill/slow.py"],
  ])("reports linter timed out for %s", async (ext, file) => {
    runCommandMock.mockResolvedValue({
      exitCode: 124,
      stdout: "",
      stderr: "",
      timedOut: true,
    });

    const findings = await runLinter(file, ext);

    expect(findings).toEqual([
      {
        file,
        line: 0,
        severity: "warning",
        message: "Linter stopped: linter timed out after 15s",
      },
    ]);
  });

  it("zeroes scoreScriptLint on a single script whose lint output is truncated", async () => {
    const skill = join(base, "skill-truncated");
    await mkdir(join(skill, "scripts"), { recursive: true });
    await writeFile(
      join(skill, "SKILL.md"),
      "---\nname: truncated\ndescription: Test skill.\n---\n# Truncated\n",
    );
    await writeFile(join(skill, "scripts", "noisy.sh"), "#!/bin/sh\necho hi\n");

    runCommandMock.mockResolvedValue({
      exitCode: 124,
      stdout: '{"comments":[{"line":1,"level":"error","message":"partial"}',
      stderr: "",
      outputLimitExceeded: true,
    });

    const result = await scoreScriptLint(skill);

    expect(result.score).toBe(0);
    expect(result.findings).toEqual(
      expect.arrayContaining([
        "[ERROR] scripts/noisy.sh:* — Linter stopped: lint output truncated (exceeded 1 MiB)",
        "Found 1 error(s) and 0 warning(s) across 1 script(s).",
      ]),
    );
  });

  it("preserves normal single-script scoring when lint output fits within the cap", async () => {
    const skill = join(base, "skill-normal");
    await mkdir(join(skill, "scripts"), { recursive: true });
    await writeFile(
      join(skill, "SKILL.md"),
      "---\nname: normal\ndescription: Test skill.\n---\n# Normal\n",
    );
    await writeFile(join(skill, "scripts", "check.sh"), "#!/bin/sh\necho hi\n");

    runCommandMock.mockResolvedValueOnce({
      exitCode: 0,
      stdout: "",
      stderr: "",
    });
    expect((await scoreScriptLint(skill)).score).toBe(10);

    runCommandMock.mockResolvedValueOnce({
      exitCode: 1,
      stdout: JSON.stringify({
        comments: [
          {
            line: 2,
            level: "warning",
            message: "Double quote to prevent globbing",
          },
        ],
      }),
      stderr: "",
    });
    expect((await scoreScriptLint(skill)).score).toBe(9);

    runCommandMock.mockResolvedValueOnce({
      exitCode: 1,
      stdout: JSON.stringify({
        comments: [{ line: 2, level: "error", message: "Syntax error" }],
      }),
      stderr: "",
    });
    expect((await scoreScriptLint(skill)).score).toBe(7);
  });

  it("surfaces truncation and timeout findings in scoreScriptLint", async () => {
    const skill = join(base, "skill");
    await mkdir(join(skill, "scripts"), { recursive: true });
    await writeFile(
      join(skill, "SKILL.md"),
      "---\nname: capped\ndescription: Test skill.\n---\n# Capped\n",
    );
    await writeFile(join(skill, "scripts", "noisy.sh"), "#!/bin/sh\necho hi\n");
    await writeFile(join(skill, "scripts", "slow.py"), "x = 1\n");

    runCommandMock.mockImplementation(async (argv: string[]) => {
      const target = argv[argv.length - 1];
      if (target.endsWith(".sh")) {
        return {
          exitCode: 124,
          stdout: '{"comments":[',
          stderr: "",
          outputLimitExceeded: true,
        };
      }
      return { exitCode: 124, stdout: "", stderr: "", timedOut: true };
    });

    const result = await scoreScriptLint(skill);

    expect(result.score).toBe(0);
    expect(result.findings).toEqual(
      expect.arrayContaining([
        "[ERROR] scripts/noisy.sh:* — Linter stopped: lint output truncated (exceeded 1 MiB)",
        "[WARNING] scripts/slow.py:* — Linter stopped: linter timed out after 15s",
      ]),
    );
  });

  it.skipIf(process.platform === "win32")(
    "enforces maxOutputBytes and timeoutMs end-to-end against real child processes",
    async () => {
      const { runCommand: realRunCommand } =
        await vi.importActual<typeof import("./utils/spawn")>("./utils/spawn");
      runCommandMock.mockImplementation(
        (argv: string[], opts?: import("./utils/spawn").RunCommandOptions) =>
          realRunCommand(argv, opts),
      );

      // Noisy linter: writes well over 1 KiB to stdout immediately.
      await writeFile(
        join(linters, "shellcheck"),
        `#!/bin/sh\nexec "${process.execPath}" -e "process.stdout.write('x'.repeat(65536))"\n`,
      );
      await chmod(join(linters, "shellcheck"), 0o755);

      // Hanging linter: sleeps well past the 200ms test timeout.
      await writeFile(
        join(linters, "python3"),
        `#!/bin/sh\nexec "${process.execPath}" -e "setTimeout(() => {}, 10000)"\n`,
      );
      await chmod(join(linters, "python3"), 0o755);

      const truncated = await runLinter(SH_FILE, ".sh", {
        maxOutputBytes: 1024,
        timeoutMs: 10_000,
      });
      expect(truncated).toEqual([
        {
          file: SH_FILE,
          line: 0,
          severity: "error",
          message: "Linter stopped: lint output truncated (exceeded 1 KiB)",
          outputTruncated: true,
        },
      ]);

      const started = Date.now();
      const timedOut = await runLinter("/tmp/skill/hang.py", ".py", {
        timeoutMs: 200,
        maxOutputBytes: 1024 * 1024,
      });
      expect(Date.now() - started).toBeLessThan(5000);
      expect(timedOut).toEqual([
        {
          file: "/tmp/skill/hang.py",
          line: 0,
          severity: "warning",
          message: "Linter stopped: linter timed out after 200ms",
        },
      ]);
    },
  );
});
