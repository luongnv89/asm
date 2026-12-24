import { describe, test, expect, afterEach } from "vitest";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join, resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL_CREATOR_DIR = join(REPO_ROOT, "skills/skill-creator");
const AGGREGATE_SCRIPT = join(
  SKILL_CREATOR_DIR,
  "scripts/aggregate_benchmark.py",
);
const GENERATE_REVIEW_SCRIPT = join(
  SKILL_CREATOR_DIR,
  "eval-viewer/generate_review.py",
);
const EVAL_LOOP_DOC = join(SKILL_CREATOR_DIR, "references/eval-loop.md");
const RETROFIT_LOOP_DOC = join(
  SKILL_CREATOR_DIR,
  "references/retrofit-loop.md",
);
const SKILL_STANDARD_DOC = join(
  SKILL_CREATOR_DIR,
  "references/skill-standard.md",
);
const DELEGATION_DOC = join(
  SKILL_CREATOR_DIR,
  "references/delegation-conversion.md",
);
const CATEGORY_PLAYBOOK_DOC = join(
  SKILL_CREATOR_DIR,
  "references/category-playbook.md",
);
const REFERENCES_DIR = join(SKILL_CREATOR_DIR, "references");

const python3Available =
  spawnSync("python3", ["--version"], { stdio: "ignore" }).status === 0;
const bashAvailable =
  process.platform !== "win32" &&
  spawnSync("/bin/bash", ["--version"], { stdio: "ignore" }).status === 0;

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(data, null, 2));
}

function gradingFixture(passed: number, total: number) {
  const failed = total - passed;
  const passRate = total > 0 ? passed / total : 0;
  return {
    summary: {
      passed,
      failed,
      total,
      pass_rate: passRate,
    },
    expectations: [
      {
        text: "expected output produced",
        passed: passed > 0,
        evidence: "verified in fixture",
      },
    ],
  };
}

function runAggregate(benchmarkDir: string, skillName = "fixture-skill") {
  return spawnSync(
    "python3",
    [AGGREGATE_SCRIPT, benchmarkDir, "--skill-name", skillName],
    { encoding: "utf8" },
  );
}

