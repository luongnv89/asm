# Cleanup: the run folder, the lease, a restore, and earlier leftovers

The run folder, `.skill-shortener/run-<epoch>/`, holds `baseline.json`, the plan (`manifest.json`) and, in Mode 1, `snapshot/` with `snapshot.ok`. The snapshot can be the only way back to the original skill, so it outlives the edit until the user accepts the result. Work through sections 1–3 at every end of the run after the folder was created.

## 1. Delete or keep the run folder

Run the block with `ACCEPTED=no` first. It deletes the folder only when nothing in it is needed: the target is identical to the snapshot (declined plan, early exit, a stop before Phase 3, or a restore that worked), or the folder holds only a baseline. Otherwise it keeps the folder.

Set `ACCEPTED=yes` only after the user has seen the final report and said the result is good, or has said that a Mode 2 plan is no longer needed. Approving the plan in Phase 2 is not acceptance. No answer means no. One exception: when the snapshot step failed and the run folder has no `snapshot.ok`, nothing was edited and the partial copy is of no use, so use `ACCEPTED=yes`. With a `snapshot.ok`, only a repeated step failed: the first snapshot is good and may be the only copy of the original, so it stays under the rules above.

```bash
ACCEPTED=no
RUN_DIR="<run folder>"; SKILL_PATH="<target skill folder>"   # literal absolute paths
if [ -n "$RUN_DIR" ] && [ -O "$RUN_DIR" ] && [ "$(cd "$RUN_DIR" && pwd -P)" = "$RUN_DIR" ] &&
  case "${RUN_DIR%/*}" in */.skill-shortener) ;; *) false ;; esac &&
  case "${RUN_DIR##*/}" in run- | snapshot- | run-*[!0-9]* | snapshot-*[!0-9]*) false ;; run-* | snapshot-*) ;; *) false ;; esac; then
  if [ "$ACCEPTED" = yes ] ||
    { held="$(command ls -A "$RUN_DIR")" && case "$held" in "" | baseline.json) ;; *) false ;; esac; } ||
    { [ -d "$RUN_DIR/snapshot" ] && REAL="$(cd "${SKILL_PATH:?}" && pwd -P)" &&
      # Some diffs lack the first form, which compares links as links
      { command diff -r --no-dereference -x .git "$RUN_DIR/snapshot" "$REAL" || command diff -r -x .git "$RUN_DIR/snapshot" "$REAL"; } >/dev/null 2>&1; }; then
    rm -rf "$RUN_DIR" && echo "removed $RUN_DIR"
    rmdir "${RUN_DIR%/*}" 2>/dev/null || true   # only succeeds when no other run is in it
  else
    echo "KEPT, it holds an undo copy or a plan: $RUN_DIR" >&2
  fi
else
  echo "NOT removed, target check failed: $RUN_DIR" >&2
fi
```

The checks and the delete stay in one command because a fresh shell has no variables from an earlier one. `command` skips the user's aliases: a replacement `ls` or `diff` may behave differently. If a check fails, or the delete fails or is denied, leave the folder and report it. Do not try another command.

## 2. Release the lease

If this run acquired `skill-creator`, release it (SKILL.md → _Dependency Preflight_), whether the folder was deleted or kept.

## 3. Report

Say `run folder removed`, or give its path, its size (`du -sh "<run folder>"`) and the reason:

- **Shortened, not yet accepted**: "undo copy of the original; tell me the result is good and I will remove it". When that answer comes, run section 1 with `ACCEPTED=yes`.
- **Plan only (Mode 2)**: "the plan, kept so you can apply it".

## Restore the original

Run this from Phase 4 when the result is worse than the original, then work through sections 1–3. It copies the snapshot to a staging folder beside the real skill folder and swaps the two only when the copy is complete, so a failed step leaves the skill as it was. A linked skill folder stays a link.

