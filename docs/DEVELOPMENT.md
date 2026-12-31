# Development Guide

## Prerequisites

- [Node.js](https://nodejs.org/) >= 22 and < 27 (with npm >= 9) (`package.json:engines`)
- [Git](https://git-scm.com/)
- [pre-commit](https://pre-commit.com/) (optional, for git hooks)

## Setup

```bash
git clone https://github.com/luongnv89/asm.git
cd asm
npm install
```

## Running

```bash
npm start        # Launch the TUI
npm run dev          # Same as start (alias)
```

To test CLI commands during development:

```bash
npx tsx bin/agent-skill-manager.ts list
npx tsx bin/agent-skill-manager.ts search "my-skill"
npx tsx bin/agent-skill-manager.ts audit --json
npx tsx bin/agent-skill-manager.ts --help
```

## Testing

```bash
npm test             # Run unit and site tests (not tests/e2e)
npm run typecheck    # Type-check without emitting
npm run lint         # ESLint over src/
```

Verified results for `npm run build`, `CI=true npm test`, `npm run typecheck`,
and `npm run lint:site`, the Node version constraints, and two repo-specific
traps (scripts that rewrite tracked files; the unit-suite sandbox that keeps tests
out of your real `~/.config/agent-skill-manager/`) are recorded in
[AGENT_ENVIRONMENT.md](AGENT_ENVIRONMENT.md).

Test files are co-located with source files using the `*.test.ts` convention
(`*.test.tsx` for views), one per module — e.g. `cli.test.ts` (dispatcher)
plus one `cli-<group>.test.ts` per command cluster, `scanner.test.ts`,
`installer.test.ts`, `eval/*.test.ts`. Run `npm test` for
the full, current list.

## Pre-commit Hooks

The project uses [pre-commit](https://pre-commit.com/) with:

- **trailing-whitespace** — removes trailing whitespace
- **end-of-file-fixer** — ensures files end with a newline
- **check-yaml / check-json** — validates config files
- **check-added-large-files** — prevents accidental large file commits
- **prettier** — auto-formats TS, JS, JSON, CSS, and MD files (commit)
- **lint** — runs `npm run lint` (ESLint over `src/`) (commit)
- **typecheck** — runs `tsc --noEmit` over the whole project when TypeScript files are staged (commit)
- **conventional-commit** — rejects a commit subject that is not a Conventional Commit (commit-msg)
- **unit-tests** — `npx vitest run src/` (push)
- **build** / **e2e-node** — production build and node e2e (push)

A plain `pre-commit install` installs the commit, commit-msg and push stages
(`default_install_hook_types`):

```bash
pre-commit install
```

If you installed hooks before the commit-msg stage was added, rerun `pre-commit install` to pick up all three stages.

## Debugging

Since this is a TUI application, standard `console.log` will interfere with the terminal UI. For debugging:

1. Write to a log file: `fs.writeFileSync("/tmp/sm-debug.log", JSON.stringify(data))`
2. Run tests to isolate logic from the TUI layer
3. Use CLI commands to test core logic without launching the TUI:
   ```bash
   npx tsx bin/agent-skill-manager.ts list --json
   npx tsx bin/agent-skill-manager.ts audit --json
   ```
4. Use the `--help` flag to verify CLI plumbing without launching the TUI

## Project Layout

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full component breakdown and data flow diagrams.

The bundled skills live in `skills/`. [skill-cleanup.md](skill-cleanup.md) records the files each one writes, removes and keeps; update its row when a skill starts writing something new.