describe.skipIf(!python3Available)(
  "skill-creator aggregate_benchmark.py layouts (#977)",
  () => {
    test("canonical eval-loop run-1 layout yields non-zero pass rates, timing, and delta", () => {
      const iterDir = makeTempDir("asm-bench-canonical-");
      writeJson(join(iterDir, "eval-0/eval_metadata.json"), {
        eval_id: 0,
        eval_name: "invoice-table",
        prompt: "Extract table",
        assertions: [],
      });
      writeJson(
        join(iterDir, "eval-0/with_skill/run-1/grading.json"),
        gradingFixture(4, 4),
      );
      writeJson(join(iterDir, "eval-0/with_skill/run-1/timing.json"), {
        total_tokens: 1200,
        duration_ms: 4500,
        total_duration_seconds: 4.5,
      });
      writeJson(
        join(iterDir, "eval-0/without_skill/run-1/grading.json"),
        gradingFixture(1, 4),
      );
      writeJson(join(iterDir, "eval-0/without_skill/run-1/timing.json"), {
        total_tokens: 900,
        duration_ms: 3000,
        total_duration_seconds: 3.0,
      });

      const res = runAggregate(iterDir);
      expect(res.status, res.stderr).toBe(0);

      const benchmark = JSON.parse(
        readFileSync(join(iterDir, "benchmark.json"), "utf8"),
      );
      expect(benchmark.run_summary.with_skill.pass_rate.mean).toBe(1.0);
      expect(benchmark.run_summary.without_skill.pass_rate.mean).toBe(0.25);
      expect(benchmark.run_summary.delta.pass_rate).toBe("+0.75");
      expect(benchmark.run_summary.with_skill.time_seconds.mean).toBe(4.5);
      expect(benchmark.run_summary.with_skill.tokens.mean).toBe(1200);
      expect(existsSync(join(iterDir, "benchmark.md"))).toBe(true);
    });

    test("repeated runs sort numerically (run-1, run-2, run-10)", () => {
      const iterDir = makeTempDir("asm-bench-multi-");
      writeJson(
        join(iterDir, "eval-1/with_skill/run-1/grading.json"),
        gradingFixture(1, 2),
      );
      writeJson(
        join(iterDir, "eval-1/with_skill/run-2/grading.json"),
        gradingFixture(2, 2),
      );
      writeJson(
        join(iterDir, "eval-1/with_skill/run-10/grading.json"),
        gradingFixture(2, 2),
      );

      const res = runAggregate(iterDir);
      expect(res.status, res.stderr).toBe(0);

      const benchmark = JSON.parse(
        readFileSync(join(iterDir, "benchmark.json"), "utf8"),
      );
      const runNumbers = benchmark.runs.map(
        (r: { run_number: number }) => r.run_number,
      );
      expect(runNumbers).toEqual([1, 2, 10]);
    });

    test("flat <config>/grading.json layout is accepted as run-1 with sibling timing.json", () => {
      const iterDir = makeTempDir("asm-bench-flat-");
      writeJson(join(iterDir, "eval-0/eval_metadata.json"), {
        eval_id: 0,
        eval_name: "flat-case",
        prompt: "Do task",
        assertions: [],
      });
      writeJson(
        join(iterDir, "eval-0/with_skill/grading.json"),
        gradingFixture(4, 4),
      );
      writeJson(join(iterDir, "eval-0/with_skill/timing.json"), {
        total_tokens: 2100,
        duration_ms: 8200,
        total_duration_seconds: 8.2,
      });
      writeJson(
        join(iterDir, "eval-0/without_skill/grading.json"),
        gradingFixture(1, 4),
      );
      writeJson(join(iterDir, "eval-0/without_skill/timing.json"), {
        total_tokens: 1500,
        duration_ms: 5000,
        total_duration_seconds: 5.0,
      });

      const res = runAggregate(iterDir);
      expect(res.status, res.stderr).toBe(0);

      const benchmark = JSON.parse(
        readFileSync(join(iterDir, "benchmark.json"), "utf8"),
      );
      expect(benchmark.runs).toHaveLength(2);
      expect(
        benchmark.runs.every((r: { run_number: number }) => r.run_number === 1),
      ).toBe(true);
      expect(benchmark.run_summary.with_skill.pass_rate.mean).toBe(1.0);
      expect(benchmark.run_summary.without_skill.pass_rate.mean).toBe(0.25);
      expect(benchmark.run_summary.delta.pass_rate).toBe("+0.75");
      expect(benchmark.run_summary.with_skill.time_seconds.mean).toBe(8.2);
      expect(benchmark.run_summary.with_skill.tokens.mean).toBe(2100);
    });

    test("flat layout loads sibling timing.json tokens even when grading.json already has nonzero duration", () => {
      const iterDir = makeTempDir("asm-bench-flat-tokens-");
      writeJson(join(iterDir, "eval-0/with_skill/grading.json"), {
        ...gradingFixture(3, 4),
        timing: {
          total_duration_seconds: 4.5,
        },
      });
      writeJson(join(iterDir, "eval-0/with_skill/timing.json"), {
        total_tokens: 1200,
        duration_ms: 8200,
        total_duration_seconds: 8.2,
      });

      const res = runAggregate(iterDir);
      expect(res.status, res.stderr).toBe(0);

      const benchmark = JSON.parse(
        readFileSync(join(iterDir, "benchmark.json"), "utf8"),
      );
      expect(benchmark.runs).toHaveLength(1);
      expect(benchmark.runs[0].result.time_seconds).toBe(4.5);
      expect(benchmark.runs[0].result.tokens).toBe(1200);
      expect(benchmark.run_summary.with_skill.time_seconds.mean).toBe(4.5);
      expect(benchmark.run_summary.with_skill.tokens.mean).toBe(1200);
    });

    test("descriptive eval dir carrying eval_metadata.json is discovered", () => {
      const iterDir = makeTempDir("asm-bench-named-");
      writeJson(join(iterDir, "invoice-table/eval_metadata.json"), {
        eval_id: 7,
        eval_name: "invoice-table",
        prompt: "Extract invoice table",
        assertions: [],
      });
      writeJson(
        join(iterDir, "invoice-table/with_skill/run-1/grading.json"),
        gradingFixture(3, 4),
      );

      const res = runAggregate(iterDir);
      expect(res.status, res.stderr).toBe(0);

      const benchmark = JSON.parse(
        readFileSync(join(iterDir, "benchmark.json"), "utf8"),
      );
      expect(benchmark.metadata.evals_run).toEqual([7]);
      expect(benchmark.run_summary.with_skill.pass_rate.mean).toBe(0.75);
    });

    test("empty benchmark directory fails loudly without writing benchmark.json", () => {
      const emptyDir = makeTempDir("asm-bench-empty-");
      const res = runAggregate(emptyDir);
      expect(res.status).not.toBe(0);
      expect(res.stderr).toMatch(/no graded runs found/i);
      expect(existsSync(join(emptyDir, "benchmark.json"))).toBe(false);
      expect(existsSync(join(emptyDir, "benchmark.md"))).toBe(false);
    });

    test("ungraded outputs-only layout fails loudly instead of reporting 0%", () => {
      const iterDir = makeTempDir("asm-bench-ungraded-");
      mkdirSync(join(iterDir, "eval-0/with_skill/run-1/outputs"), {
        recursive: true,
      });
      writeFileSync(
        join(iterDir, "eval-0/with_skill/run-1/outputs/result.txt"),
        "output\n",
      );

      const res = runAggregate(iterDir);
      expect(res.status).not.toBe(0);
      expect(res.stderr).toMatch(/no graded runs found/i);
      expect(existsSync(join(iterDir, "benchmark.json"))).toBe(false);
    });

    test("grading.json placed at an unrecognized nesting level fails loudly", () => {
      const iterDir = makeTempDir("asm-bench-badnest-");
      writeJson(join(iterDir, "eval-0/grading.json"), gradingFixture(2, 2));

      const res = runAggregate(iterDir);
      expect(res.status).not.toBe(0);
      expect(res.stderr).toMatch(/no graded runs found/i);
      expect(existsSync(join(iterDir, "benchmark.json"))).toBe(false);
    });
  },
);

