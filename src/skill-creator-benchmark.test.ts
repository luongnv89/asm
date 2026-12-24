import { afterEach, describe, expect, test } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";

// Runs skill-creator's aggregate_benchmark.py on the run layout that
// references/eval-loop.md writes, and checks the noise band and its verdicts.

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = join(REPO_ROOT, "skills/skill-creator");
const AGGREGATE = join(SKILL, "scripts/aggregate_benchmark.py");
const VIEWER = join(SKILL, "eval-viewer/generate_review.py");

const pythonAvailable =
  spawnSync("python3", ["--version"], { stdio: "ignore" }).status === 0;

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface Eval {
  id: number;
  kind?: string;
  // Per configuration, one entry per run: which assertions passed.
  runs: Record<string, boolean[][]>;
}

function workspace(evals: Eval[]): string {
  const root = mkdtempSync(join(tmpdir(), "asm-benchmark-"));
  tempDirs.push(root);
  for (const { id, kind, runs } of evals) {
    const evalDir = join(root, `eval-${id}`);
    mkdirSync(evalDir);
    writeFileSync(
      join(evalDir, "eval_metadata.json"),
      JSON.stringify({ eval_id: id, kind, prompt: `Prompt “${id}” <b>` }),
    );
    for (const [config, results] of Object.entries(runs)) {
      results.forEach((passes, index) => {
        const runDir = join(evalDir, config, `run-${index + 1}`);
        mkdirSync(join(runDir, "outputs"), { recursive: true });
        writeFileSync(join(runDir, "outputs", "out.md"), "result\n");
        const passed = passes.filter(Boolean).length;
        writeFileSync(
          join(runDir, "grading.json"),
          JSON.stringify({
            expectations: passes.map((ok, i) => ({
              text: `assertion ${i}`,
              passed: ok,
              evidence: "",
            })),
            summary: {
              passed,
              failed: passes.length - passed,
              total: passes.length,
              pass_rate: passed / passes.length,
            },
          }),
        );
      });
    }
  }
  return root;
}

function aggregate(evals: Eval[]) {
  const root = workspace(evals);
  const { status, stderr } = spawnSync("python3", ["-B", AGGREGATE, root], {
    encoding: "utf8",
  });
  expect(stderr).toBe("");
  expect(status).toBe(0);
  return JSON.parse(readFileSync(join(root, "benchmark.json"), "utf8"));
}

const T = true;
const F = false;
const times = (n: number, run: boolean[]) =>
  Array.from({ length: n }, () => run);

