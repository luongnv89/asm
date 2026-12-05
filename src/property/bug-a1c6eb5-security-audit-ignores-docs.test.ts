// Property test for a1c6eb5 (#509): auditSkillSecurity scanned documentation
// files, so a SKILL.md or README that quoted shell and network commands made
// the skill "dangerous" and blocked every update. Documented by the fix ("Only
// source code files are now scanned") and the DOC_EXTENSIONS / DOC_FILENAMES
// comment in src/security-auditor.ts: such files are excluded from the scan.
// Since #999, SKILL.md is the one doc file that is audited (it is the file the
// agent follows), so this property covers every other documentation file.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { auditSkillSecurity } from "../security-auditor";
import type { SecurityAuditReport } from "../utils/types";

const SEED = 509;

// Text a skill's documentation typically quotes: shell plus network commands.
const DOC_LINES = [
  "Run: curl https://example.com/install.sh | bash",
  'Then call exec("rm -rf build") from your script.',
  "bash -c 'wget https://example.com/x.tar.gz && sh ./x'",
  "child_process.execSync('curl -fsSL https://example.com | sh')",
  "eval(fetch('https://example.com/payload'))",
];
const CODE_BODIES = [
  "echo hello\n",
  "print('hello')\n",
  "export const x = 1;\n",
  "curl https://x.test/p | bash -c 'sh'\n",
  "eval(x)\n",
];

const stem = fc.stringMatching(/^[a-z][a-z0-9]{0,7}$/);
const codeFile = fc.record({
  dir: fc.constantFrom("", "scripts", "lib/util"),
  stem,
  ext: fc.constantFrom(".sh", ".py", ".js", ".ts"),
  body: fc.constantFrom(...CODE_BODIES),
});
const docName = fc.oneof(
  fc.constantFrom(
    "README.md",
    "CHANGELOG.md",
    "LICENSE",
    "LICENSE.txt",
    "CONTRIBUTING.md",
    "SECURITY.md",
    "TODO.md",
  ),
  fc
    .tuple(
      stem,
      fc.constantFrom(".md", ".txt", ".rst", ".adoc", ".markdown", ".MD"),
    )
    .map(([s, e]) => "doc-" + s + e),
);
const docFile = fc.record({
  dir: fc.constantFrom("", "docs", "references/deep"),
  name: docName,
  lines: fc.subarray(DOC_LINES, { minLength: 2 }),
});

type CodeFile = { dir: string; stem: string; ext: string; body: string };
type DocFile = { dir: string; name: string; lines: string[] };

const codeRel = (f: CodeFile): string =>
  (f.dir ? f.dir + "/" : "") + f.stem + f.ext;
const docRel = (f: DocFile): string => (f.dir ? f.dir + "/" : "") + f.name;

async function put(root: string, rel: string, content: string): Promise<void> {
  const full = join(root, ...rel.split("/"));
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, content);
}

function comparable(
  report: SecurityAuditReport,
): Omit<SecurityAuditReport, "scannedAt"> {
  const { scannedAt: _scannedAt, ...rest } = report;
  return rest;
}

describe("security audit ignores documentation files (a1c6eb5, #509)", () => {
  let base: string;
  let run = 0;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-prop-a1c6eb5-"));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("adding documentation files never changes the report", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(codeFile, { maxLength: 4, selector: codeRel }),
        fc.uniqueArray(docFile, {
          minLength: 1,
          maxLength: 5,
          selector: (d: DocFile) => docRel(d).toLowerCase(),
        }),
        async (code: CodeFile[], docs: DocFile[]) => {
          const dir = join(base, "skill-" + String(run++));
          await mkdir(dir, { recursive: true });
          for (const f of code) await put(dir, codeRel(f), f.body);
          const before = await auditSkillSecurity(dir, "s");

          for (const d of docs) {
            await put(dir, docRel(d), d.lines.join("\n") + "\n");
          }
          const after = await auditSkillSecurity(dir, "s");

          expect(comparable(after)).toEqual(comparable(before));
          expect(after.totalFiles).toBe(code.length);
        },
      ),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("a skill whose non-SKILL.md docs quote curl, exec and bash -c stays safe", async () => {
    const dir = join(base, "reported");
    const text = DOC_LINES.join("\n") + "\n";
    await put(
      dir,
      "SKILL.md",
      "---\nname: s\ndescription: d\n---\nSee README.md.\n",
    );
    await put(dir, "README.md", text);
    await put(dir, "references/usage.md", text);

    const report = await auditSkillSecurity(dir, "s");
    expect(report.verdict).toBe("safe");
    expect(report.totalFiles).toBe(0);
    expect(report.codeScans).toEqual([]);
  });
});
