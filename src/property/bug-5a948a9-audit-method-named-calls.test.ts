// Property test for 5a948a9 (#809): audit treated any eval/exec/spawn/
// Function followed by "(" as a real call; the fix downgrades method-shaped
// matches without dropping any. Documented by CALL_CANDIDATE ("The rules
// before #809 ... every line they match is reported") and isRealCall ("in
// any other file every candidate is real, as before #809").
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { isRealCall, scanCode } from "../security-auditor-scan";

const SEED = 809;
type Name = "eval" | "exec" | "spawn" | "Function";

// The rules as they were before #809.
const OLD_RULE: Record<Name, RegExp> = {
  eval: /\beval\s*\(/,
  exec: /\bexec\s*\(/,
  spawn: /\bspawn\s*\(/,
  Function: /\bFunction\s*\(/,
};
const CRITICAL_CATEGORY: Record<Name, string> = {
  eval: "Dynamic code execution",
  exec: "Shell execution",
  spawn: "Shell execution",
  Function: "Dynamic code execution",
};
const METHOD_CATEGORY = "Method named eval/exec/spawn/Function";

interface Finding {
  category: string;
  severity: "critical" | "warning" | "info";
}

function findings(relPath: string, line: string): Finding[] {
  return scanCode([{ relPath, content: line, lineCount: 1 }]).flatMap((c) =>
    c.matches
      .filter((m) => m.line === 1)
      .map((m) => ({ category: c.category, severity: m.severity })),
  );
}

const isCritical = (name: Name) => (f: Finding) =>
  f.category === CRITICAL_CATEGORY[name] && f.severity === "critical";
const isMethodWarning = (f: Finding) =>
  f.category === METHOD_CATEGORY && f.severity === "warning";
const dynamicCritical = (f: Finding) =>
  f.severity === "critical" &&
  (f.category === "Dynamic code execution" || f.category === "Shell execution");

const name = fc.constantFrom<Name>("eval", "exec", "spawn", "Function");
const prefix = fc.constantFrom(
  "",
  "x = ",
  "return ",
  "if ",
  "obj.",
  "self.",
  "this.",
  "browser ?.",
  "await page.",
  "window.",
  "builtins.",
  "cp.",
  "new ",
  "...",
  "(g).",
  "function ",
  "def ",
  "    async def ",
);
const gap = fc.constantFrom("", " ", "\t");
const arg = fc.constantFrom("x", "code", "cmd", "user_input", "'ls'");
const suffix = fc.constantFrom("", ";", ")", " {", ":", " # note");
const modelled = fc.constantFrom(
  "run.py",
  "run.js",
  "run.mjs",
  "run.cjs",
  "run.ts",
  "run.tsx",
);
const unmodelled = fc.constantFrom(
  "run.rb",
  "Run.java",
  "run.sh",
  "notes.md",
  "run.pyc",
  "run.pyw",
  "run.go",
);
const candidate = fc.record({ name, prefix, gap, arg, suffix }).map((c) => ({
  name: c.name,
  line: `${c.prefix}${c.name}${c.gap}(${c.arg})${c.suffix}`,
}));

describe("audit keeps every line the old rules flagged (5a948a9, #809)", () => {
  it("reports each old match as critical or as a method warning", () => {
    fc.assert(
      fc.property(
        candidate,
        fc.oneof(modelled, unmodelled),
        ({ name: n, line }, relPath) => {
          expect(OLD_RULE[n].test(line)).toBe(true);
          const found = findings(relPath, line);
          const real = found.some(isCritical(n));
          expect(real || found.some(isMethodWarning)).toBe(true);
          // The classifier only picks the severity of the report.
          if (isRealCall(n, line, relPath)) expect(real).toBe(true);
          else expect(found.some(isMethodWarning)).toBe(true);
        },
      ),
      { seed: SEED, numRuns: 300 },
    );
  });

  it("keeps every candidate critical outside Python and JS/TS files", () => {
    fc.assert(
      fc.property(candidate, unmodelled, ({ name: n, line }, relPath) => {
        expect(isRealCall(n, line, relPath)).toBe(true);
        const found = findings(relPath, line);
        expect(found.some(isCritical(n))).toBe(true);
        expect(found.some((f) => f.category === METHOD_CATEGORY)).toBe(false);
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("downgrades a Python def to a warning, never to nothing", () => {
    fc.assert(
      fc.property(
        name,
        fc.constantFrom("", "    "),
        fc.constantFrom("def ", "async def "),
        fc.constantFrom("x", "node", "sql", "expression"),
        fc.constantFrom("render.py", "engine.py"),
        (n, indent, keyword, param, relPath) => {
          const line = `${indent}${keyword}${n}(self, ${param}):`;
          expect(OLD_RULE[n].test(line)).toBe(true);
          expect(isRealCall(n, line, relPath)).toBe(false);
          const found = findings(relPath, line);
          expect(found.some(isMethodWarning)).toBe(true);
          expect(found.some(dynamicCritical)).toBe(false);
        },
      ),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("downgrades eval/exec on an identifier receiver to a warning", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<Name>("eval", "exec"),
        fc.constantFrom("", "await ", "if "),
        fc.constantFrom("browser", "page", "db", "cursor", "re", "obj", "this"),
        fc.constantFrom(".", "?.", " ."),
        fc.constantFrom("x", "node", "sql", "selector", "line"),
        fc.constantFrom("page.js", "match.ts", "render.py", "db.py"),
        (n, lead, receiver, dot, param, relPath) => {
          const line = `${lead}${receiver}${dot}${n}(${param})`;
          expect(OLD_RULE[n].test(line)).toBe(true);
          expect(isRealCall(n, line, relPath)).toBe(false);
          const found = findings(relPath, line);
          expect(found.some(isMethodWarning)).toBe(true);
          expect(found.some(dynamicCritical)).toBe(false);
        },
      ),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("classifies the reported lines", () => {
    const def = findings("render.py", "    def eval(self, expression):");
    expect(def.some(isMethodWarning)).toBe(true);
    expect(def.some(dynamicCritical)).toBe(false);

    const method = findings("render.py", 'browser.eval("document.title")');
    expect(method.some(isMethodWarning)).toBe(true);
    expect(method.some(dynamicCritical)).toBe(false);

    expect(
      findings("run.py", "result = eval(user_input)").some(isCritical("eval")),
    ).toBe(true);
    expect(
      findings("run.rb", "Kernel.exec(cmd)").some(isCritical("exec")),
    ).toBe(true);
    expect(findings("run.js", "cp.spawn('sh')").some(isCritical("spawn"))).toBe(
      true,
    );
  });
});
