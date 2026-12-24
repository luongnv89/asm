# Running and Evaluating Test Cases

Run Steps 1–5 as one sequence. Use this flow rather than `/skill-test` or another testing skill — it is the one this skill's scripts and viewer expect.

Put results in `<skill-name>-workspace/` as a sibling to the skill directory. Within the workspace, organize results by iteration (`iteration-1/`, `iteration-2/`, etc.) and within that, each test case gets a directory (`eval-0/`, `eval-1/`, etc.). Inside an eval directory, each configuration has a folder and each run of it a `run-<k>/` folder, the layout `aggregate_benchmark.py` reads:

```
<skill-name>-workspace/
├── skill-snapshot/                 # the old version, for old_skill runs
└── iteration-1/
    ├── eval-0/
    │   ├── eval_metadata.json
    │   ├── with_skill/run-1/       # outputs/, grading.json, timing.json
    │   ├── with_skill/run-2/
    │   └── old_skill/run-1/        # or without_skill/
    ├── clean-machine/              # Step 1, not aggregated
    └── benchmark.json
```

Don't create all of this upfront — just create directories as you go.

## Step 1: Spawn all runs (with-skill AND baseline) in the same turn

Run each **happy-path** eval **at least 3 times per configuration**. One run cannot tell an improvement from luck: the spread between identical runs is the noise band, and Step 4 needs 3 runs on each side to measure it. Run each edge eval at least once per configuration.

Spawn the with-skill and baseline runs in the same turn, one fresh subagent per run. This is important: don't spawn the with-skill runs first and then come back for baselines later. Launch everything at once so it all finishes around the same time. If the host limits parallel agents, send batches that each hold both configurations.

**With-skill run:**

```
Execute this task:
- Skill path: <path-to-skill>
- Task: <eval prompt>
- Input files: <eval files if any, or "none">
- Save outputs to: <workspace>/iteration-<N>/eval-<ID>/with_skill/run-<k>/outputs/
- Outputs to save: <what the user cares about — e.g., "the .docx file", "the final CSV">
```

**Baseline run** (same prompt, but the baseline depends on context):

- **Creating a new skill**: no skill at all. Same prompt, no skill path, save to `without_skill/run-<k>/outputs/`.
- **Improving an existing skill**: the old version. Before editing, snapshot the skill to `<workspace>/skill-snapshot/` (command: `behaviour-evidence.md` → _The snapshot_), then point the baseline subagent at the snapshot. Save to `old_skill/run-<k>/outputs/`.
- **Checking whether the skill is still worth it**: both. Run `without_skill` next to `old_skill` (`behaviour-evidence.md` → _Ablation_).

**Negative-trigger evals** (`kind: negative-trigger`) run with-skill only — no baseline; the comparison is meaningless when the skill shouldn't fire. Their assertions check that the run did _not_ apply the skill's workflow (no skill scripts invoked, no skill report format, the adjacent task handled on its own merits). Because they have no baseline counterpart, they're excluded from the comparison in Step 4.

**Clean-machine run** — run at least one happy-path case once more, with the skill, where nothing of the author's machine is reachable. It finds what the other runs hide: a tool, config file, login or path that only the author has.

1. Create `<workspace>/iteration-<N>/clean-machine/run-1/home/` and copy the skill folder into it. Copy the eval's `eval_metadata.json` to `clean-machine/`, where the viewer looks for the prompt. If the task needs a repository, clone it fresh there too. Check: the copy holds no symlink that leads out of it.
2. Add this to the run's prompt: `Start every shell command with "export HOME=<that home folder>;". Read no file under the real home folder.` Save outputs to `clean-machine/run-1/outputs/`.
3. Compare the result with the eval's assertions. If the run needed something the skill does not name as a prerequisite, that is a finding: declare it, bundle it, or remove the need.

A run that stops for want of a prerequisite the skill does declare, and says so, passes.

Write an `eval_metadata.json` for each test case (assertions can be empty for now). Give each eval a descriptive `eval_name` based on what it's testing — not just "eval-0". Keep the directory name `eval-<ID>`: the aggregator reads only `eval-*`. Copy `kind` from `evals.json`, since it decides which evals the comparison needs. If this iteration uses new or modified eval prompts, create these files for each new eval directory — don't assume they carry over from previous iterations.

