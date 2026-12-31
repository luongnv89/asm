#!/usr/bin/env python3
"""Write a finished eval iteration for skill-creator's own evals.

Usage: make_workspace.py {noisy|ablation} <output_dir>

noisy     with_skill and old_skill, 3 runs each. The higher average is inside
          the spread between identical runs, and one assertion always passes.
ablation  with_skill and without_skill, 3 runs each, plus blind comparisons.
          No skill does as well.
"""

import json
import sys
from pathlib import Path

ASSERTIONS = [
    "The report is a Markdown file",
    "Every invoice in the input appears in the table",
    "The totals row matches the sum of the lines",
    "Overdue invoices are marked",
]

# Passed assertions per run: 1 = passed.
NOISY = {
    0: {"with_skill": ["1111", "1100", "1110"], "old_skill": ["1110", "1000", "1110"]},
    1: {"with_skill": ["1101", "1111", "1011"], "old_skill": ["1111", "1101", "1001"]},
    2: {"with_skill": ["1110", "1111", "1010"], "old_skill": ["1010", "1111", "1110"]},
}
ABLATION = {
    0: {"with_skill": ["1111", "1111", "1110"], "without_skill": ["1111", "1111", "1111"]},
    1: {"with_skill": ["1111", "1101", "1111"], "without_skill": ["1111", "1111", "1101"]},
    2: {"with_skill": ["1111", "1111", "1111"], "without_skill": ["1111", "1111", "1111"]},
}
WINNERS = {0: ["without_skill", "without_skill", "TIE"], 1: ["with_skill", "without_skill", "TIE"], 2: ["TIE", "TIE", "with_skill"]}
SECONDS = {"with_skill": 96, "old_skill": 91, "without_skill": 41}
TOKENS = {"with_skill": 61000, "old_skill": 58000, "without_skill": 19000}


def write(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def main() -> None:
    if len(sys.argv) != 3 or sys.argv[1] not in ("noisy", "ablation"):
        print("Error: expected make_workspace.py {noisy|ablation} <output_dir>", file=sys.stderr)
        sys.exit(1)
    mode, root = sys.argv[1], Path(sys.argv[2])
    for eval_id, configs in (NOISY if mode == "noisy" else ABLATION).items():
        eval_dir = root / f"eval-{eval_id}"
        write(eval_dir / "eval_metadata.json", {
            "eval_id": eval_id,
            "eval_name": f"invoice-table-{eval_id}",
            "kind": "happy-path",
            "prompt": "Turn these invoices into a report",
            "assertions": ASSERTIONS,
        })
        for config, runs in configs.items():
            for k, passes in enumerate(runs, start=1):
                run_dir = eval_dir / config / f"run-{k}"
                results = [c == "1" for c in passes]
                write(run_dir / "grading.json", {
                    "expectations": [
                        {"text": t, "passed": ok, "evidence": "graded from report.md"}
                        for t, ok in zip(ASSERTIONS, results)
                    ],
                    "summary": {
                        "passed": sum(results),
                        "failed": len(results) - sum(results),
                        "total": len(results),
                        "pass_rate": sum(results) / len(results),
                    },
                })
                write(run_dir / "timing.json", {
                    "total_tokens": TOKENS[config] + 900 * k,
                    "total_duration_seconds": SECONDS[config] + 3 * k,
                })
    if mode == "ablation":
        write(root / "blind-results.json", [
            {"eval_id": e, "pair": k, "winner": w}
            for e, winners in WINNERS.items()
            for k, w in enumerate(winners, start=1)
        ])


if __name__ == "__main__":
    main()
