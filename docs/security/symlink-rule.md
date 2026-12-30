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
  `node_modules` and nested `.git` folders are not scanned either; the audit
  and the previews name them, with their file count, as content they did not
  read, and the verdict is at least `warning`
  ([#1125](https://github.com/luongnv89/asm/issues/1125)). `asm eval` skips
  them silently, as before.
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
  `[Symlinks not read]` and label the skill **High Risk**. Whether
  `asm install` then copies such a link is tracked in
  [#753](https://github.com/luongnv89/asm/issues/753).

When `asm install` and `asm update` copy a skill, a relative link whose
target stays inside the copied folder (by its text and by its real path,
through real files and folders only, never through another link) keeps its
relative text, so it still resolves in the installed copy. Every
other link (one that leaves the folder, is absolute, dangles or loops) is
left out of the copy and named
([#819](https://github.com/luongnv89/asm/issues/819),
[#1019](https://github.com/luongnv89/asm/issues/1019)).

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
