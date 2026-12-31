# Cleanup: the run folder and earlier leftovers

Everything this skill writes outside the repo sits in one run folder, `refresh-index.XXXXXX` in the system temp folder. Work through sections 1–3 at every end of the run after Step 2 created it: the PR is open, the user declined, or any step stopped.

## 1. Check that `preindex` has ended

Skip this if Step 3 never started. `<run folder>/preindex.exit` appears when `preindex` ends. Without it, `preindex` was killed or is still running, even when there is no log yet: stop the background task you started, by its own task id, and confirm it is gone. A task that is still alive would write the folder again after you delete it. If you cannot confirm that it ended, keep the folder.

## 2. Delete or keep the run folder

**Keep it when `preindex.log` exists and `preindex.exit` does not hold `0`**: `preindex` failed, or was killed before it could write the file. The log is the only full record of what happened. Otherwise delete it with this block, unchanged except for the path:

```bash
RUN_DIR="<run folder>"   # the literal path Step 2 printed
T="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
if [ -n "$T" ] && [ "${RUN_DIR%/*}" = "$T" ] && [ -O "$RUN_DIR" ] &&
  [ "$(cd "$RUN_DIR" && pwd -P)" = "$RUN_DIR" ] &&
  case "${RUN_DIR##*/}" in refresh-index.??????) ;; *) false ;; esac; then
  rm -rf "$RUN_DIR" && echo "removed $RUN_DIR"
else
  echo "NOT removed, target check failed: $RUN_DIR" >&2
fi
```

The check and the delete stay in one command because a fresh shell has no variables from an earlier one. If the check fails, or the delete fails or is denied, leave the folder and report it. Do not try another command.

## 3. Report

On the `Cleanup:` line, say `run folder removed`, or give the kept folder's path, its size (`du -sh "<run folder>"`) and the reason.

If Step 5 ran, also name the gitignored `website/` build output and its size. Leave it in place: the developer may have had a copy before this run, and the next build replaces it.

```bash
cd "$(git rev-parse --show-toplevel)" &&
  git ls-files -oi --exclude-standard --directory -- website/ | while IFS= read -r f; do du -sh "$f"; done
```

## Leftovers from earlier runs

List them at the start of Step 2, before creating this run's folder. This only reads:

```bash
T="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
{ find "$T" -maxdepth 1 -type d -name 'refresh-index.??????' -user "$(id -un)"
  find /tmp/ -maxdepth 1 -type d -name 'refresh-index' -user "$(id -un)"; } |
  while IFS= read -r d; do
    if [ -n "$(find "$d" -ctime -7 | head -1)" ]; then age=recent; else age=idle; fi
    printf '%s\t%s\n' "$age" "$(du -sh "$d")"
  done
```

- **`idle`** (nothing changed for 7 days): offer to remove it, with its path and size. Ask next to the Step 8 gate, or in the final report if the run stops earlier. It needs its own yes; the `yes` that approves the commit does not cover it.
- **`recent`**: mention it as possibly in use by another run. Do not offer it.
- **No user present**: list them in the report and delete nothing.

After a yes, run the section 2 block once per folder. `/tmp/refresh-index` is the fixed folder that versions before 1.5.0 shared between runs, so that check refuses it. Use this instead:

```bash
d=/tmp/refresh-index
if [ -d "$d" ] && [ ! -L "$d" ] && [ -O "$d" ]; then rm -rf "$d" && echo "removed $d"; else echo "NOT removed: $d" >&2; fi
```
