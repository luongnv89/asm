import { describe, test, expect } from "vitest";
import { join } from "path";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { runCLI } from "./cli-test-harness";
import { runProvider } from "./eval/runner";
import { qualityProviderV1 } from "./eval/providers/quality/v1";
import type { EvaluationReport } from "./evaluator-types";

// asm eval with the advisory portability provider (#904): its warnings show in
// every output mode, author bytes are escaped, and nothing moves quality or
// Gate 2.

const SKILL = [
  "---",
  "name: port-fail",
  "description: Open a pull request when asked. Don't use for releases.",
  "---",
  "",
  "# port-fail",
  "",
  "## Steps",
  "",
  "Write the message to /tmp/commit_msg.txt, then run scripts/ci.sh.",
  "",
].join("\n");

const CI_SH = [
  "#!/bin/sh",
  "cd /Users/alice/src/app",
  "while true; do",
  "  gh run view && break",
  "  sleep 30",
  "done",
  "",
].join("\n");

const SAFE_SH = [
  "#!/bin/sh",
  'msg="$(mktemp)"',
  'log="$TMPDIR/ci.$$"',
  "cd /Users/me/src/app",
  "deadline=$((SECONDS + 600))",
  "while true; do",
  '  [ "$SECONDS" -ge "$deadline" ] && exit 1',
  "  sleep 30",
  "done",
  "",
].join("\n");

async function withSkill<T>(
  files: Record<string, string>,
  fn: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "eval-portability-"));
  try {
    await mkdir(join(dir, "scripts"), { recursive: true });
    for (const [rel, content] of Object.entries(files)) {
      await writeFile(join(dir, rel), content, "utf-8");
    }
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
  findings: {
    code?: string;
    severity: string;
    message: string;
    evidence?: { line?: number; missing: string }[];
  }[];
}

const CODES = [
  "machine-specific-path",
  "polling-without-timeout",
  "shared-temp-file",
];

function portability(providers: ProviderJson[]): ProviderJson {
  return providers.find((p) => p.id === "portability") as ProviderJson;
}

