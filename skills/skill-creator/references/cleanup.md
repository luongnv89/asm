# Cleanup: temp files, kept records, and earlier leftovers

Work through this at every end of a run, before the Run stats block: PASS, BLOCKER, early exit, a stop, or the user giving up on the description loop. When another skill called the retrofit loop on its own throwaway copy, do only section 2 and pass the paths to that skill.

## 1. Delete the temp folder

Only `description-optimization.md` creates one: `skill-creator.XXXXXX` in the system temp folder, holding the eval review page and the optimization report. If this run made none, go to section 2.

First check two things. `run_loop` must have ended, because it rewrites the report until then. The user must be finished with both pages: the eval set is exported and the report read. If either is unclear, keep the folder and report it.

```bash
RUN_DIR="<run folder>"   # the literal path description-optimization.md Step 2 printed
T="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
if [ -n "$T" ] && [ "${RUN_DIR%/*}" = "$T" ] && [ -O "$RUN_DIR" ] &&
  [ "$(cd "$RUN_DIR" && pwd -P)" = "$RUN_DIR" ] &&
  case "${RUN_DIR##*/}" in skill-creator.??????) ;; *) false ;; esac; then
  rm -rf "$RUN_DIR" && echo "removed $RUN_DIR"
else
  echo "NOT removed, target check failed: $RUN_DIR" >&2
fi
```

The check and the delete stay in one command because a fresh shell has no variables from an earlier one. If the check fails, or the delete fails or is denied, leave the folder and report it. Do not try another command.

## 2. Report what stays

Never delete these. For each one that exists, give its path, its size (`du -sh <path>`) and the reason:

| Kept                      | Why                                                                                       |
| ------------------------- | ----------------------------------------------------------------------------------------- |
| `<skill>-workspace/`      | eval outputs, the baseline skill snapshot, and the user's feedback                        |
| `$ART` (`.asm-improver/`) | the audit record behind the report's numbers                                              |
| `SKILL.md.bak`            | undo for `asm eval --fix`; must not be published, so tell the user to delete it when done |

`eval_set.json` and `feedback.json` in the Downloads folder were saved by the user's browser. Mention them; do not delete them.

## 3. Leftovers from earlier runs

This only reads. It finds temp folders, the two page types that versions before 2.6.0 wrote straight into the temp folder, and command files that a killed `run_eval.py` left behind. Run it from the project folder:

```bash
T="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
{ find "$T" -maxdepth 1 -type d -name 'skill-creator.??????' -user "$(id -un)"
  find "$T" /tmp/ -maxdepth 1 -type f \( -name 'eval_review_*.html' -o -name 'skill_description_report_*.html' \) -user "$(id -un)"
  find "$PWD/.claude/commands" "$HOME/.claude/commands" -maxdepth 1 -type f -name '*-skill-????????.md' \
    -exec grep -l '^This skill handles: ' {} + 2>/dev/null; } | sort -u |
  while IFS= read -r p; do
    if [ -n "$(find "$p" -ctime -7 | head -1)" ]; then age=recent; else age=idle; fi
    printf '%s\t%s\n' "$age" "$(du -sh "$p")"
  done
```

- **`idle`** (nothing changed for 7 days): offer to remove it in the final report, with its path and size. It needs its own yes; approving the skill changes does not cover it.
- **`recent`**: mention it as possibly in use by another run, except this run's own kept folder. Do not offer it.
- **No user present**: list them in the final report and delete nothing.

After a yes, run the section 1 block once per folder and this once per file:

```bash
f="<path the listing printed>"
if [ -f "$f" ] && [ ! -L "$f" ] && [ -O "$f" ] &&
  case "${f##*/}" in eval_review_*.html | skill_description_report_*.html | *-skill-????????.md) ;; *) false ;; esac; then
  rm -f "$f" && echo "removed $f"
else
  echo "NOT removed: $f" >&2
fi
```
