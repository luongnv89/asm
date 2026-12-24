#!/usr/bin/env python3
"""
Aggregate individual run results into benchmark summary statistics.

Reads grading.json files from run directories and produces:
- run_summary with mean, stddev, min, max for each metric
- delta between the skill and its baseline (old_skill, else without_skill)
- comparisons: per eval, the delta, the noise band and a verdict

Usage:
    python aggregate_benchmark.py <benchmark_dir>

Example:
    python aggregate_benchmark.py benchmarks/2026-01-15T10-30-00/

The script supports two directory layouts:

    Workspace layout (from skill-creator iterations):
    <benchmark_dir>/
    └── eval-N/
        ├── with_skill/
        │   ├── run-1/grading.json
        │   └── run-2/grading.json
        └── without_skill/
            ├── run-1/grading.json
            └── run-2/grading.json

    Legacy layout (with runs/ subdirectory):
    <benchmark_dir>/
    └── runs/
        └── eval-N/
            ├── with_skill/
            │   └── run-1/grading.json
            └── without_skill/
                └── run-1/grading.json
"""

import argparse
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

# The skill under test first, then its baselines. Alphabetical order would put
# old_skill before with_skill and flip the sign of the delta.
CONFIG_ORDER = ["with_skill", "new_skill", "old_skill", "without_skill"]
SKILL_CONFIGS = {"with_skill", "new_skill"}

# Fewest identical runs per configuration that give a noise band.
MIN_RUNS = 3

# Pass rates are rounded decimals, so equal values can differ in the last bits.
EPSILON = 1e-9


def calculate_stats(values: list[float]) -> dict:
    """Calculate mean, stddev, min, max for a list of values."""
    if not values:
        return {"mean": 0.0, "stddev": 0.0, "min": 0.0, "max": 0.0}

    n = len(values)
    mean = sum(values) / n

    if n > 1:
        variance = sum((x - mean) ** 2 for x in values) / (n - 1)
        stddev = math.sqrt(variance)
    else:
        stddev = 0.0

    return {
        "mean": round(mean, 4),
        "stddev": round(stddev, 4),
        "min": round(min(values), 4),
        "max": round(max(values), 4)
    }