describe.skipIf(!python3Available)(
  "skill-creator generate_review.py finds eval_metadata.json for run-1 and flat layouts (#977)",
  () => {
    test("reads prompt and eval_id for both run-1/outputs and flat outputs layouts", () => {
      const iterDir = makeTempDir("asm-review-layout-");
      writeJson(join(iterDir, "eval-0/eval_metadata.json"), {
        eval_id: 0,
        eval_name: "nested-run",
        prompt: "Nested run prompt",
      });
      mkdirSync(join(iterDir, "eval-0/with_skill/run-1/outputs"), {
        recursive: true,
      });
      writeFileSync(
        join(iterDir, "eval-0/with_skill/run-1/outputs/out.txt"),
        "ok\n",
      );

      writeJson(join(iterDir, "eval-1/eval_metadata.json"), {
        eval_id: 1,
        eval_name: "flat-run",
        prompt: "Flat run prompt",
      });
      mkdirSync(join(iterDir, "eval-1/with_skill/outputs"), {
        recursive: true,
      });
      writeFileSync(join(iterDir, "eval-1/with_skill/outputs/out.txt"), "ok\n");

      const probe = [
        "import importlib.util, json, sys",
        "from pathlib import Path",
        "spec = importlib.util.spec_from_file_location('gen_rev', sys.argv[1])",
        "mod = importlib.util.module_from_spec(spec)",
        "spec.loader.exec_module(mod)",
        "runs = mod.find_runs(Path(sys.argv[2]))",
        "print(json.dumps([{'id': r['id'], 'eval_id': r['eval_id'], 'prompt': r['prompt']} for r in runs]))",
      ].join("\n");

      const res = spawnSync(
        "python3",
        ["-c", probe, GENERATE_REVIEW_SCRIPT, iterDir],
        {
          encoding: "utf8",
        },
      );
      expect(res.status, res.stderr).toBe(0);
      const runs = JSON.parse(res.stdout);
      expect(runs).toEqual([
        {
          id: "eval-0-with_skill-run-1",
          eval_id: 0,
          prompt: "Nested run prompt",
        },
        {
          id: "eval-1-with_skill",
          eval_id: 1,
          prompt: "Flat run prompt",
        },
      ]);
    });
  },
);

function extractResolveValidatorSnippet(): string {
  const doc = readFileSync(RETROFIT_LOOP_DOC, "utf8");
  const start = doc.indexOf("## Resolve the validator");
  expect(start).toBeGreaterThan(-1);
  const tail = doc.slice(start);
  const match = tail.match(/```bash\n([\s\S]*?)\n```/);
  expect(match).not.toBeNull();
  return match![1];
}

