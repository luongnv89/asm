# Agent Environment Notes

Verified commands and the non-obvious traps, for anyone — human or coding agent — working here. Recorded
2026-08-19 at `a46b652` by running each command; re-verify after any dependency or toolchain change.

## Node and npm

`package.json` `engines` is authoritative. `docs/DEVELOPMENT.md` and `CONTRIBUTING.md` state the same range.
If they ever diverge from `engines`, treat `engines` as correct.

- **The measurements below were taken on Node `v26.7.0` / npm `11.19.0`** —
  inside the declared range.

## Commands of record

| Command             | Observed result                                                                                          | Wall time |
| ------------------- | -------------------------------------------------------------------------------------------------------- | --------- |
| `npm run build`     | **PASS** (exit 0) — `Built agent-skill-manager v2.16.0 (release-commit-hash)`, `11 output(s) in dist/`   | ~1 s      |
| `CI=true npm test`  | **PASS** (exit 0) — Test Files `60 passed (60)`, Tests **`2100 passed (2100)`**, vitest Duration 90.72 s | ~91 s     |
| `npm run typecheck` | **PASS** (exit 0) — `tsc --noEmit`, no output                                                            | ~2 s      |
| `npm run lint:site` | **PASS** (exit 0) — eslint over `website-src/src/**/*.{js,jsx}`, no findings                             | ~1 s      |
| `npm run lint`      | **PASS** (exit 0) — eslint over `src/` via the root flat config (#439)                                   | ~3 s      |

`git status --porcelain` was unchanged before and after these commands — no tracked
modifications, and the same set of untracked scratch files either side.

The observed `60 passed (60)` is the 58 test files under `src/` plus the 11 under
`website-src/src/__tests__/`; only the 6 files in `tests/e2e/` are excluded.

### Baseline note

The 2026-08-19 modernization audit recorded **2099/2100 locally** and 2100/2100
in CI at commit `ad961d2`. This run observed **2100/2100 locally** at `a46b652`.
The flip was `src/skill-index.test.ts` reading the developer's ingested `~/.config` index, before the sandbox
(Trap 2) existed; a local pass then was not evidence of hermeticity.

## Trap 1 — scripts that rewrite tracked files

Never run `npm run preindex`, `npm run refresh:repo-bundles` or `npm run build:website` as a casual probe.
They are catalog-regeneration steps, not build steps, and they overwrite files that are committed.

`build:website` rewrites the tracked `website/repo-stats.json`, `website/author-stats.json`,
`website/index-stats.json` (each carries a `generatedAt` timestamp, so every run produces a diff),
`website/robots.txt`, and `data/repo-stars.json` (last-known star counts, refreshed only when fetches succeed —
commit it deliberately to keep the #598 fallback current).

`website/data/acknowledgements.json` is tracked but is an **input**, not an
output — no script writes it.

If you need the catalog regenerated, do it deliberately and review the resulting
diff. Do not fold it into an unrelated change.

## Trap 2 — do not remove the unit-suite sandbox

Enforced by `src/test-setup.test.ts`: it fails when `src/test-setup.ts` stops sandboxing user state.

## Pre-commit hooks

The five upstream `pre-commit-hooks` hooks also run at push: their manifest stages include pre-push.

On a machine with a drifted skill index the pre-push `unit-tests` hook can still block a push for a reason
unrelated to the change. Confirm the failure is the known baseline one before working around it.

## See also

- `docs/DEVELOPMENT.md` — setup, debugging, project layout.
- `docs/ARCHITECTURE.md` — component breakdown and data flow.