describe.skipIf(!pythonAvailable)(
  "aggregate_benchmark.py noise band (skipped when python3 is not available)",
  () => {
    test("a delta larger than the spread between identical runs is improved", () => {
      const benchmark = aggregate([
        {
          id: 1,
          runs: {
            old_skill: [
              [T, F, F, F],
              [T, F, F, F],
              [T, T, F, F],
            ],
            with_skill: times(3, [T, T, T, T]),
          },
        },
      ]);
      expect(benchmark.comparisons).toHaveLength(1);
      expect(benchmark.comparisons[0]).toMatchObject({
        primary: "with_skill",
        baseline: "old_skill",
        verdict: "improved",
      });
      expect(benchmark.comparisons[0].evals[0]).toMatchObject({
        noise_band: 0.25,
        delta: 0.6667,
        verdict: "improved",
      });
      // old_skill sorts first by name; the delta still reads skill - baseline.
      expect(benchmark.run_summary.delta.pass_rate).toBe("+0.67");
    });

    test("a delta equal to the band is noise, one just past it is not", () => {
      const spread = [
        [T, T, F, F],
        [T, F, F, F],
        [T, F, F, F],
      ];
      // Means 1/3 and 5/6, both bands 1/2: the delta equals the band.
      const equal = aggregate([
        {
          id: 1,
          runs: {
            without_skill: [
              [F, F],
              [T, F],
              [T, F],
            ],
            with_skill: [
              [T, T],
              [T, T],
              [T, F],
            ],
          },
        },
      ]).comparisons[0].evals[0];
      expect(equal).toMatchObject({
        delta: 0.5,
        noise_band: 0.5,
        verdict: "within_noise",
      });

      // Means 1/3 and 2/3, both bands 1/4.
      const past = aggregate([
        {
          id: 1,
          runs: {
            without_skill: spread,
            with_skill: [
              [T, T, T, F],
              [T, T, F, F],
              [T, T, T, F],
            ],
          },
        },
      ]).comparisons[0].evals[0];
      expect(past).toMatchObject({
        delta: 0.3333,
        noise_band: 0.25,
        verdict: "improved",
      });
    });

    test("fewer than 3 runs of a happy-path eval leave the benchmark not measured", () => {
      const benchmark = aggregate([
        {
          id: 1,
          runs: {
            old_skill: times(3, [F]),
            with_skill: times(3, [T]),
          },
        },
        {
          id: 2,
          runs: { old_skill: times(2, [F]), with_skill: times(3, [T]) },
        },
      ]);
      const [comparison] = benchmark.comparisons;
      expect(comparison.verdict).toBe("not_measured");
      expect(
        comparison.evals.map((e: { verdict: string }) => e.verdict),
      ).toEqual(["improved", "not_measured"]);
      expect(comparison.evals[1].noise_band).toBeNull();
      expect(benchmark.metadata.runs_per_configuration).toBe("2-3");
    });

    test("an eval with no graded run on either side is listed and blocks the verdict", () => {
      const benchmark = aggregate([
        {
          id: 1,
          runs: { old_skill: times(3, [F]), with_skill: times(3, [T]) },
        },
        { id: 2, runs: {} },
      ]);
      const [comparison] = benchmark.comparisons;
      expect(comparison.verdict).toBe("not_measured");
      expect(comparison.evals[1]).toMatchObject({
        eval_id: 2,
        primary_runs: 0,
        baseline_runs: 0,
        verdict: "not_measured",
      });
    });

    test("a measured regression shows even when another eval lacks runs", () => {
      const benchmark = aggregate([
        {
          id: 1,
          runs: { old_skill: times(3, [T]), with_skill: times(3, [F]) },
        },
        { id: 2, runs: { old_skill: [[T]], with_skill: [[T]] } },
      ]);
      expect(benchmark.comparisons[0].verdict).toBe("regressed");
    });

    test("a single-run edge eval does not block the verdict, a negative trigger is left out", () => {
      const benchmark = aggregate([
        {
          id: 1,
          kind: "happy-path",
          runs: { old_skill: times(3, [F, T]), with_skill: times(3, [T, T]) },
        },
        {
          id: 2,
          kind: "edge",
          runs: { old_skill: [[T, T]], with_skill: [[T, T]] },
        },
        {
          id: 3,
          kind: "negative-trigger",
          runs: { with_skill: [[F, F]] },
        },
      ]);
      const [comparison] = benchmark.comparisons;
      expect(comparison.verdict).toBe("improved");
      expect(
        comparison.evals.map((e: { eval_id: number }) => e.eval_id),
      ).toEqual([1, 2]);
      // The failed negative trigger does not drag the skill's pass rate down.
      expect(benchmark.run_summary.with_skill.pass_rate.mean).toBe(1);
      expect(benchmark.runs).toHaveLength(9);
    });

    test("one eval up and one down is mixed; only down is regressed", () => {
      const up = { old_skill: times(3, [F]), with_skill: times(3, [T]) };
      const down = { old_skill: times(3, [T]), with_skill: times(3, [F]) };
      const verdict = (evals: Eval[]) =>
        aggregate(evals).comparisons[0].verdict;
      expect(
        verdict([
          { id: 1, runs: up },
          { id: 2, runs: down },
        ]),
      ).toBe("mixed");
      expect(verdict([{ id: 1, runs: down }])).toBe("regressed");
    });

    test("flags only assertions that pass in every run of both configurations", () => {
      const benchmark = aggregate([
        {
          id: 1,
          runs: {
            old_skill: [
              [T, T, F],
              [T, F, F],
              [T, T, F],
            ],
            with_skill: times(3, [T, T, T]),
          },
        },
      ]);
      expect(benchmark.comparisons[0].evals[0].non_discriminating).toEqual([
        "assertion 0",
      ]);
      // The viewer renders notes, so the flag and the band must reach them.
      const notes = benchmark.notes.join("\n");
      expect(notes).toContain(
        "passes 100% in both configurations: 'assertion 0'",
      );
      expect(notes).toMatch(/noise band 0\.\d\d/);
    });

    test("an ablation compares the skill with both baselines", () => {
      const benchmark = aggregate([
        {
          id: 1,
          runs: {
            without_skill: times(3, [T, T]),
            old_skill: times(3, [T, F]),
            with_skill: times(3, [T, T]),
          },
        },
      ]);
      expect(
        benchmark.comparisons.map(
          (c: { baseline: string; verdict: string }) => [c.baseline, c.verdict],
        ),
      ).toEqual([
        ["old_skill", "improved"],
        ["without_skill", "within_noise"],
      ]);
    });

    test("a missing pass rate is computed from the assertions, never read as 0%", () => {
      const root = workspace([
        {
          id: 1,
          runs: { old_skill: times(3, [T, T]), with_skill: times(3, [F, T]) },
        },
      ]);
      const run = (config: string, k: number) =>
        join(root, "eval-1", config, `run-${k}`, "grading.json");
      for (const config of ["old_skill", "with_skill"]) {
        for (const k of [1, 2, 3]) {
          const { expectations } = JSON.parse(
            readFileSync(run(config, k), "utf8"),
          );
          writeFileSync(run(config, k), JSON.stringify({ expectations }));
        }
      }
      const go = () => {
        const { status, stderr } = spawnSync(
          "python3",
          ["-B", AGGREGATE, root],
          { encoding: "utf8" },
        );
        const { comparisons } = JSON.parse(
          readFileSync(join(root, "benchmark.json"), "utf8"),
        );
        return { status, stderr, comparison: comparisons[0] };
      };
      const computed = go();
      expect(computed.stderr).toBe("");
      expect(computed.comparison.verdict).toBe("regressed");
      expect(computed.comparison.evals[0].delta).toBe(-0.5);

      // Nothing to compute from: the run is left out, so 3 runs become 2.
      writeFileSync(run("with_skill", 2), "{}");
      const dropped = go();
      expect(dropped.status).toBe(0);
      expect(dropped.stderr).toContain("the run is left out");
      expect(dropped.comparison.verdict).toBe("not_measured");
    });

    test("the pass rate is counted from the assertions, not read from the summary", () => {
      // Every run passes 2 of 3; only what the grader wrote down differs.
      const compare = (summaries: Record<string, object>) => {
        const root = workspace([
          {
            id: 1,
            runs: {
              old_skill: times(3, [T, T, F]),
              with_skill: times(3, [T, T, F]),
            },
          },
        ]);
        for (const [config, summary] of Object.entries(summaries)) {
          for (const k of [1, 2, 3]) {
            const file = join(
              root,
              "eval-1",
              config,
              `run-${k}`,
              "grading.json",
            );
            const { expectations } = JSON.parse(readFileSync(file, "utf8"));
            writeFileSync(file, JSON.stringify({ expectations, summary }));
          }
        }
        const { status, stderr } = spawnSync(
          "python3",
          ["-B", AGGREGATE, root],
          { encoding: "utf8" },
        );
        expect(stderr).toBe("");
        expect(status).toBe(0);
        return JSON.parse(readFileSync(join(root, "benchmark.json"), "utf8"));
      };

      const rounded = compare({
        with_skill: { pass_rate: 0.67 },
        old_skill: { pass_rate: 0.6667 },
      });
      expect(rounded.comparisons[0].verdict).toBe("within_noise");
      expect(rounded.comparisons[0].evals[0].delta).toBe(0);

      const contradicting = compare({
        with_skill: { pass_rate: 1, passed: 3, failed: 0, total: 3 },
      });
      expect(contradicting.comparisons[0].verdict).toBe("within_noise");
      expect(contradicting.runs[0].result).toMatchObject({
        passed: 2,
        failed: 1,
        total: 3,
      });
    });

    test("the summary's pass rate is used when an assertion is ungraded or none are listed", () => {
      const root = workspace([{ id: 1, runs: { with_skill: times(2, [T]) } }]);
      const lists = [[{ text: "a", passed: null, evidence: "" }], []];
      lists.forEach((expectations, index) => {
        writeFileSync(
          join(
            root,
            "eval-1",
            "with_skill",
            `run-${index + 1}`,
            "grading.json",
          ),
          JSON.stringify({ expectations, summary: { pass_rate: 0.4 } }),
        );
      });
      const { status, stderr } = spawnSync("python3", ["-B", AGGREGATE, root], {
        encoding: "utf8",
      });
      expect(stderr).toBe("");
      expect(status).toBe(0);
      const { runs } = JSON.parse(
        readFileSync(join(root, "benchmark.json"), "utf8"),
      );
      expect(
        runs.map((r: { result: { pass_rate: number } }) => r.result.pass_rate),
      ).toEqual([0.4, 0.4]);
    });

    test("a run with an ungraded assertion and no pass rate is left out", () => {
      const root = workspace([
        {
          id: 1,
          runs: { old_skill: times(3, [T, F]), with_skill: times(3, [T, T]) },
        },
      ]);
      for (const k of [1, 2, 3]) {
        writeFileSync(
          join(root, "eval-1", "with_skill", `run-${k}`, "grading.json"),
          JSON.stringify({
            expectations: [
              { text: "a", passed: true, evidence: "" },
              { text: "b", passed: null, evidence: "" },
            ],
          }),
        );
      }
      const { status, stderr } = spawnSync("python3", ["-B", AGGREGATE, root], {
        encoding: "utf8",
      });
      expect(status).toBe(0);
      expect(stderr.match(/the run is left out/g)).toHaveLength(3);
      const benchmark = JSON.parse(
        readFileSync(join(root, "benchmark.json"), "utf8"),
      );
      expect(benchmark.comparisons[0].verdict).toBe("not_measured");
      expect(benchmark.runs).toHaveLength(3);
    });

    test("no eval graded on both sides: the summary is empty, never 0%", () => {
      const root = workspace([
        {
          id: 1,
          runs: { old_skill: times(3, [T]), with_skill: times(3, [T]) },
        },
        { id: 2, kind: "negative-trigger", runs: { with_skill: [[T]] } },
      ]);
      for (const k of [1, 2, 3]) {
        rmSync(join(root, "eval-1", "old_skill", `run-${k}`, "grading.json"));
      }
      const { status, stdout } = spawnSync("python3", ["-B", AGGREGATE, root], {
        encoding: "utf8",
      });
      expect(status).toBe(0);
      const benchmark = JSON.parse(
        readFileSync(join(root, "benchmark.json"), "utf8"),
      );
      const none = { pass_rate: null, time_seconds: null, tokens: null };
      expect(benchmark.run_summary).toEqual({
        with_skill: none,
        old_skill: none,
        delta: none,
      });
      expect(benchmark.comparisons[0].verdict).toBe("not_measured");
      const markdown = readFileSync(join(root, "benchmark.md"), "utf8");
      expect(markdown).toContain("| Pass Rate | — | — | — |");
      expect(markdown).toContain("| Time | — | — | — |");
      expect(stdout).toMatch(/Old Skill: — pass rate\n +Delta: +—\n/);
      expect(stdout + markdown).not.toContain("0%");
    });

    test("an ungraded third configuration leaves the other two summarised", () => {
      const root = workspace([
        {
          id: 1,
          runs: {
            old_skill: times(3, [F]),
            with_skill: times(3, [T]),
            without_skill: [[F]],
          },
        },
      ]);
      rmSync(join(root, "eval-1", "without_skill", "run-1", "grading.json"));
      expect(
        spawnSync("python3", ["-B", AGGREGATE, root], { encoding: "utf8" })
          .status,
      ).toBe(0);
      const { run_summary } = JSON.parse(
        readFileSync(join(root, "benchmark.json"), "utf8"),
      );
      expect(run_summary.delta.pass_rate).toBe("+1.00");
      expect(run_summary.without_skill.pass_rate).toBeNull();
    });

    test("tokens come from timing.json even when grading.json has the duration", () => {
      const root = workspace([{ id: 1, runs: { with_skill: [[T]] } }]);
      const runDir = join(root, "eval-1", "with_skill", "run-1");
      const grading = JSON.parse(
        readFileSync(join(runDir, "grading.json"), "utf8"),
      );
      writeFileSync(
        join(runDir, "grading.json"),
        JSON.stringify({
          ...grading,
          execution_metrics: { output_chars: 12450 },
          timing: { total_duration_seconds: 191 },
        }),
      );
      writeFileSync(
        join(runDir, "timing.json"),
        JSON.stringify({ total_tokens: 84852, total_duration_seconds: 23.3 }),
      );
      expect(
        spawnSync("python3", ["-B", AGGREGATE, root], { encoding: "utf8" })
          .status,
      ).toBe(0);
      const { runs } = JSON.parse(
        readFileSync(join(root, "benchmark.json"), "utf8"),
      );
      expect(runs[0].result).toMatchObject({
        tokens: 84852,
        time_seconds: 191,
      });
    });

    test("no graded run: exit 1 and say which layout is expected", () => {
      const root = workspace([]);
      mkdirSync(join(root, "eval-1", "with_skill", "outputs"), {
        recursive: true,
      });
      const { status, stderr } = spawnSync("python3", ["-B", AGGREGATE, root], {
        encoding: "utf8",
      });
      expect(status).toBe(1);
      expect(stderr).toContain("no graded runs found");
      expect(stderr).toContain(
        "eval-<ID>/<configuration>/run-<k>/grading.json",
      );
    });
  },
);

