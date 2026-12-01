import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { runProvider } from "../../../runner";
import type { EvalProvider, Finding } from "../../../types";
import { isRetryOnly, lintProcedure, procedureProviderV1 } from "./index";

const FIXTURES_DIR = join(__dirname, "fixtures");

async function run(content: string) {
  const root = await mkdtemp(join(tmpdir(), "procedure-provider-"));
  try {
    const skillPath = join(root, "skill");
    await mkdir(skillPath, { recursive: true });
    await writeFile(join(skillPath, "SKILL.md"), content, "utf-8");
    return await runProvider(procedureProviderV1, {
      skillPath,
      skillMdPath: join(skillPath, "SKILL.md"),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function runFixture(name: string) {
  return run(await readFile(join(FIXTURES_DIR, name, "SKILL.md"), "utf-8"));
}

function byCode(findings: Finding[], code: string): Finding | undefined {
  return findings.find((f) => f.code === code);
}

function checkIds(raw: unknown): string[] {
  return (raw as { checks: { id: string }[] }).checks.map((c) => c.id);
}

const FM = "---\nname: s\ndescription: d\n---\n\n";

describe("procedureProviderV1", () => {
  it("is an advisory provider", () => {
    expect(procedureProviderV1.id).toBe("procedure");
    expect(procedureProviderV1.advisory).toBe(true);
    expect(procedureProviderV1.schemaVersion).toBe(1);
  });

  it("always passes and marks its result advisory, even when every check fails", async () => {
    const result = await run(
      `---\nname: s\ndescription: d\nallowed-tools: Bash\n---\n\n## Workflow\n\n1. Do a.\n2. Do b.\n`,
    );
    expect(result.advisory).toBe(true);
    expect(result.passed).toBe(true);
    expect(result.score).toBe(0);
    expect(result.findings.map((f) => f.code).sort()).toEqual([
      "error-recovery-table",
      "step-command-check",
      "step-verification",
      "steps-numbered",
    ]);
    for (const f of result.findings) {
      expect(f.severity).toBe("warning");
      expect(f.categoryId).toBe("procedure");
    }
  });

  describe("steps-numbered", () => {
    it("passes with 3+ numbered steps under a procedural heading", async () => {
      const result = await runFixture("steps-numbered-pass");
      expect(checkIds(result.raw)).toContain("steps-numbered");
      expect(byCode(result.findings, "steps-numbered")).toBeUndefined();
    });

    it("warns when the procedure's steps are not numbered", async () => {
      const result = await runFixture("steps-numbered-fail");
      const f = byCode(result.findings, "steps-numbered");
      expect(f?.message).toContain('"Workflow" has 0 numbered step(s)');
      expect(f?.evidence).toEqual([
        { line: 8, missing: "numbered steps: found 0, need 3 or more" },
      ]);
    });

    it("counts Step N headings as steps", () => {
      const { findings, raw } = lintProcedure(
        FM +
          "## Step 1: Fetch\n\nGet it. Verify the file exists.\n\n## Step 2: Clean\n\nClean it.\n\n## Step 3: Ship\n\nShip it.\n",
      );
      expect(raw.steps.map((s) => s.step)).toEqual([1, 2, 3]);
      expect(byCode(findings, "steps-numbered")).toBeUndefined();
    });

    it("does not count numbered lines inside ``` or ~~~ fences", async () => {
      const result = await runFixture("fenced-numbered-lines");
      const raw = result.raw as { steps: { step: number }[] };
      expect(raw.steps.map((s) => s.step)).toEqual([1]);
      expect(byCode(result.findings, "steps-numbered")?.message).toContain(
        "has 1 numbered step(s)",
      );
    });

    it("does not count numbered lines inside a ~~~ fence", () => {
      const { raw } = lintProcedure(
        FM +
          "## Steps\n\n1. Copy this.\n\n~~~text\n2. in a tilde fence\n```\n3. still fenced\n~~~\n\n~~~~\n4. longer fence\n~~~\n5. still fenced\n~~~~\n",
      );
      expect(raw.steps.map((s) => s.step)).toEqual([1]);
    });

    it("ignores a fenced heading", () => {
      const { raw } = lintProcedure(
        FM + "## Notes\n\n```md\n## Workflow\n1. a\n2. b\n3. c\n```\n",
      );
      expect(raw.procedureFound).toBe(false);
    });
  });

  describe("step-verification", () => {
    it("passes when at least half the steps carry a check", async () => {
      const result = await runFixture("step-verification-pass");
      expect(checkIds(result.raw)).toContain("step-verification");
      expect(byCode(result.findings, "step-verification")).toBeUndefined();
    });

    it("warns with per-step evidence when fewer than half do", async () => {
      const result = await runFixture("step-verification-fail");
      const f = byCode(result.findings, "step-verification");
      expect(f?.message).toContain("1 of 4 steps");
      expect(f?.message).toContain("steps 2, 3, 4 have no check");
      expect(f?.evidence).toEqual([
        { step: 2, line: 11, missing: "no check that the step worked" },
        { step: 3, line: 12, missing: "no check that the step worked" },
        { step: 4, line: 13, missing: "no check that the step worked" },
      ]);
    });
  });

  describe("step-command-check", () => {
    it("passes when steps run a command and check its result", async () => {
      const result = await runFixture("step-command-check-pass");
      expect(checkIds(result.raw)).toContain("step-command-check");
      expect(byCode(result.findings, "step-command-check")).toBeUndefined();
    });

    it("warns, naming the missing piece per step (allowed-tools as a YAML list)", async () => {
      const result = await runFixture("step-command-check-fail");
      const f = byCode(result.findings, "step-command-check");
      expect(f?.evidence?.map((e) => [e.step, e.missing])).toEqual([
        [1, "no concrete command to run"],
        [2, "the command's result is not checked"],
        [3, "no concrete command to run"],
      ]);
    });

    it("is skipped without a shell fence or Bash in allowed-tools", () => {
      const { raw } = lintProcedure(
        FM + "## Workflow\n\n1. Read a.\n2. Read b.\n3. Read c.\n",
      );
      expect(raw.shellContext).toBe(false);
      expect(raw.checks.map((c) => c.id)).not.toContain("step-command-check");
    });

    it("applies when a shell fence appears anywhere", () => {
      const { raw } = lintProcedure(
        FM +
          "## Workflow\n\n1. Read a.\n2. Read b.\n3. Read c.\n\n## Example\n\n```sh\nls\n```\n",
      );
      expect(raw.shellContext).toBe(true);
      expect(raw.checks.map((c) => c.id)).toContain("step-command-check");
    });
  });

  describe("error-recovery-table", () => {
    it("passes with a 2+ row table of failures and fixes", async () => {
      const result = await runFixture("error-recovery-table-pass");
      expect(checkIds(result.raw)).toContain("error-recovery-table");
      expect(byCode(result.findings, "error-recovery-table")).toBeUndefined();
      expect(byCode(result.findings, "retry-only-recovery")).toBeUndefined();
    });

    it("warns when the recovery heading has no table", async () => {
      const result = await runFixture("error-recovery-table-fail");
      const f = byCode(result.findings, "error-recovery-table");
      expect(f?.message).toContain('"Troubleshooting" has no table');
      expect(f?.evidence).toEqual([
        { line: 14, missing: "a table of failures and fixes (2+ rows)" },
      ]);
    });

    it("does not count a one-row table", () => {
      const { findings } = lintProcedure(
        FM +
          "## Workflow\n\n1. a\n2. b\n3. c\n\n## Errors\n\n| Error | Fix |\n|---|---|\n| x | Use y |\n",
      );
      expect(byCode(findings, "error-recovery-table")).toBeDefined();
    });
  });

  describe("retry-only-recovery", () => {
    it("does not warn when the table has a real fix beside a retry", async () => {
      const result = await runFixture("retry-only-recovery-pass");
      expect(checkIds(result.raw)).toContain("retry-only-recovery");
      expect(byCode(result.findings, "retry-only-recovery")).toBeUndefined();
    });

    it("warns, once, when every fix is retry, try again or re-run", async () => {
      const result = await runFixture("retry-only-recovery-fail");
      const f = byCode(result.findings, "retry-only-recovery");
      expect(f?.evidence?.map((e) => e.missing)).toEqual([
        'a real fix for "Fetch times out" (only "Retry")',
        'a real fix for "Clean step crashes" (only "Try again.")',
        'a real fix for "Publish rejects the file" (only "Re-run the command")',
      ]);
      // The table exists, so error-recovery-table does not also fire.
      expect(byCode(result.findings, "error-recovery-table")).toBeUndefined();
    });

    it("reads retry-only fixes", () => {
      for (const s of [
        "retry",
        "Try again.",
        "re-run",
        "Rerun it",
        "wait and retry",
        "**Retry later**",
      ]) {
        expect(isRetryOnly(s), s).toBe(true);
      }
      for (const s of [
        "retry with --force",
        "Re-run `npm ci`",
        "Refresh the token",
        "",
      ]) {
        expect(isRetryOnly(s), s).toBe(false);
      }
    });
  });

  describe("no procedure", () => {
    it("gives a knowledge skill no checks and no warnings", async () => {
      const result = await runFixture("knowledge-no-procedure");
      expect(result.findings).toEqual([]);
      expect(result.score).toBe(100);
      expect((result.raw as { procedureFound: boolean }).procedureFound).toBe(
        false,
      );
      expect(checkIds(result.raw)).toEqual([]);
    });

    it("does not treat a title H1 or a word like Processing as a procedure", () => {
      const { raw } = lintProcedure(
        FM + "# Deploy Workflow\n\n## Processing notes\n\n1. a\n2. b\n3. c\n",
      );
      expect(raw.procedureFound).toBe(false);
    });
  });

  describe("hostile input", () => {
    const PROC = FM + "## Steps\n\n1. a\n2. b\n3. c\n\n";
    const ws = " \t".repeat(25_000);

    function timed(content: string) {
      const start = performance.now();
      const result = lintProcedure(content);
      return { ...result, ms: performance.now() - start };
    }

    it("reads a long whitespace-mixed heading line in linear time", () => {
      const { ms } = timed(PROC + "# x" + ws + "a\n");
      expect(ms).toBeLessThan(1000);
    });

    it("reads a long whitespace-mixed separator candidate in linear time", () => {
      const { findings, ms } = timed(
        PROC +
          "## Errors\n\n| Error | Fix |\n|---" +
          ws +
          "x\n| a | Use b |\n| c | Use d |\n",
      );
      expect(ms).toBeLessThan(1000);
      // Not a separator row, so the section has no table.
      expect(byCode(findings, "error-recovery-table")).toBeDefined();
    });

    it("still strips a heading's closing hashes and reads separator rows", () => {
      const { raw, findings } = lintProcedure(
        FM +
          "## Steps ##\n\n1. a\n2. b\n3. c\n\n## Errors\n\n| Error | Fix |\n| :-- | --: |\n| a | Use b |\n| c | Use d |\n",
      );
      expect(raw.procedureHeading?.text).toBe("Steps");
      expect(byCode(findings, "error-recovery-table")).toBeUndefined();
    });
  });

  it("refuses a SKILL.md that links outside the skill folder", async () => {
    const root = await mkdtemp(join(tmpdir(), "procedure-provider-link-"));
    try {
      const skillPath = join(root, "skill");
      await mkdir(skillPath, { recursive: true });
      await writeFile(
        join(root, "outside.md"),
        FM + "## Steps\n\n1. a\n",
        "utf-8",
      );
      await symlink(join(root, "outside.md"), join(skillPath, "SKILL.md"));
      const result = await runProvider(procedureProviderV1, {
        skillPath,
        skillMdPath: join(skillPath, "SKILL.md"),
        skillDir: skillPath,
      });
      expect(result.findings[0]?.severity).toBe("error");
      expect(result.findings[0]?.code).toBe("provider-threw");
      // The runner keeps the advisory flag on its error path.
      expect(result.advisory).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("the runner stamps advisory from the provider, never from its result", async () => {
    const liar: EvalProvider = {
      ...procedureProviderV1,
      id: "not-advisory",
      advisory: false,
    };
    const result = await runProvider(liar, {
      skillPath: join(FIXTURES_DIR, "steps-numbered-pass"),
      skillMdPath: join(FIXTURES_DIR, "steps-numbered-pass", "SKILL.md"),
    });
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result).not.toHaveProperty("advisory");
  });
});
