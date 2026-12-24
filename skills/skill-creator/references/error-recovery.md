# Error recovery

A step list says what happens when everything works. An agent that meets a failure with no written answer invents one, and each run invents a different one. This file owns the rule that Gate 1 check 1 applies (`skill-standard.md`), the template, and skill-creator's own table.

## Who needs it

- **A skill that runs ordered steps** — the workflow archetype, and an orchestrator whose phases run in order. Both rules below apply.
- **A knowledge skill** — conventions and judgment, no step list. Exempt. Do not add an empty section.

`quick_validate.py` warns when a body has two or more `Step N` or `Phase N` headings and no `## Error recovery` table. It cannot judge what the rows and steps say, so inspect those by hand. Inspect a skill with ordered steps under other headings the same way.

## Rule 1 — a failure → fix table

The body carries `## Error recovery` after its last step, with one row per step that can fail. When the body is near its size cap, keep the heading and point to a table in `references/`.

```markdown
## Error recovery

| Step     | Failure                     | Fix                                                                                                                                                          |
| -------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2 Fetch  | HTTP 429                    | Wait the seconds in `Retry-After`, once. A second 429: stop. Report the URL and the `Retry-After` value. Next: the user reruns Step 2 after the limit resets |
| 2 Fetch  | HTTP 401                    | Stop. Report the URL and the token variable's name, never its value. Next: the user renews the token, then reruns Step 2                                     |
| 3 Render | `font not found` in the log | Set `font: sans-serif` in `config.yml`, then resume at Step 3                                                                                                |
```

A row passes when all of these hold:

- **Failure** is something the agent can observe: a message, an exit code, a missing file. "Something goes wrong" fails.
- **Fix** changes the cause, then names the step to resume at. "Try again", "retry" or "rerun" alone does not count: nothing changed, so the same failure returns. A bounded wait on a named transient cause counts when the row also says what happens after the last attempt.
- **"Stop and report"** names what to report (the command, its output, the file) and the next action, with who takes it.

## Rule 2 — every numbered step has an action and a check

Each numbered step names one command or action, and the check on its result: an exit code, a file state, a count.

- Weak: `2. Make sure the config is fine.`
- Better: `2. Run asm doctor. Check: it exits 0. If it fails, take its row in Error recovery.`

A decision step passes when it names its criteria and what the agent states before moving on.

## skill-creator's own table

| Step                       | Failure                                            | Fix                                                                                                                                                                                                                                                            |
| -------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Resolve the validator      | No Python 3 interpreter imports `yaml`             | Stop. Report the interpreters tried. Next: the user installs PyYAML, then restarts at _Resolve the validator_                                                                                                                                                  |
| Repo sync                  | `origin` is missing, or the rebase conflicts       | Stop before any edit. Report the branch and the conflicting files. Next: the user resolves them or approves working without the sync                                                                                                                           |
| Prerequisites (B1)         | `asm` is not on PATH                               | Stop before Phase 0. Report `Gate 2 not measured` and print the Run stats block. Next: the user installs `asm`, then restarts the retrofit                                                                                                                     |
| Closing check (Path A, B2) | `asm` is not on PATH                               | Finish the Gate 1 checks, report `Gate 2 not measured`, never PASS. Next: the user installs `asm`, then reruns the closing check                                                                                                                               |
| `asm eval --fix`           | `quick_validate.py` now rejects a top-level key    | Move `author` and `version` under `metadata` (`frontmatter-rules.md`), then rerun both checks                                                                                                                                                                  |
| Behaviour run              | The skill was edited before the snapshot was taken | Export the committed version into `<workspace>/skill-snapshot/` only when `git status --porcelain -- <skill folder>`, run before the first edit, printed nothing. If it listed a file or was not run, report the static-only verdict (`behaviour-evidence.md`) |
| Eval runs                  | A run ends without outputs                         | Read its last message. Repair the prompt or the missing input, then run that `run-<k>` again. If it fails the same way, grade it as failed: it is a result                                                                                                     |
| Aggregate the benchmark    | `no graded runs found`                             | Move each run into `eval-<ID>/<configuration>/run-<k>/`, check that `grading.json` is there, then aggregate again                                                                                                                                              |
| Aggregate the benchmark    | `not_measured`                                     | Read the notes for the eval that lacks 3 runs per configuration, add the missing runs, then aggregate again                                                                                                                                                    |
| Viewer                     | No browser or display                              | Pass `--static <output_path>` and give the user the file's path                                                                                                                                                                                                |
