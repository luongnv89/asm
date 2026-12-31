# Contributing to agent-skill-manager

Thanks for your interest in contributing! This guide will help you get started.

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) >= 22 and < 27 (with npm >= 9)
- [Git](https://git-scm.com/)

### Development Setup

```bash
git clone https://github.com/luongnv89/asm.git
cd asm
npm install
npm start        # Launch the TUI
```

### Running

```bash
npm start        # Launch the interactive TUI
npx tsx bin/agent-skill-manager.ts list   # Test CLI commands
```

### Running Tests

```bash
npm test             # Run unit and site tests (not tests/e2e)
npm run typecheck    # Type-check without emitting
```

## How to Contribute

### Reporting Bugs

Open a [bug report](https://github.com/luongnv89/asm/issues/new?template=bug_report.md) with:

- Steps to reproduce
- Expected vs. actual behavior
- Your environment (OS, Node version)

### Suggesting Features

Open a [feature request](https://github.com/luongnv89/asm/issues/new?template=feature_request.md) describing the problem and your proposed solution.

### Submitting Code

1. Fork the repository
2. Create a feature branch from `main`:
   ```bash
   git checkout -b feat/your-feature
   ```
3. Make your changes
4. Run tests and type-checking:
   ```bash
   npm test
   npm run typecheck
   ```
5. Commit using [Conventional Commits](https://www.conventionalcommits.org/):
   ```
   feat: add new provider type
   fix: handle missing config directory
   docs: update keyboard shortcuts table
   ```
6. Push and open a Pull Request against `main`

### Branching Strategy

- `main` — stable, release-ready code
- `feat/*` — new features
- `fix/*` — bug fixes
- `docs/*` — documentation changes

### Code Style

- TypeScript strict mode (`tsconfig.json` has `"strict": true`)
- Pre-commit hooks handle formatting via Prettier
- Keep functions focused and files small
- Follow existing patterns in the codebase

### Testing

- Tests live alongside source files (`*.test.ts`)
- Use the Vitest (`npm test`)
- Add tests for new logic, especially in `scanner.ts`, `config.ts`, `uninstaller.ts`, `auditor.ts`, and `cli.ts`

### Editing Website Content

The site tests compare the rendered docs and changelog pages with a recorded baseline,
`website-src/src/__tests__/fixtures/content-baseline.json`. After you edit
`website-src/src/content/docs.json` or `changelog.json` (each release adds an entry there),
the tests fail until you record the new content:

```bash
npm run test:site -- --mode accept-content
```

This accepts everything that changed on both pages, so check it before you commit. The
baseline holds each page's text on one line; this prints only the changed words:

```bash
git diff --word-diff=porcelain website-src/src/__tests__/fixtures/content-baseline.json | grep '^[+-]'
```

Commit the baseline together with the content. A run without `--mode accept-content`,
including CI, never changes it.

## Pre-commit Hooks

This project uses [pre-commit](https://pre-commit.com/) hooks to enforce code quality and security.

Run this after cloning. If you installed hooks before the commit-msg stage was added, rerun it to
install the pre-commit, commit-msg and pre-push hooks:

```bash
pre-commit install
```

The hooks include formatting (Prettier), linting, type-checking, and a local security
scan. The local security hook (`security-check`) is **advisory** — it requires `python3`
and runs only at commit time. Contributors without `python3`, or those using
`--no-verify`, bypass it silently. The [CI Security workflow](https://github.com/luongnv89/asm/actions/workflows/security.yml) is the **enforcing** gate; CI will fail the build if the security check does not pass.

## Pull Request Process

1. Fill out the PR template
2. Ensure CI passes (lint, tests, build)
3. Keep PRs focused — one feature or fix per PR
4. A maintainer will review and merge

## Code of Conduct

This project follows the [Contributor Covenant Code of Conduct](CODE_OF_CONDUCT.md). By participating, you are expected to uphold this code.
