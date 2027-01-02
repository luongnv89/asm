# Evaluation Providers

`asm eval` evaluates a skill against a quality rubric and returns a score, verdict, and structured findings. The `quality` score is a **static rubric** over the SKILL.md text and the files beside it, **not a behavioural test**: no prompt is run, and keyword cues earn the testability points. Behind the command is a **provider framework** that plugs different evaluators into the same `EvalResult` shape — static linters today, domain-specific evaluators in the future, all speaking the same contract.

This doc covers:

- How providers work and why they're versioned on two axes
- How `asm eval` selects providers
- A checklist for adding a new provider

## How providers work

Every provider implements the [`EvalProvider`](../src/eval/types.ts) contract:

```ts
export interface EvalProvider {
  id: string; // e.g. "quality"
  version: string; // semver — bumps freely
  schemaVersion: number; // integer — only on structural breaks
  description: string;
  requires?: string[];
  externalRequires?: ExternalRequirement;
  applicable(ctx, opts): Promise<ApplicableResult>;
  run(ctx, opts): Promise<EvalResult>;
}
```

The runner in `src/eval/runner.ts` owns three cross-cutting concerns so providers don't have to: **timing** (`startedAt` + `durationMs`), **error normalization** (thrown errors become error-shaped `EvalResult` values), and **timeout enforcement** (both hard timeouts and external `AbortSignal`s).

### Provider resolution

Providers register into a shared registry (`src/eval/registry.ts`) keyed by `id` with an array of versions per id:

```ts
import { register, resolve } from "src/eval/registry";

register(qualityProviderV1); // quality@1.0.0

// Semver-range resolution — picks the highest version in range.
const p = resolve("quality", "^1.0.0");
```

Supported range shapes:

- `*` or `x` — any version
- `X.Y.Z` — exact match (including pre-release)
- `^X.Y.Z` — same major (or minor, when major is 0)
- `~X.Y.Z` — same major.minor

### Two version axes

Providers carry **two** version numbers, and the distinction matters when you plan upgrades:

| Axis            | Meaning                                                     | Bump when                                 |
| --------------- | ----------------------------------------------------------- | ----------------------------------------- |
| `version`       | Provider semver. Participates in `resolve("id", "^1.0.0")`. | You release a new provider build.         |
| `schemaVersion` | Shape version of the `EvalResult` payload.                  | You structurally change the result shape. |

In practice, `schemaVersion` barely moves — once a provider ships v1 with its result shape, downstream parsers lock in. `version` bumps freely across feature/fix releases. Tools that consume `EvalResult` JSON output should key parsers off `schemaVersion`, not `version`.

## Listing registered providers

```bash
asm eval-providers list
```

Shows id, version, schemaVersion, description, and any `requires` tags. `--json` emits a machine-readable array of the same records.

## Provider selection

`asm eval` is zero-config: it runs every registered provider whose
`applicable()` check passes (`src/commands/eval.ts`). No config file or CLI
flag selects or pins a subset.

Version _resolution_ still lives in the registry — `resolve(id, semverRange)`
returns the highest registered version matching a range
(`src/eval/registry.ts:200`) — so multiple versions of a provider can coexist
and programmatic consumers can ask for a range.

### License category (`quality` provider)

The `license` category (`scoreLicense` in `src/evaluator-scorers-policy.ts`)
scores the frontmatter `license:` declaration against a licence file.

- **Licence file names** (`isLicenseFileName`, matched in any case):
  `LICENSE`, `LICENSE.md`, `LICENSE.txt`, `COPYING`, `COPYING.md`,
  `COPYING.txt`.
