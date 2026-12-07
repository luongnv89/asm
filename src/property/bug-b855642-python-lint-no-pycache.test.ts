// Property test for b855642 (#824): Python linting is an in-memory compile
// check. It must never turn the inspected skill folder into a build artifact
// directory by creating __pycache__ or .pyc files, regardless of whether the
// caller remembered PYTHONDONTWRITEBYTECODE.
import { describe, expect, test } from "vitest";
import fc from "fast-check";
import { spawnSync } from "child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { scoreScriptLint } from "../evaluator-pii-lint";

const SEED = 824001;
const NUM_RUNS = 15;
// CI's unit job may not install python3; scoreScriptLint then reports each
// script as "lint skipped" instead of compiling it (see evaluator.test.ts).
const HAS_PYTHON3 =
  spawnSync("python3", ["--version"], { stdio: "ignore" }).status === 0;

async function snapshotTree(root: string): Promise<string[]> {
  const entries: string[] = [];
  async function walk(rel: string): Promise<void> {
    const dir = rel ? join(root, rel) : root;
    const children = await readdir(dir, { withFileTypes: true });
    children.sort((a, b) => a.name.localeCompare(b.name));
    for (const child of children) {
      const childRel = rel ? `${rel}/${child.name}` : child.name;
      if (child.isDirectory()) {
        entries.push(`${childRel}/`);
        await walk(childRel);
      } else {
        entries.push(childRel);
      }
    }
  }
  await walk("");
  return entries;
}

async function withPythonBytecodeEnv<T>(
  value: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const hadValue = Object.prototype.hasOwnProperty.call(
    process.env,
    "PYTHONDONTWRITEBYTECODE",
  );
  const oldValue = process.env.PYTHONDONTWRITEBYTECODE;
  if (value === undefined) {
    delete process.env.PYTHONDONTWRITEBYTECODE;
  } else {
    process.env.PYTHONDONTWRITEBYTECODE = value;
  }
  try {
    return await fn();
  } finally {
    if (hadValue) {
      process.env.PYTHONDONTWRITEBYTECODE = oldValue;
    } else {
      delete process.env.PYTHONDONTWRITEBYTECODE;
    }
  }
}

async function writePythonSkill(
  root: string,
  files: Array<{ relPath: string; content: string }>,
): Promise<void> {
  await mkdir(join(root, "scripts"), { recursive: true });
  for (const file of files) {
    await writeFile(join(root, file.relPath), file.content);
  }
}

function expectNoBytecodeArtifacts(listing: string[]): void {
  expect(
    listing.some(
      (path) => path.includes("__pycache__") || path.endsWith(".pyc"),
    ),
  ).toBe(false);
}

async function expectLintDoesNotMutateSkill(
  skillDir: string,
  validRelPaths: string[],
  brokenRelPaths: string[],
): Promise<void> {
  const initialListing = await snapshotTree(skillDir);
  for (const bytecodeEnv of [undefined, "1"] as const) {
    const before = await snapshotTree(skillDir);
    const result = await withPythonBytecodeEnv(bytecodeEnv, () =>
      scoreScriptLint(skillDir),
    );
    const after = await snapshotTree(skillDir);

    expect(after).toEqual(before);
    expect(after).toEqual(initialListing);
    expectNoBytecodeArtifacts(after);

    if (!HAS_PYTHON3) {
      for (const relPath of [...validRelPaths, ...brokenRelPaths]) {
        expect(
          result.findings.some(
            (finding) =>
              finding.includes(`${relPath}:`) && /lint skipped/.test(finding),
          ),
        ).toBe(true);
      }
      continue;
    }

    const errorFindings = result.findings.filter((finding) =>
      finding.startsWith("[ERROR]"),
    );
    for (const relPath of brokenRelPaths) {
      expect(
        errorFindings.some((finding) => finding.includes(`${relPath}:`)),
      ).toBe(true);
    }
    for (const relPath of validRelPaths) {
      expect(
        errorFindings.some((finding) => finding.includes(`${relPath}:`)),
      ).toBe(false);
    }
  }
}

describe("python script linting never writes bytecode artifacts (b855642, #824)", () => {
  test("arbitrary valid and broken Python files leave the recursive skill tree unchanged", async () => {
    const stem = fc.stringMatching(/^[a-z][a-z0-9_]{0,10}$/);
    const generatedCase = fc.record({
      validStem: stem,
      brokenStem: stem,
      values: fc.array(fc.integer({ min: -99, max: 99 }), {
        minLength: 1,
        maxLength: 4,
      }),
      brokenNote: fc.stringMatching(/^[a-zA-Z0-9 _-]{0,20}$/),
    });

    await fc.assert(
      fc.asyncProperty(generatedCase, async (input) => {
        const skillDir = await mkdtemp(join(tmpdir(), "asm-prop-b855642-"));
        try {
          const validRel = `scripts/v_${input.validStem}.py`;
          const brokenRel = `scripts/b_${input.brokenStem}.py`;
          const validContent =
            input.values.map((value, i) => `v${i} = ${value}`).join("\n") +
            `\nprint(${input.values.map((_, i) => `v${i}`).join(" + ")})\n`;
          const brokenContent =
            `# ${input.brokenNote}\n` +
            "def broken_function():\n" +
            '    print("missing closing parenthesis"\n';

          await writePythonSkill(skillDir, [
            { relPath: validRel, content: validContent },
            { relPath: brokenRel, content: brokenContent },
          ]);
          await expectLintDoesNotMutateSkill(skillDir, [validRel], [brokenRel]);
        } finally {
          await rm(skillDir, { recursive: true, force: true });
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  }, 30_000);

  test("explicit reproducing case: scripts/hi.py plus scripts/broken.py", async () => {
    const skillDir = await mkdtemp(join(tmpdir(), "asm-prop-b855642-repro-"));
    try {
      await writePythonSkill(skillDir, [
        { relPath: "scripts/hi.py", content: 'print("hi")\n' },
        { relPath: "scripts/broken.py", content: 'print("broken"\n' },
      ]);
      await expectLintDoesNotMutateSkill(
        skillDir,
        ["scripts/hi.py"],
        ["scripts/broken.py"],
      );
    } finally {
      await rm(skillDir, { recursive: true, force: true });
    }
  }, 15_000);
});
