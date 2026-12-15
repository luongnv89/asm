# AGENTS.md

`agent-skill-manager` (`asm`): a TypeScript CLI plus an ink/React TUI that manages Agent Skills for Claude Code,
Codex, Gemini and OpenClaw. Timings and mutation traps: `docs/AGENT_ENVIRONMENT.md`.

## Commands

- Install: `npm ci` (npm; Node >=22 <27).
- Test one: `npx vitest run src/<module>.test.ts`. Use this while iterating.
- Unit suite of record: `CI=true npm test`, once before pushing. `vitest run src/` is a path-substring filter: it
  also runs `website-src/src/__tests__/` and skips only `tests/e2e/`.
- Typecheck: `npm run typecheck` after a series of edits; don't wait for the commit hook.
- Lint: `npm run lint` (`src/`), `npm run lint:site` (`website-src/`).
- E2E: `npm run build`, then `npm run test:e2e`.
- Coverage: `npm run test:coverage`. No threshold or CI gate (#438); keep `coverage.include`, because vitest-5
  denominators are not comparable to the vitest-4 baseline. Baseline (2026-09-12, 2800 tests): lines 82.69%,
  branches 73.74%; `src/commands/` lines 63.74% (#673, in-process via `src/cli-test-harness.ts`; `toggle.ts` is a
  real gap). M3 target: branches 93.74% (lines saturated at 100%).
- Hooks: `pre-commit install` installs the pre-commit, pre-push and commit-msg stages. CI re-runs both hook stages
  over each pull request's diff.

## Constraints

- Never run `npm run preindex`, `npm run build:website` or `npm run refresh:repo-bundles` as a probe: they rewrite
  tracked `data/skill-index/`, `data/skill-search-index.json` and `website/`, and `preindex` also rewrites the real
  `~/.config/agent-skill-manager/skill-index/`, a change no git diff shows.
- Never hand-edit `data/skill-index/` or `data/skill-search-index.json`; they are generated. The second is the slim
  file a search reads, a function of the first: after any change to `data/skill-index/`, rebuild it with
  `npm run preindex -- --search-only` (no clone, writes only that file).
- `CI=true` does not isolate the suite: hermeticity comes from the env override in `src/test-setup.ts` plus the lazy
  `getConfigDir()`.
- Most of `website/` is gitignored, but `website/*-stats.json` and `website/robots.txt` are tracked: commit them only
  on a deliberate regeneration.
- Never delete or rewrite untracked scratch files at the repo root; other sessions own them.
- Never bypass hooks with `--no-verify`.
- Ask first: regenerating the catalog with the three scripts above; then review the diff.

## Done when

- `npm run typecheck`, `npm run lint` and `CI=true npm test` pass.
- `src/<name>.ts` and its `src/<name>.test.ts` changed together.
- You followed `.agents/skills/verify/SKILL.md` and it ended `VERIFY PASS` or `PARTIAL` (F13, the TUI, is
  UNVERIFIED by design).
- The branch is `<type>/<issue>-<description>` from `main`, and the PR targets `main`.

## Conventions

- argv goes through `src/cli.ts` to a `cmd*` handler in `src/commands/`; all user-facing output goes through
  `src/formatter.ts`.
- Keep changes minimal and scoped to the task; don't refactor opportunistically.

## Subagents

- When to delegate, the five definitions and their shared boundaries: `docs/subagents.md`.

## Editing this file

`asm` (`src/uninstaller.ts`) removes `<!-- agent-skill-manager: <skill> -->` … `<!-- /agent-skill-manager: <skill> -->`
regions of a project-root `AGENTS.md`: never hand-edit inside one, and never add a marker by hand.

## Token Efficiency

- Never re-read files you just wrote or edited. You know the contents.
- Never re-run commands to "verify" unless the outcome was uncertain.
- Don't echo back large blocks of code or file contents unless asked.
- Batch related edits into single operations. Don't make 5 edits when 1 handles it.
- Skip confirmations like "I'll continue..." Just do it.
- If a task needs 1 tool call, don't use 3. Plan before acting.
- Do not summarize what you just did unless the result is ambiguous or you need additional input.