- **Own file:** one of those names in the skill folder.
- **Inherited file:** when the skill has no file of its own, the nearest one
  in a parent directory up to a bound:
  - Inside a git repo, the bound is the skill's git root (the clone root for
    remote targets).
  - With no `.git` anywhere above the skill (a ZIP download, a `git archive`
    export, a vendored copy), the bound is the folder that holds the nearest
    ancestor folder named `skills`. For `repo/skills/s1` or
    `repo/skills/cat/s1` that is `repo/`. A skill with no `skills` ancestor
    inherits nothing ([#856](https://github.com/luongnv89/asm/issues/856)).
  - The folder name must be exactly `skills`, lowercase, as written in the
    path you pass, so `repo/Skills/s1` or `repo/SKILLS/s1` gets no
    collection credit.
  - The bound follows the path as given, not where a symlink points: a skill
    linked into `~/.agents/skills` is bounded by `~/.agents`.
  - If a folder above the skill cannot be listed, the search for `.git`
    stops there. The collection bound still applies when it lies below that
    folder, and the finding then says `no git repository found`.

  The search never goes above the bound. An inherited file must be a regular
  file inside the bound. Symlinks are resolved, and the target must also stay
  inside the bound. A `LICENSE` directory, a broken symlink, or a symlink to
  a file outside the bound does not count.

  An installed copy has neither the checkout nor the collection above it, so
  `asm install` and `asm update` carry the file this search credits into a
  skill that has none (#1014): the install calls `searchInheritedLicense`
  (the core of `findInheritedLicenseFile`) on the skill path as named and
  reads that one file, so the installed copy scores as the source does,
  through `LICENSE file present at skill root.` The carried file is the file
  eval credits, or nothing: the install refuses a file over 512 KiB or a
  licence-named link to a file that is not a licence (such as `.env`),
  reports the refusal in `--json` (`licenseNotCarried`), and never carries
  another file instead; that installed copy scores 5/10 where the source
  scores 10/10.

- **Private licence:** a `license:` value that is not an SPDX identifier but
  marks the skill as private. The accepted forms, in any case, are: a value
  starting with `Proprietary` (e.g. `Proprietary-1.0`), exactly `UNLICENSED`
  (npm's convention), a value starting with `private`, `SEE LICENSE IN <file>`
  (or `SEE LICENCE IN <file>`), and any value containing "All rights
  reserved". The SPDX `Unlicense` (public domain) is not private.
- **SPDX license expressions** (`parseSpdxExpression`, per
  [SPDX 2.3 Annex D](https://spdx.github.io/spdx-spec/v2.3/SPDX-license-expressions/)):
  `OR`, `AND`, `WITH <exception>`, parentheses, the `+` suffix (no space
  before it), and `LicenseRef-…` / `DocumentRef-…:LicenseRef-…`, with
  precedence `+`, `WITH`, `AND`, `OR`. Licence identifiers and exceptions
  match in any case. The `LicenseRef-` and `DocumentRef-` prefixes are matched
  case-sensitively, so `licenseref-acme` is not recognised. Annex D.2 says
  operators should be matched case-sensitively, and asm requires upper-case
  `AND`, `OR`, `WITH`: `MIT or Apache-2.0` is not recognised, and prose like
  "Proprietary and confidential" is not read as an expression. Parentheses
  nested more than 64 deep are not recognised either (score 2).
  An expression scores as SPDX when every identifier is recognised. A
  `LicenseRef-` also counts, but its text belongs in the licence file. An
  unknown identifier (`MIT OR Foo-1.0`), an unknown exception, or invalid
  syntax (`MIT OR`) scores 2, and the finding names the identifier or the
  syntax error. Unknown ids and exceptions are reported as not in asm's list
  of recognised SPDX identifiers or exceptions; asm ships a curated subset of
  the SPDX lists.
- **Recognised exceptions:** `LLVM-exception`, `Classpath-exception-2.0`,
  `GCC-exception-3.1`, `Autoconf-exception-3.0`, `Bison-exception-2.2` (from
  the SPDX License Exceptions List). Any other exception is not recognised.
- **Deprecated ids:** `GPL-2.0`, `GPL-3.0`, `LGPL-2.1`, `LGPL-3.0` and
  `AGPL-3.0` are still on the SPDX License List, so they are recognised and
  `GPL-2.0+` is valid. A suggestion names the current form: `-or-later` for
  `GPL-2.0+`, `-only` / `-or-later` for a bare `GPL-2.0`.
- **SPDX mixed with private terms** (`Apache-2.0 OR Proprietary`): the SPDX
  rule applies, 10 with a licence file and 5 without. The SPDX terms need the
  licence text, and a private alternative must not raise the no-file score
  above what the open licence earns alone. Strictly, `Proprietary` is neither
  an SPDX id nor a `LicenseRef-`, so the expression is not valid SPDX as
  written; the finding says so, points to `LicenseRef-Proprietary`, and says
  `SPDX licence rule applied`. The private rule (#771) applies only when the value names no
  SPDX identifier or `LicenseRef-`, or does not parse as an expression. So
  "PROPRIETARY AND CONFIDENTIAL" and "All rights reserved" stay private.
- **`asm eval --fix`:** it scores licences the same way as plain `asm eval`,
  with the skill folder's entries and the inherited file, so `--fix
--dry-run` and plain eval agree.

| Score | Position                                                                                                                                                         |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 10    | SPDX (identifier or expression) or private licence declared, plus a licence file (own or inherited from the repo)                                                |
| 8     | Private licence declared (`Proprietary`, `UNLICENSED`, `SEE LICENSE IN <file>`, `private`, "All rights reserved"), no licence file                               |
| 5     | SPDX licence declared, no licence file anywhere                                                                                                                  |
| 2     | A licence declared that is neither SPDX nor private, an expression with an unknown id or exception or invalid syntax, or a licence file with no `license:` field |
| 0     | No licence declared (an inherited repo LICENSE alone does not count)                                                                                             |

The findings name the case that applied: `LICENSE file present at skill root.`,
`LICENSE inherited from the enclosing repository (…).`,
`LICENSE inherited from the skill collection folder (…; no git repository).`
(`…; no git repository found` when a folder above could not be listed),
`Private licence declared: …`, `… (valid SPDX license expression, every
identifier recognised).`, or `… mixes SPDX terms with private terms (…), so it is not valid SPDX as
written (use LicenseRef-… …) — SPDX licence rule applied: …`.

### Output modes

| Mode       | Flag        | Use case                             |
| ---------- | ----------- | ------------------------------------ |
| Human      | _(default)_ | Terminal reading; colors by default  |
| JSON       | `--json`    | Ad-hoc scripting                     |
| Machine v1 | `--machine` | CI pipelines; stable envelope schema |

### Testability (`quality` provider)

Testability awards up to 5 points for verification cues (1 for one, 3 for two or three, 5 for four or more), 2 for edge cases or limitations, and 3 for describing the expected result. An output example counts as a cue even if it uses different wording. The 3 points are awarded once for any of these:

- `Expected output`, `Expected result` or `Expected response`, or a sample following a label such as `Expected:`, `Expected for a 30 s video:`, `Example output:` or an `Output` heading. After a heading or standalone label, show a filename, literal value or fenced example. Plain instructions and placeholders such as `TODO` do not qualify as samples. Labels inside unrelated code fences do not start examples.
- An `## Acceptance criteria` section or subsection with a filename or measurement, for example `clip.mp4` under 5 MB.
- A non-blank `expected_output` string in a case in the selected `evals.json` below, including a docs folder. This applies when evaluating a folder or file. A content-only evaluation has no access to those cases.

The finding identifies the evidence. No case is executed.

### Report-only fields (`quality` provider)

These change no score, grade or gate:

- **Static rubric label.** Every human report prints `static rubric — not a behavioural test` under `Overall score:`.
- **Eval case counts** (`evalCases` in `--json`). `asm eval` counts the cases in the skill's `evals.json` (the [skill-creator schema](../skills/skill-creator/references/schemas.md)), looked for in this order, the first that exists winning:

  1. `<skill>/evals/evals.json`, inside the skill folder (`location: "skill"`);
  2. `evals/evals.json` in the skill's docs folder, chosen as skill-creator's `scripts/docs_folder.py` chooses it:
     - `<parent of parent>/meta/<name>/` when it is a folder (`location: "meta"`, the `skills/<name>` or `extras/<name>` next to `meta/<name>` layout). As in `docs_folder.py`'s `Path.is_dir()`, a linked `meta/` or `meta/<name>/` counts for this choice; asm then reports it as a link (`notRead: "../../meta/<name> is a link"`) and never reads through it;
     - otherwise `<parent>/<name>-docs/`, where `<parent>` holds the skill folder and `<name>` is the skill folder's name (`location: "docs"`, the skill-creator layout);
     - none when the skill folder is its git repository's top level: its docs folder is the folder itself, so only location 1 is looked at. skill-creator asks `git rev-parse --show-toplevel`; asm spawns nothing and counts `.git` only as a folder holding a regular `HEAD`, or as a gitfile (a worktree or submodule). A stray or empty `.git` folder, or a link, does not count. The two differ in two cases: a `.git` file whose `gitdir:` names no repository (skill-creator uses the docs folder; asm looks only in the skill folder) and a `.git` link to a real git folder (skill-creator uses the skill folder; asm reads the docs folder).

  asm reads at most this one outside location and never falls through to the other one. When the other one also holds an `evals/evals.json` (reached through real folders), it is named in `evalCases.ignored` and in the report line (`…; ../my-skill-docs/evals/evals.json was not read: it is not this skill's docs folder`), and never read. skill-creator's extra "collection `meta/`" check only picks a folder that does not exist yet, so it changes nothing here.

  `<name>` and the parents come from the skill folder's real path, so a linked install (`asm link`) finds the docs beside its real folder. The result is `{ "location": "docs", "file": "../my-skill-docs/evals/evals.json", "count": 5, "negativeTrigger": 1, "routing": 2, "filesCovered": 3, "filesTotal": 7 }`, `file` being relative to the skill folder. For a linked skill, where the path given is not the skill's real folder, `file` (and `searched`, `ignored`) is the file's absolute real path instead, with control bytes stripped, so it never names a different file beside the link. With no file it is all `0` with `searched` listing the paths looked at, and the report names them. A file that is not valid JSON, is not `{ "evals": [ {…}, … ] }`, has a wrongly typed `expected_loads` (not an object, `skill` neither a string nor `null`, `files` or `avoid` not a list of strings), is over 512 KiB, or is a link (out of the folder, or anywhere on an outside path), a FIFO, a socket or a device is `"unreadable": true` with every count `0`, never a partial count; `notRead` says why a file was not opened. This holds for location 1 too: an `evals/evals.json` in the skill folder that is a FIFO, socket or device is not opened. The first location that exists wins even when it is not read, so a link or FIFO there never makes the outside location count. The outside location is the one documented exception to the [symlink rule](security/symlink-rule.md#eval-cases-beside-the-skill-folder); for a `github:` source and the index build it is read only inside the clone. Paths in `expected_loads.files` always resolve against the **skill** folder, wherever the `evals.json` was found. The testability category gets a matching finding (`Static text cues only; …`) and the human report an `Eval cases:` line. A direct `SKILL.md` target (`asm eval <skill>/SKILL.md`) is read from its own folder, so it reports the same `evalCases`, warnings and file checks as the folder.

- **Routing coverage** (`evalCases.routing`, `filesCovered`, `filesTotal`). `routing` counts the cases that declare the optional `expected_loads` (the skill that should fire and the files it should load, [schema](../skills/skill-creator/references/schemas.md)). `filesTotal` counts the folder's on-demand files: files under `references/`, `scripts/`, `templates/` or `assets/`, excluding `evals/`, licence files, `__init__.py`, `__pycache__` and dotfiles (the same set the skill-best-practice `uncited-on-demand-file` check uses). `filesCovered` counts the distinct ones named by at least one case's `expected_loads.files`. Both are `0` when `routing` is `0`. When `routing` is above `0` the human report adds `routing cases: N · on-demand files with a routing case: X of Y (advisory, not scored)` under `Eval cases:`.
- **Warnings** (`warnings` in `--json` and `--machine`, a `Warnings (N):` block in text). Each is `{ code, message, file?, line? }`; the field is absent from `--json` when there are none and `[]` in `--machine`. Codes:

| Code                    | When                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `missing-expected-load` | An `expected_loads.files` path in the skill's `evals.json` is not in the skill folder, or points outside it (an absolute or drive path, a `..` that leaves the folder, or a path through a symlink out of it). One warning per distinct path, up to 20, then one warning that counts the rest; the path is printed with control bytes stripped and cut to 120 characters.                                              |
| `ships-mcp-config`      | The skill ships an MCP server: one warning per server, from the detector `asm audit security` uses, over the same confined walk (hidden folders such as `.claude-plugin` included). A server preloads its tool definitions into every call; prefer a script that calls the tool. An MCP config or manifest asm did not read (a link out, a path outside the folder, invalid JSON, over the size cap) is a warning too. |

## Checklist: add a new provider

Follow these steps when wiring a new evaluator into the framework.

### 1. Create the provider module

Scaffold under `src/eval/providers/<id>/v<N>/`:

```
src/eval/providers/myprovider/v1/
├── index.ts        // exports myProviderV1: EvalProvider
├── index.test.ts   // adapter unit tests
└── (optional) adapter.ts, spawn.ts, fixtures/
```

Export a constant named `<id>ProviderV<N>` implementing `EvalProvider`. Keep every external dependency (network, subprocess, filesystem writes) behind an injectable seam so tests can run without them.

### 2. Implement `applicable()` cheaply

Return `{ ok: false, reason }` with an actionable message when the provider can't run (missing binary, wrong version). `applicable()` runs synchronously-fast — no LLM calls, no long IO.

### 3. Implement `run()` against the contract

- Return `score` in `[0..100]`, not whatever scale your underlying tool uses.
- Set `passed` per your provider's threshold semantics.
- A report-only provider sets `advisory: true` on the provider object (see [Advisory providers](#advisory-providers)).
- Emit at least one category (`"overall"` is fine for providers without a breakdown).
- Leave `startedAt`/`durationMs` as placeholders — the runner stamps them.
- Put raw tool output in `raw` so downstream consumers can reach the full payload.
- Don't catch your own errors. The runner wraps them into error-shaped results.

### 4. Register the provider

Edit [`src/eval/providers/index.ts`](../src/eval/providers/index.ts):

```ts
import { register } from "../registry";
import { myProviderV1 } from "./myprovider/v1";

export function registerBuiltins(): void {
  // ...existing...
  register(myProviderV1);
}
```

Providers register unconditionally. Environment checks (binary present, API key exported) belong in `applicable()`, not at registration time — `asm eval-providers list` must be deterministic across machines.

### 5. Add tests and docs

- Unit tests co-located at `index.test.ts`.
- An integration test in `src/cli-eval.test.ts` (if the provider needs CLI plumbing).
- A short paragraph in `docs/eval-providers.md` and an entry in `docs/ARCHITECTURE.md`.

## Advisory providers

A provider with `advisory: true` only reports. `asm eval` runs it and shows its
findings, but:

- it never moves the quality score or any quality category, and never feeds
  Gate 2 (`--min-score` / `--min-category`): both read only the `quality`
  report;
- it always returns `passed: true`;
- the ingester leaves it out of the committed skill index (`evalSummaries`),
  so `npm run preindex` never writes it (`src/ingester.ts`);
- the human report prints `<id>@<version>:  advisory  N warnings` instead of
  a score and a pass/fail verdict, then each finding as
  `⚠ [<code>] <message>` followed by its evidence lines
  (`step N (line L): <what is missing>`);
- `--json` and `--machine` keep the provider's usual fields and add
  `advisory: true`; each finding carries its `code` and an optional
  `evidence` array of `{ step?, line?, missing }` (`line` is 1-based in
  `SKILL.md`, frontmatter included).

The runner stamps `advisory` from the provider, on error results too, so a
provider cannot claim or drop it from `run()`.

### `procedure` (advisory)

`src/eval/providers/procedure/v1/` lints a skill's procedure. Every check is
gated on finding one: a heading (other than the document's title H1) whose
text has the word step(s), workflow(s), procedure(s), instruction(s),
process(es) or phase(s), or `Step N` headings. A knowledge skill with no such
heading gets no checks and no warnings.

The steps are the `Step N` headings when there are any, otherwise the
top-level `1.` / `1)` items under a procedural heading. Lines inside
backtick (` ``` `) or tilde (`~~~`) fences never count, as steps, headings or table rows.

| Code                   | Warns when                                                                                                                                                                                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `steps-numbered`       | The procedure has fewer than 3 numbered steps.                                                                                                                                                                                                                                  |
| `step-verification`    | Fewer than half the steps say how to check they worked (verify, confirm, check, expect, should see, exit code, …). Evidence: each step with no check.                                                                                                                           |
| `step-command-check`   | Only when the skill has a shell fence (`bash`, `sh`, `zsh`, `console`, …) or `allowed-tools` names `Bash`: fewer than half the steps run a concrete command (a fence or an inline `cmd arg` span) and check its result. Evidence: per step, the missing piece.                  |
| `error-recovery-table` | No heading matching error, failure, troubleshoot, recover or pitfall is followed by a table of 2 or more rows (header and separator not counted).                                                                                                                               |
| `retry-only-recovery`  | Such a table exists, but every fix cell only says retry, try again, re-run or the like. The fix column is the first header cell naming a fix (fix, solution, resolution, action, what to do, …), else the last column. Reported instead of `error-recovery-table`, not with it. |

The provider's `score` is the share of the checks that applied and passed (100
when none applied); it is informational only.

### `portability` (advisory)

`src/eval/providers/portability/v1/` flags habits that break a skill when two
sessions run it at once or it leaves the author's machine. It reads `SKILL.md`
(code fences included) and every shell (`.sh`, `.bash`, `.zsh`, `.ksh`) and
Python (`.py`) file in the skill folder, through the same confined walk as the
quality scorers; other files are not read.

| Code                      | Warns when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `shared-temp-file`        | A `/tmp/<name>` path has a fixed name. Not when the name holds `$` (`$$`, `$RANDOM`, `$VAR`, `${VAR}`, `$(…)`), `%`, a `<…>` / `{…}` placeholder, a glob, `XXX` or `...`, or when the line runs `mktemp` or uses `tempfile`. `$TMPDIR/…`, `/var/tmp` and URLs are not matched.                                                                                                                                                                                                                                                 |
| `machine-specific-path`   | A path sits under one user's home directory: `/home/<u>/`, `/Users/<u>/`, `C:\Users\<u>\` (also `C:\\Users\\` and `C:/Users/`). Not when `<u>` is `me`, `user`, `username`, `you`, `runner` or `linuxbrew` (any case), a placeholder (`$USER`, `${USER}`, `%USERNAME%`, `<user>`, `{user}`, `...`) or an all-caps name such as `YOUR_NAME`.                                                                                                                                                                                    |
| `polling-without-timeout` | Scripts only: a `while true` / `while :` (shell) or `while True:` / `while 1:` (Python) loop sleeps and nothing stops it. A bound is a counter update, or a timeout, deadline, elapsed-time (`SECONDS`, `date +%s`, `time.monotonic()`, …) or attempt-limit word on a line that tests or exits (`if`, `[`, `((`, `&&`, `break`, `exit`, `raise`, a comparison). A timeout on one call (`curl --max-time 5`, `timeout 10 cmd`, `timeout=10`) and a `break` on success are not bounds. Applies only when the skill has a script. |

Each finding's evidence names the place: `line` for a hit in `SKILL.md`, and
`<file>:<line>:` at the start of `missing` for a hit in a script. A path or
file name is printed as the author wrote it, with control bytes escaped at
render like every other author string. The `score` is the share of the checks
that applied and passed; it is informational only.

## Routing versus lift: `asm eval trace`

A skill can fail in two separate ways, and they are measured in two separate places:

- **Routing**: did the agent load the right skill (and leave it alone when it should), open the files the skill routes to, and stay on the skill's path instead of working around it? That is visible in what one run did, so `asm eval trace` reads it from a local agent transcript.
- **Lift**: does loading the skill make the output better than not loading it? That needs paired runs with and without the skill, graded against expectations, and is measured by skill-creator's eval loop (the `evals/evals.json` cases run with and without the skill, then graded and benchmarked). `asm eval trace` does not measure lift, and neither does the static `quality` score.

```bash
asm eval trace ~/.claude/projects/<dir>/<session>.jsonl
asm eval trace session.jsonl --json
asm eval trace session.jsonl --case skills/pdf-tools/evals/evals.json#3
asm eval trace session.jsonl --case skills/pdf-tools-docs/evals/evals.json#3
asm eval trace session.jsonl --case meta/pdf-tools/evals/evals.json#3
asm eval trace session.jsonl --case cases.json#neg --skill pdf-tools
```

**Report.** From one transcript: the skills loaded and how often, the files read inside each loaded skill's folder (folder-relative), tool calls and tool errors per tool, turns, tokens (input, output, cache write, cache read) and duration. `--json` carries the same fields (`turns`, `durationMs`, `startedAt`, `endedAt`, `tokens`, `toolCalls`, `skills`). `--skill <name>` reports only that skill, listed with `loads: 0` when it never loaded.

**Grading (`--case <evals.json>#<id>`).** The case's `expected_loads` ([schema](../skills/skill-creator/references/schemas.md)) gives one PASS/FAIL line per constraint, never one number:

| `expected_loads`                 | Lines                                                                                                                                                                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `skill: "<name>"`                | the skill was loaded; no other skill was loaded                                                                                                                                                                                            |
| `skill: null` (negative trigger) | the case's skill was not loaded. Its skill is `--skill`, else the file's `skill_name`, else the path's layout (`<skill>/evals/`, `<name>-docs/evals/` or `meta/<name>/evals/`); with none of them the command stops and asks for `--skill` |
| `files: [...]`                   | each file was read inside the skill's folder, one line per file                                                                                                                                                                            |
| `avoid: [...]`                   | no tool call ran a command containing the fragment, one line per fragment (with how many did). The fragments come only from the case; none is built in                                                                                     |

A constraint the case leaves out prints no line, and a case without `expected_loads` is an error. Token cost, turns and duration count only on passing runs, because a run that skipped the work looks cheap: when any line fails, the report says so. Every line is advisory: a failed constraint does not change the exit code, the quality score, Gate 2 (`--min-score` / `--min-category`) or the committed index.

**How a Claude Code transcript is read.**

- Only `user` and `assistant` lines count. Other line types (request logs, attachments, snapshots) are skipped, so a tool call copied into a request log is not counted twice. Subagent (`isSidechain`) lines are part of the run and count.
- A skill load is a `Skill` tool call (`input.skill`), or the "Base directory for this skill:" line Claude Code adds when a skill loads, which also names the skill's folder. A marker with no `Skill` call before it is a skill started by a slash command, named after its folder. A `Skill` call whose result is an error (unknown skill, permission denied) is not a load; it still counts as a tool call with an error. Without a marker, the folder is taken from a read path that contains `skills/<name>/`.
- A skill name with a plugin namespace (`plugin:pdf-tools`) matches the bare name (`pdf-tools`); two namespaced names must match exactly.
- Files read are `Read` calls whose path is inside a loaded skill's folder.
- A tool error is a `tool_result` with `is_error: true`.
- One streamed response is written as several lines that repeat its `message.id` and `usage`, so turns (model responses) and tokens count once per message id.
- Duration runs from the first to the last timestamp on those lines.

**Safety.** The command prints only counts, tool names, skill names and file paths, with control characters stripped (escaped in `--json`): never prompts, tool output, file contents or commands. An `avoid` fragment is matched in memory and only the fragment and a count are shown. It reads only the files named: the transcript up to 64 MiB and the eval file up to 512 KiB, each a regular file, and never through a symlink that leaves its folder. Every line is parsed before anything prints, so a line that is not JSON, a record that is not shaped like the format, or a file no reader recognises exits `1` with a message naming the line, and no partial report. Invalid arguments exit `2`. Nothing is written, and there is no network access and no model call. A local skill folder named `trace` is evaluated as `asm eval ./trace`.

**Other agents.** Each format is a `TranscriptAdapter` (`src/eval/trace/types.ts`): `detect(records)` recognises it from structure alone and `parse(records)` returns the counts, or throws on the first malformed record. Claude Code is the only adapter today; a new one is added to `TRANSCRIPT_ADAPTERS` in `src/eval/trace/trace.ts`.

## See also

- [`src/eval/types.ts`](../src/eval/types.ts) — contract definitions
- [`src/eval/registry.ts`](../src/eval/registry.ts) — semver range matching
- [`src/eval/runner.ts`](../src/eval/runner.ts) — timing + error normalization
- [`src/eval/trace/`](../src/eval/trace/) — `asm eval trace` reader, adapters and grader
- [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md) — `src/eval/` module overview
