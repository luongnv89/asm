import { describe, test, expect } from "vitest";
import { join } from "path";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { runCLI } from "./cli-test-harness";
import { runProvider } from "./eval/runner";
import { qualityProviderV1 } from "./eval/providers/quality/v1";
import type { EvaluationReport } from "./evaluator-types";

// `asm eval` with the advisory procedure provider (#901): its warnings show
// in every output mode, and nothing it finds moves quality or Gate 2.

// Fails every procedure check that applies: two unnumbered-enough steps
// with no check and no command (Bash is allowed), and no recovery table.
const FAILING = `---
name: proc-fail
description: Ship a release when asked. Don't use for hotfixes.
allowed-tools: Bash
---

# proc-fail

## Workflow

1. Prepare the release notes.
2. Publish the release.
`;

const KNOWLEDGE = `---
name: style-guide
description: House writing style. Don't use for code review.
---

# style-guide

## Rules

1. Prefer short sentences.
2. Use the active voice.
3. Cite every number.
`;

async function withSkill<T>(
  body: string,
  fn: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "eval-procedure-"));
  try {
    await writeFile(join(dir, "SKILL.md"), body, "utf-8");
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

interface ProviderJson {
  id: string;
  advisory?: boolean;
  score: number;
  passed: boolean;
  findings: { code?: string; severity: string; evidence?: unknown[] }[];
}

const CODES = [
  "error-recovery-table",
  "step-command-check",
  "step-verification",
  "steps-numbered",
];

describe("asm eval: advisory procedure provider (#901)", () => {
  test("human output lists coded warnings with per-step evidence, not a score", async () => {
    await withSkill(FAILING, async (dir) => {
      const { stdout, exitCode } = await runCLI("eval", dir);
      expect(exitCode).toBe(0);
      expect(stdout).toContain("  procedure@1.0.0:  advisory  4 warnings");
      expect(stdout).not.toMatch(/procedure@1\.0\.0:\s+\d+\/100/);
      expect(stdout).toContain(
        "procedure@1.0.0 advisory warnings (not scored):",
      );
      for (const code of CODES) expect(stdout).toContain(`⚠ [${code}] `);
      expect(stdout).toContain(
        "      step 1 (line 11): no check that the step worked",
      );
      expect(stdout).toContain(
        "      step 2 (line 12): no concrete command to run",
      );
    });
  });

  test("--json carries the codes, evidence and the advisory flag", async () => {
    await withSkill(FAILING, async (dir) => {
      const { stdout, exitCode } = await runCLI("eval", dir, "--json");
      expect(exitCode).toBe(0);
      const report = JSON.parse(stdout);
      const proc = report.providers.find(
        (p: ProviderJson) => p.id === "procedure",
      ) as ProviderJson;
      expect(proc.advisory).toBe(true);
      expect(proc.passed).toBe(true);
      expect(proc.findings.map((f) => f.code).sort()).toEqual(CODES);
      const verification = proc.findings.find(
        (f) => f.code === "step-verification",
      );
      expect(verification?.severity).toBe("warning");
      expect(verification?.evidence).toEqual([
        { step: 1, line: 11, missing: "no check that the step worked" },
        { step: 2, line: 12, missing: "no check that the step worked" },
      ]);
      for (const p of report.providers as ProviderJson[]) {
        if (p.id === "quality" || p.id === "skill-best-practice") {
          expect(p).not.toHaveProperty("advisory");
        }
      }
    });
  });

  test("--machine carries the codes, evidence and the advisory flag", async () => {
    await withSkill(FAILING, async (dir) => {
      const { stdout, exitCode } = await runCLI("eval", dir, "--machine");
      expect(exitCode).toBe(0);
      const envelope = JSON.parse(stdout);
      const proc = envelope.data.providers.find(
        (p: ProviderJson) => p.id === "procedure",
      ) as ProviderJson;
      expect(proc.advisory).toBe(true);
      expect(proc.findings.map((f) => f.code).sort()).toEqual(CODES);
      expect(
        proc.findings.find((f) => f.code === "step-command-check")?.evidence,
      ).toEqual([
        { step: 1, line: 11, missing: "no concrete command to run" },
        { step: 2, line: 12, missing: "no concrete command to run" },
      ]);
    });
  });

  test("quality overall, categories and Gate 2 are unchanged by the provider", async () => {
    await withSkill(FAILING, async (dir) => {
      const quality = await runProvider(qualityProviderV1, {
        skillPath: dir,
        skillMdPath: join(dir, "SKILL.md"),
      });
      const direct = quality.raw as EvaluationReport;
      const report = JSON.parse((await runCLI("eval", dir, "--json")).stdout);
      const proc = report.providers.find(
        (p: ProviderJson) => p.id === "procedure",
      ) as ProviderJson;
      // Every procedure check fails: its score is far below quality's.
      expect(proc.score).toBe(0);
      expect(report.overallScore).toBe(direct.overallScore);
      expect(report.grade).toBe(direct.grade);
      expect(report.categories).toEqual(direct.categories);
      expect(report.categories.map((c: { id: string }) => c.id)).not.toContain(
        "procedure",
      );

      const minCategory = Math.min(...direct.categories.map((c) => c.score));
      const gated = await runCLI(
        "eval",
        dir,
        "--min-score",
        String(direct.overallScore),
        "--min-category",
        String(minCategory),
      );
      expect(gated.exitCode).toBe(0);
      expect(gated.stdout).toContain("Threshold:        PASS");
      const failing = await runCLI(
        "eval",
        dir,
        "--min-score",
        String(direct.overallScore + 1),
      );
      expect(failing.exitCode).toBe(1);
    });
  });

  test("a knowledge skill with no procedural heading gets no procedure warnings", async () => {
    await withSkill(KNOWLEDGE, async (dir) => {
      const human = await runCLI("eval", dir);
      expect(human.exitCode).toBe(0);
      expect(human.stdout).toContain(
        "  procedure@1.0.0:  advisory  no warnings",
      );
      expect(human.stdout).not.toContain("advisory warnings");
      const report = JSON.parse((await runCLI("eval", dir, "--json")).stdout);
      const proc = report.providers.find(
        (p: ProviderJson) => p.id === "procedure",
      ) as ProviderJson;
      expect(proc.findings).toEqual([]);
    });
  });

  test("eval-providers list includes procedure", async () => {
    const { stdout, exitCode } = await runCLI(
      "eval-providers",
      "list",
      "--json",
    );
    expect(exitCode).toBe(0);
    const ids = JSON.parse(stdout).map((p: { id: string }) => p.id);
    expect(ids).toContain("procedure");
  });
});