```json
{
  "eval_id": 0,
  "eval_name": "descriptive-name-here",
  "kind": "happy-path",
  "prompt": "The user's task prompt",
  "assertions": []
}
```

## Step 2: While runs are in progress, draft assertions

Don't just wait for the runs to finish — you can use this time productively. Draft quantitative assertions for each test case and explain them to the user. If assertions already exist in the docs folder's `evals/evals.json`, review them and explain what they check.

Good assertions are objectively verifiable and have descriptive names — they should read clearly in the benchmark viewer so someone glancing at the results immediately understands what each one checks. Subjective skills (writing style, design quality) are better evaluated qualitatively — don't force assertions onto things that need human judgment.

Include at least one **process assertion** per happy-path eval — one that checks the run followed the skill's mandated path (used its script, respected its step order, emitted its report format), not just that the output looks right. Output-only assertions can pass while the agent ignored the skill entirely, which hides triggering and adherence failures from the benchmark.

Update the `eval_metadata.json` files and `<skill>-docs/evals/evals.json` with the assertions once drafted. Also explain to the user what they'll see in the viewer — both the qualitative outputs and the quantitative benchmark.

Apply `human-review.md` → _Evaluate understanding alongside correctness_ when drafting assertions for runs that apply the skill. Include its four review criteria alongside correctness and process checks. Retain the existing assertion schema. Include interaction checks when the output is an interactive report.

## Step 3: As runs complete, capture timing data

When each subagent task completes, you receive a notification containing `total_tokens` and `duration_ms`. Save this data immediately to `timing.json` in the run directory:

```json
{
  "total_tokens": 84852,
  "duration_ms": 23332,
  "total_duration_seconds": 23.3
}
```

This is the only opportunity to capture this data — it comes through the task notification and isn't persisted elsewhere. Process each notification as it arrives rather than trying to batch them.

## Step 4: Grade, aggregate, and launch the viewer

Once all runs are done:

1. **Grade each run** — spawn a grader subagent (or grade inline) that reads `agents/grader.md` and evaluates each assertion against the outputs. Save results to `grading.json` in each run directory. `grading.json` holds `expectations`, each `passed` true or false, and a `summary` (`references/schemas.md`); the benchmark computes the pass rate from the expectations. The expectations array must use the fields `text`, `passed`, and `evidence` (not `name`/`met`/`details` or other variants) — the viewer depends on these exact field names. For assertions that can be checked programmatically, write and run a script rather than eyeballing it — scripts are faster, more reliable, and can be reused across iterations.

2. **Aggregate into benchmark** — run the aggregation script from the skill-creator directory:

   ```bash
   PYTHONDONTWRITEBYTECODE=1 python -m scripts.aggregate_benchmark <workspace>/iteration-N --skill-name <name>
   ```

   This produces `benchmark.json` and `benchmark.md` with pass_rate, time, and tokens for each configuration, with mean ± stddev and the delta. If generating benchmark.json manually, see `references/schemas.md` for the exact schema the viewer expects.

   **Read `comparisons` before the delta.** For each baseline, the script gives every eval a **noise band** (the largest minus the smallest pass rate among identical runs, from whichever configuration spreads more) and a verdict: `improved` or `regressed` when the delta is larger than the band, else `within_noise`. Until every happy-path eval has 3 graded runs on each side, the overall verdict is `not_measured`, unless an eval already regressed. **Benchmarks improved** is `√` only when the overall verdict is `improved`; what each verdict means for the skill is in `behaviour-evidence.md`.

   **Replace assertions flagged `not discriminating`.** They pass in every run of both configurations, so they say nothing about the skill and pull both pass rates toward 100%. Write one that a run without the change would fail. A set that passes 70–90% of the time shows more than one that always passes.

   **Report negative-trigger runs separately.** They have no baseline (Step 1), so the script leaves them out of the summary and the comparison. Put their pass/fail in the analyst notes.