def load_run_results(benchmark_dir: Path) -> tuple[dict, dict]:
    """
    Load all run results from a benchmark directory.

    Returns a dict keyed by config name (e.g. "with_skill"/"without_skill",
    or "new_skill"/"old_skill"), each containing a list of run results, and a
    dict of every eval's kind by eval ID, evals without a graded run included.
    """
    # Support both layouts: eval dirs directly under benchmark_dir, or under runs/
    runs_dir = benchmark_dir / "runs"
    if runs_dir.exists():
        search_dir = runs_dir
    elif list(benchmark_dir.glob("eval-*")):
        search_dir = benchmark_dir
    else:
        print(f"No eval directories found in {benchmark_dir} or {benchmark_dir / 'runs'}")
        return {}, {}

    results: dict[str, list] = {}
    kinds: dict = {}

    def config_rank(path: Path) -> tuple:
        known = path.name in CONFIG_ORDER
        return (CONFIG_ORDER.index(path.name) if known else len(CONFIG_ORDER), path.name)

    for eval_idx, eval_dir in enumerate(sorted(search_dir.glob("eval-*"))):
        metadata_path = eval_dir / "eval_metadata.json"
        kind = "happy-path"  # the default in references/schemas.md
        if metadata_path.exists():
            try:
                with open(metadata_path) as mf:
                    metadata = json.load(mf)
                eval_id = metadata.get("eval_id", eval_idx)
                kind = metadata.get("kind", kind)
            except (json.JSONDecodeError, OSError):
                eval_id = eval_idx
        else:
            try:
                eval_id = int(eval_dir.name.split("-")[1])
            except ValueError:
                eval_id = eval_idx

        kinds[eval_id] = kind

        # Discover config directories dynamically rather than hardcoding names
        for config_dir in sorted(eval_dir.iterdir()):
            if not config_dir.is_dir():
                continue
            # Skip non-config directories (inputs, outputs, etc.)
            if not list(config_dir.glob("run-*")):
                continue
            config = config_dir.name
            if config not in results:
                results[config] = []

            for run_dir in sorted(config_dir.glob("run-*")):
                run_number = int(run_dir.name.split("-")[1])
                grading_file = run_dir / "grading.json"

                if not grading_file.exists():
                    print(f"Warning: grading.json not found in {run_dir}")
                    continue

                try:
                    with open(grading_file) as f:
                        grading = json.load(f)
                except json.JSONDecodeError as e:
                    print(f"Warning: Invalid JSON in {grading_file}: {e}")
                    continue

                raw_expectations = grading.get("expectations", [])
                summary = grading.get("summary", {})
                if not isinstance(summary.get("pass_rate"), (int, float)):
                    # Never read a missing rate as 0%: a verdict rests on it.
                    marks = [e["passed"] for e in raw_expectations if isinstance(e.get("passed"), bool)]
                    if not marks:
                        print(
                            f"Warning: {grading_file} has neither summary.pass_rate nor graded "
                            "expectations; the run is left out. Grade it again (agents/grader.md).",
                            file=sys.stderr,
                        )
                        continue
                    summary = {
                        "pass_rate": sum(marks) / len(marks),
                        "passed": sum(marks),
                        "failed": len(marks) - sum(marks),
                        "total": len(marks),
                    }

                # Extract metrics
                result = {
                    "eval_id": eval_id,
                    "run_number": run_number,
                    "pass_rate": summary["pass_rate"],
                    "passed": summary.get("passed", 0),
                    "failed": summary.get("failed", 0),
                    "total": summary.get("total", 0),
                }

                # Extract timing — check grading.json first, then sibling timing.json
                timing = grading.get("timing", {})
                result["time_seconds"] = timing.get("total_duration_seconds", 0.0)
                timing_file = run_dir / "timing.json"
                if result["time_seconds"] == 0.0 and timing_file.exists():
                    try:
                        with open(timing_file) as tf:
                            timing_data = json.load(tf)
                        result["time_seconds"] = timing_data.get("total_duration_seconds", 0.0)
                        result["tokens"] = timing_data.get("total_tokens", 0)
                    except json.JSONDecodeError:
                        pass

                # Extract metrics if available
                metrics = grading.get("execution_metrics", {})
                result["tool_calls"] = metrics.get("total_tool_calls", 0)
                if not result.get("tokens"):
                    result["tokens"] = metrics.get("output_chars", 0)
                result["errors"] = metrics.get("errors_encountered", 0)

                # Expectations — viewer requires fields: text, passed, evidence
                for exp in raw_expectations:
                    if "text" not in exp or "passed" not in exp:
                        print(f"Warning: expectation in {grading_file} missing required fields (text, passed, evidence): {exp}")
                result["expectations"] = raw_expectations

                # Extract notes from user_notes_summary
                notes_summary = grading.get("user_notes_summary", {})
                notes = []
                notes.extend(notes_summary.get("uncertainties", []))
                notes.extend(notes_summary.get("needs_review", []))
                notes.extend(notes_summary.get("workarounds", []))
                result["notes"] = notes

                results[config].append(result)

    # Put the skill before its baselines, whatever order the folders came in.
    ordered = sorted(results.items(), key=lambda item: config_rank(Path(item[0])))
    return dict(ordered), kinds


def compare_eval(eval_id, kind: str, primary: list, baseline: list) -> dict:
    """
    Compare one eval's runs in two configurations.

    The noise band is the spread (max - min) of the pass rate between identical
    runs, taken from whichever configuration spreads more. A delta inside the
    band is what rerunning the same skill could produce.
    """
    entry = {
        "eval_id": eval_id,
        "kind": kind,
        "primary_runs": len(primary),
        "baseline_runs": len(baseline),
        "delta": None,
        "noise_band": None,
        "verdict": "not_measured",
        "non_discriminating": [],
    }
    if not primary or not baseline:
        return entry

    rates = [[r["pass_rate"] for r in runs] for runs in (primary, baseline)]
    delta = sum(rates[0]) / len(rates[0]) - sum(rates[1]) / len(rates[1])
    entry["delta"] = round(delta, 4)

    # Same text in both configurations, passed in every run of both.
    def always_passed(runs: list) -> set:
        per_run = [
            {e.get("text") for e in r["expectations"] if e.get("passed") is True}
            for r in runs
        ]
        return set.intersection(*per_run) - {None}

    both = always_passed(primary) & always_passed(baseline)
    entry["non_discriminating"] = [
        e["text"] for e in primary[0]["expectations"] if e.get("text") in both
    ]

    if min(len(primary), len(baseline)) < MIN_RUNS:
        return entry

    band = max(max(r) - min(r) for r in rates)
    entry["noise_band"] = round(band, 4)
    if delta > band + EPSILON:
        entry["verdict"] = "improved"
    elif delta < -band - EPSILON:
        entry["verdict"] = "regressed"
    else:
        entry["verdict"] = "within_noise"
    return entry


