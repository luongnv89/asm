import { describe, it, expect } from "vitest";
import { mkdtemp, readdir, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { execFileSync } from "child_process";
import { shellCommand, shellQuote, UnsafeShellWordError } from "./shell-quote";

// Words a skill name, path or ref could hold that a shell would act on.
const HOSTILE_WORDS = [
  "plain",
  "with space",
  "it's",
  "''",
  'double "quoted"',
  "$(touch PWNED_subst)",
  "`touch PWNED_backtick`",
  "; touch PWNED_semicolon",
  "&& touch PWNED_and",
  "| touch PWNED_pipe",
  "> PWNED_redirect",
  "-rf",
  "--help",
  "*",
  "~",
  "$HOME",
  "${IFS}",
  "#comment",
  "",
  "ünïcödé ✓",
];

describe("shellQuote", () => {
  it("wraps a word in single quotes and escapes embedded quotes", () => {
    expect(shellQuote("abc")).toBe("'abc'");
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
    expect(shellQuote("")).toBe("''");
  });

  it.each([
    ["newline", "a\nb"],
    ["carriage return", "a\rb"],
    ["NUL", "a\0b"],
    ["ESC", "a\x1b[31mb"],
    ["DEL", "a\x7fb"],
    ["TAB", "a\tb"],
    // fish reads \' and \\ as escapes inside single quotes.
    ["backslash", "\\"],
    ["backslash before a quote", "a\\';touch x;#"],
    // csh/tcsh expand history at ! even inside single quotes.
    ["!", "!"],
    ["history reference", "a!!b"],
  ])("refuses a word with a %s", (_label, word) => {
    expect(() => shellQuote(word)).toThrow(UnsafeShellWordError);
  });

  it("refuses a backslash anywhere in a command line", () => {
    expect(() => shellCommand(["asm", "--name", "a\\b"])).toThrow(/backslash/);
  });
});

describe("shellCommand", () => {
  it("refuses an empty word list", () => {
    expect(() => shellCommand([])).toThrow();
  });

  // `sh -c` parses the line the way a remote login shell would: every word
  // must come back byte for byte and nothing may run.
  it.skipIf(process.platform === "win32")(
    "round-trips hostile words through sh unchanged and runs nothing",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "asm-shell-quote-"));
      try {
        const line = shellCommand([
          process.execPath,
          "-e",
          "process.stdout.write(JSON.stringify(process.argv.slice(1)))",
          ...HOSTILE_WORDS,
        ]);
        const out = execFileSync("/bin/sh", ["-c", line], {
          cwd: dir,
          encoding: "utf-8",
        });
        expect(JSON.parse(out)).toEqual(HOSTILE_WORDS);
        expect(await readdir(dir)).toEqual([]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});
