# Architecture

## Overview

agent-skill-manager is a dual-interface application (interactive TUI + non-interactive CLI) that scans, displays, and manages skills installed for various AI coding agents. It follows a layered architecture: CLI entry → mode detection → core modules → output (TUI views or formatted CLI output).

```mermaid
graph TD
    A[bin/agent-skill-manager.ts] --> B{CLI mode?}
    B -->|Yes| C[cli.ts - Command Dispatcher]
    B -->|No| D[index.tsx - TUI Bootstrap]
    C --> E[Core Modules]
    D --> E
    E --> F[config.ts]
    E --> G[scanner.ts]
    E --> H[uninstaller.ts]
    E --> I[auditor.ts]
    D --> J[Views]
    C --> K[formatter.ts]
```

## Entry Point

**`bin/agent-skill-manager.ts`** — Determines the execution mode:

- If CLI arguments are present (commands or flags), delegates to `cli.ts`
- If no arguments, launches the interactive TUI via `index.tsx`

## CLI Mode (`src/cli.ts`)

`cli.ts` is a thin argv dispatcher — parsing and routing only, no command
logic:

- `parseArgs()` (`src/cli.ts:158`) normalizes argv into a `ParsedArgs` struct
  (command, subcommand, positionals, flags).
- `isCLIMode()` (`src/cli.ts:979`) decides whether the invocation runs the
  CLI or falls through to the TUI.
- `runCLI()` (`src/cli.ts:730`) switches on the parsed command and delegates
  to the matching `cmd*` handler.