def compare_configs(results: dict, kinds: dict) -> list[dict]:
    """
    Compare the skill with each baseline configuration, eval by eval.

    Negative-trigger evals have no baseline, so they are left out. A measured
    regression always shows. Otherwise the overall verdict is not_measured while
    any happy-path eval lacks its MIN_RUNS graded runs per configuration: a
    partial benchmark cannot show an improvement.
    """
    configs = list(results)
    if len(configs) < 2 or configs[0] not in SKILL_CONFIGS:
        return []

    primary = configs[0]
    comparisons = []
    for baseline in configs[1:]:
        evals = [
            compare_eval(
                eval_id,
                kind,
                [r for r in results[primary] if r["eval_id"] == eval_id],
                [r for r in results[baseline] if r["eval_id"] == eval_id],
            )
            for eval_id, kind in sorted(kinds.items(), key=lambda item: str(item[0]))
            if kind != "negative-trigger"
        ]

        verdicts = {e["verdict"] for e in evals}
        incomplete = any(
            e["kind"] == "happy-path" and e["verdict"] == "not_measured" for e in evals
        )
        if {"improved", "regressed"} <= verdicts:
            verdict = "mixed"
        elif "regressed" in verdicts:
            verdict = "regressed"
        elif incomplete or verdicts <= {"not_measured"}:
            verdict = "not_measured"
        elif "improved" in verdicts:
            verdict = "improved"
        else:
            verdict = "within_noise"

        comparisons.append({
            "primary": primary,
            "baseline": baseline,
            "verdict": verdict,
            "evals": evals,
        })
    return comparisons


def comparison_notes(comparisons: list[dict]) -> list[str]:
    """Spell the comparisons out for benchmark.md and the viewer's notes."""
    notes = []
    for comparison in comparisons:
        pair = f"{comparison['primary']} vs {comparison['baseline']}"
        notes.append(f"{pair}: {comparison['verdict']}")
        for entry in comparison["evals"]:
            label = f"Eval {entry['eval_id']} ({pair})"
            if entry["noise_band"] is None:
                notes.append(
                    f"{label}: noise band not measured - "
                    f"{entry['primary_runs']} and {entry['baseline_runs']} runs, "
                    f"needs {MIN_RUNS} per configuration"
                )
            else:
                notes.append(
                    f"{label}: delta {entry['delta']:+.2f}, "
                    f"noise band {entry['noise_band']:.2f} - {entry['verdict']}"
                )
            if entry["non_discriminating"]:
                quoted = "; ".join(f"'{text}'" for text in entry["non_discriminating"])
                notes.append(
                    f"{label}: not discriminating, passes 100% in both "
                    f"configurations: {quoted}"
                )
    return notes


