# Agent Environment Notes

Verified commands and the non-obvious traps, for anyone — human or coding agent — working here. Recorded
2026-08-19 at `a46b652` by running each command, except where a row or section gives its own date; re-verify
after any dependency or toolchain change.

## Node and npm

`package.json` `engines` is authoritative. `docs/DEVELOPMENT.md` and `CONTRIBUTING.md` state the same range.
If they ever diverge from `engines`, treat `engines` as correct.

- **The measurements below were taken on Node `v26.7.0` / npm `11.19.0`** —
  inside the declared range. _Unit suite run time_ names its own versions.

## Commands of record

| Command             | Observed result                                                                                          | Wall time |
| ------------------- | -------------------------------------------------------------------------------------------------------- | --------- |
| `npm run build`     | **PASS** (exit 0) — `Built agent-skill-manager v2.16.0 (release-commit-hash)`, `11 output(s) in dist/`   | ~1 s      |
| `CI=true npm test`  | **PASS** (exit 0) — Test Files `286 passed (286)`, Tests `6391 passed \| 20 skipped (6411)` (2026-12-16) | ~40 s     |
| `npm run typecheck` | **PASS** (exit 0) — `tsc --noEmit`, no output                                                            | ~2 s      |
| `npm run lint:site` | **PASS** (exit 0) — eslint over `website-src/src/**/*.{js,jsx}`, no findings                             | ~1 s      |
| `npm run lint`      | **PASS** (exit 0) — eslint over `src/` via the root flat config (#439)                                   | ~3 s      |

`git status --porcelain` was unchanged before and after these commands — no tracked
modifications, and the same set of untracked scratch files either side.

The `CI=true npm test` row was recorded again on 2026-12-16 (_Unit suite run time_). Its `286 passed (286)` is
the 263 test files under `src/` plus the 23 under `website-src/src/`; only the files in `tests/e2e/` are excluded.
On 2026-08-19 the same command ran 60 files and 2100 tests in 90.72 s.

### Baseline note

The 2026-08-19 modernization audit recorded **2099/2100 locally** and 2100/2100
in CI at commit `ad961d2`. This run observed **2100/2100 locally** at `a46b652`.
The flip was `src/skill-index.test.ts` reading the developer's ingested `~/.config` index, before the sandbox
(Trap 2) existed; a local pass then was not evidence of hermeticity.

## Unit suite run time

Recorded 2026-12-16 for #1056 on an Apple M1 Max (10 cores, 32 GB), macOS 27.3, Node `v26.14.0`, npm `11.21.3`.
The base is `72881d6`. Each figure is the `real` line of `/usr/bin/time -p env CI=true npm test`.

| Tree             | Cached durations | Runs (s)              | Median (s) | Result                                                  |
| ---------------- | ---------------- | --------------------- | ---------- | ------------------------------------------------------- |
| base `72881d6`   | yes              | 56.40 / 53.55 / 53.62 | 53.62      | 284 files, `6383 passed \| 20 skipped (6403)`, each run |
| with this change | yes              | 41.51 / 39.55 / 35.94 | 39.55      | 286 files, `6391 passed \| 20 skipped (6411)`, each run |
| base `72881d6`   | no               | 59.37                 | one run    | 284 files, `6383 passed \| 20 skipped (6403)`           |
| with this change | no               | 36.33                 | one run    | 286 files, `6391 passed \| 20 skipped (6411)`           |

The median fell by 14.07 s. The three runs with the change are consecutive, all passed, and are the record for the
`sequence.sequencer` setting in `vitest.config.ts`. The two extra files and eight extra tests are
`src/cli-sync-interrupt.test.ts` (four tests moved out of `src/cli-sync.test.ts`, none edited) and
`src/test-sequencer.test.ts` (eight new tests). Every test name of the base run is in the run with the change.

The runs without cached durations used the profile command below after deleting
`node_modules/.vite/vitest/*/results.json`; CI and a fresh clone always run that way. The machine's load
was not held constant: the load average was about 6 before the base runs and between 12 and 50 during the runs
with the change.

### Where the time goes

A run is as long as its slowest file, because files run in parallel and one file runs its tests in order. At the base,
`src/cli-sync.test.ts` took 53.3 s of a 53.6 s run, and 32.8 s of that was one test: `Ctrl-C while the remote rm
hangs leaves no ssh call running after asm exits` waits on the 30 s cleanup bound of `removeDir` in `src/sync.ts`.
That test and the three beside it now run in `src/cli-sync-interrupt.test.ts`, in a worker of their own.

vitest starts files in the order of their cached durations, slowest first. A file with no cached duration is placed
by its size instead, and when no file has one the whole order is by size, so a small slow file would start last: at
the base, without the cache, the last file started 36.8 s into the run. `src/test-sequencer.ts` therefore lists the slowest files, and `vitest.config.ts` starts them
first; without the cache they now start within 0.3 s. Because the config sets a sequencer, `--sequence.shuffle`
does not shuffle the file order.

The 10 slowest test files with the change, from one run with cached durations (time from a file's start to its end):

| File                             | Time (s) |
| -------------------------------- | -------- |
| `src/cli-sync-interrupt.test.ts` | 34.9     |
| `src/updater.test.ts`            | 30.4     |
| `src/cli-update.test.ts`         | 18.8     |
| `src/cli-sync.test.ts`           | 18.3     |
| `src/installer.test.ts`          | 13.1     |
| `src/updater-core.test.ts`       | 8.8      |
| `src/index.test.tsx`             | 7.2      |
| `src/cli-audit.test.ts`          | 6.7      |
| `src/get-borrows.test.ts`        | 5.1      |
| `src/evaluator-pii-lint.test.ts` | 4.9      |

The list comes from these two commands, run from the repo root:

```bash
CI=true npx vitest run src/ --reporter=json --outputFile=/tmp/asm-profile.json
node -e 'const r=require("/tmp/asm-profile.json");r.testResults.map(t=>[t.endTime-t.startTime,t.name]).sort((a,b)=>b[0]-a[0]).slice(0,10).forEach(([ms,f])=>console.log((ms/1000).toFixed(1)+" s",f.replace(process.cwd()+"/","")))'
```

When the list changes, update `SLOW_TEST_FILES` in `src/test-sequencer.ts`: its test fails if a listed file no
longer exists.

## Trap 1 — scripts that rewrite tracked files

Never run `npm run preindex`, `npm run refresh:repo-bundles` or `npm run build:website` as a casual probe.
They are catalog-regeneration steps, not build steps, and they overwrite files that are committed.

`build:website` rewrites the tracked `website/repo-stats.json`, `website/author-stats.json`,
`website/index-stats.json` (each carries a `generatedAt` timestamp, so every run produces a diff),
`website/robots.txt`, and `data/repo-stars.json` (last-known star counts, refreshed only when fetches succeed —
commit it deliberately to keep the #598 fallback current).

`website/catalog.json` is gitignored, so after a pull it can be older than the tracked stats files. `npm run test:e2e`
then skips the four checks that compare them and prints that the generated catalog files are out of date. With `CI`
set, the same mismatch fails.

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
