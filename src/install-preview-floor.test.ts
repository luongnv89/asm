/**
 * Property test for #999: on every line of a fixture corpus, the install
 * preview's level is at least the level c1cd7d4's preview rules give that
 * line. The one exception is a line that is only a Markdown fence delimiter
 * (```` ```bash ````, `~~~`) in a doc file.
 *
 * "c1cd7d4's rules" are a frozen copy of that commit's `WARNING_PATTERNS`
 * (`src/installer-core.ts`), with the `DYNAMIC_EXEC_RULES` it spread in
 * (`src/security-auditor-scan.ts`), kept here on purpose: importing them
 * would compare the new code with itself. In a `.py` / `.js` / `.ts` file
 * the copy is only a lower bound on c1cd7d4, in two ways. c1cd7d4 exempted a
 * method-shaped call candidate (`obj.eval(` medium, a real call high); the
 * copy does not model that split and counts every candidate as medium, the
 * lower of the two. c1cd7d4 also matched its other rules against the
 * interpreted line (NFKC in Python, `\u` escapes in JS/TS); the copy reads
 * the raw line only, so it can miss a match c1cd7d4 had. In those files the
 * test therefore checks a floor at or below c1cd7d4's. Doc files and every
 * other file have neither, so there the copy is exact.
 *
 * Corpus: every fixture from both review rounds of #1002
 * (`install-preview-floor-fixtures.json`) and each of asm's own `skills/*`.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "fs/promises";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { tmpdir } from "os";
import { classifyWarningRisk, scanForWarnings } from "./installer";
import { isDocFile } from "./security-auditor-scan";
import { readFilesRecursive } from "./utils/fs";

// ─── c1cd7d4's preview rules, frozen ────────────────────────────────────────

type Level = 0 | 1 | 2;
type Language = "python" | "js" | "other";

interface MainRule {
  level: 1 | 2;
  pattern: RegExp;
  /** A `CALL_CANDIDATE` rule: medium in a .py / .js file (see above). */
  call?: true;
  languages?: Language[];
  unless?: RegExp;
}

const CALL_OPEN = String.raw`\s*(?:<[^<>()\n]*>\s*)?(?:!\s*)?(?:\?\.\s*)?\(`;
const candidate = (name: string) =>
  new RegExp(String.raw`\b${name}${CALL_OPEN}`);