def aggregate_results(results: dict) -> dict:
    """
    Aggregate run results into summary statistics.

    Returns run_summary with stats for each configuration and delta. With two
    or more configurations, only evals present in all of them count, so a
    negative-trigger eval (skill only) does not bias the delta.
    """
    shared = [{r["eval_id"] for r in runs} for runs in results.values()]
    common = set.intersection(*shared) if shared else set()
    if common:
        results = {
            config: [r for r in runs if r["eval_id"] in common]
            for config, runs in results.items()
        }

    run_summary = {}
    configs = list(results.keys())

    for config in configs:
        runs = results.get(config, [])

        if not runs:
            run_summary[config] = {
                "pass_rate": {"mean": 0.0, "stddev": 0.0, "min": 0.0, "max": 0.0},
                "time_seconds": {"mean": 0.0, "stddev": 0.0, "min": 0.0, "max": 0.0},
                "tokens": {"mean": 0, "stddev": 0, "min": 0, "max": 0}
            }
            continue

        pass_rates = [r["pass_rate"] for r in runs]
        times = [r["time_seconds"] for r in runs]
        tokens = [r.get("tokens", 0) for r in runs]

        run_summary[config] = {
            "pass_rate": calculate_stats(pass_rates),
            "time_seconds": calculate_stats(times),
            "tokens": calculate_stats(tokens)
        }

    # Calculate delta between the first two configs (if two exist)
    if len(configs) >= 2:
        primary = run_summary.get(configs[0], {})
        baseline = run_summary.get(configs[1], {})
    else:
        primary = run_summary.get(configs[0], {}) if configs else {}
        baseline = {}

    delta_pass_rate = primary.get("pass_rate", {}).get("mean", 0) - baseline.get("pass_rate", {}).get("mean", 0)
    delta_time = primary.get("time_seconds", {}).get("mean", 0) - baseline.get("time_seconds", {}).get("mean", 0)
    delta_tokens = primary.get("tokens", {}).get("mean", 0) - baseline.get("tokens", {}).get("mean", 0)

    run_summary["delta"] = {
        "pass_rate": f"{delta_pass_rate:+.2f}",
        "time_seconds": f"{delta_time:+.1f}",
        "tokens": f"{delta_tokens:+.0f}"
    }

    return run_summary


def generate_benchmark(benchmark_dir: Path, skill_name: str = "", skill_path: str = "") -> dict:
    """
    Generate complete benchmark.json from run results.
    """
    results, kinds = load_run_results(benchmark_dir)
    run_summary = aggregate_results(results)
    comparisons = compare_configs(results, kinds)

    # Build runs array for benchmark.json
    runs = []
    for config in results:
        for result in results[config]:
            runs.append({
                "eval_id": result["eval_id"],
                "configuration": config,
                "run_number": result["run_number"],
                "result": {
                    "pass_rate": result["pass_rate"],
                    "passed": result["passed"],
                    "failed": result["failed"],
                    "total": result["total"],
                    "time_seconds": result["time_seconds"],
                    "tokens": result.get("tokens", 0),
                    "tool_calls": result.get("tool_calls", 0),
                    "errors": result.get("errors", 0)
                },
                "expectations": result["expectations"],
                "notes": result["notes"]
            })

    # Determine eval IDs from results
    eval_ids = sorted(set(
        r["eval_id"]
        for config in results.values()
        for r in config
    ))

    # Real run counts: one number, or a range when evals differ.
    counts = {
        sum(1 for r in config if r["eval_id"] == eval_id)
        for config in results.values()
        for eval_id in {r["eval_id"] for r in config}
    }
    if len(counts) > 1:
        runs_per_configuration = f"{min(counts)}-{max(counts)}"
    else:
        runs_per_configuration = max(counts, default=0)

    benchmark = {
        "metadata": {
            "skill_name": skill_name or "<skill-name>",
            "skill_path": skill_path or "<path/to/skill>",
            "executor_model": "<model-name>",
            "analyzer_model": "<model-name>",
            "timestamp": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "evals_run": eval_ids,
            "runs_per_configuration": runs_per_configuration
        },
        "runs": runs,
        "run_summary": run_summary,
        "comparisons": comparisons,
        "notes": comparison_notes(comparisons)  # The analyzer appends its own
    }

    return benchmark


