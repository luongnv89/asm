# Cleanup: the clone, the lease, and earlier leftovers

The run folder, `skill-upstream-pr.XXXXXX` in the system temp folder, holds the clone of the fork. Until its commits are on the fork, that clone is the only copy of the work. Work through sections 1–3 at every end of the run after Phase 0 created the folder.

## 1. Delete or keep the clone

**Keep it without running the block** in these cases, because the user may still need a file in it:

- The run stopped at Phase 3: `.asm-improver/report.md` is offered as informal feedback.
- The user declined the Phase 5 preview, or the push failed.
- `gh pr create` failed: a retry needs `.asm-improver/pr-body.md`.

In every other case, run the block with `MODE=delete`. It deletes the folder only when nothing in it can be lost, and otherwise prints why it stays:

- **Pushed**: the improvement branch on the fork is at the same commit as the clone, even while the PR is open. No stash, no commits on other branches that the fork or upstream lacks, no uncommitted, untracked or ignored files (`.pyc` files in a `__pycache__` folder aside).
- **Nothing changed** (the skill already passes, or the run stopped before an edit): `HEAD` is still an upstream commit, and the only extra files are this skill's `.asm-improver/`.

```bash
MODE=delete              # or "check": only report · "named": delete unpushed work, see Leftovers
RUN_DIR="<run folder>"   # the literal path Phase 0 printed
T="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
if [ -n "$T" ] && [ "${RUN_DIR%/*}" = "$T" ] && [ -O "$RUN_DIR" ] &&
  [ "$(cd "$RUN_DIR" && pwd -P)" = "$RUN_DIR" ] &&
  case "${RUN_DIR##*/}" in skill-upstream-pr.??????) ;; *) false ;; esac; then
  cd "$T"; why=""; listed=yes; name="$(command ls -A "$RUN_DIR")" || listed=no; clone="$RUN_DIR/$name"
  # Without the optional locks, `git status` leaves .git untouched, so a check does not make an idle clone look recent
  clone_git() { GIT_TERMINAL_PROMPT=0 GIT_OPTIONAL_LOCKS=0 command git -C "$clone" "$@"; }
  if [ "$listed" = no ]; then why="its contents cannot be listed"
  elif [ -z "$name" ]; then :   # nothing was cloned
  elif ! { [ -d "$clone/.git" ] && head="$(clone_git rev-parse --verify -q HEAD)" && branch="$(clone_git rev-parse --abbrev-ref HEAD)" &&
    files="$(clone_git status --porcelain --ignored --untracked-files=all 2>&1)"; }; then why="it is not one complete clone"
  else
    skip='^(\?\?|!!) (.*/)?__pycache__/[^/]*\.pyc$'
    # Ask the remotes: the clone's own records can name branches they no longer have. `perl` ends a stalled call after 30 s
    remote_heads() { GIT_TERMINAL_PROMPT=0 perl -e 'alarm 30; exec @ARGV' git -C "$clone" ls-remote --heads "$1" 2>/dev/null | tr '\t' ' '; }
    fork="$(remote_heads origin)"
    if [ -n "$(clone_git branch -r --list 'upstream/*' --contains HEAD)" ]; then   # no commit was added
      skip="$skip"'|^(\?\?|!!) \.asm-improver/'
    elif ! printf '%s\n' "$fork" | command grep -qxF "$head refs/heads/$branch"; then why="$branch is not on the fork at $head"
    fi
    # Each check passes only on success without output: a failed command keeps the clone
    files="$(printf '%s\n' "$files" | command grep -Ev "$skip")"
    [ $? -le 1 ] && [ -z "$files" ] || why="uncommitted, untracked or ignored files: $(printf '%s\n' "$files" | head -5)"
    out="$(clone_git for-each-ref refs/stash 2>&1)" && [ -z "$out" ] || why="it has a stash: $out"
    out="$({ printf '%s\n' "$fork"; remote_heads upstream; } | cut -d ' ' -f1 | while IFS= read -r sha; do
      if clone_git cat-file -e "$sha^{commit}" 2>/dev/null; then echo "^$sha"; fi
    done | clone_git log --oneline --branches --stdin --not HEAD 2>&1)" && [ -z "$out" ] ||
      why="another branch has unpushed commits, or git cannot read it: $out"
  fi
  if [ "$MODE" = check ]; then echo "$RUN_DIR: ${why:-nothing to lose}"
  elif [ -z "$why" ] || [ "$MODE" = named ]; then rm -rf "$RUN_DIR" && echo "removed $RUN_DIR"
  else echo "KEPT $RUN_DIR: $why" >&2; fi
else
  echo "NOT removed, target check failed: $RUN_DIR" >&2
fi
```

The checks and the delete stay in one command because a fresh shell has no variables from an earlier one. `command` skips the user's aliases: a replacement `ls` or `grep` may reject these flags. If a check fails, or the delete fails or is denied, leave the folder and report it. Do not try another command.

Never delete the fork: it is public, it is under the user's account, and an open PR depends on its branch.

## 2. Release the lease

Release the `skill-creator` lease (SKILL.md → _Dependency Preflight_), whether the clone was deleted or kept.

## 3. Report

In the final report's Cleanup item:

- **Clone deleted after a push**: say so, and give the way to get it back: `gh repo clone <user>/<repo>`, then `git checkout <branch>`.
- **Clone kept**: its path, its size (`du -sh "<run folder>"`) and the reason.
- **Fork without a PR** (any stop after Phase 0): its URL, so the user can delete it if they do not want it.

## Leftovers from earlier runs

List them at the start of Phase 0, before creating this run's folder. This only reads. The second `find` recognises clones made before version 1.3.0, which sit in unnamed `tmp.*` folders, by this skill's branch name:

```bash
T="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
{ find "$T" -maxdepth 1 -type d -name 'skill-upstream-pr.??????' -user "$(id -un)"
  find "$T" -mindepth 3 -maxdepth 3 -type d -path '*/tmp.*/.git' -user "$(id -un)" 2>/dev/null |
    while IFS= read -r r; do
      [ -z "$(git -C "${r%/.git}" branch --list 'skill-upstream-pr/improve-*')" ] || dirname "${r%/.git}"
    done; } |
  while IFS= read -r d; do
    if [ -n "$(find "$d" -ctime -7 | head -1)" ]; then age=recent; else age=idle; fi
    printf '%s\t%s\n' "$age" "$(du -sh "$d")"
  done
asm deps cleanup --json --dry-run --stale-before \
  "$(python3 -c 'import datetime as d; print((d.datetime.now(d.timezone.utc) - d.timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ"))')"
```

Run the section 1 block with `MODE=check` on each `idle` folder, then:

- **`idle` and "nothing to lose"**: offer to remove it, with its path and size.
- **`idle` with unpushed work**: list it with its path, size and what the check printed, and say that deleting it loses that work. Remove it only if the user names that folder, with `MODE=named`.
- **`recent`** (changed in the last 7 days): mention it as possibly in use by another run. Do not offer it.
- **Stale leases**: offer only the ids that start with `skill-upstream-pr-`.
- **No user present**: list them in the final report and delete nothing.

Ask next to the Phase 5 confirmation, or in the final report if the run stops earlier. The offer needs its own yes; the "go" that approves the push does not cover it. After a yes, run the section 1 block once per folder, and `asm deps release --session <id> --json` once per lease. For a `tmp.*` folder from this listing, first change `skill-upstream-pr.??????` in the block to `tmp.*`; never do that for a folder the listing did not print. Never run `asm deps cleanup` without `--dry-run`: it also releases other skills' leases.
