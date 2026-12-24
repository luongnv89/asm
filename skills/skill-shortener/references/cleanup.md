# Cleanup: the run folder, the lease, and earlier leftovers

The run folder, `.skill-shortener/run-<epoch>/`, holds `baseline.json`, the plan (`manifest.json`) and, in Mode 1, `snapshot/`. The snapshot can be the only way back to the original skill, so it outlives the edit until the user accepts the result. Work through sections 1–3 at every end of the run after the folder was created.

## 1. Delete or keep the run folder

Run the block with `ACCEPTED=no` first. It deletes the folder only when nothing in it is needed: the target is identical to the snapshot (declined plan, early exit, a stop before Phase 3, or a restore that worked), or the folder holds only a baseline. Otherwise it keeps the folder.

Set `ACCEPTED=yes` only after the user has seen the final report and said the result is good, or has said that a Mode 2 plan is no longer needed. Approving the plan in Phase 2 is not acceptance. No answer means no.

```bash
ACCEPTED=no
RUN_DIR="<run folder>"; SKILL_PATH="<target skill folder>"   # literal absolute paths
if [ -n "$RUN_DIR" ] && [ -O "$RUN_DIR" ] && [ "$(cd "$RUN_DIR" && pwd -P)" = "$RUN_DIR" ] &&
  case "${RUN_DIR%/*}" in */.skill-shortener) ;; *) false ;; esac &&
  case "${RUN_DIR##*/}" in run- | snapshot- | run-*[!0-9]* | snapshot-*[!0-9]*) false ;; run-* | snapshot-*) ;; *) false ;; esac; then
  if [ "$ACCEPTED" = yes ] || [ -z "$(command ls -A "$RUN_DIR" | command grep -vx 'baseline.json')" ] ||
    { [ -d "$RUN_DIR/snapshot" ] && command diff -r -x .git "$RUN_DIR/snapshot" "$SKILL_PATH" >/dev/null 2>&1; }; then
    rm -rf "$RUN_DIR" && echo "removed $RUN_DIR"
    rmdir "${RUN_DIR%/*}" 2>/dev/null || true   # only succeeds when no other run is in it
  else
    echo "KEPT, it holds an undo copy or a plan: $RUN_DIR" >&2
  fi
else
  echo "NOT removed, target check failed: $RUN_DIR" >&2
fi
```

The checks and the delete stay in one command because a fresh shell has no variables from an earlier one. `command` skips the user's aliases: a replacement `ls` or `grep` that rejects these flags would make the folder look empty. If a check fails, or the delete fails or is denied, leave the folder and report it. Do not try another command.

## 2. Release the lease

If this run acquired `skill-creator`, release it (SKILL.md → _Dependency Preflight_), whether the folder was deleted or kept.

## 3. Report

Say `run folder removed`, or give its path, its size (`du -sh "<run folder>"`) and the reason:

- **Shortened, not yet accepted**: "undo copy of the original; tell me the result is good and I will remove it". When that answer comes, run section 1 with `ACCEPTED=yes`.
- **Plan only (Mode 2)**: "the plan, kept so you can apply it".

## Leftovers from earlier runs

List them before creating this run's folder. This only reads, and finds only runs started from the same folder as this one:

```bash
[ ! -d .skill-shortener ] || find "$(cd .skill-shortener && pwd -P)" -mindepth 1 -maxdepth 1 -user "$(id -un)" \
  \( -name 'run-*' -o -name 'snapshot-*' -o -name baseline.json -o -name manifest.json \) |
  while IFS= read -r p; do
    if [ -n "$(find "$p" -ctime -7 | head -1)" ]; then age=recent; else age=idle; fi
    printf '%s\t%s\n' "$age" "$(du -sh "$p")"
  done
asm deps cleanup --json --dry-run --stale-before \
  "$(python3 -c 'import datetime as d; print((d.datetime.now(d.timezone.utc) - d.timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ"))')"
```

- **`idle`** (nothing changed for 7 days): offer to remove it, with its path and size. For a folder with a snapshot, name the skill (`path` in its `baseline.json`, or the `name` in the copied `SKILL.md`) and say it may be the only copy of the original. Ask next to the Phase 2 approval, or in the final report if the run ends earlier. It needs its own yes; approving the plan does not cover it.
- **`recent`**: mention it as possibly in use by another run. Do not offer it.
- **Stale leases**: offer only the ids that start with `skill-shortener-`.
- **No user present**: list them in the final report and delete nothing.

After a yes, run the section 1 block once per folder with `ACCEPTED=yes`, and `asm deps release --session <id> --json` once per lease. `snapshot-*` folders and a `baseline.json` or `manifest.json` directly in `.skill-shortener/` come from versions before 1.2.0; remove such a file with `rm -f` and the path the listing printed. Never run `asm deps cleanup` without `--dry-run`: it also releases other skills' leases.
