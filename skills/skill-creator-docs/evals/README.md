# skill-creator's own evals

`evals.json` holds the eval floor: 3 happy-path cases, 1 edge case and 1 negative trigger. Run it as `skills/skill-creator/references/eval-loop.md` describes. Prepare each run's work folder first:

| Eval | Work folder                                                                                    |
| ---- | ---------------------------------------------------------------------------------------------- |
| 1    | Copy `files/log-digest/` to `log-digest/`, and rename `SKILL.md.fixture` to `SKILL.md`         |
| 2    | `python3 files/make_workspace.py noisy <work folder>/iteration-1`                              |
| 3    | Copy `files/wait-for-build/` to `wait-for-build/`, and rename `SKILL.md.fixture` to `SKILL.md` |
| 4    | `python3 files/make_workspace.py ablation <work folder>/iteration-1`                           |
| 5    | Empty                                                                                          |

Do not hand `make_workspace.py` or `evals.json` to a run: both give away the expected answer.
