# JSON Schemas

This document defines the JSON schemas used by skill-creator.

---

## evals.json

Defines the evals for a skill. Located at `evals/evals.json` in the skill's docs folder: `<skill>-docs/evals/evals.json` (or `meta/<skill>/evals/evals.json`). A legacy `evals/evals.json` inside the skill folder is still read; move it on the next update. Paths in `files` are relative to the docs folder; paths in `expected_loads.files` are relative to the **skill** folder, since they name files the agent loads.

```json
{
  "skill_name": "example-skill",
  "evals": [
    {
      "id": 1,
      "kind": "happy-path",
      "prompt": "User's example prompt",
      "expected_output": "Description of expected result",
      "files": ["evals/files/sample1.pdf"],
      "expectations": ["The output includes X", "The skill used script Y"],
      "expected_loads": {
        "skill": "example-skill",
        "files": ["references/pdf-forms.md", "scripts/fill_form.py"],
        "avoid": ["curl ", "pip install"]
      }
    },
    {
      "id": 2,
      "kind": "negative-trigger",
      "prompt": "An adjacent-domain request the skill should NOT handle",
      "expected_output": "Task handled normally, without applying the skill's workflow",
      "files": [],
      "expectations": [
        "The run did not invoke the skill's scripts or report format"
      ],
      "expected_loads": { "skill": null }
    }
  ]
}
```

**Fields:**

