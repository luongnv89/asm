<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo/logo-full.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/logo/logo-black.svg" />
    <img src="assets/logo/logo-full.svg" alt="asm" width="340" />
  </picture>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/agent-skill-manager"><img src="https://img.shields.io/npm/v/agent-skill-manager.svg" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/agent-skill-manager"><img src="https://img.shields.io/npm/dm/agent-skill-manager.svg" alt="npm downloads" /></a>
  <a href="https://github.com/luongnv89/asm/stargazers"><img src="https://img.shields.io/github/stars/luongnv89/asm.svg?style=social" alt="GitHub stars" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green.svg" alt="MIT License" /></a>
  <a href="https://github.com/luongnv89/asm/actions"><img src="https://github.com/luongnv89/asm/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/Node.js-%E2%89%A5%2022-339933.svg" alt="Node.js" /></a>
</p>

# CLI to install and manage agent skills

**agent-skill-manager** (`asm`) is a scriptable CLI built for AI agents and automation — install, search, audit, and organize skills across Claude Code, Codex, Cursor, and 18 more tools. Every command supports `--json` and `--yes` for non-interactive use. An optional TUI (`asm`) is available for local browsing.

[**Get Started**](#getting-started) · [**Browse 6,000+ skills**](https://luongnv.com/asm/#/skills) · [**Full docs**](#documentation)

## Problems `asm` solves

| Pain                      | Without `asm`                                                                                                           | With `asm`                                                                 |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Scattered installs        | Same skill copied into `~/.claude/skills/`, `~/.codex/skills/`, `~/.cursor/rules/` — different versions, no single view | One `asm list` across all 21 providers and scopes                          |
| No inventory              | `ls` through hidden dirs; no idea what is installed, duplicated, or outdated                                            | `asm search`, `asm inspect`, `asm stats`, `asm audit`                      |
| Invisible context cost    | Every installed skill's description is resident in the agent's prompt on every message, whether or not it ever fires    | `asm stats --tokens`, `asm audit residency`                                |
| Install just to read once | Installing is the only way to get a skill in front of an agent — and it stays resident forever afterwards               | `asm get <skill>` prints the body and installs nothing                     |
| Risky manual installs     | Clone repos, copy folders, hope `SKILL.md` is valid                                                                     | `asm install` validates frontmatter, scans security, pins registry commits |
| Agent-unfriendly output   | Human-only copy-paste workflows                                                                                         | Structured JSON via `--json`; skip prompts with `--yes`                    |
| New agent, new chore      | Every tool adds another skill directory to track                                                                        | Add or disable providers in one config file                                |

## At a glance

|                     |                                                                                |
| ------------------- | ------------------------------------------------------------------------------ |
| **Catalog**         | 7,298 skills from 88 repos — [browse online](https://luongnv.com/asm/#/skills) |
| **Providers**       | 21 providers (Agents, Claude Code, Pi, OpenCode, Codex, …)                     |
| **Agent-ready CLI** | `--json`, `--yes`, `--machine` on list, search, install, audit, eval           |
| **Security**        | Pre-install scan for shell exec, network access, credential exposure           |
| **License**         | MIT — no accounts, no telemetry                                                |

## How it works

```mermaid
graph LR
    A[AI agent / script] --> B["asm command --json"]
    B --> C[Discover skill dirs]
    B --> D[Install / audit / search]
    D --> E{Security scan}
    E --> F[Validate SKILL.md]
    F --> G[Agent provider paths]
    H[GitHub / Registry] --> D
```

1. Install `asm` once (npm or curl).
2. Run commands from your agent, shell, or CI — no prompts when you pass `--yes`.
3. Parse JSON output to decide what to install, remove, or audit next.

## Screenshots

<p align="center">
  <img src="assets/screenshots/tui.png" alt="asm TUI — browsing installed skills across providers" width="800" />
  <br/><em>The optional TUI (<code>asm</code> with no args) — filter, inspect, and audit skills across every provider from one dashboard.</em>
</p>

## Features

| Feature                  | What you get                                                         |
| ------------------------ | -------------------------------------------------------------------- |
| Cross-provider inventory | `asm list --json` — every skill, every agent, one response           |
| Local skill tags         | `asm tag add\|remove`; `asm list --tag` / `asm search --tag` (AND)   |
| One-command install      | `asm install github:user/repo` or `asm install skill-name`           |
| Agent-parseable output   | `--json` on list, search, inspect, install, audit                    |
| Duplicate audit          | `asm audit --yes` removes redundant skills non-interactively         |
| Semantic overlap audit   | `asm audit overlap` finds different-name skills doing the same job   |
| Attention budget         | `asm stats --tokens` shows resident vs body token cost per tool      |
| Residency audit          | `asm audit residency` ranks skills to demote out of resident context |
| Reference tier           | `asm get <skill>` delivers a body once, at zero residency            |
| Security scan            | `asm audit security` before install                                  |
| Authoring pipeline       | `asm init`, `asm link`, `asm eval`, `asm publish`                    |
| Bundles                  | `asm bundle install` — curated sets in one pass                      |
| Local library            | `asm install --library` — install once, `asm activate` per provider  |
| Cross-tool linking       | Reinstall or symlink when a skill already exists in another tool     |

## Getting started

Install (npm):

```bash
npm install -g agent-skill-manager
```

List installed skills (JSON for agents):

```bash
asm list --json
```

Install a skill:

```bash
asm install github:anthropics/skills --yes
```

Search installed and catalog skills:

```bash
asm search "code review" --json
```

Catalog rows carry `score`, `grade`, `tokenCount` and `verified` (`token_count` under `--machine`). Equally relevant matches rank by eval score, then token count, then name. `--limit <n>` caps the catalog rows (default 20; `0` also means 20). Without `--available`, catalog rows that match an installed skill by name are removed before the cap; `--available` does not scan installed skills, so it removes nothing and an installed skill can take a row.

Alternative install: `curl -sSL https://raw.githubusercontent.com/luongnv89/asm/main/install.sh | bash`

Node.js 22+ required. git 2.20+ required; git 2.28+ for folder-level `asm outdated` checks (older git falls back to commit comparison, and `asm doctor` warns). Optional TUI: run `asm` with no arguments.

## Common tasks

| Task                          | Command                                          |
| ----------------------------- | ------------------------------------------------ |
| Machine-readable inventory    | `asm list --json`                                |
| Skill metadata for agents     | `asm inspect my-skill --json`                    |
| Non-interactive install       | `asm install code-review -p claude --yes --json` |
| Remove duplicates             | `asm audit --yes`                                |
| Find same-job near-duplicates | `asm audit overlap`                              |
| See your context cost         | `asm stats --tokens`                             |
| Find skills to demote         | `asm audit residency`                            |
| Use a skill without residency | `asm get code-review`                            |
| Scan before install           | `asm audit security github:user/repo`            |
| Scaffold a new skill          | `asm init my-skill -p claude`                    |
| Live dev via symlink          | `asm link ./my-skill -p claude`                  |
| Publish to registry           | `asm publish ./my-skill --yes`                   |
| Install a bundle              | `asm bundle install frontend-dev --yes`          |
| Tag an installed skill        | `asm tag add code-review testing`                |
| Filter inventory by tags      | `asm list --tag cli,testing`                     |
| Push skills over SSH          | `asm sync devbox`                                |

Full command reference, flags, and examples: [CLI Commands](#cli-commands). Catalog UI and bundles: [luongnv.com/asm](https://luongnv.com/asm/) (use **Tags** / `TagFilter`, AND match, `?tag=`).

## Attention budget

Disk is cheap; context is not. Every installed skill's frontmatter
`description` sits in the agent's system prompt on **every message**, whether or
not the skill ever fires. The full `SKILL.md` body only costs anything when the
skill actually fires.

`asm` reports the two separately — token counts are estimates and always render
with a leading `~`:

```bash
asm stats --tokens            # resident vs body tokens, per tool and per scope
asm stats --tokens --json     # same data for scripts and agents
```

```text
  Attention Budget
  ----------------------------------------

  Resident = frontmatter descriptions, paid on every message.
  Bodies   = full SKILL.md, paid only when a skill fires.

  Tool         Skills      Resident  Bodies
  Claude Code      74    ~5k tokens  ~281k tokens
  Codex            10   ~736 tokens  ~76k tokens
  ---------------------------------------------
  Total            84  ~5.7k tokens  ~357k tokens

  By Scope
  global           71  ~4.9k tokens  ~300k tokens
  project          13   ~836 tokens  ~57k tokens

  Heaviest resident descriptions
    claude-api       ~1.2k tokens  (claude, global)
    docx              ~233 tokens  (claude, global)
    pptx              ~217 tokens  (claude, global)
    code-review       ~198 tokens  (claude, global)
    frontend-design   ~176 tokens  (claude, project)
    dataviz           ~164 tokens  (claude, global)
    skill-creator     ~151 tokens  (claude, global)
    xlsx              ~143 tokens  (claude, global)
    pdf               ~138 tokens  (claude, global)
    release-manager   ~129 tokens  (codex, global)

  Median resident cost: ~48 tokens
  Run asm audit residency for demotion advice
```

### Residency audit

`asm audit residency` ranks the installed skills that are not earning their
resident context and pairs each one with a command that works for how that
skill is actually installed. It only reports — nothing is deactivated,
disabled, or removed unless you run one of the suggested commands yourself.

```bash
asm audit residency
asm audit residency --json
```

The advice assumes this demotion ladder:

| Tier                      | `asm` mechanism                            | Residency                    |
| ------------------------- | ------------------------------------------ | ---------------------------- |
| Installed (auto-triggers) | provider directory / `asm activate`        | description resident, always |
| Saved (adapt, no trigger) | `asm install --library`, `asm deactivate`  | none until `asm activate`    |
| Disabled (kept on disk)   | `asm disable` (reverse with `asm enable`)  | none                         |
| Reference (read on use)   | default `asm get` — no retained skill copy | none                         |

Which command a candidate gets depends on how it is installed. `asm deactivate`
only works on a live symlink into the `asm` library, so it is suggested only
there; everything else gets `asm disable`, which is universal and reversible.
The `asm deactivate` path additionally gets `asm get <skill>` as a second
destination: deactivating removes the provider symlink but leaves the library
copy, so the body is still one command away. The `asm disable` path does not,
because disabling renames the canonical `SKILL.md` — for a library-linked skill
that is the library copy itself — leaving nothing for `asm get` to read.
Skills provided by plugin marketplaces are counted in the totals but never
listed as candidates — no `asm` command demotes them.

Two of the signals the report would like to use — trigger collision and
last-used counts — have no data source in `asm` yet. They are listed as
unavailable rather than silently dropped, so the report still works today.

No network calls, accounts, or telemetry are involved: both reports run
entirely against your local filesystem.

### Reference tier: use a skill without installing it

Demoting a skill does not mean losing it. `asm get <skill>` resolves a skill and
writes its `SKILL.md` body to **stdout** — no provider directory, no library
entry, no residency. Default `get` retains no skill copy. With `--path`, it
instead borrows a full directory on disk until you explicitly clean it up.

```bash
asm get code-review                       # body to stdout
asm get code-review > /tmp/SKILL.md       # save it without installing
asm get github:owner/repo:skills/review   # any `asm install` shorthand
asm get code-review --json                # includes optional dependencies and exact content
```

That makes `asm` usable as delivery infrastructure, not only as an installer.
An agent can pull a skill in for a single task and drop it again:

```bash
asm get code-review | your-agent --system-prompt-file -
```

`<skill>` walks a resolution ladder, and the rung that answered is reported as
the `tier` so provenance is always visible:

| Order | Tier        | Resolves                                              |
| ----- | ----------- | ----------------------------------------------------- |
| 1     | `installed` | a skill already installed in one of your agents       |
| 2     | `library`   | a library skill, **including deactivated ones**       |
| 3     | `index`     | an indexed catalog skill, matched by exact name       |
| 4     | `registry`  | the ASM registry — same route as `asm install <name>` |

An explicit `github:owner/repo[#ref][:path]` shorthand, a GitHub URL, or a local
path skips the ladder. A name that matches more than one indexed repo or
registry author is never guessed: `asm get` exits non-zero and lists the
qualified candidates.

The catalog stores metadata, not bodies, so an `index`, `registry` or remote
`asm get` costs a shallow clone into a temp directory, which is deleted before
the command returns. Those fetches run the **same pre-install security scan
`asm install` runs**; the verdict goes to stderr and into `--json` under
`security`. It reports rather than blocks — `asm get` never installs or executes the skill — and
`--audit` prints the full `asm audit security` report for the fetched skill.

Output discipline: stdout carries the body (or, with `--json`, a single JSON
object) and nothing else, so piping and redirecting are safe. Provenance,
progress, and the security verdict go to stderr.

#### Borrow the full skill directory

When a skill needs supporting scripts, templates, references or binary assets:

```bash
borrowed_path="$(asm get --path code-review)"  # also: asm get code-review --path
# Read "$borrowed_path/SKILL.md" and its supporting files after get exits.
asm cleanup "$borrowed_path"                 # caller cleans up when finished
```

Every source tier is **copied**, including local paths, installed skills and
library entries. The original is never changed or deleted. The copy lives under
ASM's config directory in `get-borrows/`, independently of dependency sessions;
the remote staging clone is still deleted before `get` returns. There is no
exit-triggered borrow deletion and no `--keep` requirement. `asm install` remains
the permanent installation workflow.

Plain `--path` stdout is one absolute directory path plus a newline; provenance,
security and cleanup guidance stay on stderr. `--path --json` (or `--machine`)
returns `path`, sorted relative `files`, existing provenance/security fields,
and `cleanup: {command: "asm", args: ["cleanup", path]}` instead of `content`.
Git internals and ASM ownership metadata are omitted from the file list; `.git`
is not copied. Executable modes and binary files are preserved. Installed root
symlinks are resolved before copying; nested symlinks are refused.

`asm cleanup <borrowed-path>` accepts only an exact registered borrow root, not
an original source, parent, child, or symlink alias. Unknown and repeated cleanup
are safe no-ops. Missing or mismatched ownership proof refuses deletion and may
quarantine suspicious replacement content for inspection. Cleanup also supports
`--json` and `--machine`.

### Just-in-time optional dependencies

A skill can declare optional skill dependencies without installing them:

```yaml
dependencies:
  - code-review
  - github:owner/repo:skills/helper
```

Installing the parent does not install this list. The calling agent owns the
run lifecycle: discover the list, acquire only a dependency that the current
branch actually reaches, use the returned `skillMdPath` immediately, and
release the caller-supplied session in its own `finally` or shutdown handler.

```bash
asm deps discover parent-skill --json
asm deps acquire code-review --session run-123 --json
# Read the returned skillMdPath now; no provider catalog rescan is required.
asm deps release --session run-123 --json
```

Acquisition records whether the resolved target existed before the run. Remote
temporary copies live under ASM's config directory and are lease-owned;
installed, library, and explicit local targets are recorded as pre-existing.
Release is idempotent, removes only artifacts with matching ASM ownership
proof, and preserves every pre-existing target.

ASM is a support tool, not a process supervisor: it does not launch the agent,
run its task, or detect arbitrary caller failure. Normal cleanup therefore
belongs in the caller's `finally`/shutdown handling. An uncatchable termination
(for example, power loss or `SIGKILL`) can leave persistent lease state. On a
later invocation, the caller may classify and recover leases older than an
explicit, conservatively chosen cutoff:

```bash
asm deps cleanup --stale-before 2026-09-08T00:00:00Z --dry-run --json
asm deps cleanup --stale-before 2026-09-08T00:00:00Z --json
```

Age is a caller-selected recovery policy, not proof that an agent failed. Pick
a cutoff older than the longest expected live run and inspect `--dry-run`
output first. ASM returns a neutral canonical path and does not promise that a
foreign provider will rescan its skill catalog in the middle of a session.

### Sync skills to another machine

`asm sync <host>` compares this machine's global skills with another machine
you reach over SSH, then installs the ones you pick there.

```
$ asm sync devbox
Comparing this machine with devbox (asm v2.27.0 here, v2.27.0 on devbox)

  Only here (3)
    + code-review  2.10.0
    + comment-audit  1.0.0
    + verify-setup  1.0.0
  Newer here (1)
    ↑ seo-ai-optimizer  1.10.2  (devbox: 1.10.0)
  Newer on devbox (1)
    ↓ skill-creator  2.2.2  (devbox: 2.2.3)
  Only on devbox (2)
      docker-patterns  1.0.0
      my-notes  0.1.0
  Same (41)

Select skills to install on devbox  (space toggles, a toggles all, enter confirms)
> [*] code-review  2.10.0  only here
  [*] comment-audit  1.0.0  only here
  [*] seo-ai-optimizer  1.10.2  newer here (devbox: 1.10.0)
  [ ] skill-creator  2.2.2  older than devbox's 2.2.3
  [*] verify-setup  1.0.0  only here
```

- **Your SSH setup, nothing else.** `<host>` is anything `ssh` accepts: an
  alias from `~/.ssh/config` (with its `User`, `Port`, `IdentityFile`,
  `ProxyJump`), a host name, or `user@host`. asm runs the system `ssh`
  non-interactively (`BatchMode=yes`, `StrictHostKeyChecking=yes`,
  `UpdateHostKeys=no`, a connect timeout); it never asks for, stores or
  generates a password or key, and for `<host>` itself ssh never writes to
  `~/.ssh`. These options win over your `~/.ssh/config`, so a host whose
  key is not kept in `known_hosts` (`StrictHostKeyChecking no` with
  `UserKnownHostsFile /dev/null`, as Vagrant and dev containers set up)
  cannot be synced. They reach `<host>` only: a `ProxyJump` hop follows
  your `~/.ssh/config` alone, so it may prompt or add its key there. If SSH
  would need a prompt (unknown host key, password), the command stops and
  tells you to run `ssh <host>` once first.
- **Compare first.** Every global skill lands in one group: only here, newer
  here, newer on the remote, only on the remote, or the same (by content
  digest; "newer" compares versions, then the latest edit). `--dry-run`
  changes nothing on either machine; `--json` prints the comparison and
  results for scripts (shape in `asm sync --help`).
- **Pick.** In a terminal a checklist ticks "only here" and "newer here".
  Without one, use `--skills a,b` or `--all` (the same default picks) and
  `-y`.
- **Installed by the remote asm.** A skill installed here from GitHub is
  installed there from the same source and ref; any other skill is copied
  over SSH into a temp folder on the remote (removed afterwards) and installed
  from it. Either way the remote's security audit runs and its lockfile
  records the source. Edits made here to a GitHub-installed skill are not
  carried over: the comparison, checklist and confirmation show
  `from github:…` for every such skill, add `edits here are not carried` to
  one whose difference is an edit made here, and do not tick it. Only regular files inside a skill folder are
  copied: a skill with a link leaving its folder, a dangling or looping link,
  a FIFO, socket or device, a folder or file asm cannot read, or more than
  64 MiB of files is reported as not copied, with the reason; `--dry-run`
  names the same refusals. A skill that changed on the remote between the
  comparison and the install is skipped, not replaced.
  Ctrl-C at any point stops the ssh call in flight and removes the remote
  temp folder before exiting. Results are reported per skill: installed,
  skipped or failed with the reason.

asm must already be installed on the remote (`npm install -g
agent-skill-manager`) and recent enough to support `asm export --digest`;
otherwise `asm sync` says so and prints the command. Push only, one host,
global scope.

## FAQ

**Is it free?**
MIT licensed. No accounts or paywalls.

**Is this built for AI agents?**
Yes. Commands return structured JSON (`--json`), accept non-interactive flags (`--yes`, `--machine`), and map to discrete actions an agent can chain — list inventory, search catalog, install, audit, uninstall.

**Which agents are supported?**
21 providers: a generic Agents provider (supported by most harnesses except Claude Code), Claude Code, Pi, OpenCode, Codex, Oh My Pi, Grok CLI, Hermes, OpenClaw, Cursor, GitHub Copilot, Windsurf, Google Antigravity, Gemini CLI, Cline, Roo Code, Continue, Aider, Zed, Augment, and Amp. Disable any via `asm config edit`.

**What about the TUI?**
Run `asm` with no args for an optional local browser. The CLI is the primary interface for scripts, CI, and agent tool calls.

**Private repos?**
`asm install github:user/repo --transport ssh --yes`

**SKILL.md format?**
A directory with `SKILL.md` (YAML frontmatter + markdown body). Run `asm init my-skill` to scaffold one.

## Get started

```bash
npm install -g agent-skill-manager
```

```bash
asm list --json
```

[**Browse catalog**](https://luongnv.com/asm/#/skills) · [**Documentation**](#documentation) · [**Contributing**](CONTRIBUTING.md) · MIT Licensed

---

<details>
<summary><strong>Build, test, and ship skills</strong></summary>

### Scaffold

```bash
asm init my-skill
```

```bash
asm init my-skill -p claude
```

```bash
asm init my-skill --path ./skills
```

### Develop with live reload

```bash
asm link ./my-skill -p claude
```

```bash
asm link ./skill-a ./skill-b ./skill-c -p claude
```

```bash
asm link ./my-skills-folder -p claude
```

```bash
asm link ./my-skill --name my-alias -p claude --force
```

### Audit and inspect

```bash
asm audit security my-skill
```

```bash
asm audit security ./path/to/my-skill
```

```bash
asm audit security ./skills/   # every skill in a collection folder
```

A local target starts with `./`, `../`, `/` or `~`, or is an existing path that contains `/`; a bare name always means an installed skill. Every scan of a skill's files (audit, `get --audit`, install and get previews, update, publish) stays inside the skill folder: a symlink out of it is a critical finding that is never read, and it makes the verdict at least WARNING. `asm eval` also never reads such a link, but it has no verdict: the link is reported and changes no score (see the eval section below). See [docs/security/symlink-rule.md](docs/security/symlink-rule.md).

A skill is never rated `safe` or `caution` when part of it was not read. The audit names that part under **Content not read** (`unreadContent` in `--json`, `unread_content` in `--machine`) with its size or file count, and the verdict is at least `warning`, so `asm update` needs `--yes` and `asm publish` needs `--force`. It covers `node_modules` and nested `.git` folders (never scanned), files over 512 KB, archives, executables and any other file that is not plain text, whatever its name (one without a known binary extension is also scanned as text; text with a NUL byte and UTF-16 text count as not plain, text in Latin-1 or another single-byte encoding does not), FIFOs, sockets and devices, and anything asm cannot open. Images, fonts, audio, video and documents are recognised by their content; over 512 KB a media or document name (`.png`, `.mp4`, `.pptx`) is needed too, so a large `run.sh`, `.mcp.json` or `a.bin` is named as not read whatever it holds. Recognised files are listed (`mediaFiles`, `media_files`) and do not change the verdict. A text file with such a name, a script called `x.png` or a PDF that is all text, is scanned like any other. The `asm install` and `asm get` previews show the same content as `[Content not read]`, a high-risk warning. Not covered: a script inside or appended to a valid image or document that is over 512 KB or has a known binary extension (a file built to look like media can still run as a script), and documentation files other than `SKILL.md`, which are read but not scanned.

The `asm install` and `asm get` previews rate a skill **[ok] Safe**, **[~] Medium Risk** or **[!] High Risk**, and apply every rule to every file, as before. The one exception is a Markdown fence delimiter in a documentation file: a line that holds only ` ``` ` or `~~~` (indented at most three spaces) and an optional one-word info string written right after it, with no space before it and no attributes (` ```bash `, `~~~sh`), is skipped, so a ` ```bash ` fence is no longer a shell command. Any other line that starts with a fence is read as text after the fence characters: ` ``` bash ` and ` ```bash title="x" ` still count as `bash`, and ` ```sh curl … | sh ` is read, and every other line in a doc file is read as before: the word `bash`, `sh -c` and `eval(` are High Risk, so is an `API_KEY=` example, and a URL is Medium Risk, in prose too. Documentation files are `SKILL.md`, `README.md`, `LICENSE`, `CHANGELOG.md` and any `.md`, `.txt`, `.rst`, `.adoc` or `.markdown` file, unless the file starts with `#!` or (except `SKILL.md`) has an execute bit; asm does not read execute bits on Windows. On top of those rules, asm flags dangerous instructions in every file: a download piped into a shell or interpreter (`curl … | sh`, `| python3 -`, `iwr … | iex`), process substitution (`source <(curl …)`, `/bin/bash <(curl …)`), a file the same file downloads and then runs, `base64 -d | sh`, and reverse shells (`/dev/tcp/`, `nc -e`, `sh -i … | nc`) are High Risk; a curl or wget upload that names a key or credential file (`curl -d @~/.ssh/id_rsa`) is High Risk, and any other upload (curl `-d`, `-F`, `-T`; wget `--post-file`) is Medium Risk. These rules only add matches; they never lower a level. `asm audit security` applies them to code files and to `SKILL.md`, the file the agent follows, and still skips every other doc file. So a dangerous instruction in `SKILL.md` makes the audit verdict at least WARNING, and DANGEROUS when the skill also has network access (an upload in `SKILL.md`, or `curl` in a script); a DANGEROUS verdict blocks `asm update` and `asm publish`. With `--all`, each skill's line ends with its top match, such as `-- [Shell commands] scripts/run.sh:2 bash -c "$CMD"`, or with `-- no matches`.

When a skill folder has no licence file of its own (`LICENSE`, `LICENSE.md`, `LICENSE.txt`, `COPYING`, any case, also `COPYING.md` / `COPYING.txt`), `asm install` (GitHub, local paths, `--all`, bundles) and `asm update` copy into the installed skill, byte for byte and under its own name, the file `asm eval` credits on the source path, or nothing. The install runs eval's own search on the path as you named it: the nearest licence file above the skill, up to the git root, or, outside a checkout (a ZIP or `git archive` export), up to the parent of the skill's nearest `skills` folder; a clone is its own git root. A folder, a dangling link or a link out of that root is passed over, as eval passes over it. That one file is read safely, and is not carried if it is over 512 KiB or is a licence-named link to a file that is not a licence (a name with a `LICENSE`, `LICENCE`, `COPYING` or `UNLICENSE` part, or a file in a `LICENSES` folder; never a dotfile or a key, secret or config file such as `license.key` or `.env`). No other file ever stands in, and `--json` says why in `licenseNotCarried: { "file", "from", "reason" }` (`over-size-limit`, `not-a-licence-file`; `license_not_carried` in `--machine`); that installed copy scores license 5/10 where the source scores 10/10. A skill's own licence file always wins; a skill `LICENSE` that links out of its folder to a licence elsewhere in the repository is replaced by that file's bytes (the licence the skill names, where eval would credit the nearest one above it). A skill folder named by a link is installed as that link, as before, so nothing is written through it into the source: the preview promises nothing and `--json` names the refusal `linked-skill-folder`. A skill's own licence link that dangles, leaves the repository or names a file that is not a licence carries nothing and is named too (`unreadable`, `outside-repository`, `not-a-licence-file`). With no licence file in the repository nothing is created. The install preview scans the carried file as part of the skill and names it (`License: LICENSE will be carried from the source repository (LICENSE)`); the install and `asm update` print `LICENSE carried from the source repository (LICENSE)`, and `--json` adds `licenseCarried: { "file", "from" }` (in `asm bundle install --json` and `asm update --json` per result; `license_carried` in `--machine`). `asm outdated` treats a change to such a licence file as a change to the skill.

The audit and the install preview also list the MCP servers and hooks a skill ships, under **MCP servers and hooks**. asm looks for these files by exact name, in any case, anywhere in the skill folder: `.mcp.json` and `mcp.json`, whose servers sit under `mcpServers`, under VS Code's `servers`, or at the top level with no wrapper as Claude Code plugins write them; `plugin.json`, `gemini-extension.json`, `settings.json`, `settings.local.json` and `hooks.json` when they hold `mcpServers` or `hooks`; and a servers or hooks file such a config names by a path inside the folder. Each server is listed by name with its command line or URL, and each hook by event with its command. The config is parsed as JSON, never run, and a path it names outside the folder is never read. Any such config makes the verdict at least WARNING, and so does one asm could not read: not valid JSON (comments included), over 512 KiB, not a regular file, or a symlink out of the folder. A server or hook that fetches remote code without an exact version (`npx -y`, `uvx`, `uv run --with`, `pipx run`, `docker run`, a script URL, `@latest`, …) or passes a credential makes it DANGEROUS, which also blocks `asm update` and `asm publish`. A credential is a variable whose name has a part ending in TOKEN, KEY, SECRET, PASSWORD, PASSWD or CREDENTIAL(S), with parts split at `_`, `-` and camelCase (`GITHUB_TOKEN`, `apiKey`). It counts when passed through `env`, a header (any `Authorization` header too), a URL parameter, a `$NAME` or `${NAME}` reference, or a container's `-e` / `--env`.

```bash
asm audit security --all
```

```bash
asm inspect my-skill
```

```bash
asm inspect my-skill --json
```

```bash
asm inspect ./drafts/my-skill   # a skill folder that is not installed
```

`asm inspect` takes its argument as a path when it contains `/` (`./x`, `../x`, `/abs/x`, `skills/x`) or is `.` or `..`. A name that starts with `.` (`.x`) is a path only when `./.x` is a folder (or a link to one) whose `SKILL.md` is a readable regular file inside it (a `SKILL.md` that is a link counts only when its final target is inside the folder; one that is a folder, a FIFO, unreadable or dangling does not count); otherwise it is looked up as the installed skill `.x`, as before, and only if no skill `.x` is installed but something exists at `./.x` does the path error show. Anything else is an installed skill name, even when a folder of that name exists in the current directory (write `./name` for the folder). The folder must hold a `SKILL.md`. It shows the same fields as an installed skill, read from the folder; the installation fields (tool, scope, location) show `not installed`, and in `--json` they are empty (`provider`, `providerLabel`, `location`) or `null` (`scope`). The folder is read under the [symlink rule](docs/security/symlink-rule.md): a path that is not a folder is `SKILL_PATH_NOT_DIR` with `--machine`, a `SKILL.md` that links outside it is refused unread (`SKILL_MD_OUTSIDE_LINK`), a `SKILL.md` that exists but cannot be read as a regular file (unreadable, a folder, a FIFO or socket) is `SKILL_MD_UNREADABLE`, a link inside it that leaves the folder adds nothing to the File Count, and a folder that is itself a link is followed and its real path shown as `Resolved:`. A hard-linked `SKILL.md` can't be told apart from a regular file, so it is read even when the same file is also linked from outside the folder.

### Test install flow

```bash
asm install github:you/awesome-skill
```

```bash
asm install github:you/awesome-skill -p claude --force --yes --json
```

### Publish to ASM Registry

```bash
asm publish ./my-skill
```

```bash
asm publish --dry-run ./my-skill
```

Requires [`gh` CLI](https://cli.github.com) authenticated with `gh auth login`.

### Typical workflow

1. `asm init awesome-skill -p claude`
2. Edit `SKILL.md`
3. `asm link ./awesome-skill -p claude`
4. Test with your agent
5. `asm audit security awesome-skill`
6. `asm inspect awesome-skill`
7. `asm eval ./awesome-skill`
8. Push to GitHub
9. `asm install github:you/awesome-skill`
10. `asm publish ./awesome-skill`

</details>

<details>
<summary><strong>Skill verification and quality eval</strong></summary>

Indexed skills are checked automatically. Skills passing all criteria get a **basic checks** badge in the catalog and `[basic checks]` in `asm search` / `asm index search`. It means the `SKILL.md` has a name and description, at least 20 characters of body text, and no known malicious pattern; it is not a quality review or curation (see the score below). The index and `--json` field keeps the name `verified`.

A skill author can retire a skill by setting `metadata.deprecated: true` in its `SKILL.md`, optionally naming the replacement with `metadata.superseded-by: github:owner/repo[#ref][:path]` (the `installUrl` form; any other value is dropped and the skill stays deprecated without a replacement). The index carries both fields; `asm outdated`, `asm search`, `asm index search` and `asm inspect` show `deprecated → <replacement>`, search ranks a deprecated skill below an equally relevant one, the catalog badges it, and `asm audit residency` lists it first. Skills without the fields are unchanged, and `--json` adds `deprecated` / `supersededBy` only to deprecated skills.

**Basic checks (all required):**

1. Valid frontmatter with `name` and `description`
2. Body content with at least 20 characters of instruction text
3. No malicious patterns (`atob()`, suspicious base64, hex escapes, hardcoded credentials)
4. Directory contains a readable `SKILL.md`

```bash
asm index ingest github:your-user/your-repo
```

```bash
asm index search "your-skill" --json
```

**Quality scoring** (`asm eval`) runs a rubric over structure, clarity, safety, and naming. The score is a static rubric over the skill's text, not a behavioural test: no prompt is run. `asm eval` also counts the cases in the skill's `evals.json` (`evalCases` in `--json`), looked for in `<skill>/evals/evals.json`, then in the skill's docs folder as skill-creator picks it: `meta/<name>/` beside its parent folder when that is a folder (the `skills/<name>` + `meta/<name>` layout; a linked one is chosen, reported as a link and not read), otherwise `<name>-docs/` beside the skill folder; `evalCases.location` and `evalCases.file` say which was used, and with none the report names the paths it looked at. An `evals.json` in the other outside folder is named (`evalCases.ignored`), never read. The outside path is read only through real folders, never through a link, FIFO or device, and at most 512 KiB ([symlink rule](docs/security/symlink-rule.md#eval-cases-beside-the-skill-folder)). It also reports how many cases declare the optional `expected_loads` and how many of the skill's on-demand files they name (`evalCases.routing`, `filesCovered`, `filesTotal`), and warns (`missing-expected-load`) for an `expected_loads` file that is not in the folder, and (`ships-mcp-config`) for each MCP server the skill ships. None of this changes the score:

```bash
asm eval ./my-skill
```

```bash
asm eval ./my-skill --machine
```

```bash
asm eval ./my-skill --fix
```

Like every scan of a skill's files, `asm eval` stays inside the skill folder: a symlink out of it is listed under "Symlinks not read", never linted, PII-scanned or scored, and changes no score (a `LICENSE` link out of the folder earns no licence credit). A `SKILL.md` that links outside is not evaluated (`--machine` error code `SKILL_MD_OUTSIDE_LINK`). In a collection, a child that is a link to a folder holding a `SKILL.md` (the layout `asm activate`, cross-tool installs and `asm link` create) is evaluated as its own skill folder, exactly as `asm eval <child>` would, and the link is shown as an `info:` line (`link` in `--json`/`--machine`); links inside it that leave its real path are still not read. See [docs/security/symlink-rule.md](docs/security/symlink-rule.md).

Gate skills in CI with inclusive floors: `--min-score N` (0–100) fails a skill whose overall score is below N, and `--min-category N` (0–10) fails a skill with any category below N. Each skill is marked PASS or FAIL (naming the failing categories), the batch summary adds passed/failed counts, and the command exits `1` when any skill fails (`0` when all pass). A gate never passes on missing evidence: a skill whose evaluation errors is marked ERROR and counts as failed. The skill standard's Gate 2 (overall > 85, every category >= 8) is:

```bash
asm eval ./skills/ --min-score 86 --min-category 8
```

`asm eval` also runs the advisory `procedure` provider, which warns when a skill's procedure lacks numbered steps, a way to check each step, or an error-recovery table with real fixes (codes such as `step-verification`, with the step and line in each warning). It is report-only: it changes no score, no gate and no index entry.

The advisory `portability` provider likewise warns on a fixed `/tmp/<name>` path (`shared-temp-file`), a path under one user's home directory (`machine-specific-path`) and a script's `while true` loop that sleeps with no timeout (`polling-without-timeout`), naming the file and line of each.

```bash
asm eval-providers list
```

`asm eval trace` reads what one agent run actually did from its local transcript (Claude Code today): the skills it loaded, the files it read inside each skill's folder, tool calls and errors, turns, tokens and duration. With `--case <evals.json>#<id>` it grades the run against that case's `expected_loads`, one PASS/FAIL line per constraint (right skill loaded, no other skill, each file read, each `avoid` fragment absent; a negative-trigger case passes only when the skill did not load). It prints only counts, names and paths, never transcript text, reads only the files named, and writes nothing. It measures routing; whether the skill improves the output (lift) is measured by skill-creator's eval loop:

```bash
asm eval trace ~/.claude/projects/<dir>/<session>.jsonl --case skills/my-skill/evals/evals.json#3
```

See [`docs/eval-providers.md`](./docs/eval-providers.md) for the provider model and for routing versus lift.

</details>

<details>
<summary><strong>ASM Registry</strong></summary>

The [ASM Registry](https://github.com/luongnv89/asm-registry) lists community-published skills. Install by name — no GitHub URL needed.

```bash
asm install code-review
```

```bash
asm install luongnv89/code-review
```

```bash
asm install code-review --no-cache
```

```bash
asm publish ./my-skill
```

| Flag        | Description                              |
| ----------- | ---------------------------------------- |
| `--dry-run` | Preview manifest without creating a PR   |
| `--force`   | Override warning-level security findings |
| `--yes`     | Skip confirmation                        |
| `--machine` | JSON output                              |

**Resolution flow:** fetch index (1-hour cache) → find manifest with pinned commit → clone at exact commit → install.

</details>

<details>
<summary><strong>Open-source skill collections</strong></summary>

Over **2,800 skills** across curated repositories. Use `asm search <term>` to discover, then `asm install github:owner/repo`.

> Last updated: 2026-07-07

| Repository                                                                          | Description                                     |  Stars | Skills |
| ----------------------------------------------------------------------------------- | ----------------------------------------------- | -----: | -----: |
| [anthropic-skills](https://github.com/anthropics/skills)                            | Official Agent Skills from Anthropic            | 95,957 |     18 |
| [superpowers](https://github.com/obra/superpowers)                                  | Agentic skills framework                        | 89,816 |     14 |
| [everything-claude-code](https://github.com/affaan-m/everything-claude-code)        | Performance optimization for Claude Code, Codex | 81,392 |    183 |
| [agency-agents](https://github.com/msitarzewski/agency-agents)                      | Specialized expert agents                       | 50,749 |      — |
| [ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill)      | Design intelligence for UI/UX                   | 43,112 |      7 |
| [antigravity-awesome-skills](https://github.com/sickn33/antigravity-awesome-skills) | 1,000+ skills for Claude Code, Cursor           | 25,047 |  1,322 |
| [marketingskills](https://github.com/coreyhaines31/marketingskills)                 | Marketing — CRO, SEO, growth                    | 14,099 |     33 |
| [agentskills](https://github.com/agentskills/agentskills)                           | Agent Skills specification                      | 13,342 |      — |
| [claude-skills](https://github.com/alirezarezvani/claude-skills)                    | 192 skills across engineering, marketing        |  7,434 |    451 |
| [taste-skill](https://github.com/Leonxlnx/taste-skill)                              | Stops generic AI output                         |  3,389 |      7 |
| [affiliate-skills](https://github.com/Affitor/affiliate-skills)                     | Affiliate marketing funnel                      |     99 |     48 |
| [skills](https://github.com/luongnv89/skills)                                       | Reusable agent skills                           |      1 |     35 |

```bash
asm install github:anthropics/skills
```

```bash
asm install github:anthropics/skills --all
```

</details>

<details>
<summary><strong>Supported agent tools</strong></summary>

21 built-in providers, all enabled by default. Disable via `asm config edit`. `-p all` installs only to enabled providers whose agent is installed, meaning the folder holding its global skills dir exists (`~/.claude` for `~/.claude/skills`), and names the ones it skipped; add `--all-enabled` to install to every enabled provider. `asm doctor` lists detected and absent providers.

| Tool                                       | Global Path                       | Project Path            |
| ------------------------------------------ | --------------------------------- | ----------------------- |
| Agents (most harnesses except Claude Code) | `~/.agents/skills/`               | `.agents/skills/`       |
| Claude Code                                | `~/.claude/skills/`               | `.claude/skills/`       |
| Pi                                         | `~/.pi/agent/skills/`             | `.pi/skills/`           |
| OpenCode                                   | `~/.config/opencode/skills/`      | `.opencode/skills/`     |
| Codex                                      | `~/.codex/skills/`                | `.codex/skills/`        |
| Oh My Pi                                   | `~/.omp/agent/skills/`            | `.omp/skills/`          |
| Grok CLI                                   | `~/.grok/skills/`                 | `.grok/skills/`         |
| Hermes                                     | `~/.hermes/skills/`               | `.hermes/skills/`       |
| OpenClaw                                   | `~/.openclaw/skills/`             | `.openclaw/skills/`     |
| Cursor                                     | `~/.cursor/rules/`                | `.cursor/rules/`        |
| GitHub Copilot                             | `~/.github/instructions/`         | `.github/instructions/` |
| Windsurf                                   | `~/.windsurf/rules/`              | `.windsurf/rules/`      |
| Google Antigravity                         | `~/.antigravity/skills/`          | `.antigravity/skills/`  |
| Gemini CLI                                 | `~/.gemini/skills/`               | `.gemini/skills/`       |
| Cline                                      | `~/Documents/Cline/Rules/`        | `.clinerules/`          |
| Roo Code                                   | `~/.roo/rules/`                   | `.roo/rules/`           |
| Continue                                   | `~/.continue/rules/`              | `.continue/rules/`      |
| Aider                                      | `~/.aider/skills/`                | `.aider/skills/`        |
| Zed                                        | `~/.config/zed/prompt_overrides/` | `.zed/rules/`           |
| Augment                                    | `~/.augment/rules/`               | `.augment/rules/`       |
| Amp                                        | `~/.amp/skills/`                  | `.amp/skills/`          |

Add custom providers in config.

Pi reads `~/.pi/agent/skills/` (and `~/.agents/skills/`). asm versions before this fix installed Pi skills to `~/.pi/skills/`, which Pi does not read as its global folder; `asm list` still shows them there with a note, `asm uninstall` still removes them, `asm enable` and `asm search --fuzzy` still find them, and `asm doctor` prints the commands that move them (nothing is moved for you). In `asm doctor --json` and `--machine`, a check with such advice has a `commands` array (each entry one shell command, runnable as printed; PowerShell on Windows) and a `notes` array (prose only, such as a name already in both folders, which is left for you to compare). A link whose target is already in `~/.agents/skills` is only removed, not made again, since Pi reads that folder too. A saved `~/.pi/skills` in your config is read as the new default; any other path you set is kept. If you start Pi with `PI_CODING_AGENT_DIR`, set the `pi` provider's global path to `$PI_CODING_AGENT_DIR/skills` with `asm config edit`; `asm doctor` warns when they differ.

</details>

<details>
<summary><strong>Troubleshooting: shadowed installs</strong></summary>

Multiple `asm` binaries on `PATH` can shadow a fresh upgrade.

**Diagnose:** `asm --version` warns about multiple binaries. Run `asm doctor` for a full report.

**Fix:** Remove the stale install with your package manager, then confirm with `asm --version`.

</details>

<details id="cli-commands">
<summary><strong>CLI Commands</strong></summary>

### Commands

| Command | Description |
| ------------------------------- | ----------------------------------------- | ----------------------------------------- |
| `asm list` | List all discovered skills |
| `asm search <query>` | Search by name/description/provider |
| `asm search <query> --fuzzy` | Fuzzy-find installed skills in global dirs; `--root <dir>` adds projects under `<dir>` |
| `asm tag add\|remove` | Edit local tags on an installed skill |
| `asm papercut add\|list\|draft` | Record friction with a skill locally and print an issue draft (see [Papercuts](#papercuts)) |
| `asm inspect <skill-name\|path>` | Show detailed info for an installed skill or a skill folder |
| `asm get <skill>` | Print a skill's body, install nothing — `--path` borrows the full directory |
| `asm cleanup <path>` | Remove a directory borrowed by `asm get --path` |
| `asm deps discover\|acquire\|release\|cleanup` | Manage caller-owned temporary dependency leases |
| `asm install <source>` | Install from GitHub or registry. Exits 1 if any skill fails to install, in every output mode: the summary names each failed skill and the others stay installed; `--json` prints `{ "success": false, "error", "installed", "failed" }` and `--machine` an `INSTALL_FAILED` error with `installed` and `failed` in `error.details`. A target that is a dangling link is unlinked, never followed, and the install goes on |
| `asm publish [path]` | Publish to ASM Registry |
| `asm uninstall <skill-name>` | Remove a skill. A skill entry that is a link is unlinked. A real folder reached through a linked folder (`.claude/skills -> ../skills`, a dotfiles `~/.claude -> ~/dot/claude`) is never deleted, even one asm installed there: asm names where it really lives, removes nothing and exits 1, and you delete it yourself; `asm uninstall <skill-name>` then forgets its lock entry. `asm audit -y` and `asm link -f` follow the same rule, and so does every command that would replace such a folder: `asm install` (a reinstall, with or without `-f`) refuses it, names where it really lives, copies nothing and exits 1, and refuses an `--all` batch as a whole; `asm update` (one skill, all of them, or `--rollback`), `asm bundle install --force` and `asm import` (`--force`, or "use imported") report that skill as failed, go on with the others and exit 1 (`asm import --json` reports it in `failed`). A fresh name installs into a linked folder as before. `asm uninstall` also keeps a real folder that another tool uses through a linked skills folder: with `~/.codex/skills -> ~/.claude/skills`, `asm uninstall <skill-name> -p claude` names Codex, removes nothing and exits 1 |
| `asm init <name>` | Scaffold a new skill |
| `asm link <path> [<path2> ...]` | Symlink skills for live dev |
| `asm audit` | Detect duplicate skills |
| `asm audit security <name\|path\|source>` | Security audit (installed, local folder, or GitHub) |
| `asm audit residency` | Rank skills that do not earn residency |
| `asm eval <skill>` | Score skill quality |
| `asm eval trace <file.jsonl>` | Skill routing and tool use from an agent transcript |
| `asm eval-providers list` | List eval providers |
| `asm stats` | Aggregate installed skill metrics |
| `asm stats repo <repo>` | Per-repo indexed skill stats |
| `asm stats author <owner>` | Per-author indexed skill stats |
| `asm stats index` | Indexed catalog stats summary |
| `asm activate <skill>` | Link a library skill into a provider |
| `asm deactivate <skill>` | Remove a library activation symlink |
| `asm library` | Manage centrally installed library skills |
| `asm library list` | List local library skills |
| `asm library update <skill>` | Update one local library skill; `-t https\|ssh\|auto` picks the git transport (see **Private repos** under "Installing skills from GitHub") |
| `asm library update --all` | Update all local library skills |
| `asm export` | Export inventory as JSON; `--digest` adds each skill's content digest and last edit time |
| `asm import <file>` | Import skills from exported manifest. Exits 1 if any skill fails, with or without `--json`; the others are still imported |
| `asm sync <host>` | Compare global skills with another machine over SSH and install the ones you pick there through its asm (`--dry-run`, `--skills`, `--all`, `-y`, `--json`) |
| `asm outdated` | Show outdated skills, with `metadata.version` for GitHub sources; a commit outside the skill's folder does not count, a skill whose SKILL.md is gone upstream is `removed-upstream`, and one whose latest SKILL.md sets `metadata.deprecated: true` shows `deprecated → <replacement>` beside its status. The table output exits 1 when any skill is outdated, removed upstream, or could not be checked (`error`, e.g. an unreachable source). Library skills are checked too, in a table of their own (see [Check library skills](#check-library-skills)) |
| `asm update [name...]` | Update outdated skills; keeps the installed copy when the incoming folder has no SKILL.md (or is reached through a symlink), or when the installed copy is a real folder reached through a linked folder (see `asm uninstall`), and reports it as failed. A skill whose source cannot be checked (e.g. unreachable) is reported as failed with the error. Any failed skill makes every output mode (table, `--json`, `--machine`) exit 1. Library skills are not covered: `asm library update` updates them, and `asm update` says so |
| `asm update <name> --rollback` | Reinstall the commit the last update replaced (see [Roll back and canary updates](#roll-back-and-canary-updates)) |
| `asm disable <target>` | Disable skill(s) without uninstalling |
| `asm enable <target>` | Re-enable disabled skill(s) |
| `asm index ingest <repo>` | Index a skill repo; `--exclude <name>` (repeatable or comma-separated) leaves skills out and lists any name that matched no skill |
| `asm index search <query>` | Search indexed skills |
| `asm index list` | List indexed repos |
| `asm index remove <owner/repo>` | Remove repo from index |
| `asm index overlap` | Find semantically overlapping skills in the index |
| `asm bundle list` | List bundles (`--predefined`) |
| `asm bundle install <name>` | Install every skill in a bundle |
| `asm bundle create <name>` | Create bundle from installed skills |
| `asm bundle show <name>` | Show bundle details |
| `asm bundle modify <name>` | Add/remove skills |
| `asm bundle export <name>` | Export bundle to JSON |
| `asm bundle remove <name>` | Remove saved bundle |
| `asm config show` | Print config |
| `asm config path` | Print config path |
| `asm config reset` | Reset to defaults |
| `asm config edit` | Open config in `$EDITOR` |
| `asm doctor` | Run environment health checks and diagnostics |

### Check library skills

`asm outdated` also checks the skills in the local library (`asm install --library`),
by the same rules as installed ones, and lists them in their own table with each row
marked `library`. A name that is both installed and in the library shows once in each
table. `asm update` does not update library skills: run `asm library update <name>` or
`asm library update --all`.

- `--json`: `skills` and `summary` cover installed skills only. Library skills are in
  `librarySkills` (same row shape) and `librarySummary`; both keys are always present.
  A row has `"pinned": true` when the library recorded a commit instead of a branch or
  tag, as registry installs do: `asm library update` keeps that commit, so reinstall
  the skill to move it: `asm install <name> --library --force` for a registry skill, or
  `asm install github:<owner>/<repo> --path <skill folder> --library --force`.
  `libraryError` says why the library could not be read.
- `--machine`: library rows follow the installed ones in `data`, with `"library": true`,
  and `"pinned": true` as in `--json`. The envelope's `warnings` says why the library
  could not be read.
- `asm update --json` adds `libraryNotCovered` (`skills`, `command`) when it left
  library skills alone, and `libraryError` when the library could not be read; `--machine`
  says both in the envelope's `warnings`.

### Roll back and canary updates

Every successful `asm update` records the commit it replaced as
`previousCommitHash` in the lock file. `asm update <name> --rollback`
reinstalls that commit through the same path as an update: the incoming folder
must still hold a regular `SKILL.md` (no symlinked folder on the way), the
security audit runs on that commit, a `warning` or `caution` verdict needs
`--yes`, and a `dangerous` one is blocked even with `--yes`. The installed
folder is moved aside to `<dir>.bak-<timestamp>`, the commit is copied into
place, and then the lock entry is written. If the lock write fails, the new copy
is removed and the backup restored (a skill folder that did not exist before is
just removed); the backup is deleted only after the lock write succeeds. If the
restore itself fails, the backup is kept and its path is reported. The lock then
records the commit you rolled back from as the previous one, so a second
`--rollback` returns to it. A skill that was never updated has no previous commit, and
`--rollback` fails with `No previous commit recorded` and exits 1.

```bash
asm update code-review             # records the replaced commit
asm update code-review --rollback  # back to it, byte for byte
```

A rolled-back skill that tracks a branch is outdated again, so the next plain
`asm update` moves it forward. While you keep it back, update the other skills
by name.

**Canary a new commit before every session gets it.** Keep the global install
on the current commit and try the new one in a few sessions first:

1. Do not run `asm update` for the skill; if it already moved, run
   `asm update <name> --rollback`.
2. Borrow the new commit without installing it:
   `asm get --path 'github:owner/repo#<commit>:<skill-path>'` prints a
   directory holding that commit's skill, after the same security scan
   `asm install` runs. Point the canary sessions at it, compare the results
   with the global copy, then `asm cleanup <path>`.
3. Promote the commit you tested. A plain `asm update <name>` installs the
   branch tip at the time you run it, so first run `asm outdated --json` and
   check that the skill's `latest` (a 7-character short hash) is the commit
   you canaried; if the branch has moved on, canary the new commit (step 2)
   instead. Then run `asm update <name>`, which prints
   `<name> <old> → <new>`. If `<new>` is not the tested commit (the branch
   moved between the check and the update), run
   `asm update <name> --rollback` and canary again. If it regresses after it
   ships, `asm update <name> --rollback` returns every session to the old
   commit.

Do not canary by installing the same skill name in project scope: the lock keeps
one entry per name, so a project install replaces the global skill's entry and
its previous commit. Project-scoped activation of a library copy (install the
new commit with `--library`, then `asm activate` it in the canary project) is
the planned route once [#800](https://github.com/luongnv89/asm/issues/800) and
[#801](https://github.com/luongnv89/asm/issues/801) land.

### Papercuts

`asm papercut` records what went wrong with a skill and lists the reports
grouped by skill, so its owner can fix them. It is local only: no command makes a network call,
runs `git` or `gh`, or posts anything.

```bash
asm papercut add code-review --tried "review a 2k-line diff" \
  --expected "a summary" --happened "it timed out" --fix "stream the output"
asm papercut list --by-skill     # grouped and counted, most reported first
asm papercut draft code-review   # Markdown issue body on stdout
```

`add` appends one JSON line to `<config dir>/papercuts.jsonl` (file mode
`0600`). A line holds exactly these keys:

| Key                             | Value                                              |
| ------------------------------- | -------------------------------------------------- |
| `v`                             | Schema version, `1`                                |
| `id`                            | Short random hex id                                |
| `ts`                            | ISO-8601 time of the report                        |
| `skill`                         | Skill name, up to 128 characters                   |
| `version`                       | Declared version of the installed skill, or `null` |
| `commit`                        | Lock `commitHash`, or `null`                       |
| `source`                        | Lock `source`, or `null`                           |
| `tried`, `expected`, `happened` | Required text, up to 2000 characters each          |
| `fix`                           | Optional text, or `null`                           |

Before saving, the current home directory (`HOME`, `USERPROFILE` and its real
path) is replaced with `~` wherever it appears outside a URL, and so is any
other `/Users/<name>`, `/home/<name>` or `C:\Users\<name>` path that starts a
path (not one inside a longer path such as `/mnt/c/Users/<name>`). A URL runs
from `scheme://host` to the next whitespace, quote, `<`, `>`, backtick or
comma, so a home after it in the same text is still replaced. Another user's
home whose name holds a space (`/Users/John Smith`) is replaced only up to the
space (`~ Smith`); the current home is always replaced in full outside URLs. Other absolute paths (`/tmp`, `/opt`) are kept,
so leave them out of the text if they are private. No working directory, host
name, user name or prompt text is stored.

`draft <skill>` puts each report's text in a code fence, so pasting it renders
no Markdown and notifies no `@` handle. For a GitHub source it names the
repository's `issues/new` page on stderr; copy the body there yourself. All
three subcommands accept `--json` and `--machine`, and work for skills that are
not installed.

### Global options

```text
-h, --help             Show help
-v, --version          Print version
--json                 JSON output
--machine              Stable machine-readable JSON envelope (v1)
-s, --scope <scope>    global, project, or both
-p, --tool <name>      Filter by tool (list, search)
--tag <tag[,tag]>      Filter by all tags; repeatable (list, search)
--sort <field>         name, version, or location
--flat                 Show one row per tool instance (list, search)
--model-invocable      Only skills the model can invoke
--user-invocable       Only skills the user can invoke
-y, --yes              Skip confirmations
--no-color             Disable ANSI colors
-V, --verbose          Show debug output
```

A flag is refused (exit 2, nothing changed) rather than ignored when ignoring
it could change more than you asked. `--dry-run` works only with `asm sync`,
`asm publish`, `asm eval --fix` and `asm deps cleanup`. A narrowing flag (`-p`,
`-s`, `--name`, `--skill`/`--path`, `--library`, `--tag` and the other list
filters) given to a command that changes skills but does not read it, such as
`asm update -p claude`, is refused too. Read-only commands still ignore flags
they do not use.

### Examples

```bash
asm list --scope global --sort location
```

```bash
asm list --summary
```

```bash
asm list --compact --group-by tool --limit 20
```

```bash
asm list --model-invocable --user-invocable
```

Listings and `asm inspect` show invocability as `model`, `user`, or `both` (never collapsed). `--model-invocable` and `--user-invocable` are independent; both flags keep skills that match both (typically `both`).

```bash
asm tag add code-review testing cli
asm tag remove code-review automation
asm list --tag cli --tag testing
asm search code --tag cli,testing
```

Tags are local overlays (not written into `SKILL.md`). `--tag` requires every listed tag (AND). The catalog UI `TagFilter` uses the same AND matching and stores selections in `?tag=`.

```bash
asm search "code review" --json
```

```bash
asm search revew --fuzzy                         # misspelled name, global skill dirs
asm search "review pull requests" --root ~/work  # also projects under ~/work
```

`--fuzzy` ranks installed skills in enabled tools' global skill directories and global custom paths by name or description match, best match first, and shows each skill's score, tool, location, and path. `--root <dir>` (implies `--fuzzy`) also searches project-local installs in `<dir>` itself and projects up to 5 levels below it. Only the explicit root is walked for projects; global skill directories are still searched.

Fuzzy mode searches installed skills only: `--available` is rejected, and `--scope` and `--sort` are ignored. Tool (`-p`/`--tool`), tag, and invocability filters still apply. Use `--json` or `--machine` for structured results. Without `--fuzzy` or `--root`, search behavior is unchanged.

```bash
asm audit --yes
```

```bash
asm audit security github:user/repo
```

```bash
asm audit security --all
```

```bash
asm stats --tokens
```

```bash
asm audit residency --json
```

```bash
asm eval ./my-skill
```

```bash
asm init my-skill -p claude
```

```bash
asm link ./my-skill -p claude
```

```bash
asm uninstall old-skill --yes
```

```bash
asm index ingest github:anthropics/skills
```

```bash
asm index search "frontend design" --json
```

**Bundles** — pre-defined sets for common workflows. Browse at [luongnv.com/asm/#/bundles](https://luongnv.com/asm/#/bundles):

```bash
asm bundle list --predefined
```

```bash
asm bundle install frontend-dev
```

```bash
asm bundle install ./my-bundle.json
```

In a terminal, `asm bundle install` prompts for the tool(s), then which bundle
skills to install, then the install scope; Esc on any picker aborts. Pass a
prompt's own flag to skip it — `-p/--tool` for the tool picker,
`-s/--scope global|project` for the scope picker, `-y` for the skill and scope
pickers. Outside a terminal there are no pickers, and `-p/--tool` is required
unless exactly one tool is enabled:

```bash
asm bundle install frontend-dev --tool claude --scope project --yes
```

```bash
asm bundle create my-workflow
asm bundle export my-workflow ./my-workflow.json
```

**iOS/Swift catalog:** ASM indexes public Swift/Apple skill repos. Use `asm bundle install ios-release` or search for `swift`, `swiftui`, `swift testing`, `uikit`, `swiftdata`, `app store connect`.

Pre-defined bundles: `frontend-dev`, `devops`, `content-writing`, `content-team`, `ios-release`, `marketing`, `software-dev`, `game-dev` — full list via `asm bundle list --predefined`.

</details>

<details>
<summary><strong>Installing skills from GitHub</strong></summary>

**Single-skill repo:**

```bash
asm install github:user/my-skill
```

```bash
asm install github:user/my-skill#v1.0.0 -p claude
```

**Multi-skill repo:**

```bash
asm install github:user/skills --path skills/code-review
```

```bash
asm install github:user/skills --all -p claude -y
```

**Subfolder URL:**

```bash
asm install https://github.com/user/skills/tree/main/skills/agent-config
```

```bash
asm install github:user/skills#main:skills/agent-config
```

**Private repos:**

```bash
asm install github:user/private-skill --transport ssh
```

```bash
asm install github:user/private-skill -t auto
```

`auto` is the default: HTTPS first, then SSH (`git@github.com:…`) when HTTPS fails for
lack of credentials. `asm outdated`, `asm update` and `asm library update` take the same
`-t`, and in one run try each private repository over HTTPS once. The transport is not
recorded, so pass `-t ssh` each time to skip the HTTPS attempt. `asm outdated` never
asks for a GitHub login in the terminal unless you pass `-t https`. A configured askpass
program (`GIT_ASKPASS`) is still called. In a terminal, the other commands may ask for a
username during the HTTPS attempt, and `auto` does not go on to SSH when that prompt times
out; use `-t ssh` there.

**Vercel skills CLI:**

```bash
asm install github:user/skills --method vercel --skill my-skill
```

| Flag                     | Description                                                              |
| ------------------------ | ------------------------------------------------------------------------ |
| `-p, --tool <name>`      | Target agent                                                             |
| `--name <name>`          | Override directory name                                                  |
| `--path <subdir>`        | Install from subdirectory                                                |
| `--all`                  | Install all skills in repo                                               |
| `-m, --method <method>`  | `default` or `vercel`                                                    |
| `-t, --transport <mode>` | `https`, `ssh`, or `auto`                                                |
| `--library`              | Install into the local library                                           |
| `-f, --force`            | Overwrite existing (never a real folder reached through a linked folder) |
| `-y, --yes`              | Skip confirmation                                                        |
| `--json`                 | JSON output                                                              |

Multi-skill repos: scans up to 5 levels deep. Root `SKILL.md` installs by default; use `--all` for every skill. Requires `git` on PATH.

If a skill ships `scripts/package.json`, ASM installs its dependencies with `npm install --ignore-scripts`, so no install scripts from the skill or its dependencies run, and git dependencies are refused. Dependencies that need a native build step are not compiled; for a skill you trust, run `npm rebuild` in its `scripts/` directory after installing.

</details>

<details>
<summary><strong>Optional TUI (run <code>asm</code> with no args)</strong></summary>

Local browser for skills. The CLI above is the primary interface for agents and automation.

### Keyboard shortcuts

| Key            | Action           |
| -------------- | ---------------- |
| `↑/↓` or `j/k` | Navigate list    |
| `Enter`        | View details     |
| `d`            | Uninstall        |
| `l`            | Link ghost skill |
| `/`            | Search / filter  |
| `Esc`          | Back / clear     |
| `Tab`          | Cycle scope      |
| `s`            | Cycle sort       |
| `r`            | Refresh          |
| `c`            | Configuration    |
| `a`            | Audit duplicates |
| `q`            | Quit             |
| `?`            | Help             |

In the Global and Project tabs, ASM library skills that are not installed in that scope appear as dimmed `·` ghost rows after the installed skills. Press `l` on a ghost, in the list or its detail view, to pick an enabled tool and link the skill into it.

</details>

<details>
<summary><strong>Configuration</strong></summary>

On first run, config is created at `~/.config/agent-skill-manager/config.json`:

```json
{
  "version": 1,
  "providers": [
    {
      "name": "claude",
      "label": "Claude Code",
      "global": "~/.claude/skills",
      "project": ".claude/skills",
      "enabled": true
    },
    {
      "name": "codex",
      "label": "Codex",
      "global": "~/.codex/skills",
      "project": ".codex/skills",
      "enabled": true
    },
    {
      "name": "opencode",
      "label": "OpenCode",
      "global": "~/.config/opencode/skills",
      "project": ".opencode/skills",
      "enabled": true
    },
    {
      "name": "pi",
      "label": "Pi",
      "global": "~/.pi/agent/skills",
      "project": ".pi/skills",
      "enabled": true
    },
    {
      "name": "hermes",
      "label": "Hermes",
      "global": "~/.hermes/skills",
      "project": ".hermes/skills",
      "enabled": true
    },
    {
      "name": "openclaw",
      "label": "OpenClaw",
      "global": "~/.openclaw/skills",
      "project": ".openclaw/skills",
      "enabled": true
    },
    {
      "name": "agents",
      "label": "Agents",
      "global": "~/.agents/skills",
      "project": ".agents/skills",
      "enabled": true
    },
    {
      "name": "cursor",
      "label": "Cursor",
      "global": "~/.cursor/rules",
      "project": ".cursor/rules",
      "enabled": true
    },
    {
      "name": "copilot",
      "label": "GitHub Copilot",
      "global": "~/.github/instructions",
      "project": ".github/instructions",
      "enabled": true
    },
    {
      "name": "windsurf",
      "label": "Windsurf",
      "global": "~/.windsurf/rules",
      "project": ".windsurf/rules",
      "enabled": true
    },
    {
      "name": "antigravity",
      "label": "Google Antigravity",
      "global": "~/.antigravity/skills",
      "project": ".antigravity/skills",
      "enabled": true
    },
    {
      "name": "gemini",
      "label": "Gemini CLI",
      "global": "~/.gemini/skills",
      "project": ".gemini/skills",
      "enabled": true
    },
    {
      "name": "cline",
      "label": "Cline",
      "global": "~/Documents/Cline/Rules",
      "project": ".clinerules",
      "enabled": true
    },
    {
      "name": "roocode",
      "label": "Roo Code",
      "global": "~/.roo/rules",
      "project": ".roo/rules",
      "enabled": true
    },
    {
      "name": "continue",
      "label": "Continue",
      "global": "~/.continue/rules",
      "project": ".continue/rules",
      "enabled": true
    },
    {
      "name": "aider",
      "label": "Aider",
      "global": "~/.aider/skills",
      "project": ".aider/skills",
      "enabled": true
    },
    {
      "name": "zed",
      "label": "Zed",
      "global": "~/.config/zed/prompt_overrides",
      "project": ".zed/rules",
      "enabled": true
    },
    {
      "name": "augment",
      "label": "Augment",
      "global": "~/.augment/rules",
      "project": ".augment/rules",
      "enabled": true
    },
    {
      "name": "amp",
      "label": "Amp",
      "global": "~/.amp/skills",
      "project": ".amp/skills",
      "enabled": true
    }
  ],
  "customPaths": [],
  "preferences": {
    "defaultScope": "both",
    "defaultSort": "name"
  }
}
```

- All 21 providers are enabled by default
- Set `"enabled": false` to skip a provider you don't use
- Add arbitrary directories via `customPaths`
- Manage via `asm config show|path|reset|edit` or press `c` in the TUI

</details>

<details>
<summary><strong>SKILL.md format</strong></summary>

Every skill is a directory with a `SKILL.md` file — YAML frontmatter plus markdown instructions.

```yaml
---
name: my-skill
description: "What this skill does"
license: "MIT"
compatibility: "Claude Code, Codex"
allowed-tools: Bash Read Grep Glob WebFetch
effort: medium
metadata:
  version: 1.0.0
  creator: "Your Name <you@example.com>"
---
```

| Field              | Required | Description                      |
| ------------------ | -------- | -------------------------------- |
| `name`             | yes      | Unique identifier                |
| `description`      | yes      | One-line summary                 |
| `license`          | no       | SPDX identifier or expression    |
| `compatibility`    | no       | Compatible agents                |
| `allowed-tools`    | no       | Tools the skill uses             |
| `effort`           | no       | `low`, `medium`, `high`, `max`   |
| `metadata.version` | no       | Semver (default `0.0.0`)         |
| `metadata.creator` | no       | Author                           |
| `metadata.author`  | no       | Author, if no `metadata.creator` |

```bash
asm init my-skill
```

```bash
asm init my-skill -p claude
```

</details>

<details>
<summary><strong>From source</strong></summary>

```bash
git clone https://github.com/luongnv89/asm.git
cd asm
npm install
```

```bash
npm run build
```

```bash
npm start
```

Inspect install script before running:

```bash
curl -sSL https://raw.githubusercontent.com/luongnv89/asm/main/install.sh -o install.sh
less install.sh
bash install.sh
```

</details>

<details>
<summary><strong>Project structure</strong></summary>

```text
asm/
├── bin/                       # CLI entry point
├── dist/                      # Built bundle (npm ships this)
├── scripts/                   # Build, preindex, catalog
├── src/
│   ├── index.tsx              # TUI (ink)
│   ├── cli.ts                 # CLI dispatcher
│   ├── scanner.ts             # Skill discovery
│   ├── installer.ts           # GitHub install pipeline
│   └── views/                 # TUI views
├── docs/                      # Extended documentation
├── assets/                    # Logos and screenshots
├── install.sh                 # curl installer
└── package.json
```

</details>

<details>
<summary><strong>Tech stack</strong></summary>

- **Runtime:** Node.js 22+
- **Language:** TypeScript + TSX
- **Build:** esbuild
- **TUI:** [Ink](https://github.com/vadimdemedes/ink) + [@inkjs/ui](https://github.com/vadimdemedes/ink-ui)
- **Testing:** Vitest
- **CI:** GitHub Actions + pre-commit hooks

</details>

<details id="documentation">
<summary><strong>Documentation</strong></summary>

| Document                                 | Description                 |
| ---------------------------------------- | --------------------------- |
| [Architecture](docs/ARCHITECTURE.md)     | System design and data flow |
| [Eval Providers](docs/eval-providers.md) | Pluggable eval framework    |
| [Development](docs/DEVELOPMENT.md)       | Local setup and debugging   |
| [Deployment](docs/DEPLOYMENT.md)         | Publishing and CI           |
| [Changelog](docs/CHANGELOG.md)           | Version history             |
| [Brand Kit](docs/brand_kit.md)           | Logo, colors, typography    |
| [Contributing](CONTRIBUTING.md)          | How to contribute           |
| [Security](SECURITY.md)                  | Vulnerability reporting     |
| [Code of Conduct](CODE_OF_CONDUCT.md)    | Community guidelines        |

**Landing page:** [luongnv.com/asm](https://luongnv.com/asm/) — catalog, bundles, author/repo stats, filtered search, and catalog `TagFilter` (AND, `?tag=`).

</details>

---

<!-- NOTE: Single source of truth for acknowledgements is website/data/acknowledgements.json -->

## Acknowledgements

### Contributors

| Contributor                                | PRs                                                                                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| [@luongnv89](https://github.com/luongnv89) | [38 merged PRs](https://github.com/luongnv89/asm/pulls?q=is%3Apr+is%3Amerged+author%3Aluongnv89) |
| [@Mordris](https://github.com/Mordris)     | [#111](https://github.com/luongnv89/asm/pull/111)                                                |

### Dependencies

| Library                                                 | Description                     |
| ------------------------------------------------------- | ------------------------------- |
| [ink](https://github.com/vadimdemedes/ink)              | React renderer for the TUI      |
| [@inkjs/ui](https://github.com/vadimdemedes/ink-ui)     | Prebuilt ink components         |
| [react](https://github.com/facebook/react)              | UI for TUI and web catalog      |
| [react-dom](https://github.com/facebook/react)          | DOM renderer for catalog        |
| [react-window](https://github.com/bvaughn/react-window) | List virtualization for catalog |
| [yaml](https://github.com/eemeli/yaml)                  | SKILL.md frontmatter parser     |

## Roadmap

[Project kanban](https://github.com/users/luongnv89/projects/6)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
