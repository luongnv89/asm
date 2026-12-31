# Cleanup: `$WORK`, the lease, and earlier leftovers

`$WORK` is `skill-install-improved.XXXXXX` in the system temp folder. It holds the throwaway copy or clone, the improved skill and the retrofit artifacts. Work through sections 1–3 at every end of the run after Phase 0 created it, once the Phase 4 or stop report is ready.

## 1. Delete or keep `$WORK`

**Keep it when it holds the only improved copy and nothing was installed**: `asm install` failed, the user declined the collision or the overwrite, or the run stopped after the retrofit had edited the copy, a BLOCKER abort included. Tell them they can install from `$SKILL_PATH` later, or say so when it can go. If the run stopped before Phase 2, tell them to run that phase's delete block before such an install, so `SKILL.md.bak` is not installed too. Once they say it can go, delete it.

Delete it at every other end, where no unsaved edits exist: a verified install; no search result; no skill chosen; a clone or copy failure; the acquire failure; and the no-frontmatter abort. The user's own files and the source repo are elsewhere. Use this block, unchanged except for the path:

```bash
RUN_DIR="<WORK>"   # the literal path Phase 0 printed
T="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
if [ -n "$T" ] && [ "${RUN_DIR%/*}" = "$T" ] && [ -O "$RUN_DIR" ] &&
  [ "$(cd "$RUN_DIR" && pwd -P)" = "$RUN_DIR" ] &&
  case "${RUN_DIR##*/}" in skill-install-improved.??????) ;; *) false ;; esac; then
  rm -rf "$RUN_DIR" && echo "removed $RUN_DIR"
else
  echo "NOT removed, target check failed: $RUN_DIR" >&2
fi
```

The check and the delete stay in one command because a fresh shell has no variables from an earlier one. If the check fails, or the delete fails or is denied, leave the folder and report it. Do not try another command.

## 2. Release the lease

If this run tried to acquire `skill-creator`, release the lease now (SKILL.md → _Dependency Preflight_), whether `$WORK` was deleted or kept. Do it after a failed acquire too: that can leave a lease behind, and releasing one that does not exist is harmless. Report a release error.

## 3. Report

On the `Cleanup:` line, say `temp folder removed`, or give the kept path, its size (`du -sh "<WORK>"`) and the reason.

## Leftovers from earlier runs

List them at the start of Phase 0, before creating `$WORK`. Both commands only read; the second prints leases older than 7 days:

```bash
T="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
find "$T" -maxdepth 1 -type d -name 'skill-install-improved.??????' -user "$(id -un)" |
  while IFS= read -r d; do
    if [ -n "$(find "$d" -ctime -7 | head -1)" ]; then age=recent; else age=idle; fi
    printf '%s\t%s\n' "$age" "$(du -sh "$d")"
  done
asm deps cleanup --json --dry-run --stale-before \
  "$(python3 -c 'import datetime as d; print((d.datetime.now(d.timezone.utc) - d.timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ"))')"
```

- **`idle`** (nothing changed for 7 days): offer to remove it, with its path and size, and say that it may hold an improved copy that was never installed. Ask together with the tool and scope question, or in the final report if there is none. It needs its own yes; approving the install does not cover it.
- **`recent`**: mention it as possibly in use by another run. Do not offer it.
- **Stale leases**: offer only the ids that start with `skill-install-improved-`.
- **No user present**: list them in the final report and delete nothing.

After a yes, run the section 1 block once per folder, and `asm deps release --session <id> --json` once per lease. Never run `asm deps cleanup` without `--dry-run`: it also releases other skills' leases.

Versions before 1.5.0 used unnamed `tmp.XXXXXXXXXX` folders. Many tools use that name, so nothing ties such a folder to this skill: never offer or delete one.
