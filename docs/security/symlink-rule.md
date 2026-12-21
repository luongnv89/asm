# Symlink rule for skill scans

Every asm command that reads a skill's files to scan or score them follows one rule:
**nothing outside the skill folder is opened, read, walked or printed.** A
symlink that leaves the folder is a finding and is never followed
([#779](https://github.com/luongnv89/asm/issues/779),
[#791](https://github.com/luongnv89/asm/issues/791),
[#825](https://github.com/luongnv89/asm/issues/825)). There is one
deliberate, narrow exception: `asm eval` reads a skill's `evals.json` from
one fixed path beside the skill folder, in its docs folder (see
[Eval cases beside the skill folder](#eval-cases-beside-the-skill-folder)).

## Where it applies

| Command                                                    | Boundary                                                                        |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `asm audit security <path>` (local folder or collection)   | the folder you name                                                             |
| `asm audit security <name>`, `--all`                       | the installed skill's own folder                                                |
| `asm audit security github:…`                              | the temporary checkout                                                          |
| `asm get <skill> --audit`                                  | the skill's folder (installed, library, local), or the temporary clone (remote) |
| `asm install` preview, `asm get` preview of a remote skill | the clone or local source root                                                  |
| `asm update`                                               | the clone of the new version                                                    |
| `asm publish`                                              | the skill folder                                                                |
| `asm eval <skill folder or SKILL.md>`, `asm eval --fix`    | the skill folder (the folder holding `SKILL.md`)                                |
| `asm eval <collection>`                                    | each child skill's folder; a child that is a link is its own real folder        |
| `asm eval github:…`                                        | each skill's folder, and the skill must sit inside the temporary clone          |
| `asm inspect <path>`                                       | the folder you name                                                             |
| `asm import`: conflict check, `--diff`, interactive diff   | the local skill folder and the imported source folder, each on its own          |
| `asm import`: the install (copy or linked install)         | the imported source folder; a linked install, the known skill locations         |
| Finding skills: `asm list`, `inspect`, `search`, the TUI   | each skill's `SKILL.md` must resolve inside the skill's real folder             |

The boundary of a remote source is the whole checkout for `audit`, `get`,
`install` and `update`, so a skill may link to a sibling folder in the same
repository. `asm eval` scores one skill folder, so its boundary is that
folder, also for a remote source.

The "File Count" in `asm inspect` (skills and references) and the TUI detail
view walks the skill's real folder under the skill-folder boundary but reads no file
content and reports no finding: it counts regular files only (folders add 0),
a link inside the folder counts as its target (each real folder once), and a
link that leaves the folder, dangles or loops adds 0
([#826](https://github.com/luongnv89/asm/issues/826)).
`asm import` compares an existing skill with the copy it would import, and
`asm import --diff` and the interactive "view diff" print what differs, on
the same confined walk `asm sync` uses
([#960](https://github.com/luongnv89/asm/issues/960)). A link that leaves
either folder, dangles or loops, a FIFO, socket or device, and a folder or
entry that cannot be read are named on a `not read in local|imported (…)`
line and never opened, and a folder holding one is never called identical
to the other, so the import reports a conflict instead of "Already
installed". Every file compared is read through a bounded, non-blocking
descriptor, and a file over 64 MiB is not read at all: the folders are
called different, so two copies sharing an identical file that large also
report a conflict. An in-folder link is compared as the file it names.
The install step makes no link out of the skill folder either
([#973](https://github.com/luongnv89/asm/issues/973)). It copies the
source folder on the same confined walk instead of `fs.cp`, which copied
every link as a link and rewrote relative links into absolute links into
the source. It copies folders, regular files and in-folder relative links.
A regular file is opened without following a link, must be the same file
the walk saw and no larger, and keeps its permission bits less the umask;
setuid, setgid and sticky bits are dropped, and no file or folder is
installed world-writable. A file the user cannot read fails the import with
`could not be read (EACCES)`. A hard link is a regular file to the walk, so
a file hard-linked to one outside the folder is copied with that content,
as `asm sync` copies it (see the hard-link bullet below). There is no size
cap on the copy, and a sparse file is written out in full: the source is a
skill already installed on this machine. An in-folder link keeps its
relative text, and only when that text never climbs above the folder or
passes through another link, so it resolves the same in the copy. `.git` is
passed over. A source folder holding anything else is refused as a whole,
as `asm sync` refuses it, and nothing is written; an existing install is
left as it was. The import fails for that skill with a `not copied:` reason,
in text and in `--json`, that names each such entry: a link that leaves the
folder, dangles or loops, a FIFO, socket or device, an entry that cannot be
read, an absolute link (even one into the folder), a relative link that
steps above the folder or through another link, or a link into `.git`. A
copy that fails part-way (a file swapped after the walk) removes what it
wrote, and an existing install is restored. A manifest entry with
`isSymlink` and `symlinkTarget` is recreated as a link only when the target,
resolved against the link's own folder, is a folder holding a `SKILL.md`
inside a known skill location: a configured provider's global or project
skills folder, a custom path, or the asm library (not the location itself).
A project skills folder, resolved from the current folder, counts only while
its real path stays inside the current folder, so a cloned repo that commits
`.agents/skills -> /` does not make every folder a known location. The
target is resolved again after the link is made, and a link that leads
anywhere else (a `..` after a link in the path) is removed and refused.
Anything else (`~/.ssh`, `/`, a file, a folder with no `SKILL.md`, a folder
outside those locations) is refused with a reason. There is no override
flag: to link a folder elsewhere, run `asm link <path>` yourself. A target
that does not exist on this machine is copied from the installed source, as
before.
`asm inspect <path>` (a folder that is not installed,
[#829](https://github.com/luongnv89/asm/issues/829)) reads only that folder's
`SKILL.md`, and refuses one that links outside the folder as `asm eval` does
(`SKILL_MD_OUTSIDE_LINK` with `--machine`).

Finding skills (the scanner behind `asm list`, `asm inspect <name>`,
`asm search`, `asm get <name>`, `--json` and the TUI, including library rows)
reads a skill's `SKILL.md` only when it resolves inside the skill's real
folder, so an `asm link` folder and an in-folder `SKILL.md -> real.md` link
keep working. A `SKILL.md` that leaves the folder is never opened: the skill
is listed under its folder name with no frontmatter fields and a
`skill-md-outside-folder` warning, `SKILL.md -> target (file, NOT read)`, and
`asm get <name>` refuses it, for an installed or a library skill
([#795](https://github.com/luongnv89/asm/issues/795)).

## What a link becomes

- **Leaves the folder** (file, directory, FIFO or device, `~`, `/proc/self`,
  `/`): a critical finding, `path -> target (kind, NOT read)`. The target is
  never opened, so a link to `/` or `/proc/self` finishes at once.
- **Dangles or loops:** a critical finding, never followed.
- **Named `.git` or `node_modules`:** checked before the skip-list, so a link
  with one of those names that leaves the folder is still reported. Real
  `.git` and `node_modules` folders are skipped as before.
- **`SKILL.md` leaves the folder** (`asm eval`): the skill is not evaluated;
  the error is `Symlink not read: SKILL.md -> target (kind, NOT read)`
  (`--machine` code `SKILL_MD_OUTSIDE_LINK`), and `--fix` writes nothing.
  `--fix` also refuses to write its `SKILL.md.bak` backup through a link
  that leaves the folder or dangles (`SKILL.md.bak -> target (kind, NOT
written)`).
- **Hard link** (a regular file with `st_nlink > 1`): read like any file,
  with an info note that its content may be shared with a file outside the
  folder. A hard link cannot be told apart from a normal file by its path.

A link finding is `critical` in severity but raises the verdict only to
`warning`, never `dangerous`, because the content behind it was not read.
Review those targets by hand. In practice:

- `asm update` skips the update unless you pass `--yes`, as for any warning.
- `asm publish` refuses unless you pass `--force`, as for any warning.
- In both cases the message names the links it did not read
  (`path -> target (kind)`, at most 3, then "and N more") and points to
  `asm audit security <name|path>` for the full report. `--json` and
  `--machine` carry the same list as `securityReasons` /
  `security_reasons`.
- The `asm install` and `asm get` previews list the link under
  `[Symlinks not read]` and label the skill **High Risk**. For copied
  installs, the `asm install` preview also predicts dropped links via
  `linksLeavingFolder` (`src/utils/fs.ts:215`, called at
  `src/commands/install-inspect.ts:186`) and prints `Links dropped:`
  (`src/commands/install-inspect.ts:359`, formatted by `formatLinksDropped`
  at `src/formatter-core.ts:46`).

When `asm install`, `asm install --library`, `asm bundle install`, and
`asm update` (including `--rollback`) copy a skill (`copySkillTree` at
`src/utils/fs.ts:168`, called from `src/installer-core.ts:1508`,
`src/library-core.ts:489`, and `src/updater-updates.ts:599,645`), a relative
link whose target stays inside the copied folder (by its text and by its real
path, through real files and folders only, never through another link) keeps
its relative text, so it still resolves in the installed copy
([#819](https://github.com/luongnv89/asm/issues/819)) — except when a skill
ships a real `.git` directory and an in-folder link points into it, since
ordinary and `--library` installs remove `.git` after copying
(`src/installer-core.ts:1523`, `src/library-core.ts:490`), leaving that link
dangling without listing it in `linksDropped`. Every other link —
absolute, leaving the folder, walking through another link, dangling, or
looping — is **dropped** from the copy and named instead
([#1019](https://github.com/luongnv89/asm/issues/1019),
[#1020](https://github.com/luongnv89/asm/pull/1020)):

- `asm install` prints `Links dropped:` in the preview
  (`src/commands/install-inspect.ts:359`) and after install
  (`src/commands/install-run.ts:967`), and reports `linksDropped` in `--json`
  (`src/installer-core.ts:1570`; `src/commands/install-inspect.ts:461` for
  `--library`) and `links_dropped` in `--machine`
  (`src/commands/install-run.ts:1058`).
- `asm update` (and `--rollback`) prints `Links dropped:`
  (`src/commands/outdated-update.ts:277`), and reports `linksDropped` in
  `--json` (`src/updater-updates.ts:1128`) and `links_dropped` in `--machine`
  (`src/commands/outdated-update.ts:224`).
- `asm bundle install` prints `Links dropped:` (`src/commands/bundle.ts:480`)
  and includes `linksDropped` per skill in `--json`
  (`src/commands/bundle.ts:471`).
- A source folder that is itself a link is copied as that link
  (`src/utils/fs.ts:173`) and is not walked by `copySkillTree`; remaining
  `npm install` handling for linked skill folders is tracked in
  [#753](https://github.com/luongnv89/asm/issues/753).

## In `asm eval`

A link that leaves the skill folder, dangles or loops is never linted,
PII-scanned or scored. It is reported once, however many in-folder paths
lead to it:

- `--json` and `--machine`: a `structure` finding
  `Symlink not read: path -> target (kind, NOT read)` (`not followed` for a
  dangling or looping link), and, in `--json`, `externalSymlinks` with the
  same fields as the audit's.
- Text: a `Symlinks not read (N):` block after the suggestions.

The link changes no score, so the score never depends on what it points
to: `asm eval` has no verdict, and `--min-score` / `--min-category` judge
the score alone. A link named like a licence file (`LICENSE`) that leaves
the folder or dangles earns no licence credit; the skill scores as if it
had none. A link that stays inside the folder is read and scored as before: a
folder reached through an in-folder link is walked again under that path,
at most 8 times per real folder, so folders that link to each other cannot
make the walk explode. Hidden folders and `node_modules` are skipped by
name, but a link with such a name that leaves the folder is still
reported. To find the MCP servers a skill ships (`ships-mcp-config`), eval makes the walk `asm audit security` makes, which enters hidden folders such as `.claude-plugin` (still skipping `.git` and `node_modules`); it stays inside the folder, and an MCP config or manifest that links out is a warning naming it, never read (a linked-out hooks file or `.claude/` / `.vscode/` settings file is left to `asm audit security`). `shellcheck` runs with `--norc`, so a `.shellcheckrc` in or above
the skill cannot make it follow `source` lines out of the folder. Each linter
(`shellcheck`, `python3`) is run only from an absolute `PATH` entry, so an
empty, `.` or relative entry cannot make `asm eval` run a file of that name
the skill ships; with no absolute hit the lint is skipped as not installed
(on Windows the linter is still started by name). The linter itself starts
in asm's temporary copy folder with only the absolute `PATH` entries, so a
linter that looks up another program (an `env bash` shebang, a
version-manager shim) cannot reach the skill through a relative or `..`
entry either, even when `TMPDIR` is inside the skill (not on Windows).
The same `PATH` rule covers every `git` and `gh` child asm starts (clone,
checkout, fetch, `ls-remote` and `rev-parse` for `asm install`, `asm eval
github:…`, `asm update`, `asm outdated`, `asm index ingest` and the library,
plus `asm publish` and `asm doctor`) and the `npm` and `npx` it runs. Without
it, git's filter lookup (a `git-lfs` smudge filter in the user's config) ran
an executable the fresh clone ships. When no `PATH` entry is absolute, these
commands report that git was not found (not on Windows).
The git children that work on a repository asm does not own also run with
hooks turned off, except in the cases listed below. That covers the clone,
checkout, fetch, `ls-remote` and `rev-parse` above, `npx` (`skills add`
clones), and `npm`, whose
`--allow-git=none` stops it from cloning only where its version knows that
flag. Without this, a relative `core.hooksPath` in the user's config (such
as `.githooks`) resolved inside the fresh clone, and git ran the
`post-checkout` hook the clone ships before any audit. These settings are
added after any git config inherited from the environment, except that the
skill-folder check of `asm outdated` and `asm update` and every git command
`asm update` runs on the pinned commit drop inherited git config first, as
before (their `ls-remote` keeps it):

- `core.hooksPath` points at `/dev/null`, or at the node binary on Windows,
  where Git for Windows would read `/dev/null` as a folder at the drive root.
  The Windows form has not been run on Windows.
- `hook.<event>.enabled=false` is set for every hook event. In git 2.55 and
  later this also turns off hooks defined in config (`hook.<name>.command`).
  Two cases are not covered, so a hook command in the user's own config
  still runs there: git 2.54, which has config-defined hooks but not this
  switch, and a user config that names a hook after an event (such as
  `hook.post-checkout.command` or `hook.post-checkout.parallel`, which git
  accepts). Git then reads `hook.post-checkout.enabled` as the switch for
  that one hook, and the user's other config hooks for `post-checkout` run.
- `core.fsmonitor` is set to an empty value, which turns the fsmonitor hook
  off. Git starts that hook from `core.fsmonitor`, not from the hooks
  folder, so a relative value (such as `./fsmonitor`) would run a file the
  clone ships when asm checks out a commit.

`asm publish`, `asm doctor` and the `git config` reads keep the user's
hooks, because they work on the user's own repository or config.

In a collection (`asm eval skills/`), a child that is a link to a folder
whose real path holds a `SKILL.md` is a skill folder in its own right, as
in "Linked folders" below: `asm activate`, cross-tool installs and
`asm link` create this layout. Its boundary is the child's real path, it is
evaluated exactly as `asm eval <child>` would be, and the link is reported
as information, not as an error: an `info: name -> target (linked skill
folder, evaluated at its real path)` line in text, and `link` (`path`,
`target`) on the result in `--json` and `--machine`. Links inside it that
leave its real path are not read, as for any skill. A child link that is a
file, or a folder with no `SKILL.md` (a link to `/` or `/proc/self`
included), is not a skill and is not listed: only the target and its
`SKILL.md` are `stat`ed, nothing is walked. A collection folder that is itself a link is
followed (see "Linked folders").

Each child's real path is resolved once, when the collection is read, and
that path is both the one checked and the only one read: `SKILL.md`, the
root listing, the walk, every file read and the linters' copies of the
scripts all go through it, never through the child's name again. A child
re-pointed or swapped for a link during the run is therefore never read
where it now leads: a linked child is still evaluated at the target its
`link` names, and a folder that no longer resolves to the path checked is
reported (`Symlink not read: . -> new target`, or an error saying it
changed after it was checked) and nothing more is read from it. Every file
read is checked after it is opened: the open file must be the one its path
names inside the checked folder. `asm audit security <collection>` walks
each child's checked real path the same way.

A `github:` source is untrusted content, so there a skill folder or subpath
that links outside the clone is not evaluated: its result is an error
`Symlink not read: name -> target (directory, NOT read)`.

## Eval cases beside the skill folder

Agent skills ship only what an agent needs; human docs, evals and tests live
outside the skill folder so they are never installed or loaded. `asm eval`
therefore looks for a skill's eval cases in two places, the first that
exists winning ([#980](https://github.com/luongnv89/asm/issues/980)):

1. `<skill>/evals/evals.json`, read from the confined walk like every other
   file in the folder;
2. `evals/evals.json` in the skill's docs folder, chosen as skill-creator's
   `scripts/docs_folder.py` chooses it: `<parent of parent>/meta/<name>/`
   when that is a folder by `stat` (a linked `meta/` or `meta/<name>/`
   counts, as with `Path.is_dir()`), and otherwise `<parent>/<name>-docs/`.
   A skill folder that is its git repository's top level (`.git` is a
   folder holding a regular `HEAD`, or a gitfile) has no outside location.
   asm thus picks the folder skill-creator writes to; a link chosen this way
   is reported, never read (below). Two known differences, both from asm
   not asking git: a `.git` file whose `gitdir:` names no repository is a
   top level for asm but not for git (asm then reads nothing outside the
   skill folder), and a `.git` link to a real git folder is a top level for
   git but not for asm (asm then reads the docs folder, by the rules below).

`<name>` is the skill folder's name and `<parent>` the folder holding it,
both taken from the skill folder's real path. Location 2 is the exception
to the rule above, and it is kept narrow:

- **One fixed relative path.** asm reads at most the one location the rule
  picks, and never falls through to the other. If the other one also holds
  an `evals/evals.json`, reached through real folders only, it is named in
  `evalCases.ignored` and never opened. Nothing else in `<name>-docs/` or
  `meta/<name>/` is listed, walked or read, and the skill's walk is not
  widened: the docs folder adds no file to any check.
- **Every folder on the way must be a real folder** by `lstat`
  (`<name>-docs`, `evals`; `meta`, `<name>`, `evals`). A link at any of them
  is not followed. A missing folder, or a file where a folder belongs, means
  the location does not exist. A linked `meta/` or `meta/<name>/` is still
  chosen as the docs folder (the choice is one `stat`, a metadata check
  inside the same bounds), then reported as a link and not read; the other
  location's `evals/evals.json` is named in `ignored`.
- **The file must be a regular file**, by `lstat`, opened with `O_NOFOLLOW`
  and `O_NONBLOCK`; its descriptor's `fstat` must be the inode `lstat` saw.
  Then, before any byte is read, the path must still resolve to itself
  (`realpath`) and name that same inode (`stat`), and, on Linux, the
  kernel's own path for the descriptor (`readlink /proc/self/fd/<fd>`) must
  be that path. That last check is one lookup, so a folder on the way
  swapped for a link around the open, or swapped back and forth between the
  checks, reads nothing, not even bytes that are then discarded. Nothing is
  read either when that path differs, or `readlink` fails for a reason other
  than a missing, denied or non-link `/proc/self/fd` entry (`ENOENT`,
  `ENOTDIR`, `EACCES`, `EPERM`; `EINVAL` on illumos, where those entries are
  aliases, not links; `ERR_ACCESS_DENIED` under Node's permission model),
  which is a change (`ENAMETOOLONG`: the open file's real path is a page or
  longer, so it is not that path). Without `/proc` (macOS, Windows), with it
  denied, or with entries that are not links (illumos), only the two path
  checks guard the read; see "Known limits".
  The read is bounded: at most `MAX_FILE_SIZE + 1` bytes (512 KiB + 1) are
  read, and a file larger than `MAX_FILE_SIZE` is refused, not counted.
- **A link, FIFO, socket or device is ignored and reported as not read**:
  `evalCases` is `unreadable` with every count `0` and a `notRead` reason
  (`../my-skill-docs/evals is a link`, `it is a FIFO, socket or device, not
a regular file`, `it is over 512 KiB`). Such an entry still counts as the
  location that exists. The same holds for `<skill>/evals/evals.json`: a
  FIFO, socket or device there is not opened and stops the search.
- **A remote source stays in its clone.** For `asm eval github:…` and the
  index build (both its direct evaluation and its provider pass), the
  outside location is read only when it lies inside the clone, and a
  location outside the clone is not looked at, even to choose between the
  two. A skill at the clone's root therefore uses location 1 only.
- **A linked skill reports real paths.** When the path given is not the
  skill's real folder (an `asm link` install), `file`, `searched` and
  `ignored` are absolute real paths, never relative to the link.
- **Paths in `expected_loads.files` resolve against the skill folder**, not
  the folder the `evals.json` came from, and must lie inside it, as before.

The file is counted (cases, negative triggers, routing cases), not printed.
The only text from it that can reach the report is an `expected_loads.files`
path that is missing from the skill folder or points outside it, echoed in a
`missing-expected-load` warning with control bytes stripped, cut to 120
characters, at most 20 listed. None of it changes a score.

## Linked folders

The folder you name, or an installed skill's folder, may itself be a link or
sit under one: an `asm link` dev install, a library install, a linked HOME.
It is followed, and the report shows its real path (`resolvedPath` in
`--json`, `Resolved:` in text). Links inside it then follow the rules above.

Every file read inside the folder is bounded. It is opened non-blocking,
`fstat` is checked on the descriptor (regular files only), and at most
`512 KiB + 1` bytes are read. `asm eval` raises that bound to the file's
size as the walk saw it, so a large file inside the folder is still read in
full.

## Linked provider folders

When a provider's skills folder (or any folder above it) is a link to a real
folder — for example `~/.claude/skills -> ~/skills`, `~/.claude -> ~/dot/claude`,
or `.claude/skills -> ../skills` — deleting or replacing a real folder at that
path would delete or overwrite the user's real collection. asm therefore
decides from the disk alone, never from the lockfile
([#1022](https://github.com/luongnv89/asm/pull/1022),
[#1026](https://github.com/luongnv89/asm/pull/1026);
`linkedAncestorOf` at `src/utils/path-overlap.ts:186`,
`linkedRemovalRefusal` at `src/utils/path-overlap.ts:210`,
`linkedTargetRefusal` at `src/installer-core.ts:1410`):

- **An entry that is itself a link is only unlinked** (`lstat` first, never
  followed), including a link inside a linked provider folder or a dangling
  link.
- **A real folder reached through a linked ancestor is refused** for deletion
  or replacement across provider installs and removals. asm reports where the
  folder really lives (`it really lives at <realpath>`) and removes or copies
  nothing for it. With `-p all`, the linked-target preflight checks the primary
  target only (unlike the source-overlap preflight, which also refuses a
  secondary target sitting inside the source at
  `src/installer-core.ts:1447,1455`); when the primary target is not refused,
  it may be replaced while any existing non-symlink folder at a secondary
  provider target (including a real folder under a linked provider folder) is
  left untouched and skipped rather than reported as a refusal
  (`src/installer-core.ts:1574,1616`). This
  linked-target and source-overlap preflight does not cover
  `asm install --library`, which writes to the library folder and skips that
  preflight (`src/commands/install-run.ts:755`).
- **Ancestor skip rules** (`src/utils/path-overlap.ts:191`): a parent that
  contains `HOME` is skipped (so a linked home such as `/home -> /data/home`
  does not trigger refusal). For `project`-scope entries, a parent that
  contains `process.cwd()` is skipped as well; `global`-scope entries (and
  callers without a scope, such as `asm link`) get no `cwd` skip.
- **Fresh installs and unlinked folders are unchanged**: installing a fresh
  skill name when nothing exists at the target still writes into the linked
  provider folder, and a real folder under an unlinked provider folder is
  deleted or replaced as before. Separately, for provider installs, a blocking
  primary-target overlap with the source (including through a linked provider
  folder) — or, with `-p all`, a secondary link path sitting inside the source
  (`src/installer-core.ts:1447,1455`) — is refused before anything is removed
  or copied and exits `1` ([#1020](https://github.com/luongnv89/asm/pull/1020);
  `findPathOverlap` at `src/utils/path-overlap.ts:102`,
  `findTargetSourceOverlap` / `blockingTargetOverlap` / `findInstallBlocker` at
  `src/installer-core.ts:1357,1389,1447`). Two exceptions apply instead of
  exit `1`: (1) when the primary target is itself a symlink whose target meets
  the source only where it leads and the source path does not resolve through
  that symlink, it is not refused — a forced install (`-f`) unlinks that
  symlink and writes a copy (`src/installer-core.ts:1395,1495,1508`); (2) with
  `-p all`, when the primary target is elsewhere and not blocked, a secondary
  provider target that is the source, holds it, or links to it is skipped
  (recorded in `providersSkipped`) while the primary install proceeds
  (`src/installer-core.ts:1595,1640`).

### What is refused and exit codes

| Command                                                                                                          | Behaviour on a real folder reached through a linked ancestor                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Exit code                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `asm uninstall` (`src/uninstaller.ts:322`, `src/commands/uninstall.ts:201`)                                      | Refuses before the plan or prompt, lists real path(s), prints `Refused to uninstall "<name>". Nothing was removed.`; `cleanEmptyParentDirs` (`src/uninstaller.ts:337`) never removes a linked parent                                                                                                                                                                                                                                                                                                                                                                                          | `1` (`0` after deleting the copy by hand when no matching targets remain on disk and only the stale lock entry is forgotten via `src/commands/uninstall.ts:150` / `removeLockEntryIf` at `src/utils/lock.ts:65`)                                                                                                |
| `asm audit -y` (`src/commands/audit.ts:156,176,204,222`)                                                         | In text mode, skips refused duplicate copies once the content check passes or `--force` is supplied, prints `Skipping <reason>`, and removes nothing for them; `--json` and `--machine` return the audit report before removal or refusal checks and remove nothing                                                                                                                                                                                                                                                                                                                           | `1` in text mode when a linked-folder refusal runs (`src/commands/audit.ts:258`); `0` with `--json` / `--machine` (`src/commands/audit.ts:156,176`), or without `--force` when a differing/unverifiable duplicate is skipped before the refusal check and no other refusal occurs (`src/commands/audit.ts:204`) |
| `asm link -f` (`src/linker.ts:73,100`, `src/commands/link.ts:105`)                                               | Also refuses a link path the source resolves through (`resolvesThrough` at `src/utils/path-overlap.ts:140`) or that overlaps the source; prints `Nothing was removed or linked.`                                                                                                                                                                                                                                                                                                                                                                                                              | `2` for a single skill (`src/commands/link.ts:434`); `1` in multi-skill or multi-path mode (`src/commands/link.ts:328,525`)                                                                                                                                                                                     |
| `asm install -f` and plain reinstall (`src/commands/install-run.ts:762`, `src/installer-core.ts:1470,1574,1616`) | `-f` does not override; refuses the whole batch before anything is removed or copied when a primary target is a real folder under a linked ancestor. With `-p all`, the linked-target preflight checks only the primary target (the source-overlap preflight still checks secondary targets for sitting inside the source at `src/installer-core.ts:1447,1455`): when the primary target is not refused, it may be replaced while a secondary target that is an existing non-symlink folder (including under a linked provider folder) is skipped untouched rather than reported as a refusal | `1` when a primary target is refused (`0` when `-p all` only skips an existing non-symlink secondary target and no other refusal or failure occurs)                                                                                                                                                             |
| `asm update`, `--all`, and `--rollback` (`src/updater-updates.ts:526`)                                           | Marks the skill `failed` with its real path, leaves it untouched, and continues with other skills                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `1` in text, `--json`, and `--machine` (`src/commands/outdated-update.ts:227,233,314`)                                                                                                                                                                                                                          |
| `asm bundle install --force` (`src/installer-core.ts:1470,1574,1616`, `src/commands/bundle.ts:464,499`)          | Marks the skill `failed` with its real path when the primary target is refused and continues with other skills; with `-p all`, when the primary target is not refused, it may be replaced while an existing non-symlink folder at a secondary target is skipped untouched                                                                                                                                                                                                                                                                                                                     | `1` when any skill fails (`src/commands/bundle.ts:539`); `0` when `-p all` only skips an existing non-symlink secondary target and no skill fails                                                                                                                                                               |
| `asm import --force` and interactive "use imported" (`src/importer.ts:842,946,993`)                              | When a different installed copy is selected as the source, marks the skill `failed` with its real path, leaves it untouched, and continues with other skills; when the only matching installed source is that same folder, the self-import guard skips it (`Already installed.`, `src/importer.ts:946`) before the refusal check                                                                                                                                                                                                                                                              | `1` in both text and `--json` when a different installed copy is refused, with the skill reported in `failed` (`src/commands/export-import.ts:300`; changed from `0` in `--json` by [#1028](https://github.com/luongnv89/asm/pull/1028)); `0` when skipped because the only matching source is that same folder |

### Limits of the linked-provider-folder rule

These limits come from [#1020](https://github.com/luongnv89/asm/pull/1020),
[#1022](https://github.com/luongnv89/asm/pull/1022), and
[#1026](https://github.com/luongnv89/asm/pull/1026) and remain open:

- **Dotfiles / stow behaviour change:** a copy that asm itself installed into
  a linked provider folder (such as `~/.claude -> ~/dot/claude` or
  `~/.claude/skills -> <collection>`) can no longer be uninstalled,
  reinstalled, updated, or overwritten by `asm import` through asm. Delete
  the folder by hand first, then install again or run `asm uninstall <name>`
  to forget its lock entry. The lock-only cleanup path runs only when no
  matching targets remain planned on disk (`src/commands/uninstall.ts:150`):
  if another provider or scope copy of `<name>` still exists, narrow the
  command with `-p`/`-s`, otherwise `asm uninstall <name>` plans removing
  that remaining copy too if confirmed. (An `asm link` symlink in that folder
  is still unlinked.)
- **Library installs excluded from provider-folder preflight:** `asm install --library`
  skips the linked-target and source-overlap preflight
  (`src/commands/install-run.ts:755`), so library installs are outside the
  provider-folder refusal guarantee above.
- **Check-then-act race:** the linked-ancestor and source-overlap checks run
  before `rm`, `rename`, or `cp`. A real folder swapped for a link between
  the check and the removal or copy is not covered.
- **Windows is not tested in CI:** CI runs on Linux only. Windows junction
  and logical-`cwd` cases are covered only by unit tests that stub
  `process.cwd()`. On macOS, a provider path outside `HOME` and the project
  under a system link (such as `/tmp -> private/tmp`) is treated as reached
  through a link, whereas a link containing `HOME` (such as
  `/var -> private/var` for a temp `HOME` under `/var/folders`) is skipped.
- **Real-folder relocation into a linked provider folder:** during
  `asm uninstall -p <tool>`, once the removal check passes on an unlinked
  source folder, the relocation step (`executeRemoval` at
  `src/uninstaller.ts:395,418`) can still move that real folder into a
  surviving tool's slot inside a linked provider folder (it moves the folder
  rather than deleting anything there).
- **TUI refuses without saying so:** the TUI calls `executeRemoval`
  (`src/index.tsx:223,326`) and ignores the returned log, so a linked-folder
  refusal removes nothing but shows no refusal message.
- **`asm install --method vercel`:** `executeNpxSkillsAdd`
  (`src/commands/install-run.ts:334`) runs before asm's linked-target check
  (`src/commands/install-run.ts:762`). When asm refuses afterwards, its
  message says asm removed and copied nothing, but `npx skills add` ran
  first and may already have written into the current folder (one author run
  observed `npx skills add` 1.10.1 modifying a project target through
  `.claude/skills -> ../skills`, though later review runs did not reproduce
  that).
- **Unlinked folder holding a local source:** because the rule decides from
  the disk alone without consulting the lockfile, a real unlinked provider
  folder (for example a real `.claude/skills/x`) that happens to hold a local
  source recorded in the lock is not refused by this rule.
- **Cross-process stale-lock race:** `withFileMutationLock`
  (`src/utils/atomic-file.ts:66`), used by `removeLockEntryIf`
  (`src/utils/lock.ts:65`) when forgetting a manually deleted copy's lock
  entry, serializes writers within one process only. A concurrent
  `asm install` in another process that lands between the re-check and the
  lock write can lose its new lock entry; files on disk are unaffected.
- **Simulated alias matching:** `#1020`'s `dev`/`ino` alias check was tested
  with a mocked `realpath` rather than a live Linux bind mount. (The earlier
  execute-time install exit-code and dangling-link `EISDIR` gaps in
  [#1027](https://github.com/luongnv89/asm/issues/1027) were fixed in
  [#1028](https://github.com/luongnv89/asm/pull/1028).)

## Known limits

- Discovery (`asm install` of a collection, the index) follows a sub-folder
  that is itself a link, as a linked skill folder is followed by design (see
  "Linked folders"), so a `SKILL.md` inside such a folder is read (tracked in
  [#753](https://github.com/luongnv89/asm/issues/753)).
- `asm eval` gives a skill with no licence file credit for the repository's
  (#771): it lists the names in the folders above the skill, up to the git
  root, and `stat`s a `LICENSE` candidate there. It never opens a file
  outside the skill folder.
- The walk resolves each entry, checks it, and then opens it by path. A link
  swapped in during that window could be followed (TOCTOU). It needs a writer
  racing the scan inside the folder. A `SKILL.md` read by `asm install` or
  `asm get` is the exception: it is read through a descriptor checked to be
  inside its folder, so a swap after the check reads nothing.
- Off Linux (no `/proc`, `/proc` denied, or its fd entries not links, as on
  illumos), the outside eval location's
  pre-read guard is two
  separate path lookups (`realpath`, then `stat`). A folder on the way that a
  racing writer swaps to a link, back to a real folder, and to a link again
  between them passes both, and the outside file is read and counted (its
  case counts, never its text). It needs a writer in the parent of
  `<name>-docs/` or `meta/<name>/` racing the scan; on Linux the
  descriptor-path check closes it.
- On a case-insensitive filesystem (macOS, Windows, or a Linux casefold
  folder on ext4 or tmpfs), a `<Name>-Docs` folder whose case differs from
  the skill folder's, or a skill path typed in another case, can fail the
  pre-read real-path or descriptor-path check. It is then reported as "it
  changed while it was read" and not read: safe, but a confusing message.
  The Linux casefold case is untested.
- `asm install --method vercel` hands the source to the Vercel skills CLI. A
  local source is checked first and refused when any `SKILL.md` in it links
  outside its folder; a remote source is cloned by that CLI, out of asm's
  reach, and only asm's own install that follows is checked.