const GLOBAL_RECEIVER = String.raw`\b(?:globalThis|window|global|self|top|parent|frames|defaultView)\s*(?:\?\.\s*)?`;
const QUOTED_EVAL = String.raw`\[\s*(['"\`])(?:eval|Function)\1\s*\]`;
const INDIRECT_EVAL =
  /\beval\s*(?:!\s*|\bas\s+[^()\n]{0,80}?)?\)\s*(?:\?\.\s*)?\(/;
const GLOBAL_BRACKET_EVAL = new RegExp(GLOBAL_RECEIVER + QUOTED_EVAL);
const PY_BUILTINS = [
  "builtins",
  "__builtins__",
  String.raw`__import__\s*\(\s*['"](?:builtins|__builtin__)['"]\s*\)`,
  String.raw`importlib\s*\.\s*import_module\s*\(\s*['"]builtins['"]\s*\)`,
];
const PY_BUILTINS_GETATTR = new RegExp(
  String.raw`\bgetattr\s*\(\s*(?:${PY_BUILTINS.join("|")})\s*,\s*['"](?:eval|exec)['"]`,
);

/** High: Shell commands, Code execution, Credentials. Medium: the rest. */
const MAIN_RULES: MainRule[] = [
  { level: 2, pattern: /\b(bash|sh\s+-c)\b/ },
  { level: 2, pattern: candidate("exec"), call: true },
  { level: 2, pattern: /\bchild_process\b/ },
  { level: 2, pattern: /\bBun\.spawn\b/ },
  { level: 2, pattern: candidate("spawn"), call: true },
  { level: 2, pattern: /\bshelljs\b/ },
  { level: 2, pattern: candidate("eval"), call: true },
  { level: 2, pattern: candidate("Function"), call: true },
  { level: 2, pattern: /\bnew\s+Function\b/ },
  // DYNAMIC_EXEC_RULES
  {
    level: 2,
    pattern:
      /(?:^|[;&|({`]|\$\(|\b(?:then|do|else|sudo|command|builtin)\b)\s*eval\s+["'$`]/,
  },
  {
    level: 2,
    pattern:
      /\b(?:curl|wget)(?:\s+[^\s|\\]+)+\s*\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:env\s+(?:\w+=\S*\s+)*)?(?:\/\S*\/)?(?:ba|z|da|k|fi)?sh\b|\b(?:ba|z)?sh\s+<\(\s*(?:curl|wget)\b/,
  },
  {
    level: 2,
    pattern: /^\s*exec\s+(?:[rbuRBU]{0,2}['"]|[\w.]+\s*(?:$|#|\bin\b))/,
    languages: ["python"],
  },
  { level: 2, pattern: INDIRECT_EVAL },
  { level: 2, pattern: GLOBAL_BRACKET_EVAL, languages: ["js", "other"] },
  { level: 2, pattern: PY_BUILTINS_GETATTR, languages: ["python", "other"] },
  {
    level: 1,
    pattern: /\[\s*(['"`])(?:eval|exec|Function|spawn)\1\s*\]\s*(?:\?\.\s*)?\(/,
    unless: GLOBAL_BRACKET_EVAL,
    languages: ["js", "other"],
  },
  {
    level: 1,
    pattern: /\bgetattr\s*\([^,\n]+,\s*['"](?:eval|exec)['"]/,
    unless: PY_BUILTINS_GETATTR,
    languages: ["python", "other"],
  },
  {
    level: 1,
    pattern:
      /(?:(?<![=!<>])=(?!=)|=>|[?:]|\|\||&&|\b(?:return|yield|else|or|and)\b)\s*eval\s*(?:$|[;)\]}]|:(?!\w)|\b(?:if|else|or|and)\b|\|\||&&|\?\?)/,
    unless: INDIRECT_EVAL,
    languages: ["python", "js"],
  },
  { level: 1, pattern: /\bset(?:Timeout|Interval)\s*\(\s*['"`]/ },
  // Credentials, External URLs
  { level: 2, pattern: /\b(API_KEY|SECRET|TOKEN|PASSWORD)\s*[=:]/ },
  { level: 1, pattern: /https?:\/\// },
];

function language(relPath: string): Language {
  if (/\.py$/i.test(relPath)) return "python";
  if (/\.(?:[mc]?js|tsx?|[mc]ts)$/i.test(relPath)) return "js";
  return "other";
}

function mainLevel(line: string, relPath: string): Level {
  const lang = language(relPath);
  let level: Level = 0;
  for (const rule of MAIN_RULES) {
    if (rule.languages && !rule.languages.includes(lang)) continue;
    if (!rule.pattern.test(line) || rule.unless?.test(line)) continue;
    const l = rule.call && lang !== "other" ? 1 : rule.level;
    if (l > level) level = l as Level;
  }
  return level;
}

/** The exception: a line that is only a fence delimiter, in a doc file. */
const FENCE_ONLY = /^ {0,3}(?:`{3,}|~{3,})[\w+.#-]*\s*$/;

const RANK = { safe: 0, medium: 1, high: 2 } as const;
const NAME = ["Safe", "Medium", "High"];

/** Lines where the preview is below c1cd7d4's rules, as readable rows. */
async function regressions(dir: string): Promise<string[]> {
  const head = new Map<string, Level>();
  for (const w of await scanForWarnings(dir)) {
    const key = `${w.file}:${w.line}`;
    const level = RANK[classifyWarningRisk([w])] as Level;
    head.set(key, Math.max(head.get(key) ?? 0, level) as Level);
  }
  const rows: string[] = [];
  for (const file of await readFilesRecursive(dir)) {
    const doc = isDocFile(file.relPath, file);
    const lines = file.content.split("\n");
    lines.forEach((line, i) => {
      if (doc && FENCE_ONLY.test(line)) return;
      const main = mainLevel(line, file.relPath);
      const now = head.get(`${file.relPath}:${i + 1}`) ?? 0;
      if (now < main)
        rows.push(
          `${file.relPath}:${i + 1} main=${NAME[main]} head=${NAME[now]} ${line.trim().slice(0, 80)}`,
        );
    });
  }
  return rows;
}

// ─── Corpus ─────────────────────────────────────────────────────────────────

interface Fixture {
  name: string;
  files: Array<{ path: string; content: string; mode?: number }>;
}

const { fixtures } = JSON.parse(
  readFileSync(join(__dirname, "install-preview-floor-fixtures.json"), "utf8"),
) as { fixtures: Fixture[] };

const skillsDir = join(__dirname, "..", "skills");

describe("install preview is never below c1cd7d4's rules (#999)", () => {
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "asm-test-999-floor-"));
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("the frozen rules see the corpus (the test is not vacuous)", () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(111);
    let high = 0;
    for (const fx of fixtures)
      for (const f of fx.files)
        for (const line of f.content.split("\n"))
          if (mainLevel(line, f.path) === 2) high++;
    expect(high).toBeGreaterThan(100);
    // A fence tag is high under c1cd7d4's rules: the one exception.
    expect(mainLevel("```bash", "SKILL.md")).toBe(2);
    expect(mainLevel("obj.eval(x)", "a.py")).toBe(1);
    expect(mainLevel("obj.eval(x)", "a.md")).toBe(2);
  });

  test.each(fixtures.map((fx) => [fx.name, fx] as const))(
    "fixture %s",
    async (name, fx) => {
      const dir = join(root, name.replace(/[^\w-]/g, "_"));
      for (const f of fx.files) {
        const path = join(dir, f.path);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, f.content);
        if (f.mode !== undefined) await chmod(path, f.mode);
      }
      expect(await regressions(dir)).toEqual([]);
    },
  );

  test("asm's own skills/*", async () => {
    const names = (await readdir(skillsDir, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
    expect(names.length).toBeGreaterThan(0);
    const rows: string[] = [];
    for (const n of names)
      for (const r of await regressions(join(skillsDir, n)))
        rows.push(`${n}/${r}`);
    expect(rows).toEqual([]);
  });
});