describe.skipIf(!pythonAvailable)("generate_review.py run layout", () => {
  function findRuns(root: string): [string, string][] {
    const script = [
      "import json, sys",
      "from pathlib import Path",
      `sys.path.insert(0, ${JSON.stringify(dirname(VIEWER))})`,
      "from generate_review import find_runs",
      "print(json.dumps([[r['id'], r['prompt']] for r in find_runs(Path(sys.argv[1]))]))",
    ].join("\n");
    const { status, stdout, stderr } = spawnSync(
      "python3",
      ["-B", "-c", script, root],
      { encoding: "utf8" },
    );
    expect(stderr).toBe("");
    expect(status).toBe(0);
    return JSON.parse(stdout);
  }

  test("lists a run without metadata last instead of failing", () => {
    const root = workspace([{ id: 7, runs: { with_skill: [[T]] } }]);
    mkdirSync(join(root, "clean-machine", "run-1", "outputs"), {
      recursive: true,
    });
    expect(findRuns(root).map(([id]) => id)).toEqual([
      "eval-7-with_skill-run-1",
      "clean-machine-run-1",
    ]);
  });

  test("finds the prompt in eval-<ID>/ above <configuration>/run-<k>/", () => {
    const root = workspace([
      { id: 7, runs: { with_skill: times(2, [T]), old_skill: [[T]] } },
    ]);
    expect(findRuns(root)).toEqual([
      ["eval-7-old_skill-run-1", "Prompt “7” <b>"],
      ["eval-7-with_skill-run-1", "Prompt “7” <b>"],
      ["eval-7-with_skill-run-2", "Prompt “7” <b>"],
    ]);
  });
});
