# Behaviour evidence

Both gates in `skill-standard.md` read a skill's text. Neither shows what the skill does when an agent runs it: a keyword-rich draft can score higher than a working procedure. This file says when a PASS also needs runs, how the result changes the verdict, and when to ask whether the skill should exist at all. The gate thresholds stay as they are.

## When runs are needed

| Change since the baseline                                                                           | Runs needed before PASS                                      |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| None, frontmatter only, or typo fixes that change no instruction                                    | None. Report `Behaviour: not needed (no instruction change)` |
| Path B: an instruction added, removed or reworded in SKILL.md, `references/`, `agents/` or a script | The eval floor, `with_skill` against `old_skill`             |
| Path A: a new skill                                                                                 | The eval floor, `with_skill` against `without_skill`         |
| A MAJOR version bump, or the user asks whether the skill is still worth having                      | The row above that fits the change, plus the ablation below  |

The eval floor is the test set of at least 5 prompts in `writing-guide.md` → _Test Cases_.

## The run

1. On Path B, take the snapshot below before the first edit. Path A has no old version: its baseline is `without_skill`.
2. When both gates pass, count the runs and tell the user the number: a 5-case floor with 3 happy-path evals is 18 happy-path runs, 2 edge runs, 1 negative-trigger run and 1 clean-machine run. The user may decline.
3. Run the floor with `eval-loop.md`, Steps 1–4. Check: `benchmark.json` holds a `comparisons` entry whose `baseline` is `old_skill` (Path A: `without_skill`).
4. Read that entry's `verdict` and take the row below.

Runs are evidence only for the state they ran on. If you edit an instruction afterwards, run the floor again.

| `verdict`                  | Skill verdict when both gates pass                                                                               | `Benchmarks improved` |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------- |
| `improved`                 | PASS                                                                                                             | `√`                   |
| `within_noise`             | PASS. State that the change has no measured effect                                                               | `×` — within noise    |
| `mixed` or `regressed`     | Not PASS. Repair the instruction behind the worse eval and run again (_No way out through an early exit_, below) | `×` — names the eval  |
| `not_measured`, or no runs | `PASS (static only — behaviour not tested)`                                                                      | `—` not measured      |

**No way out through an early exit.** A `mixed` or `regressed` result cancels the Phase 0 early exit on Path A and Subpath B2: go on to Phase 1 of `retrofit-loop.md` and repair under its caps. When a cap stops the loop, the verdict is BLOCKER, naming each worse eval. Subpath B3 has no loop: try one targeted repair, then revert the conversion, as it does for a gate that got worse.

Use the static-only text exactly, in the report and in the step report, whatever the reason: the user declined, the host has no subagents, or a calling skill skips the runs (_The snapshot_). Never write a bare PASS there.

A failed edge, negative-trigger or clean-machine run has no noise band. Name it under **Uncertainty**, and repair the cause when the output shows one.

## The snapshot

`old_skill` is the version the user came in with, so copy it **before the first edit of the run**: on Subpath B1 at the start of Phase 1, on B2 before the revision, on B3 before the conversion. Take it once. A closing check that follows a B2 revision uses the copy made before that revision, never a new one.

```bash
if SKILL_PATH="$(cd "<skill folder>" && pwd -P)" && [ -f "$SKILL_PATH/SKILL.md" ]; then   # the real folder, not a link to it
  WS="$SKILL_PATH-workspace"; SNAP="$WS/skill-snapshot"
  [ -e "$SNAP" ] && SNAP="$SNAP-$(date +%Y%m%dT%H%M%S)"   # keep an earlier run's snapshot
  mkdir -p "$WS" && cp -RL "$SKILL_PATH" "$SNAP" && [ -f "$SNAP/SKILL.md" ] && echo "SNAP=$SNAP"
else
  echo "STOP: no SKILL.md in the skill folder" >&2
fi
```

Check: it prints `SNAP=`, and `SKILL.md` in that folder carries the baseline version. Note the path: a later shell has no `$SNAP`.

**Two callers skip the snapshot and the runs:** `skill-install-improved` and `skill-upstream-pr` run the retrofit loop on their own temporary copy or clone. Their users asked for something else, and a workspace folder inside the clone would end up in the upstream pull request. Their verdict is the static-only one.

## Ablation: is the skill still worth it?

A better model can make a skill unnecessary. On a MAJOR bump, or when the user asks, compare the skill with no skill:

1. Run each happy-path eval at least 3 times as `without_skill`, next to `with_skill`: same prompt, no skill path. `old_skill` runs belong here only when the skill was edited in this run. Check: `comparisons` has an entry whose `baseline` is `without_skill`.
2. Pair run `k` of `with_skill` with run `k` of `without_skill`. For each pair, draw the labels at random (`python3 -c "import random; print(random.choice(['A','B']))"` gives the skill's label) and copy only the two `outputs/` folders to `<workspace>/iteration-<N>/blind/<ID>-<k>/A` and `.../B`. Write the draw to `blind-map.json` beside `blind/`. Check: no path or file name in `blind/` says which side had the skill.
3. Spawn a fresh comparator per pair with `agents/comparator.md`, the two folders and the eval prompt. Never give it `blind-map.json`, the skill, or a transcript. Check: one `comparison-<k>.json` per pair, in `blind/<ID>-<k>/`.
4. Open `blind-map.json` and tally per eval. A side takes the eval when it wins at least 2 more pairs than the other. A smaller lead is a tie: rerunning the judge could reverse it.

| `with_skill` against `without_skill` | Evals taken by the blind comparator           | Outcome                      |
| ------------------------------------ | --------------------------------------------- | ---------------------------- |
| `improved`                           | Any                                           | `Ablation: keep`             |
| Any other measured verdict           | The skill takes more evals than no skill      | `Ablation: keep`             |
| Any other measured verdict           | No skill takes as many or more, ties included | `Ablation: RETIRE candidate` |
| `not_measured`, or no comparator ran | —                                             | `Ablation: not measured`     |

**RETIRE candidate** stands beside the verdict and changes neither gate. Report which evals the bare model handled as well, and what the skill cost in extra time and tokens. Then ask the user to choose: retire it, cut it down to the part that still helps, or keep it. Never delete, disable or unpublish a skill on this result.