- `skill_name`: Name matching the skill's frontmatter
- `evals[].id`: Unique integer identifier
- `evals[].kind`: `"happy-path"` (default if omitted), `"edge"`, or `"negative-trigger"`. A test set needs ≥3 happy-path, ≥1 edge, ≥1 negative-trigger — see the Test Cases floor in `references/writing-guide.md`.
- `evals[].prompt`: The task to execute
- `evals[].expected_output`: Human-readable description of success
- `evals[].files`: Optional list of input file paths (relative to skill root)
- `evals[].expectations`: List of verifiable statements. Happy-path evals include at least one process assertion (the run followed the skill's mandated path).
- `evals[].expected_loads`: **Optional.** What the agent should load for this prompt — the routing expectation. Unlike `evals[].files` (input files handed to the run), these are the skill's own files the agent should read:
  - `skill`: the skill name that should fire, or `null` when no skill should (a `negative-trigger` case).
  - `files`: on-demand files the agent should open, relative to the skill root (`references/x.md`, `scripts/y.py`). Each must exist inside the skill folder.
  - `avoid`: command fragments (`"curl "`, `"pip install"`) whose appearance in a run marks a workaround instead of the skill's path.

  Every key is optional and unknown keys are ignored. `asm eval` counts cases with `expected_loads` (`evalCases.routing`) and the on-demand files they name (`filesCovered` of `filesTotal`), and warns (`missing-expected-load`) for a `files` path that is not in the folder or points outside it. A wrongly typed `expected_loads` (not an object, `skill` neither a string nor `null`, `files` or `avoid` not a list of strings) makes `asm eval` report the whole `evals.json` as unreadable. Nothing here changes the score. Before adding the key to a skill in a collection, run that collection's own eval validator (for example `scripts/validate-evals.py`): one that rejects unknown keys fails the whole file.

---

## misfires.jsonl

The misfire log — the feedback flywheel from real usage back into evals. Located at `evals/misfires.jsonl` in the skill's docs folder (`<skill>-docs/evals/misfires.jsonl`); one JSON object per line. During normal use, sessions only append — never rewrite or reorder existing lines. Append a line whenever the skill misbehaves in real use: fired when it shouldn't, failed to fire, or fired and did the wrong thing. Any session can append; no tooling required. Entries are only removed or marked when Path B2 converts them into evals (below).

```json
{
  "date": "2026-07-02",
  "failure": "wrong-behavior",
  "prompt": "paraphrase of what the user asked",
  "expected": "what should have happened",
  "actual": "what the skill did",
  "note": "optional context"
}
```

**Fields:**

- `date`: ISO date of the misfire
- `failure`: `"no-trigger"` (should have fired, didn't), `"false-trigger"` (fired on an adjacent task), or `"wrong-behavior"` (fired, produced the wrong process/output)
- `prompt`: The user request, verbatim or paraphrased
- `expected` / `actual`: One line each
- `note`: Optional — environment, input quirk, anything that explains it

When improving a skill (Path B2), read this file **first** — each line is a real failure a user already hit, which makes it the highest-signal eval candidate available. Convert misfires into eval cases (`no-trigger`/`false-trigger` → trigger-test or `negative-trigger` evals; `wrong-behavior` → a functional eval reproducing the prompt), then delete or mark the lines you've converted.

---

## grading.json

Output from the grader agent. Located at `<run-dir>/grading.json`.

```json
{
  "expectations": [
    {
      "text": "The output includes the name 'John Smith'",
      "passed": true,
      "evidence": "Found in transcript Step 3: 'Extracted names: John Smith, Sarah Johnson'"
    },
    {
      "text": "The spreadsheet has a SUM formula in cell B10",
      "passed": false,
      "evidence": "No spreadsheet was created. The output was a text file."
    }
  ],
  "summary": {
    "passed": 2,
    "failed": 1,
    "total": 3,
    "pass_rate": 0.67
  },
  "execution_metrics": {
    "tool_calls": {
      "Read": 5,
      "Write": 2,
      "Bash": 8
    },
    "total_tool_calls": 15,
    "total_steps": 6,
    "errors_encountered": 0,
    "output_chars": 12450,
    "transcript_chars": 3200
  },
  "timing": {
    "executor_duration_seconds": 165.0,
    "grader_duration_seconds": 26.0,
    "total_duration_seconds": 191.0
  },
  "claims": [
    {
      "claim": "The form has 12 fillable fields",
      "type": "factual",
      "verified": true,
      "evidence": "Counted 12 fields in field_info.json"
    }
  ],
  "user_notes_summary": {
    "uncertainties": ["Used 2023 data, may be stale"],
    "needs_review": [],
    "workarounds": ["Fell back to text overlay for non-fillable fields"]
  },
  "eval_feedback": {
    "suggestions": [
      {
        "assertion": "The output includes the name 'John Smith'",
        "reason": "A hallucinated document that mentions the name would also pass"
      }
    ],
    "overall": "Assertions check presence but not correctness."
  }
}
```

**Fields:**

- `expectations[]`: Graded expectations with evidence
- `summary`: Aggregate pass/fail counts. `aggregate_benchmark.py` counts `expectations` itself when every `passed` is true or false, and reads `summary` only when one is not or there are none
- `execution_metrics`: Tool usage and output size (from executor's metrics.json)
- `timing`: Wall clock timing (from timing.json)
- `claims`: Extracted and verified claims from the output
- `user_notes_summary`: Issues flagged by the executor
- `eval_feedback`: (optional) Improvement suggestions for the evals, only present when the grader identifies issues worth raising

---

## eval_metadata.json

One per eval directory: `<workspace>/iteration-N/eval-<ID>/eval_metadata.json`. `aggregate_benchmark.py` reads `eval_id` and `kind`; the viewer reads `prompt`.

```json
{
  "eval_id": 0,
  "eval_name": "descriptive-name-here",
  "kind": "happy-path",
  "prompt": "The user's task prompt",
  "assertions": []
}
```

- `kind`: as in `evals.json`, `"happy-path"` when omitted. A happy-path eval needs 3 runs per configuration before the benchmark gives a verdict; a `negative-trigger` eval is left out of the comparison.

---

## metrics.json

Output from the executor agent. Located at `<run-dir>/outputs/metrics.json`.

```json
{
  "tool_calls": {
    "Read": 5,
    "Write": 2,
    "Bash": 8,
    "Edit": 1,
    "Glob": 2,
    "Grep": 0
  },
  "total_tool_calls": 18,
  "total_steps": 6,
  "files_created": ["filled_form.pdf", "field_values.json"],
  "errors_encountered": 0,
  "output_chars": 12450,
  "transcript_chars": 3200
}
```

**Fields:**

- `tool_calls`: Count per tool type
- `total_tool_calls`: Sum of all tool calls
- `total_steps`: Number of major execution steps
- `files_created`: List of output files created
- `errors_encountered`: Number of errors during execution
- `output_chars`: Total character count of output files
- `transcript_chars`: Character count of transcript

---

## timing.json

Wall clock timing for a run. Located at `<run-dir>/timing.json`.

**How to capture:** When a subagent task completes, the task notification includes `total_tokens` and `duration_ms`. Save these immediately — they are not persisted anywhere else and cannot be recovered after the fact.

```json
{
  "total_tokens": 84852,
  "duration_ms": 23332,
  "total_duration_seconds": 23.3,
  "executor_start": "2026-01-15T10:30:00Z",
  "executor_end": "2026-01-15T10:32:45Z",
  "executor_duration_seconds": 165.0,
  "grader_start": "2026-01-15T10:32:46Z",
  "grader_end": "2026-01-15T10:33:12Z",
  "grader_duration_seconds": 26.0
}
```

---

## benchmark.json

Output of `scripts/aggregate_benchmark.py` (eval loop Step 4). Located at `<workspace>/iteration-N/benchmark.json` (the script writes `<benchmark_dir>/benchmark.json`).

```json
{
  "metadata": {
    "skill_name": "pdf",
    "skill_path": "/path/to/pdf",
    "executor_model": "<model-id-that-ran-the-evals>",
    "analyzer_model": "most-capable-model",
    "timestamp": "2026-01-15T10:30:00Z",
    "evals_run": [1, 2, 3],
    "runs_per_configuration": 3
  },

  "runs": [
    {
      "eval_id": 1,
      "eval_name": "Ocean",
      "configuration": "with_skill",
      "run_number": 1,
      "result": {
        "pass_rate": 0.85,
        "passed": 6,
        "failed": 1,
        "total": 7,
        "time_seconds": 42.5,
        "tokens": 3800,
        "tool_calls": 18,
        "errors": 0
      },
      "expectations": [{ "text": "...", "passed": true, "evidence": "..." }],
      "notes": [
        "Used 2023 data, may be stale",
        "Fell back to text overlay for non-fillable fields"
      ]
    }
  ],

  "run_summary": {
    "with_skill": {
      "pass_rate": { "mean": 0.85, "stddev": 0.05, "min": 0.8, "max": 0.9 },
      "time_seconds": {
        "mean": 45.0,
        "stddev": 12.0,
        "min": 32.0,
        "max": 58.0
      },
      "tokens": { "mean": 3800, "stddev": 400, "min": 3200, "max": 4100 }
    },
    "without_skill": {
      "pass_rate": { "mean": 0.35, "stddev": 0.08, "min": 0.28, "max": 0.45 },
      "time_seconds": { "mean": 32.0, "stddev": 8.0, "min": 24.0, "max": 42.0 },
      "tokens": { "mean": 2100, "stddev": 300, "min": 1800, "max": 2500 }
    },
    "delta": {
      "pass_rate": "+0.50",
      "time_seconds": "+13.0",
      "tokens": "+1700"
    }
  },

  "comparisons": [
    {
      "primary": "with_skill",
      "baseline": "without_skill",
      "verdict": "improved",
      "evals": [
        {
          "eval_id": 1,
          "kind": "happy-path",
          "primary_runs": 3,
          "baseline_runs": 3,
          "delta": 0.5,
          "noise_band": 0.17,
          "verdict": "improved",
          "non_discriminating": ["Output is a PDF file"]
        }
      ]
    }
  ],

  "notes": [
    "with_skill vs without_skill: improved",
    "Eval 1 (with_skill vs without_skill): delta +0.50, noise band 0.17 - improved",
    "Eval 1 (with_skill vs without_skill): not discriminating, passes 100% in both configurations: 'Output is a PDF file'",
    "Eval 3 shows high variance (50% ± 40%) - may be flaky or model-dependent",
    "Without-skill runs consistently fail on table extraction expectations",
    "Skill adds 13s average execution time but improves pass rate by 50%"
  ]
}
```

**Fields:**

- `metadata`: Information about the benchmark run
  - `skill_name`: Name of the skill
  - `timestamp`: When the benchmark was run
  - `evals_run`: List of eval names or IDs
  - `runs_per_configuration`: Number of runs per config (e.g. 3), or a range such as `"1-3"` when evals differ
- `runs[]`: Individual run results
  - `eval_id`: Numeric eval identifier
  - `eval_name`: Human-readable eval name (used as section header in the viewer)
  - `configuration`: The run's config directory name: `with_skill` plus `without_skill` when creating a skill, `old_skill` when improving one, or both for an ablation (`references/eval-loop.md` Step 1). The viewer groups runs by this exact string and badges `without_skill` / `old_skill` runs as the baseline.
  - `run_number`: Integer run number (1, 2, 3...)
  - `result`: Nested object with `pass_rate`, `passed`, `total`, `time_seconds`, `tokens`, `errors`
- `run_summary`: Statistical aggregates per configuration
  - One key per configuration (`with_skill` / `without_skill`, or `with_skill` / `old_skill`): Each contains `pass_rate`, `time_seconds`, `tokens` objects with `mean` and `stddev` fields
  - `delta`: Difference strings like `"+0.50"`, `"+13.0"`, `"+1700"` — computed only over evals present in both configurations; negative-trigger runs have no baseline and are excluded (see Step 4 in `references/eval-loop.md`)
  - A metric is `null`, not 0, for a configuration with no run to aggregate: it has no graded run, or no eval in common with the others. A `delta` value is `null` when either side is. The viewer and `benchmark.md` show `—`
- `comparisons[]`: The skill against each baseline configuration, eval by eval
  - `verdict`: `improved` (some eval improved, none regressed), `regressed`, `mixed` (both), `within_noise`, or `not_measured` (no eval regressed, and a happy-path eval has fewer than 3 graded runs in a configuration)
  - `evals[].noise_band`: Largest minus smallest pass rate among identical runs, from whichever configuration spreads more; `null` below 3 runs
  - `evals[].verdict`: `improved` or `regressed` when `delta` is larger than `noise_band`, else `within_noise`; `not_measured` when the band is `null`
  - `evals[].non_discriminating`: Assertions that passed in every run of both configurations
- `notes`: The script writes the comparisons out as sentences, so the viewer shows them; the analyzer appends its freeform observations

**Important:** The viewer reads these field names exactly. Using `config` instead of `configuration`, or putting `pass_rate` at the top level of a run instead of nested under `result`, will cause the viewer to show empty/zero values. Always reference this schema when generating benchmark.json manually.

---

## comparison.json

Output from blind comparator. Located at `<grading-dir>/comparison-N.json`; for an ablation, `<workspace>/iteration-N/blind/<ID>-<k>/comparison-<k>.json`.

```json
{
  "winner": "A",
  "rationale": "Output A provides a complete solution with proper formatting and all required fields. Output B is missing the date field and has formatting inconsistencies.",
  "rubric": {
    "A": {
      "content": {
        "correctness": 5,
        "completeness": 5,
        "accuracy": 4
      },
      "structure": {
        "organization": 4,
        "formatting": 5,
        "usability": 4
      },
      "content_score": 4.7,
      "structure_score": 4.3,
      "overall_score": 9.0
    },
    "B": {
      "content": {
        "correctness": 3,
        "completeness": 2,
        "accuracy": 3
      },
      "structure": {
        "organization": 3,
        "formatting": 2,
        "usability": 3
      },
      "content_score": 2.7,
      "structure_score": 2.7,
      "overall_score": 5.4
    }
  },
  "output_quality": {
    "A": {
      "score": 9,
      "strengths": [
        "Complete solution",
        "Well-formatted",
        "All fields present"
      ],
      "weaknesses": ["Minor style inconsistency in header"]
    },
    "B": {
      "score": 5,
      "strengths": ["Readable output", "Correct basic structure"],
      "weaknesses": [
        "Missing date field",
        "Formatting inconsistencies",
        "Partial data extraction"
      ]
    }
  },
  "expectation_results": {
    "A": {
      "passed": 4,
      "total": 5,
      "pass_rate": 0.8,
      "details": [{ "text": "Output includes name", "passed": true }]
    },
    "B": {
      "passed": 3,
      "total": 5,
      "pass_rate": 0.6,
      "details": [{ "text": "Output includes name", "passed": true }]
    }
  }
}
```

---

## analysis.json

Output from post-hoc analyzer. Located at `<grading-dir>/analysis.json`.

```json
{
  "comparison_summary": {
    "winner": "A",
    "winner_skill": "path/to/winner/skill",
    "loser_skill": "path/to/loser/skill",
    "comparator_rationale": "Brief summary of why comparator chose winner"
  },
  "winner_strengths": [
    "Clear step-by-step instructions for handling multi-page documents",
    "Included validation script that caught formatting errors"
  ],
  "loser_weaknesses": [
    "Vague instruction 'process the document appropriately' led to inconsistent behavior",
    "No script for validation, agent had to improvise"
  ],
  "instruction_following": {
    "winner": {
      "score": 9,
      "issues": ["Minor: skipped optional logging step"]
    },
    "loser": {
      "score": 6,
      "issues": [
        "Did not use the skill's formatting template",
        "Invented own approach instead of following step 3"
      ]
    }
  },
  "improvement_suggestions": [
    {
      "priority": "high",
      "category": "instructions",
      "suggestion": "Replace 'process the document appropriately' with explicit steps",
      "expected_impact": "Would eliminate ambiguity that caused inconsistent behavior"
    }
  ],
  "transcript_insights": {
    "winner_execution_pattern": "Read skill -> Followed 5-step process -> Used validation script",
    "loser_execution_pattern": "Read skill -> Unclear on approach -> Tried 3 different methods"
  }
}
```