def generate_markdown(benchmark: dict) -> str:
    """Generate human-readable benchmark.md from benchmark data."""
    metadata = benchmark["metadata"]
    run_summary = benchmark["run_summary"]

    # Determine config names (excluding "delta")
    configs = [k for k in run_summary if k != "delta"]
    config_a = configs[0] if len(configs) >= 1 else "config_a"
    config_b = configs[1] if len(configs) >= 2 else "config_b"
    label_a = config_a.replace("_", " ").title()
    label_b = config_b.replace("_", " ").title()

    lines = [
        f"# Skill Benchmark: {metadata['skill_name']}",
        "",
        f"**Model**: {metadata['executor_model']}",
        f"**Date**: {metadata['timestamp']}",
        f"**Evals**: {', '.join(map(str, metadata['evals_run']))} ({metadata['runs_per_configuration']} runs each per configuration)",
        "",
        "## Summary",
        "",
        f"| Metric | {label_a} | {label_b} | Delta |",
        "|--------|------------|---------------|-------|",
    ]

    a_summary = run_summary.get(config_a, {})
    b_summary = run_summary.get(config_b, {})
    delta = run_summary.get("delta", {})

    # Format pass rate
    a_pr = a_summary.get("pass_rate", {})
    b_pr = b_summary.get("pass_rate", {})
    lines.append(f"| Pass Rate | {a_pr.get('mean', 0)*100:.0f}% ± {a_pr.get('stddev', 0)*100:.0f}% | {b_pr.get('mean', 0)*100:.0f}% ± {b_pr.get('stddev', 0)*100:.0f}% | {delta.get('pass_rate', '—')} |")

    # Format time
    a_time = a_summary.get("time_seconds", {})
    b_time = b_summary.get("time_seconds", {})
    lines.append(f"| Time | {a_time.get('mean', 0):.1f}s ± {a_time.get('stddev', 0):.1f}s | {b_time.get('mean', 0):.1f}s ± {b_time.get('stddev', 0):.1f}s | {delta.get('time_seconds', '—')}s |")

    # Format tokens
    a_tokens = a_summary.get("tokens", {})
    b_tokens = b_summary.get("tokens", {})
    lines.append(f"| Tokens | {a_tokens.get('mean', 0):.0f} ± {a_tokens.get('stddev', 0):.0f} | {b_tokens.get('mean', 0):.0f} ± {b_tokens.get('stddev', 0):.0f} | {delta.get('tokens', '—')} |")

    # Notes section
    if benchmark.get("notes"):
        lines.extend([
            "",
            "## Notes",
            ""
        ])
        for note in benchmark["notes"]:
            lines.append(f"- {note}")

    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(
        description="Aggregate benchmark run results into summary statistics"
    )
    parser.add_argument(
        "benchmark_dir",
        type=Path,
        help="Path to the benchmark directory"
    )
    parser.add_argument(
        "--skill-name",
        default="",
        help="Name of the skill being benchmarked"
    )
    parser.add_argument(
        "--skill-path",
        default="",
        help="Path to the skill being benchmarked"
    )
    parser.add_argument(
        "--output", "-o",
        type=Path,
        help="Output path for benchmark.json (default: <benchmark_dir>/benchmark.json)"
    )

    args = parser.parse_args()

    if not args.benchmark_dir.exists():
        print(f"Error: benchmark directory not found: {args.benchmark_dir}", file=sys.stderr)
        sys.exit(1)

    # Generate benchmark
    benchmark = generate_benchmark(args.benchmark_dir, args.skill_name, args.skill_path)

    if not benchmark["runs"]:
        print(
            f"Error: no graded runs found in {args.benchmark_dir}. Expected "
            "eval-<ID>/<configuration>/run-<k>/grading.json; grade the runs "
            "(agents/grader.md) and keep each one in its own run-<k> folder.",
            file=sys.stderr,
        )
        sys.exit(1)

    # Determine output paths
    output_json = args.output or (args.benchmark_dir / "benchmark.json")
    output_md = output_json.with_suffix(".md")

    # Write benchmark.json
    with open(output_json, "w") as f:
        json.dump(benchmark, f, indent=2)
    print(f"Generated: {output_json}")

    # Write benchmark.md
    markdown = generate_markdown(benchmark)
    with open(output_md, "w") as f:
        f.write(markdown)
    print(f"Generated: {output_md}")

    # Print summary
    run_summary = benchmark["run_summary"]
    configs = [k for k in run_summary if k != "delta"]
    delta = run_summary.get("delta", {})

    print(f"\nSummary:")
    for config in configs:
        pr = run_summary[config]["pass_rate"]["mean"]
        label = config.replace("_", " ").title()
        print(f"  {label}: {pr*100:.1f}% pass rate")
    print(f"  Delta:         {delta.get('pass_rate', '—')}")
    for comparison in benchmark["comparisons"]:
        print(f"  {comparison['primary']} vs {comparison['baseline']}: {comparison['verdict']}")


if __name__ == "__main__":
    main()