function writeExecutable(filePath: string, content: string): void {
  writeFileSync(filePath, content, "utf8");
  chmodSync(filePath, 0o755);
}

describe.skipIf(!bashAvailable)(
  "skill-creator Resolve the validator PyYAML fallback (#977)",
  () => {
    function runResolveSnippet(options: {
      hasYamlPython: boolean;
      python2HasYaml?: boolean;
      hasUv: boolean;
      uvHasYaml?: boolean;
      uvError?: string;
    }) {
      const workDir = makeTempDir("asm-resolve-py-");
      const binDir = join(workDir, "bin");
      const skillDir = join(workDir, "target-skill");
      mkdirSync(binDir, { recursive: true });
      mkdirSync(skillDir, { recursive: true });
      // Simulate invoking inside an unrelated Python project with broken deps so
      // `uv run` without `--no-project` would attempt project resolution.
      writeFileSync(
        join(workDir, "pyproject.toml"),
        '[project]\nname = "broken"\nversion = "0.0.0"\ndependencies = ["nonexistent-pkg==99.99.99"]\n',
        "utf8",
      );

      const uvHasYaml = options.uvHasYaml ?? true;
      const uvError =
        options.uvError ?? "error: failed to download pyyaml (offline)";

      // Stub every bare Python name checked by the snippet so host interpreters
      // (such as /usr/bin/python with distro PyYAML on Ubuntu CI) can never leak.
      for (const name of ["python3", "python3.14", "python"]) {
        const allowPython3Yaml = name === "python3" && options.hasYamlPython;
        const simulatePython2Yaml =
          name === "python" && Boolean(options.python2HasYaml);
        const probeLines = simulatePython2Yaml
          ? [
              'if [ "$1" = "-c" ]; then',
              '  case "$2" in',
              "    *version_info*) exit 1 ;;",
              "    *yaml*) exit 0 ;;",
              "  esac",
              "  exit 1",
              "fi",
              'echo "DIRECT_PYTHON2:$*"',
            ]
          : [
              'if [ "$1" = "-c" ]; then',
              '  case "$2" in',
              allowPython3Yaml
                ? "    *version_info*yaml*|*yaml*version_info*) exit 0 ;;"
                : "    *yaml*) exit 1 ;;",
              "  esac",
              "  exit 1",
              "fi",
              'echo "DIRECT_PYTHON:$*"',
            ];
        writeExecutable(
          join(binDir, name),
          ["#!/bin/sh", ...probeLines].join("\n") + "\n",
        );
      }

      if (options.hasUv) {
        writeExecutable(
          join(binDir, "uv"),
          [
            "#!/bin/sh",
            'if [ "$1" = "run" ] && [ "$2" != "--no-project" ]; then',
            '  echo "error: failed to resolve pyproject.toml without --no-project" >&2',
            "  exit 1",
            "fi",
            'if [ "$1" = "run" ] && [ "$2" = "--no-project" ] && [ "$3" = "--quiet" ] && [ "$4" = "--with" ] && [ "$5" = "pyyaml" ] && [ "$6" = "python3" ]; then',
            '  if [ "$7" = "-c" ]; then',
            ...(uvHasYaml
              ? [
                  '    case "$8" in',
                  "      *version_info*yaml*|*yaml*version_info*) exit 0 ;;",
                  "    esac",
                  "    exit 1",
                ]
              : [
                  `    printf '%s\\n' '${uvError.replace(/'/g, "'\\''")}' >&2`,
                  "    exit 1",
                ]),
            "  fi",
            '  echo "UV_PYTHON:$*"',
            "  exit 0",
            "fi",
            "exit 1",
          ].join("\n") + "\n",
        );
      }

      // Extract the real snippet from retrofit-loop.md and neutralize hardcoded
      // host Python paths so PATH=binDir alone controls interpreter resolution.
      const rawSnippet = extractResolveValidatorSnippet();
      const isolatedSnippet = rawSnippet
        .replace(
          'SKILL_CREATOR_DIR="<directory holding this skill-creator\'s SKILL.md>"',
          `SKILL_CREATOR_DIR="${SKILL_CREATOR_DIR}"`,
        )
        .replace(
          /\/opt\/homebrew\/bin\/python3\.14|\/usr\/bin\/python3/g,
          "/nonexistent/host-python",
        );
      expect(isolatedSnippet).not.toContain("/opt/homebrew/");
      expect(isolatedSnippet).not.toContain("/usr/bin/");

      const script = [
        "set -eu",
        `SKILL_PATH="${skillDir}"`,
        isolatedSnippet,
        '"${PY[@]}" "$QV" "$SKILL_PATH"',
      ].join("\n");

      return spawnSync("/bin/bash", ["-c", script], {
        cwd: workDir,
        encoding: "utf8",
        env: {
          HOME: workDir,
          PATH: binDir,
        },
      });
    }

    test("falls back to uv run --no-project --quiet --with pyyaml python3 when no Python 3 has PyYAML", () => {
      const res = runResolveSnippet({ hasYamlPython: false, hasUv: true });
      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).toContain(
        `UV_PYTHON:run --no-project --quiet --with pyyaml python3 ${join(SKILL_CREATOR_DIR, "scripts/quick_validate.py")}`,
      );
      expect(res.stdout).not.toContain("DIRECT_PYTHON");
    });

    test("skips a Python 2 interpreter with PyYAML and falls back to uv Python 3", () => {
      const res = runResolveSnippet({
        hasYamlPython: false,
        python2HasYaml: true,
        hasUv: true,
      });
      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).toContain(
        `UV_PYTHON:run --no-project --quiet --with pyyaml python3 ${join(SKILL_CREATOR_DIR, "scripts/quick_validate.py")}`,
      );
      expect(res.stdout).not.toContain("DIRECT_PYTHON2");
    });

    test("uses direct Python 3 interpreter without calling uv when PyYAML is present", () => {
      const res = runResolveSnippet({ hasYamlPython: true, hasUv: true });
      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).toContain(
        `DIRECT_PYTHON:${join(SKILL_CREATOR_DIR, "scripts/quick_validate.py")}`,
      );
      expect(res.stdout).not.toContain("UV_PYTHON");
    });

    test("fails with clear error naming uv fallback command when neither PyYAML nor uv is available", () => {
      const res = runResolveSnippet({ hasYamlPython: false, hasUv: false });
      expect(res.status).toBe(1);
      expect(res.stderr).toContain(
        "uv run --no-project --quiet --with pyyaml python3",
      );
    });

    test("reports the uv probe error instead of recommending the failed uv command", () => {
      const res = runResolveSnippet({
        hasYamlPython: false,
        hasUv: true,
        uvHasYaml: false,
        uvError: "error: failed to fetch pyyaml (offline)",
      });
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("uv fallback failed");
      expect(res.stderr).toContain("error: failed to fetch pyyaml (offline)");
      expect(res.stderr).not.toContain("install uv and run:");
    });
  },
);