The handlers live one-per-command under `src/commands/` — `cmdList` in
`commands/list.ts`, `cmdInstall` in `commands/install.ts`, and so on — with
shared helpers in `src/commands/shared.ts`. They cover discovery (`list`,
`search`, `inspect`, `tag`, `get`, `cleanup`), lifecycle (`install`,
`uninstall`, `disable`/`enable`, `activate`/`deactivate`, `update`,
`outdated`), authoring (`init`, `link`, `eval`/`eval-providers`, `publish`),
and organization (`audit`, `bundle`, `deps`, `library`, `stats`, `doctor`,
`config`, `import`/`export`, `sync`, `index`, `papercut`). See
[README § CLI Commands](../README.md#cli-commands) for the full, current
reference with flags and examples.

Output is routed through `formatter.ts` for consistent table, detail, and JSON formatting.

## TUI Mode (`src/index.tsx`)

Renders the root ink/React component, wires up keyboard handlers (`useInput`), and manages view state transitions.

### View State Machine

```mermaid
stateDiagram-v2
    [*] --> Dashboard
    Dashboard --> SkillDetail: Enter
    Dashboard --> Confirm: d
    Dashboard --> Config: c
    Dashboard --> Help: ?
    Dashboard --> Duplicates: a
    Dashboard --> Link: l (ghost row)
    SkillDetail --> Dashboard: Esc
    SkillDetail --> Link: l (ghost)
    Confirm --> Dashboard: Esc / confirm
    Config --> Dashboard: Esc
    Help --> Dashboard: Esc
    Duplicates --> Dashboard: Esc
    Link --> Dashboard: Esc / select
```

### Views (`src/views/`)

Each view is an ink/React component:

| View         | File               | Purpose                                              |
| ------------ | ------------------ | ---------------------------------------------------- |
| Dashboard    | `dashboard.tsx`    | Main layout with scope tabs, search input, stats bar |
| Skill List   | `skill-list.tsx`   | Scrollable, selectable list of discovered skills     |
| Skill Detail | `skill-detail.tsx` | Overlay showing full skill metadata                  |
| Confirm      | `confirm.tsx`      | Uninstall confirmation dialog with removal plan      |
| Link Modal   | `link-modal.tsx`   | Tool picker that links a library ghost skill         |
| Duplicates   | `duplicates.tsx`   | Two-phase audit overlay (groups → instance picker)   |
| Config       | `config.tsx`       | Provider toggle UI                                   |
| Help         | `help.tsx`         | Keyboard shortcut overlay                            |

## Core Modules

| Module              | File                                 | Responsibility                                                                                                                                       |
| ------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Config              | `config.ts`                          | Load/save config from `~/.config/agent-skill-manager/config.json`                                                                                    |
| Scanner             | `scanner.ts`                         | Walk provider directories, parse SKILL.md frontmatter, filter & sort                                                                                 |
| Skill Locator       | `skill-locator.ts`                   | Locate installed skills in enabled tools' global directories and global custom paths; an explicit root adds project discovery up to five levels deep |
| Fuzzy Scoring       | `fuzzy-score.ts`                     | Rank installed skills by partial or misspelled names and description keywords for opt-in CLI search                                                  |
| Auditor             | `auditor.ts`                         | Detect duplicate skills, rank instances for keeping, format reports                                                                                  |
| Overlap Detector    | `installed-overlap.ts`               | `asm audit overlap` — different-name skills doing the same job (offline)                                                                             |
| Uninstaller         | `uninstaller.ts`                     | Build removal plans and execute safe deletions                                                                                                       |
| Formatter           | `formatter.ts` + `formatter-core.ts` | CLI output formatting; core splits into `formatter-colors.ts`, `formatter-table.ts`, `formatter-search.ts`                                           |
| Eval                | `eval/`                              | Pluggable skill evaluation framework (see below)                                                                                                     |
| Initializer         | `initializer.ts`                     | Scaffold a new skill directory (`asm init`)                                                                                                          |
| Linker              | `linker.ts`                          | Symlink-based live-reload installs (`asm link`)                                                                                                      |
| Installer           | `installer.ts`                       | Resolve + fetch + place skills from GitHub/registry/local sources (`asm install`)                                                                    |
| Registry            | `registry.ts`                        | ASM Registry manifest resolution and commit pinning                                                                                                  |
| Publisher           | `publisher.ts`                       | `asm publish` — dry-run manifest + PR flow to the registry                                                                                           |
| Skill Index         | `skill-index.ts` / `ingester.ts`     | Catalog ingestion, search, and `asm index` subcommands                                                                                               |
| Repo Bundles        | `repo-bundles.ts`                    | Bundle inference/records derived from indexed repos                                                                                                  |
| Library             | `library.ts`                         | Local library lifecycle (`install --library`, `activate`, `deactivate`)                                                                              |
| Library Uninstall   | `library-uninstall.ts`               | Exact removal of one library original plus its `library-lock.json` entry (`asm uninstall --library`)                                                 |
| Ghost Skills        | `ghost-skills.ts`                    | TUI library ghosts: library skills not installed in the listed scope, with display fields read from the library copy's SKILL.md                      |
| Skill State         | `skill-state.ts`                     | Disable/enable state persisted to `skill-state.json`                                                                                                 |
| Skill Tags          | `skill-tags.ts`                      | Local tag overlays (`asm tag add\|remove`) and `--tag` AND filters                                                                                   |
| Papercuts           | `papercut.ts`                        | Local friction reports in `papercuts.jsonl` (`asm papercut add\|list\|draft`): schema, home-path scrubbing, grouping, Markdown issue draft           |
| Importer / Exporter | `importer.ts` / `exporter.ts`        | `asm import` / `asm export`                                                                                                                          |
| Updater             | `updater.ts`                         | `asm update` / `asm outdated`                                                                                                                        |
| Doctor              | `doctor.ts`                          | `asm doctor` environment/PATH-shadowing diagnostics                                                                                                  |
| Health              | `health.ts`                          | Skill health checks surfaced in `list`/`inspect`                                                                                                     |
| Skill Dedupe        | `skill-dedupe.ts`                    | Deduplicates skills by name during index ingestion (`ingester.ts`)                                                                                   |
| Stats               | `stats.ts`                           | `asm stats` / `stats repo` / `stats author` / `stats index`; splits into `stats-tokens.ts`, `stats-index.ts`                                         |
| Verifier            | `verifier.ts`                        | Catalog skill verification badge criteria                                                                                                            |
| Security Auditor    | `security-auditor.ts`                | `asm audit security` — pre-install risk scanning; splits into `security-auditor-scan.ts`, `security-auditor-report.ts`                               |
| Dependency Leases   | `dependency-leases.ts`               | Cross-session dependency borrow/lease ops; lock+session store in `dependency-leases-store.ts`                                                        |
| Logger              | `logger.ts`                          | Shared structured logging                                                                                                                            |
| Acknowledgements    | `website/data/acknowledgements.json` | Contributors/dependencies data for README/website                                                                                                    |

## Evaluation Framework (`src/eval/`)

`asm eval` evaluates a skill and produces a scored report. Internally it is a **provider framework** — individual evaluators plug into a common `EvalResult` shape through the `EvalProvider` contract, so static linters, runtime LLM-judge tools, and future domain-specific evaluators all flow through the same CLI surface.

| File                                     | Responsibility                                                                                                                               |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `eval/types.ts`                          | Contract types: `EvalProvider`, `EvalResult`, `SkillContext`, `EvalOpts`                                                                     |
| `eval/registry.ts`                       | `register()`, `resolve(id, semverRange)`, `list()`; minimal semver impl                                                                      |
| `eval/runner.ts`                         | Timing, error normalization, timeout enforcement around `provider.run()`                                                                     |
| `eval/summary.ts`                        | Score→grade mapping and per-provider report shaping                                                                                          |
| `eval/builtins.ts`                       | `ensureEvalBuiltins()` + registry accessors consumed by `commands/eval.ts`                                                                   |
| `eval/providers/index.ts`                | `registerBuiltins()` calls `register()` for every built-in provider                                                                          |
| `eval/providers/quality/v1/`             | Static SKILL.md linter — adapter over `src/evaluator.ts` (scorers split into `src/evaluator-scorers*.ts`, types in `src/evaluator-types.ts`) |
| `eval/providers/skill-best-practice/v1/` | SKILL.md best-practice checks (allowed properties, effort values, 500-line body, cited files, uncited on-demand files (advisory), …)         |
| `eval/providers/procedure/v1/`           | Advisory procedure lint (numbered steps, per-step checks, error-recovery table); `advisory: true`, so never scored, gated or indexed         |
| `eval/providers/portability/v1/`         | Advisory portability lint (fixed `/tmp` names, author home paths, unbounded polling loops); `advisory: true`, never scored/indexed           |
| `eval/trace/`                            | `asm eval trace`: `TranscriptAdapter` registry (Claude Code adapter), bounded transcript reader, routing report and `expected_loads` grader  |
| `eval-threshold.ts`                      | `--min-score` / `--min-category` gates: parses the flags, judges a finished report PASS/FAIL, renders the verdict and batch counts           |

### Provider contract

Every provider implements `EvalProvider` (see `eval/types.ts`):

- `id` + `version` — resolved via `resolve("id", "^1.0.0")` with minimal semver-range support
- `schemaVersion` — integer, bumps only when the `EvalResult` shape changes structurally
- `applicable(ctx, opts)` — cheap feasibility check; returns `{ ok, reason }`
- `run(ctx, opts)` — full evaluation; returns a normalized `EvalResult`

The runner centralizes three cross-cutting concerns so providers stay narrow:

1. **Timing** — stamps `startedAt` (ISO-8601) and `durationMs` on every result
2. **Error normalization** — provider throws become error-shaped results with a single `severity: "error"` finding; callers never need try/catch
3. **Timeout enforcement** — races the provider against `opts.timeoutMs` / `opts.signal`

See [`docs/eval-providers.md`](./eval-providers.md) for the user-facing workflow and the checklist for adding a new provider.

## Utilities (`src/utils/`)

| File             | Purpose                                                                |
| ---------------- | ---------------------------------------------------------------------- |
| `types.ts`       | Shared TypeScript interfaces (`SkillInfo`, `AppConfig`, `Scope`, etc.) |
| `colors.ts`      | `theme` color-token palette for the TUI                                |
| `version.ts`     | Version constant used across CLI and TUI                               |
| `frontmatter.ts` | YAML-like frontmatter parser for SKILL.md files                        |

## Data Flow

```mermaid
flowchart LR
    Config["Config (disk)"] --> Scanner["Scanner (walk dirs)"]
    Scanner --> Skills["SkillInfo[]"]
    Skills --> Views["TUI Views"]
    Skills --> Formatter["CLI Formatter"]
    Views <--> KB["Keyboard Events"]
    KB --> State["State Machine"]
    State --> Views
    State --> Uninstaller
    State --> Auditor
    Uninstaller --> FS["Filesystem Mutations"]
    FS --> Scanner
```

## State Management

Application state lives in React hooks inside the root component in
`src/index.tsx` (`useState`, with `filteredSkills` derived via `useMemo`):

- `allSkills` / `filteredSkills` — current skill data
- `scope` / `sort` / `searchQuery` — filter state
- `view` — the active overlay (`ViewState`: `dashboard`, `detail`, `confirm`,
  `help`, `config`, `audit`, `link`; the `audit` state renders `duplicates.tsx`)

State transitions are driven by keyboard events (`useInput`) and propagated to
views via props and callback setters.

## Duplicate Detection (`src/auditor.ts`)

Two independent rules identify duplicates:

1. **Same directory name** across different locations (e.g., `my-skill` in both `~/.claude/skills` and `~/.codex/skills`)
2. **Same frontmatter name** but different directory names (e.g., two skills both named "Code Review" in frontmatter)

When removing duplicates, instances are ranked deterministically:

1. Global scope preferred over project scope
2. Then by provider label alphabetically
3. Then by path alphabetically

## Uninstall Process (`src/uninstaller.ts`)

The uninstaller builds a removal plan that covers:

1. **Skill directory** — the skill folder itself (handles symlinks)
2. **Rule files** — tool-specific rule files (project scope only):
   - `.cursor/rules/{skillName}.mdc`
   - `.windsurf/rules/{skillName}.md`
   - `.github/instructions/{skillName}.instructions.md`
3. **AGENTS.md blocks** — removes block markers from AGENTS.md files, supporting multiple legacy formats

## Library Uninstall Process (`src/library-uninstall.ts`)

`asm uninstall <library-entry-name> --library` is the symmetric counterpart of
`asm install --library`: it removes exactly one library original under
`<config>/library/skills/<entry>` and then its `library-lock.json` entry. There
is deliberately no `asm library remove` alias.

The flow is:

1. **Reject incompatible flags** — `--tool`/`-p`, `--scope`/`-s`, `--all`,
   `--force`, and `--machine` (use `--json` instead).
2. **Resolve exactly one entry** — by the library directory key (the lock key),
   falling back to an exact, unique frontmatter name. Matching is never fuzzy,
   partial, or substring; an ambiguous name is an error.
3. **Validate the managed path** — the target must stay inside
   `getLibrarySkillsDir()`, match the lock entry key, and not be the local
   source directory of a `local:` entry.
4. **Scan references** — every configured provider's global skill folder
   (including disabled providers) and the current project's skill folder, for
   symlinks whose target is the library original. An unreadable location blocks
   removal rather than being reported as "no references".
5. **Show the mandatory side-effect notice and the scope actually checked.**
6. **Confirm** — `-y` skips only this prompt; it never skips steps 4–5.
7. **Remove the directory, then the lock entry** — that order, so an interrupted
   run leaves a recoverable stale lock entry rather than an untracked directory.

A stale lock entry (directory already missing) can be cleaned up after the
check. A library directory with no lock entry is never deleted. A partial
failure exits non-zero and reports what remains (directory and/or lock entry).
The command does not touch provider installs, same-name independent provider
copies, or the local source directory of a `local:` entry. `asm deactivate
<skill> -p <tool> -s <scope>` is a different operation: it removes one
activation symlink and keeps the library original. `--json` returns the warnings
and the checked scope.

> **Warning:** asm keeps no project or activation registry. The check covers
> only the global skill folders of every configured provider (including disabled
> providers) and the current project's skill folders. Other projects are NOT
> checked. Deleting a library original can break activation links in other
> projects, which will then be unable to load the skill. A clean check is NOT
> proof that the skill is unused everywhere. There is no cascade delete, no
> force override, no whole-disk scan, and no activation/project registry in this
> change.
