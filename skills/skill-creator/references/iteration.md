# Improving the Skill

This is the heart of the loop. You've run the test cases, the user has reviewed the results, and now you need to make the skill better based on their feedback.

## Start with the misfire log

Before anything else, check `evals/misfires.jsonl` in the skill's docs folder (`<skill>-docs/`, or `meta/<skill>/` in a collection; legacy: inside the skill folder) (schema in `references/schemas.md`). Each line is a failure a real user already hit — strictly better signal than any synthetic test case. Convert misfires into eval cases and let them drive this iteration's priorities; a skill that fixes its logged misfires improves where it actually hurts, not where the author guessed. If the file is missing or empty, proceed on user feedback alone — and remember to append to it whenever a misfire surfaces during your own sessions.

## How to think about improvements

1. **Generalize from the feedback.** A skill runs across many prompts it was never tested on, while this loop iterates on a few examples because the user can judge them quickly. A skill that works only for those examples is useless. So fix the cause behind a failure, not the example: avoid narrow, overfit changes and rigid MUSTs. If an issue persists, try a different explanation or a different working pattern rather than another constraint.

2. **Keep the prompt lean.** Remove things that aren't pulling their weight. Make sure to read the transcripts, not just the final outputs — if it looks like the skill is making the model waste a bunch of time doing things that are unproductive, you can try getting rid of the parts of the skill that are making it do that and seeing what happens.

3. **Explain the why.** Try hard to explain the **why** behind everything you're asking the model to do. Today's LLMs are _smart_. They have good theory of mind and when given a good harness can go beyond rote instructions and really make things happen. Even if the feedback from the user is terse or frustrated, try to actually understand the task and why the user is writing what they wrote, and what they actually wrote, and then transmit this understanding into the instructions. If you find yourself writing ALWAYS or NEVER in all caps, or using super rigid structures, that's a yellow flag — if possible, reframe and explain the reasoning so that the model understands why the thing you're asking for is important. That's a more humane, powerful, and effective approach.

4. **Look for repeated work across test cases.** Read the transcripts from the test runs and notice if the subagents all independently wrote similar helper scripts or took the same multi-step approach to something. If all 3 test cases resulted in the subagent writing a `create_docx.py` or a `build_chart.py`, that's a strong signal the skill should bundle that script. Write it once, put it in `scripts/`, and tell the skill to use it. This saves every future invocation from reinventing the wheel.

5. **Consider restructuring to use subagents.** When reviewing an existing skill (or after test runs reveal problems), look for signs that the skill would benefit from a subagent architecture. Read the transcripts and watch for these red flags:
   - **Context bloat:** The main agent reads 10+ files, fills its context with source code, and then struggles to produce quality output because it's juggling too much.
   - **Sequential bottlenecks:** The skill does A, then B, then C, but A and B are independent — they could run in parallel as subagents.
   - **Self-review blindness:** The skill generates output and then reviews its own work, but the review is shallow because the agent is already biased by having created it.
   - **Repeated heavy lifting:** Each invocation re-does expensive exploration (scanning the codebase, reading docs) that could be isolated in a subagent.
   - **Monolithic SKILL.md:** The skill file is 400+ lines because it contains detailed instructions for every phase — a sign that phases should be split into subagent prompt files in `agents/`.

   If you spot these patterns, suggest restructuring the skill to use the orchestrator pattern: the main agent coordinates and communicates with the user, while subagents handle exploration, execution, and review in isolated context. This makes the skill faster (parallel work), more reliable (fresh context per task), and easier to maintain (each subagent prompt is focused).

   Read `references/subagent-patterns.md` for the full catalog of patterns (Explorer+Executor, Parallel Workers, Review Loop, Research+Synthesis, Staged Pipeline) and guidance on writing subagent prompts and handling graceful degradation.

Write a draft revision, then reread it fresh and improve it before rerunning, keeping in view what the user actually wants and needs.

## The iteration loop

After improving the skill:

1. Apply your improvements to the skill
2. Rerun all test cases into a new `iteration-<N+1>/` directory, including baseline runs. If you're creating a new skill, the baseline is always `without_skill` (no skill) — that stays the same across iterations. If you're improving an existing skill, the baseline is `old_skill`, the version the user came in with: the closing verdict rests on that comparison (`behaviour-evidence.md`). To see what one iteration changed, compare it with the previous iteration as well.
3. Launch the reviewer with `--previous-workspace` pointing at the previous iteration
4. Wait for the user to review and tell you they're done
5. Read the new feedback, improve again, repeat

Keep going until:

- The user says they're happy
- The feedback is all empty (everything looks good)
- You're not making measurable progress: two iterations in a row whose comparison reads `within_noise`

**Benchmarks improved** is `√` only when `benchmark.json` gives the comparison the verdict `improved`: the delta is larger than the noise band between identical runs (`eval-loop.md` Step 4). A higher average inside the band is not an improvement.

## Blind comparison

An independent agent gets two outputs without knowing which is which, and judges their quality. Read `agents/comparator.md` for the judge and `agents/analyzer.md` for finding out why the winner won. It requires subagents.

- **Required** on a MAJOR bump, or when the user asks whether the skill is still worth having: compare the skill with **no skill** (`behaviour-evidence.md` → _Ablation_). The result can be a `RETIRE candidate`.
- **Useful** when the user asks "is the new version actually better?" and the assertions cannot tell: compare `with_skill` with `old_skill`, using the same pairing and random labels.