3. **Do an analyst pass** — read the benchmark data and surface patterns the aggregate stats might hide. See `agents/analyzer.md` (the "Analyzing Benchmark Results" section) for what to look for — things like assertions that always pass regardless of skill (non-discriminating), high-variance evals (possibly flaky), and time/token tradeoffs.

4. **Launch the viewer** with both qualitative outputs and quantitative data:

   ```bash
   nohup python <skill-creator-path>/eval-viewer/generate_review.py \
     <workspace>/iteration-N \
     --skill-name "my-skill" \
     --benchmark <workspace>/iteration-N/benchmark.json \
     > /dev/null 2>&1 &
   echo "viewer PID: $!"   # note the number; a later shell has no $!
   ```

   The page also lists the clean-machine run. For iteration 2+, also pass `--previous-workspace <workspace>/iteration-<N-1>`.

   **Cowork / headless environments:** If `webbrowser.open()` is not available or the environment has no display, use `--static <output_path>` to write a standalone HTML file instead of starting a server. Feedback will be downloaded as a `feedback.json` file when the user clicks "Submit All Reviews". After download, copy `feedback.json` into the workspace directory for the next iteration to pick up.

Note: please use generate_review.py to create the viewer; there's no need to write custom HTML.

5. **Tell the user** something like: "I've opened the results in your browser. There are two tabs — 'Outputs' lets you click through each test case and leave feedback, 'Benchmark' shows the quantitative comparison. For each output, answer the four Understanding check questions above the feedback box. Leave a question unanswered if you did not check it. When you're done, come back here and let me know."

## What the user sees in the viewer

The "Outputs" tab shows one test case at a time:

- **Prompt**: the task that was given
- **Output**: the files the skill produced, rendered inline where possible
- **Previous Output** (iteration 2+): collapsed section showing last iteration's output
- **Formal Grades** (if grading was run): collapsed section showing assertion pass/fail
- **Understanding check**: four Yes / No / N/A selectors for the criteria in `human-review.md` (main result findable, facts separated from assumptions, claims traceable, next decision clear). Each answer auto-saves.
- **Feedback**: a textbox that auto-saves as they type
- **Previous Feedback** (iteration 2+): their comments from last time, shown below the textbox

The "Benchmark" tab shows the stats summary: pass rates, timing, and token usage for each configuration, with per-eval breakdowns and analyst observations.

Navigation is via prev/next buttons or arrow keys. When done, they click "Submit All Reviews" which saves all feedback to `feedback.json`.

## Step 5: Read the feedback

The viewer asks the reviewer the four understanding questions from `human-review.md` for each run. Record missing human review as unconfirmed understanding; automated assertion results alone do not establish that the user understood the output.

When the user tells you they're done, read `feedback.json`:

```json
{
  "reviews": [
    {
      "run_id": "eval-0-with_skill-run-1",
      "feedback": "the chart is missing axis labels",
      "understanding": {
        "main_result": "yes",
        "facts_vs_assumptions": "no",
        "claims_traceable": "yes",
        "next_decision": "yes"
      },
      "timestamp": "..."
    },
    {
      "run_id": "eval-1-with_skill-run-1",
      "feedback": "",
      "understanding": {
        "main_result": null,
        "facts_vs_assumptions": null,
        "claims_traceable": null,
        "next_decision": null
      },
      "timestamp": "..."
    }
  ],
  "status": "complete"
}
```

Read each `understanding` value as follows:

- `"yes"`: the human reviewer confirmed the criterion for that run.
- `"no"`: the reviewer could not do it. Treat it as a review difficulty to fix in the skill's output contract or format, even when every assertion passed.
- `"n/a"`: the criterion does not apply, for example in a negative-trigger run.
- `null` or a missing `understanding` field (older viewer): the criterion is unconfirmed by the human reviewer.

Empty feedback records no requested changes; it does not confirm understanding. Focus revisions on specific complaints and on criteria answered `"no"`.

Kill the viewer server when you're done with it, or when the run stops early. Then report the workspace path and size (SKILL.md → _Cleanup_):

```bash
ps -p <viewer PID> -o command= | grep -q generate_review.py && kill <viewer PID>
```