describe("asm eval: advisory portability provider (#904)", () => {
  test("human output lists coded warnings with file and line, not a score", async () => {
    await withSkill(
      { "SKILL.md": SKILL, "scripts/ci.sh": CI_SH },
      async (dir) => {
        const { stdout, exitCode } = await runCLI("eval", dir);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("  portability@1.0.0:  advisory  3 warnings");
        expect(stdout).not.toMatch(/portability@1\.0\.0:\s+\d+\/100/);
        expect(stdout).toContain(
          "portability@1.0.0 advisory warnings (not scored):",
        );
        expect(stdout).toContain(
          "  ⚠ [shared-temp-file] shared temp file; concurrent sessions collide: 1 fixed /tmp path.",
        );
        expect(stdout).toContain(
          "  ⚠ [machine-specific-path] machine-specific path: 1 path points into one user's home directory.",
        );
        expect(stdout).toContain(
          "  ⚠ [polling-without-timeout] polling loop without timeout: 1 loop sleeps with no timeout",
        );
        expect(stdout).toContain(
          "      line 10: /tmp/commit_msg.txt has a fixed name",
        );
        expect(stdout).toContain(
          "      scripts/ci.sh:2: /Users/alice/ is one machine's home directory",
        );
        expect(stdout).toContain(
          "      scripts/ci.sh:3: polling loop sleeps with no timeout, deadline, counter or elapsed check",
        );
      },
    );
  });

  test("--json and --machine carry the codes, evidence and the advisory flag", async () => {
    await withSkill(
      { "SKILL.md": SKILL, "scripts/ci.sh": CI_SH },
      async (dir) => {
        const json = await runCLI("eval", dir, "--json");
        expect(json.exitCode).toBe(0);
        const port = portability(JSON.parse(json.stdout).providers);
        expect(port.advisory).toBe(true);
        expect(port.passed).toBe(true);
        expect(port.findings.map((f) => f.code).sort()).toEqual(CODES);
        for (const f of port.findings) expect(f.severity).toBe("warning");
        expect(
          port.findings.find((f) => f.code === "shared-temp-file")?.evidence,
        ).toEqual([
          { line: 10, missing: "/tmp/commit_msg.txt has a fixed name" },
        ]);

        const machine = await runCLI("eval", dir, "--machine");
        expect(machine.exitCode).toBe(0);
        const mport = portability(JSON.parse(machine.stdout).data.providers);
        expect(mport.advisory).toBe(true);
        expect(mport.findings.map((f) => f.code).sort()).toEqual(CODES);
        expect(
          mport.findings.find((f) => f.code === "polling-without-timeout")
            ?.evidence,
        ).toEqual([
          {
            missing:
              "scripts/ci.sh:3: polling loop sleeps with no timeout, deadline, counter or elapsed check",
          },
        ]);
      },
    );
  });

  test("the safe forms get no portability warnings", async () => {
    await withSkill(
      {
        "SKILL.md": SKILL.replace("/tmp/commit_msg.txt", '"$TMPDIR/$$"'),
        "scripts/ci.sh": SAFE_SH,
      },
      async (dir) => {
        const human = await runCLI("eval", dir);
        expect(human.exitCode).toBe(0);
        expect(human.stdout).toContain(
          "  portability@1.0.0:  advisory  no warnings",
        );
        expect(human.stdout).not.toContain(
          "portability@1.0.0 advisory warnings",
        );
      },
    );
  });

  test("quality overall, categories and Gate 2 are unchanged by the provider", async () => {
    await withSkill(
      { "SKILL.md": SKILL, "scripts/ci.sh": CI_SH },
      async (dir) => {
        const quality = await runProvider(qualityProviderV1, {
          skillPath: dir,
          skillMdPath: join(dir, "SKILL.md"),
        });
        const direct = quality.raw as EvaluationReport;
        const report = JSON.parse((await runCLI("eval", dir, "--json")).stdout);
        // Every portability lint fires: its score is far below quality's.
        expect(portability(report.providers).score).toBe(0);
        expect(report.overallScore).toBe(direct.overallScore);
        expect(report.grade).toBe(direct.grade);
        expect(report.categories).toEqual(direct.categories);
        expect(
          report.categories.map((c: { id: string }) => c.id),
        ).not.toContain("portability");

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
      },
    );
  });

  test("control bytes in author file names and paths are escaped at render", async () => {
    const esc = "\x1b[31m";
    const rlo = "‮";
    await withSkill(
      {
        "SKILL.md": SKILL.replace(
          "/tmp/commit_msg.txt",
          "/tmp/commit" + rlo + "txt.sh",
        ),
        ["scripts/po" + esc + "ll.sh"]: CI_SH,
      },
      async (dir) => {
        const human = await runCLI("eval", dir);
        expect(human.exitCode).toBe(0);
        expect(human.stdout).toContain(
          "      line 10: /tmp/commit?txt.sh has a fixed name",
        );
        expect(human.stdout).toContain(
          "      scripts/po?[31mll.sh:3: polling loop sleeps",
        );
        expect(human.stdout).not.toContain("\x1b");
        expect(human.stdout).not.toContain(rlo);

        const json = await runCLI("eval", dir, "--json");
        expect(json.stdout).not.toContain("\x1b");
        expect(json.stdout).not.toContain(rlo);
        const port = portability(JSON.parse(json.stdout).providers);
        const missing = port.findings.flatMap((f) =>
          (f.evidence ?? []).map((e) => e.missing),
        );
        // JSON escapes the bytes and decodes back to the original text.
        expect(missing).toContain(
          "/tmp/commit" + rlo + "txt.sh has a fixed name",
        );
        expect(missing).toContain(
          "scripts/po" +
            esc +
            "ll.sh:3: polling loop sleeps with no timeout, deadline, counter or elapsed check",
        );
      },
    );
  });

  test("eval-providers list includes portability", async () => {
    const { stdout, exitCode } = await runCLI(
      "eval-providers",
      "list",
      "--json",
    );
    expect(exitCode).toBe(0);
    const ids = JSON.parse(stdout).map((p: { id: string }) => p.id);
    expect(ids).toContain("portability");
  });
});
