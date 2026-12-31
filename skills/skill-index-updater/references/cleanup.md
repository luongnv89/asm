# Cleanup: the run folder and earlier leftovers

One run folder, `skill-index-updater.XXXXXX` in the system temp folder, holds every worker's clone (`clone.XXXXXX/`), the Step 7 `ingest/` folder and the star-baseline temp file. Work through sections 1–3 at every end of the run after Step 2 created it: PR opened, nothing to add, every repo declined, a stop at any step, or a failed push or PR. Waiting for the user's answer is not an end; later steps still need the clones.

## 1. Let the workers finish

Wait for, or stop, every discovery and audit worker you spawned. A worker still cloning would write into a folder you are deleting.

## 2. Delete the run folder

Nothing in it is needed once the run ends: the index files are already in `data/skill-index/`, and a rerun clones again. This also covers a worker that died before returning its `tempRoot`. Use this block, unchanged except for the path:

```bash
RUN_DIR="<run folder>"   # the literal path Step 2 printed
T="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
if [ -n "$T" ] && [ "${RUN_DIR%/*}" = "$T" ] && [ -O "$RUN_DIR" ] &&
  [ "$(cd "$RUN_DIR" && pwd -P)" = "$RUN_DIR" ] &&
  case "${RUN_DIR##*/}" in skill-index-updater.??????) ;; *) false ;; esac; then
  rm -rf "$RUN_DIR" && echo "removed $RUN_DIR"
else
  echo "NOT removed, target check failed: $RUN_DIR" >&2
fi
```

The check and the delete stay in one command because a fresh shell has no variables from an earlier one. If the check fails, or the delete fails or is denied, leave the folder and report it. Do not try another command.

If a worker returned a `tempRoot` that is not a direct child of the run folder, do not delete it: report its path and size.

## 3. Report

In the final output's Cleanup item, say `run folder removed`, or give the path, size (`du -sh "<run folder>"`) and reason for anything left.

If Step 8 ran, also name the gitignored `website/` build output and its size. Leave it in place: the developer may have had a copy before this run, and the next build replaces it.

```bash
cd "$(git rev-parse --show-toplevel)" &&
  git ls-files -oi --exclude-standard --directory -- website/ | while IFS= read -r f; do du -sh "$f"; done
```

## Leftovers from earlier runs

List them at the start of Step 2, before creating this run's folder. This only reads:

```bash
T="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
find "$T" -maxdepth 1 -type d -name 'skill-index-updater.??????' -user "$(id -un)" |
  while IFS= read -r d; do
    if [ -n "$(find "$d" -ctime -7 | head -1)" ]; then age=recent; else age=idle; fi
    printf '%s\t%s\n' "$age" "$(du -sh "$d")"
  done
```

- **`idle`** (nothing changed for 7 days): offer to remove it, with its path and size. Ask next to the Step 4 confirmation, or in the final output if the run has no such question. It needs its own yes; approving an index change does not cover it.
- **`recent`**: mention it as possibly in use by another run. Do not offer it.
- **No user present**: list them in the final output and delete nothing.

After a yes, run the section 2 block once per folder.

Versions before 2.5.0 cloned into unnamed `tmp.XXXXXXXXXX` folders. Many tools use that name, so nothing ties such a folder to this skill: never offer or delete one.