```bash
RUN_DIR="<run folder>"; SKILL_PATH="<target skill folder>"   # literal absolute paths
NEW=""; REAL="$(cd "${SKILL_PATH:?}" && pwd -P)"; RUN="$(cd "${RUN_DIR:?}" && pwd -P)"
if [ -z "$REAL" ] || [ -z "$RUN" ] || [ ! -d "$RUN/snapshot" ] || [ "$(cat "$RUN/snapshot.ok" 2>/dev/null)" != "$REAL" ]; then
  echo "NOT restored, nothing changed: $RUN_DIR has no complete snapshot of $SKILL_PATH" >&2
elif case "$RUN/" in "$REAL"/*) true ;; *) false ;; esac; then
  echo "NOT restored, nothing changed: the run folder is inside $REAL" >&2
elif ! { NEW="$(mktemp -d "${REAL%/*}/.skill-shortener-restore.XXXXXX")" && printf '%s\n' "$REAL" > "$NEW/path" && cp -R "$RUN/snapshot" "$NEW/new"; }; then
  [ -z "$NEW" ] || rm -rf "$NEW"
  echo "NOT restored, nothing changed: the snapshot could not be copied" >&2
elif mv "$REAL" "$NEW/old" && mv "$NEW/new" "$REAL"; then
  echo "restored $REAL"; rm -rf "$NEW"
else
  [ -e "$REAL" ] || mv "$NEW/old" "$REAL"
  echo "NOT restored: $REAL could not be swapped. Kept: $RUN/snapshot and $NEW" >&2
fi
```

If it prints `NOT restored`, keep the run folder and report the message with the paths in it. Never delete or empty the skill folder by hand. If the command was killed and the skill folder is missing, both versions are in the staging folder: move its `new` to the path in its `path` file, which is the real folder even when the skill is a link.

## Leftovers from earlier runs

List them before creating this run's folder. This only reads. It finds runs started from the same folder as this one, and staging folders that a stopped restore left in the folder that holds this skill. Those can belong to any skill in that folder:

```bash
SKILL_PATH="<target skill folder>"   # literal absolute path
{ [ ! -d .skill-shortener ] || find "$(cd .skill-shortener && pwd -P)" -mindepth 1 -maxdepth 1 -user "$(id -un)" \
    \( -name 'run-*' -o -name 'snapshot-*' -o -name baseline.json -o -name manifest.json \)
  # realpath also resolves a link whose target is the missing folder
  REAL="$(python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "${SKILL_PATH:?}")" &&
    find "${REAL%/*}" -maxdepth 1 -type d -name '.skill-shortener-restore.??????' -user "$(id -un)"; } |
  while IFS= read -r p; do
    if [ -d "$p/old" ] && [ -d "$p/new" ]; then age=unswapped
    elif [ -n "$(find "$p" -ctime -7 | head -1)" ]; then age=recent; else age=idle; fi
    printf '%s\t%s\n' "$age" "$(du -sh "$p")"
  done
asm deps cleanup --json --dry-run --stale-before \
  "$(python3 -c 'import datetime as d; print((d.datetime.now(d.timezone.utc) - d.timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ"))')"
```

- **`idle`** (nothing changed for 7 days): offer to remove it, with its path and size. For a folder with a snapshot, name the skill (the path in its `snapshot.ok`, or the `name` in the copied `SKILL.md`) and say it may be the only copy of the original. Ask next to the Phase 2 approval, or in the final report if the run ends earlier. It needs its own yes; approving the plan does not cover it.
- **`recent`**: mention it as possibly in use by another run. Do not offer it.
- **`unswapped`** (a staging folder with both `old` and `new`): a restore stopped between its two moves, so this may hold the only copy of an installed skill. While that skill's own folder is missing, never offer to delete it: offer to move `new` back to the path in its `path` file, and show that path. If the folder exists again, say so and offer removal as for `idle`.
- **Any staging folder**: its `path` file holds the skill's own folder. Name the skill by that path and check that path; the `name` in a `SKILL.md` can differ from the folder's name. Without a `path` file, say that you cannot tell which skill it belongs to, and do not offer it.
- **Stale leases**: offer only the ids that start with `skill-shortener-`.
- **No user present**: list them in the final report and delete nothing.

After a yes, run the section 1 block once per folder with `ACCEPTED=yes`, and `asm deps release --session <id> --json` once per lease. `snapshot-*` folders and a `baseline.json` or `manifest.json` directly in `.skill-shortener/` come from versions before 1.2.0; remove such a file with `rm -f` and the path the listing printed. Remove a `.skill-shortener-restore.*` folder with `rm -rf` and the literal path the listing printed. To move a skill back, first check that its path does not exist, then `mv "<staging folder>/new" "<that folder>"`, never onto a link to it. Never run `asm deps cleanup` without `--dry-run`: it also releases other skills' leases.