describe("skill-creator eval-loop.md and retrofit-loop.md contract (#977)", () => {
  test("eval-loop.md specifies run-1/outputs and async agent_id timing mapping", () => {
    const doc = readFileSync(EVAL_LOOP_DOC, "utf8");
    expect(doc).toContain(
      "<workspace>/iteration-<N>/eval-<ID>/with_skill/run-1/outputs/",
    );
    expect(doc).toContain("without_skill/run-1/outputs/");
    expect(doc).toContain("old_skill/run-1/outputs/");
    expect(doc).toContain("async_launched");
    expect(doc).toContain("agent_id");
    expect(doc).toContain("timing.json");
  });

  test("validator-calling references use array PY invocation consistently across all references", () => {
    for (const file of [
      RETROFIT_LOOP_DOC,
      SKILL_STANDARD_DOC,
      DELEGATION_DOC,
      CATEGORY_PLAYBOOK_DOC,
    ]) {
      const doc = readFileSync(file, "utf8");
      expect(doc).toContain('"${PY[@]}"');
      expect(doc).not.toContain('"$PY"');
    }
    for (const name of readdirSync(REFERENCES_DIR)) {
      if (!name.endsWith(".md")) continue;
      const doc = readFileSync(join(REFERENCES_DIR, name), "utf8");
      expect(doc, name).not.toMatch(/\$PY\b/);
    }
    const delegationDoc = readFileSync(DELEGATION_DOC, "utf8");
    expect(delegationDoc).toContain(
      '"${PY[@]}" "$(dirname "$QV")/docs_folder.py"',
    );
    expect(delegationDoc).not.toContain(
      "python3 <skill-creator>/scripts/docs_folder.py",
    );
  });
});
