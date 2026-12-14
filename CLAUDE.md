# CLAUDE.md

`agent-skill-manager` (`asm`) — a TypeScript CLI plus ink/React TUI that manages
Agent Skills installed for Claude Code, Codex, Gemini, and OpenClaw.

## Critical commands

`CI=true npm test` is the unit-suite command of record; every other command is a `package.json` script.

`vitest run src/` is a substring filter on the test path: it also runs `website-src/src/__tests__/` (so `test:site`
is a subset) and skips only `tests/e2e/`. Timings: `docs/AGENT_ENVIRONMENT.md`.

Coverage (`npm run test:coverage`, `@vitest/coverage-v8` 5.x) has no threshold or CI gate (#438); vitest-5
denominators are not comparable to the vitest-4 baseline, so keep `coverage.include`.

**Coverage baseline** (2026-09-12, 2800 tests): lines **82.69%** (8740/10569), branches **73.74%** (5393/7313).

`src/commands/` lines: **63.74%** (#673), measured in-process via `src/cli-test-harness.ts`; the remaining
subprocess-bound tests are so by design, and `toggle.ts` is a real gap.

M3 coverage target `max(60%, baseline + 20pp)`: lines **100%** (saturated), branches **93.74%**.

## Architecture map

- `src/cli.ts` — argv dispatcher routing to the `cmd*` handler modules in
  `src/commands/`; all output through `src/formatter.ts`.
- `src/index.tsx` + `src/views/` — the ink/React TUI.
- `src/*.ts` — one module per domain (scanner, installer, auditor, skill-index, …),
  each with its `*.test.ts` beside it.
- `data/skill-index/` — committed per-repo index JSON; generated, never hand-edited.
- `website-src/` — site source; `website/` — its published output.
- `scripts/` — build, preindex, catalog generation.
- Detail: `docs/ARCHITECTURE.md`, `docs/DEVELOPMENT.md`.

## Hard rules

- **YOU MUST NOT run `npm run preindex`, `npm run build:website`, or `npm run refresh:repo-bundles` as a probe**:
  they rewrite tracked `data/skill-index/` and `website/`. Run them only to regenerate the catalog, then review the diff.
- **IMPORTANT: `npm run preindex` also rewrites the developer's real
  `~/.config/agent-skill-manager/skill-index/`** — a mutation no git diff shows.
- **IMPORTANT: `CI=true` does not itself isolate the suite**; hermeticity is the
  env override + lazy `getConfigDir()`, not the `CI` flag.
- Most of `website/` is gitignored, but its `*-stats.json` and `robots.txt` are tracked — commit those only
  on a deliberate regeneration.
- Never delete or rewrite untracked scratch files at the repo root; other sessions
  own them.
- Branch from `main` as `<type>/<issue>-<description>`; PR into `main`.

## Workflow preferences

- Iterate with the narrowest runner — `npx vitest run src/<module>.test.ts` — and
  run `CI=true npm test` only before pushing.
- Run `npm run typecheck` after a series of edits; do not wait for the commit hook.
- Change `src/<name>.ts` and its `src/<name>.test.ts` together.
- Keep changes minimal and scoped to the task; do not opportunistically refactor.

## Token Efficiency

- Never re-read files you just wrote or edited. You know the contents.
- Never re-run commands to "verify" unless the outcome was uncertain.
- Don't echo back large blocks of code or file contents unless asked.
- Batch related edits into single operations. Don't make 5 edits when 1 handles it.
- Skip confirmations like "I'll continue..." Just do it.
- If a task needs 1 tool call, don't use 3. Plan before acting.
- Do not summarize what you just did unless the result is ambiguous or you need additional input.
