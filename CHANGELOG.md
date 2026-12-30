## Unreleased

### Security

- Bump the locked es-toolkit from 1.46.0 to 1.54.0, out of the range of the high-severity advisory [GHSA-mc5p-3gj7-h877](https://github.com/advisories/GHSA-mc5p-3gj7-h877) (CVE-2026-144776, es-toolkit 1.26.0 to before 1.53.1: `template` in `es-toolkit/compat` can compile attacker-controlled options into code). es-toolkit is a dependency of ink, which draws the interactive TUI — @luongnv89
- Bump the locked parse5 from 8.0.1 to 8.1.1, out of the range of the high-severity advisory [GHSA-wp8c-jm64-5g84](https://github.com/advisories/GHSA-wp8c-jm64-5g84) (parse5 7.0.0 to 8.1.0: denial of service). parse5 is a dev dependency, used through jsdom in the website tests, so the published `agent-skill-manager` package was not affected — @luongnv89
- Bump the locked vite from 8.3.5 to 8.3.8 and raise the dev dependency range to `^8.3.8`, so no install resolves a vite in the range of the critical advisory [GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7) (vite 8.3.0 – 8.3.6: a development server exposed to the network permits remote code execution). vite is a dev dependency used to build and test the website, so the published `agent-skill-manager` package was not affected; `npm audit --audit-level=high` passes again ([#1081](https://github.com/luongnv89/asm/issues/1081)) — @luongnv89

### Performance

- Stop `asm search` and `asm index search` reading and parsing the whole bundled index (about 40 MB in 88 files) on every search. `npm run preindex` now also writes `data/skill-search-index.json` (about 3 MB), which holds for each bundled skill only the fields that filter, score and order results, and where the skill's record is in its index file. A search ranks over that file, then reads only the records of its hits. Results are the same as before for the same query. Measured on one machine with an empty user index, the index search inside one process went from 135–160 ms to 30–50 ms, and `asm index search pdf --json` takes about 0.13 s in all. The slim file is used only when it lists exactly the bundled index files at their current sizes and every hit's record still has the name, path and description it was ranked by; otherwise the search reads the full index as before. Repos in the user's own index (`asm index ingest`) are still read in full on each search, so a user index that holds every bundled repo saves nothing. `npm run preindex -- --search-only` rebuilds the slim file without cloning anything ([#1051](https://github.com/luongnv89/asm/issues/1051)) — @luongnv89
- Check all of a skill's Python scripts in one `python3` process in `asm eval`, instead of starting one per script. With two or more `.py` scripts, one process is given every script's private copy and writes one result line per script; findings, their order and the score are the same as before. Any script that process gives no complete result for is checked on its own as before, whatever the reason: the process could not start, was killed, exited early or printed something else. So no script is dropped, and none is charged for another's failure; that path costs one more `python3` per such script. A skill with one Python script, and shell scripts, are checked as before. Measured on one machine (Apple silicon, Node 26, Python 3.15) with `node bench/run.mjs --scenario eval --runs 15 --warmup 3` (one skill with 20 Python scripts), the whole `asm eval` run went from a median of 235–242 ms to 170–198 ms over two runs of each build ([#1052](https://github.com/luongnv89/asm/issues/1052)) — @luongnv89

### Features

- Add the `adapt-skill-to-model` skill: it updates an existing skill for a specific model (Claude, GPT, Gemini or any other) from the vendor's current prompting guide, or one you supply, and moves skills between agents such as Claude Code and Codex. It targets Anthropic's latest model when none is named, keeps business rules, limits, approval steps and exact commands, and writes a report with a source for every change.
- `find-me-skills` 1.6.1 → 1.7.0: it now answers "which skills do I run, and when?" for any project situation. The new `references/situations.md` reads the situation from the user and from read-only signals in the repo, builds a short path from ten moves (understand, decide, clear, protect, change, prove, explain, ship, reach, equip), and cuts it to the user's limits, such as time, tokens or "nothing may change". Every skill name is checked with `asm search`; a step with no match is shown as a gap. It warns before recommending a skill that merges or publishes without asking. Three new evals.
- Refresh the bundled index of `luongnv89/skills`: 44 → 57 skills, so `asm search` now finds `automation-ready`, `codebase-optimizer`, `cut-release` (renamed from `ship`), `verify-setup` and 10 more.
- skill-creator (now `2.7.0`) rests its PASS on running the skill, not only on reading it ([#898](https://github.com/luongnv89/asm/issues/898)). When an instruction changed, the eval floor runs against a snapshot of the old version; without those runs the verdict reads `PASS (static only — behaviour not tested)`. Each happy-path eval runs at least 3 times per configuration, and `scripts/aggregate_benchmark.py` reports a noise band per eval (the spread between identical runs), a verdict (`improved` only when the difference is larger than the band) and the assertions that pass everywhere. A skill with ordered steps must carry an `## Error recovery` failure→fix table, and `scripts/quick_validate.py` warns when it is missing: **a skill that passed Gate 1 before can now get this warning**. On a major version, or on request, the skill is also compared blind with no skill, which can mark it a `RETIRE candidate`. The adversarial review checks five more defect classes, and one eval runs from an empty home folder — @luongnv89

### Bug Fixes

- Never rate a skill safe when part of it was not read ([#1125](https://github.com/luongnv89/asm/issues/1125)). `asm audit security` rated a skill SAFE, without a word, when a dangerous script sat in `node_modules`, in a nested `.git` folder, in a file over 512 KB or in a text file named like an image, and `asm install` then copied it. The audit now names everything an install copies and it did not read, with its size or file count, in a "Content not read" section, in the verdict reason, and in `unreadContent` (`--json`) and `unread_content` (`--machine`). A file with a binary extension is judged by its content: text is scanned like any other file, and real images, fonts, audio, video and documents are listed (`mediaFiles`, `media_files`) and keep the verdict as it was. Over 512 KB a file needs a media or document name as well as the content: a large `run.sh` or `.mcp.json` that looks like an image is named as not read. The `asm install` and `asm get` previews show the same content as a high-risk warning. **Behaviour change:** skills that ship archives, executables or other binary files under any name, `node_modules` or very large files are now at least `warning`, so `asm update` holds them until you pass `--yes`, and `asm publish` until you pass `--force`. A binary file with any other extension or none (`.tgz`, `.pyc`, a bare executable), UTF-16 text and text with a NUL byte are still scanned as text, and are now named as well. A script inside or appended to a valid image or document that is over 512 KB or has a known binary extension is still not reported, a file built to look like media can still run as a script, and documentation files other than `SKILL.md` are still not scanned ([#782](https://github.com/luongnv89/asm/issues/782)) — @luongnv89
- Report outdated library skills ([#1117](https://github.com/luongnv89/asm/issues/1117)). `asm outdated` never looked at skills installed with `asm install --library`, so nothing said that an update existed. It now checks them by the same rules as installed skills and lists them in a second table, each row marked `library`, with the command that updates them; `--json` has them in the new keys `librarySkills` and `librarySummary` (always present; `skills` and `summary` are unchanged), and `--machine` rows carry `"library": true`. **Behaviour change:** the table output also exits 1 when a library skill is outdated, removed upstream or could not be checked, or when the library lock cannot be read. `asm update` still does not update library skills, and now says so and names `asm library update`, instead of "not found in lock file" for a library-only name — @luongnv89
- Fall back to SSH for private repositories in `asm library update`, `asm outdated` and `asm update`, `--rollback` included ([#1118](https://github.com/luongnv89/asm/issues/1118)). They always used HTTPS, so on a machine with SSH access only every private skill failed, and `-t ssh` was accepted and ignored. They now take `-t, --transport <https|ssh|auto>` as `asm install` does: `auto`, the default, goes on to SSH when HTTPS fails for lack of credentials, and tries each repository over HTTPS once per run. `asm outdated` never asks for a GitHub login in the terminal unless you pass `-t https`. When both fail, both reasons are shown. A lock source whose owner or repo `asm install` would refuse no longer reaches git, and a git error in `asm library update` keeps its line breaks — @luongnv89
- `find-me-skills` 1.7.0 → 1.7.1: fix what trial runs exposed. It checks that the installed copy of a skill has the mode it recommends, not only that the skill exists; gives a path that works without GitHub, where the agent carries out the plan file itself; and, for an unattended run, asks about uncommitted work, permission prompts and whether the app starts. It also says when `verify-setup` fits better than `test-coverage`, reads old dependencies and a missing remote as signals, and reports `WAITING` instead of `PARTIAL` while the user's answer is open. One new eval.
- Fix six entries of the predefined bundles (`content-writing`, `frontend-dev`, `ios-release`, `marketing`) that pointed to `luongnv89/skills` folders under `extras/`, which no longer exists: the skills moved back to `skills/`. The pinned exceptions in `src/bundler.test.ts` are gone, because the refreshed index lists every one of these skills.
- Stop skill-creator's `scripts/aggregate_benchmark.py` reporting a better skill as worse: with an `old_skill` baseline it took the configurations in alphabetical order and printed old minus new, so an improvement of 0.08 read `-0.08`. The skill under test now always comes first. The script also exits 1 when it finds no graded run, instead of writing an empty benchmark, and the eval viewer finds the prompt for runs kept in `<configuration>/run-<k>/` folders and no longer crashes when one run has no `eval_metadata.json` — @luongnv89
- Keep the installed folder when `asm link --force` cannot put a link in its place. The folder was deleted before the link was made, so a delete that stopped part-way (a read-only folder inside it) or a link that could not be made left it half removed or gone. What is at the link path (a folder, a link or a file) is now moved aside and removed only once the link is made; if the link cannot be made it is put back as it was, nothing is left beside it, and asm still exits non-zero. A read-only folder of yours inside the installed one no longer stops the link. The same holds when `asm install` links a skill from another tool. An old folder that asm can see it could not remove (it holds a folder of another user that you cannot write to, or a path too long to reach) is refused before anything is moved, and the error names what is in the way. Should the removal still fail once the link is made (an immutable file, say), the old folder is left beside the link and named in a warning (`warning` in the `--json` output of both commands) ([#1103](https://github.com/luongnv89/asm/issues/1103)) — @luongnv89
- Keep a listed skill's real path on the folder its content was read from when the scanned skills folder is a link that is pointed elsewhere during the scan. A skill read from the old folder could be listed with its real path in the new one, and `asm audit` could then take it for the new folder's skill and drop one of the two. The scan now resolves the skills folder once and reads every skill through it, so it reports the folder the link led to when the scan started; it no longer resolves each skill again afterwards, which ran without a concurrency limit ([#1012](https://github.com/luongnv89/asm/issues/1012)) — @luongnv89
- Keep the installed copy of a skill when `asm install` fails while it replaces it (a reinstall, with or without `-f`, `-p all` and `asm bundle install --force` included). The old copy was deleted before the new one was written, so a file that could not be copied, or script dependencies that did not install, left it gone or half removed. The new copy is now written in full beside the old one, script dependencies included, and swapped in only then; on a failure, Ctrl-C or a closed terminal, the old copy stays as it was, nothing is left beside it, and asm still exits 1. A signal that comes during that final swap leaves either the complete old copy or the complete new one. This needs a skills folder asm can write to: replacing a skill in one it cannot write to now fails with nothing changed. A read-only folder inside the installed copy no longer stops a reinstall or leaves a backup folder behind, for `install`, `install --library` and `update`, as was already so for `import`. For `install` without `--library`, `import` and `update`, an old copy that still cannot be removed is named in a warning (`warning` in `--json` and `--machine`) ([#1082](https://github.com/luongnv89/asm/issues/1082)) — @luongnv89
- Stop the **Legacy skill folders** advice of `asm doctor` calling an old Pi skill folder safe to delete while an old link still needs it. When a link in `~/.pi/skills` led into a duplicate there and its name was taken in `~/.pi/agent/skills` by a broken link or a file, one run said to remove that and to delete the duplicate, which could delete the only copy of a skill. Now the note for the duplicate says to keep it and names the link, also when Pi has its own skill under the link's name. While an old link has to wait, the other old links and folders it leads through are left as they are too. The same now holds for a link in `~/.pi/agent/skills`, or inside an old skill folder, that leads into the duplicate: doctor does not move such a link, so a note of its own says what to copy and where to make the link again. A link in `~/.pi/agent/skills` into an old skill that is only moved gets such a note too, since the move would break it. This holds as well when the old folder has an entry of the link's name that is a broken link or a link to a skill Pi already reads ([#1106](https://github.com/luongnv89/asm/issues/1106)). When Pi's entry of a name is a link that leads through an old skill, or to another skill there, the old skill of that name is no longer called a duplicate ([#1101](https://github.com/luongnv89/asm/issues/1101)) — @luongnv89
- Stop the **Legacy skill folders** advice of `asm doctor` leaving a Pi skill link that points at nothing. A link in `~/.pi/skills` that leads into another skill there was made again to the old place even when that skill was not moved in the same run, so it broke once the skill was moved or deleted later. Now, when the skill is also in `~/.pi/agent/skills`, the link is made to Pi's copy; when Pi's copy lacks what the link leads to, or the skill cannot be moved yet, a note says what to do first, and the old copy is not called safe to delete. The old folder is no longer called a duplicate to delete when Pi's entry is only a link to a folder inside the old one, which could delete the only copy (a link that gets there through another link is not noticed). When Pi's entry of a name is a link to a file, or a FIFO, the note says so instead of calling it a file ([#1083](https://github.com/luongnv89/asm/issues/1083)) — @luongnv89
- Stop `npm run test:e2e` failing three catalog ranking checks on a machine whose generated `website/catalog.json` (gitignored) is from another build than the tracked `website/*-stats.json`. The run now skips the checks that compare them, prints that the generated catalog files are out of date and how to rebuild them; with `CI` set the mismatch still fails, with the same message. The catalog build stamps the stats files with the catalog's own `generatedAt`, so a catalog built before this change counts as out of date until it is rebuilt ([#1072](https://github.com/luongnv89/asm/issues/1072), [#1080](https://github.com/luongnv89/asm/issues/1080)) — @luongnv89
- Name the script by its path in the skill in the `Linter exited with code …` warning of `asm eval`. The warning quotes the linter's output, which named asm's private copy of the script (`…/asm-lint-XXXXXX/0/locked.py`, for a Python script the linter could not read), a path no user has and that changed on every run. The same skill now gives the same text on every run. A shell script that shellcheck cannot read now gets this warning too and loses a point; before, it counted as linted and clean ([#1069](https://github.com/luongnv89/asm/issues/1069)) — @luongnv89
- Make `asm uninstall <skill> -p <tool>` safer and its output accurate. When the removed tool's folder is to be moved into another tool's slot and that slot turns out to hold a real folder or file instead of a link (one that appeared after the scan), the uninstall now stops with `Failed to relocate real folder: … is not a symlink, so it was not replaced`, exits 1 and keeps both; before, what was there was removed recursively to make room ([#1059](https://github.com/luongnv89/asm/issues/1059)). The removal plan says `Links will be repointed to the kept copy: …` when only links change, and prints `Real folder relocation: …` only when a folder is moved ([#1060](https://github.com/luongnv89/asm/issues/1060)). `Cleaned AGENTS.md block in: …` is printed only for a file a block was removed from, not for every `AGENTS.md` path checked, with or without `-p` ([#1061](https://github.com/luongnv89/asm/issues/1061)) — @luongnv89
- Stop the repo's own `verify` skill deleting a project skill: its uninstall step (F10) ran `asm uninstall hello-world -y`, which removes every matching install, so a `hello-world` installed at project scope in the repository (`.agents/skills/hello-world`) went with the link the run had made in its isolated home. The step now passes `-s global`, which limits it to that home. `asm uninstall` itself is unchanged ([#1068](https://github.com/luongnv89/asm/issues/1068)) — @luongnv89
- Make the bundled skills clean up after themselves at every end of a run, early stops and declines included, not only after success. Seven of the nine skills in this repo left files behind; `find-me-skills` and `skill-changelog` leave none. Each run now has its own named folder, one command checks that folder's parent, name, owner and real path before it deletes it, and anything kept is reported with its path, size and reason. Leftovers of earlier runs that have not changed for 7 days are listed and removed only after a separate yes. `docs/skill-cleanup.md` records what each skill writes, removes and keeps. Changed: `refresh-index` 1.5.0 (no longer shares and deletes a fixed `/tmp/refresh-index`, which a second run could be using), `skill-index-updater` 2.5.0, `skill-install-improved` 1.5.0 (keeps the improved copy when the install fails, is declined, or is aborted after a blocker, and copies a linked local folder's contents, so the original is never edited through the link), `skill-upstream-pr` 1.3.0 (deletes the clone only when all its work is on the fork, or nothing changed), `skill-creator` 2.6.0, `skill-shortener` 1.2.0 (keeps the snapshot until you accept the result, and restores by copying it beside the skill and swapping, so a failed or misdirected restore no longer empties the skill) and the repo's own `verify` skill. **Folders from older versions:** `skill-index-updater` and `skill-install-improved` used unnamed `tmp.XXXXXXXXXX` folders, which cannot be told apart from other tools' folders, so the skills do not offer them; check your temp folder by hand if you ran those versions often ([#1090](https://github.com/luongnv89/asm/issues/1090)) — @luongnv89
- Make `asm install` exit 1 when any skill fails while it is being installed, in every output mode: it listed the skill as failed but exited 0 outside `--library`, so scripts and CI read a failed install as a success. The summary names each failed skill and the other skills in a batch (`--all`) stay installed. **Behaviour change:** on such a failure `--json` now prints `{ "success": false, "error": "1 skill(s) failed to install: w4", "installed": [...], "failed": [{ "name", "error" }] }` instead of the installed results alone (`[]` when nothing installed), and `--machine` prints an `INSTALL_FAILED` error envelope with `installed` and `failed` in `error.details` instead of `status: "ok"`; the output on full success is unchanged. **Behaviour change:** `asm import --json` now exits 1 when any skill fails, as `asm import` without `--json`, `asm update --json`/`--machine` and `asm bundle install --json` already did, so `--json` never changes the exit code. An install target that is a dangling link (one leading to a path that does not exist) was taken for a missing target, so the copy met it and failed with `EISDIR`; it is now unlinked, never followed, and the install goes on, as for a target that is a live link. This applies to `asm install` (with or without `-f`, any output mode) and `asm bundle install`. A real folder reached through a linked provider folder is still refused ([#1027](https://github.com/luongnv89/asm/issues/1027))
- Install Pi skills where Pi reads them — **behaviour change for Pi users**: the built-in `pi` provider's global folder is now `~/.pi/agent/skills` (pi-coding-agent's `getAgentDir()` + `/skills`), not `~/.pi/skills`, which Pi does not read as its global folder, so `asm install -p pi` lands where Pi loads it and `asm list -p pi` finds skills there. The project folder stays `.pi/skills`. A saved config whose `pi` global is exactly `~/.pi/skills` (the old default, saved on first run) is read as `~/.pi/agent/skills` (the file is not rewritten); any other value you set is kept, and to keep the old folder deliberately write it another way (`~/.pi/skills/` or an absolute path). Skills already in `~/.pi/skills` are not moved: `asm list` still lists them as Pi global skills, with a `legacy-provider-path` warning in `--json` and a line saying Pi does not read the folder as its global folder; `asm uninstall … -p pi` still removes them and notes it in the removal plan; a skill disabled there is still listed and `asm enable` still enables it; `asm search --fuzzy` still finds them; `asm doctor` adds **Legacy skill folders**, which prints one command per entry that moves it without overwriting (`mv -n`; a link, such as the relative ones `-p all` makes, is made again with its absolute target, since a relative link would break one folder deeper; a link whose target is already in `~/.agents/skills`, which Pi also reads, is only removed; a name already in `~/.pi/agent/skills` is left for you to compare, unless both names are the same folder, as when one Pi folder links to the other, which is not reported at all; PowerShell commands on Windows, where a link is made again as a junction and the old one removed only if that worked), and counts a locked skill in the old folder as installed. In `asm doctor --json` and `--machine` the commands are a `commands` array and the prose a separate `notes` array. asm does not follow `PI_CODING_AGENT_DIR` (provider paths are fixed config, the same in every shell, and Pi's `--agent-dir` sets it only inside Pi); `asm doctor` adds **Pi agent folder**, which warns when the variable is set and its `skills` folder differs from the `pi` provider's global path ([#770](https://github.com/luongnv89/asm/issues/770)) — @luongnv89
- Data-loss fix — stop `asm uninstall <skill> -p <tool>` replacing another tool's own copy of the skill with a link: with independent real copies under `~/.claude/skills/x`, `~/.codex/skills/x` and `~/.agents/skills/x`, `asm uninstall x -p claude -y` removed the claude copy, then replaced `~/.codex/skills/x` with a link to the agents copy, so the codex copy's own files were lost, and exited 0. Only links are repointed now: a surviving real folder is never listed for a repoint, and the repoint step checks each path on disk and leaves a real folder alone (`Skipped repoint, not a symlink: …`). A link that cannot be unlinked is reported (`Failed to repoint symlink …`) instead of being removed recursively. Links to the removed copy are repointed as before. Limits: a surviving link is repointed whatever it points at, as before; a folder swapped in between the check and the unlink is not covered ([#1049](https://github.com/luongnv89/asm/issues/1049)) ([#1057](https://github.com/luongnv89/asm/pull/1057)) — @luongnv89
- Data-loss fix — stop `asm uninstall <skill> -p <tool>` deleting the only copy of a skill that another tool uses through a linked skills folder. With `~/.codex/skills -> ~/.claude/skills`, `asm uninstall x -p claude -y` took the Codex entry for a separate copy, deleted the one folder both tools read, left the Codex folder link and any other tool's link to the copy dangling, and exited 0. asm now names each tool that uses the folder and the link it goes through, removes nothing and exits 1; delete the folder yourself if you want it gone from every tool. Global and project folders, custom paths and tools disabled in asm are all checked, whatever `-s` says. The TUI removes nothing in this case either. A tool with its own separate copy does not stop the removal, and `asm audit -y` still replaces such a duplicate with a link to the kept copy, which the other tool then finds ([#1104](https://github.com/luongnv89/asm/issues/1104)) — @luongnv89

### Refactoring

- Consolidate duplicated fragments into shared helpers, with no behaviour change: the enable/disable help text and target match in `toggle`, the load-or-exit step and the row printer of both lists in `bundle`, the provider folder and link loop in `link`, the repeated update and outdated results in the updater, and the deprecation fields of the skill record types. The security report calls `clipText` directly, so the `truncate` wrapper that only forwarded to it is removed. The repeats left in place, and the `readLibraryLock` and `encodeSkillId` wrappers, each carry a comment that gives the reason. Output not asserted in full before was pinned by tests written against the unchanged code ([#1055](https://github.com/luongnv89/asm/issues/1055)) — @luongnv89
- Make `scripts/build-catalog.ts` importable and testable: the catalog build now runs from an exported `buildCatalog({ root, outDir, offline })` only when the file is executed as a script, and the skill dedup key (`catalogSkillId`), the star-count helpers (`attachRepoStars`, `repoStarsForSkill`), `categorizeSkill` and `slugForId` are exported with unit tests. A fixture index is built into a temporary directory and compared with output recorded before the change; on the bundled index (88 repos, 7,298 skills) the old and new script wrote identical files ([#1054](https://github.com/luongnv89/asm/issues/1054)) — @luongnv89
- Move the website's changelog entries and documentation prose out of JSX: `website-src/src/pages/ChangelogPage.jsx` and `DocsPage.jsx` now render `website-src/src/content/changelog.json` and `docs.json` through a small inline-node renderer (`website-src/src/components/InlineContent.jsx`), and shrink from 3,047 and 1,873 lines to 216 and 214. Both pages render the same HTML as before. A new site test, `content-parity.test.jsx`, compares each page's text, links and code spans with `website-src/src/__tests__/fixtures/content-baseline.json`, so an edit to either content file must update that fixture too. A release now adds its website changelog entry to `changelog.json`, not to the page component ([#1053](https://github.com/luongnv89/asm/issues/1053)) — @luongnv89
- Record the website's docs and changelog baseline with one command. After an edit to `website-src/src/content/docs.json` or `changelog.json`, `npm run test:site -- --mode accept-content` writes the newly rendered text, links and code spans to `website-src/src/__tests__/fixtures/content-baseline.json`, which had to be edited by hand before. Any other run, CI included, still fails on a difference and never writes the file; the failure message names the command, and `CONTRIBUTING.md` describes it ([#1075](https://github.com/luongnv89/asm/issues/1075)) — @luongnv89

### Documentation

- skill-creator (now `2.5.3`) tells authors to run a collection's own eval validator before adding `evals[].expected_loads` to a skill in that collection: `references/schemas.md` says every key is optional and unknown keys are ignored, which holds for `asm eval`, but a collection validator that rejects unknown keys (for example a `scripts/validate-evals.py`) fails the whole `evals.json`.

## v2.28.0 — 2026-12-13

v2.25.0, v2.26.0 and v2.27.0 were tagged, with draft GitHub releases, but never published to npm, so for npm users 2.28.0 is the first update since 2.24.0 and also brings everything in the [v2.27.0](#v2270--2026-12-04), [v2.26.0](#v2260--2026-11-30) and [v2.25.0](#v2250--2026-11-06) sections below. The npm 2.24.0 package was packed from a stale `dist/` and lacked [#752](https://github.com/luongnv89/asm/pull/752) (skip npm lifecycle scripts when installing a skill's dependencies), which 2.28.0 includes. [#916](https://github.com/luongnv89/asm/pull/916), in v2.26.0, makes `npm publish` (through `publishConfig`) and `npm pack --ignore-scripts=false` refuse a `dist/` whose version differs from `package.json`. A plain `npm pack` in the repo skips that check, because the repo `.npmrc` sets `ignore-scripts=true`, and so do `npm publish --ignore-scripts` and `npm publish <file>.tgz`; the check compares versions only.

2.28.0 includes [#1022](https://github.com/luongnv89/asm/pull/1022), the `asm uninstall` / `asm link -f` fix that pinned issue [#1023](https://github.com/luongnv89/asm/issues/1023) asks users of linked skills folders to wait for, and the related install, update and import fixes [#1020](https://github.com/luongnv89/asm/pull/1020) and [#1026](https://github.com/luongnv89/asm/pull/1026). They refuse the cases their bullets below describe, and each bullet states its limits.

**Behaviour changes you may notice:**

- `asm install -f`, a plain reinstall, `asm update` (including `--rollback`), `asm bundle install --force` and `asm import` (`--force`, or "use imported") refuse to replace a real folder reached through a linked provider folder, and `-f` does not override it. `asm install` exits 1; `update`, `bundle install` and `import` fail that skill, go on with the others and exit 1 (`asm import --json` reports it in `failed` and exits 0). A copy asm installed into a linked provider folder (a dotfiles or stow `~/.claude`) must now be deleted by hand before it can be reinstalled ([#1026](https://github.com/luongnv89/asm/pull/1026)).
- `asm uninstall`, `asm audit -y` and `asm link -f` decide from the disk alone: an entry that is a link is unlinked, and a real folder reached through a linked parent folder (other than one that holds HOME, or for a project skill the current folder) is refused, with nothing removed (exit 1; exit 2 for `asm link`). asm can no longer uninstall a copy it installed into a linked provider folder: delete it by hand, then `asm uninstall <name>` forgets its lock entry ([#1022](https://github.com/luongnv89/asm/pull/1022)).
- `asm install` exits 1, where it exited 0 after deleting the source, when the install target is the source or overlaps it through a link. A link that leads out of the skill folder is no longer copied into an installed skill; it is dropped and named (`Links dropped:` in the preview, `linksDropped` in `--json`) ([#1020](https://github.com/luongnv89/asm/pull/1020)).
- `asm install` and `asm update` carry the source repository's licence file into an installed skill whose folder has none, byte for byte, or nothing (not for `--library` installs or a skill folder that is a link). New `--json` fields: `licenseCarried` and `licenseNotCarried` ([#1016](https://github.com/luongnv89/asm/pull/1016)).
- `asm eval` grades context-efficiency body length on a slope from 4 points at 1,500 words to 0 at 4,500 words, so length points for bodies from 1,501 to 4,499 words go up (except at exactly 3,000); no body length scores lower on context-efficiency than in v2.27.0. The "split long content" suggestion now starts above 4,500 words ([#1007](https://github.com/luongnv89/asm/pull/1007), [#1017](https://github.com/luongnv89/asm/pull/1017)).
- The install preview gains dangerous-instruction rules in every file, and `asm audit security` applies them to code files and to `SKILL.md`. A skill's audit verdict can become WARNING, or DANGEROUS when the skill also has network access, and a DANGEROUS verdict blocks `asm update` and `asm publish`. The preview no longer rates a line that holds only a code-fence delimiter (` ```bash `) High Risk ([#1002](https://github.com/luongnv89/asm/pull/1002)).

### Features

- Grade `asm eval`'s context-efficiency body length on a slope instead of a 1,500-word cliff: a body keeps its 4 length points up to 1,500 words, then loses them linearly to 0 at 4,500 (`4 × (4500 − words) / 3000`), so one more word moves the category score by at most 1 point instead of 2 (1,501 words scored 7/10 where 1,500 scored 9/10). No body length scores lower than in v2.27.0: scores at or under 1,500 words, at 3,000 and from 4,500 up are unchanged, and every other length from 1,501 up gets more length points than the old flat 2 (1,501–3,000 words) or 0 (over 3,000). The first version of the slope (#1007) reached 0 at 3,000 words and scored bodies from about 2,440 to 3,000 words up to 2 points lower; #1015 moved the zero point to 4,500 before release. The finding reports the margin (`Body is 3,200 words (1,700 over the 1,500 ideal; length score 1.7/4, 0 at 4,500).`), and the "split long content" suggestion now starts above 4,500 words, where the length points reach 0. Prompt-engineering's length finding uses the same 120–1,500 healthy range (its 80–3,000-word score window is unchanged), so it no longer calls a 1,526-word body healthy. skill-creator (now `2.5.2`) describes the slope ([#1006](https://github.com/luongnv89/asm/issues/1006)) ([#1015](https://github.com/luongnv89/asm/issues/1015)) ([#1007](https://github.com/luongnv89/asm/pull/1007)) ([#1017](https://github.com/luongnv89/asm/pull/1017)) — @luongnv89

### Bug Fixes

- Security fix — stop `asm install` deleting or writing into the source through a link: with `.claude/skills -> ../skills`, `asm install ./skills/w4 -p claude -s project -y` resolved the install target to the source, removed it, failed with `ENOENT` and exited 0. Before anything is removed or copied, the target and the source are now compared both as the entry each path names (linked parents resolved) and as what it leads to, by real path and by device and inode of the folder and of every existing folder above it; when they are the same folder or one holds the other, the install stops (`w4: The install target … is the source … itself … Nothing was removed or copied.`) and exits 1. The check runs for `asm install` (one skill, `--all`, `-f`; before the confirmation prompt), `asm bundle install` (that skill fails), `asm update` and `--rollback`, and any other caller of the install. With `-p all`, another tool whose folder is the source or holds it is skipped and named (`providersSkipped` in `--json`, `providers_skipped` in `--machine`) and the other tools install as before; one whose folder sits inside the source is refused. A target that is a link leading to the source (what `asm link` leaves) is still unlinked and replaced by a copy. The install no longer removes `<target>/.git` when the target is a link, which emptied the `.git` of a linked checkout. **Behaviour change:** a link in the skill that leads out of its folder (absolute, leaving the folder, through another link, dangling or looping), such as `LICENSE -> /etc/passwd`, is no longer copied into the installed skill: it is dropped and named in the install preview (`Links dropped: …`), the post-install line, `--json` (`linksDropped`) and `--machine` (`links_dropped`), and in `asm update`, `--rollback`, `asm bundle install` and `--library` installs, which now stage through the same copy; in-folder relative links are kept. Limits: the check runs before the copy, so a link swapped in between the check and the removal or copy is not covered; the device-and-inode match was tested with a simulated alias, not a real bind mount; a linked skill folder still installs as that link, so `npm install` for its script dependencies runs in the source folder (tracked in [#753](https://github.com/luongnv89/asm/issues/753)); and `asm library update` drops the same links without naming them ([#1019](https://github.com/luongnv89/asm/issues/1019)) ([#1020](https://github.com/luongnv89/asm/pull/1020)) — @luongnv89
- Data-loss fix — stop `asm uninstall` and `asm link -f` deleting the source skill when a provider folder links to the collection (`.claude/skills -> ../skills`, `~/.claude/skills -> ~/R/skills`): `asm uninstall w4` deleted the source folder, and in a project also the `.claude/skills` link, then printed `Done.`; `asm link ./skills/w4 -f` replaced the source with a link to itself. `asm uninstall`, `asm audit -y` and `asm link -f` now decide from the disk alone and never trust the lock: an entry that is a link is unlinked (an `asm link` link inside a linked folder included); a real folder reached through a linked folder — any folder above it up to the root that is a link, except one that holds HOME, or for a project skill one that holds the current folder (a link holding the current folder still counts for a global skill, so `cd ~\.claude\skills` through a Windows junction cannot switch the check off) — is refused, with where it really lives (`… is reached through the linked folder ~/.claude -> ~/dot/claude: it really lives at ~/dot/claude/skills/w4. asm does not delete folders reached through a link. Delete it yourself if you want it gone.`), nothing removed (no rule file or `AGENTS.md` block either) and exit 1; any other real folder is removed as before. **Behaviour change:** a copy asm itself installed into a linked provider folder (a dotfiles or stow `~/.claude`) can no longer be uninstalled by asm; delete it by hand, then `asm uninstall <name>` forgets its lock entry (exit 0, only the lock changes) — only when the recorded folder is really gone: a folder asm cannot check (a parent it may not read), an install that lands meanwhile, or an older project entry that never recorded its folder keeps the entry (exit 1, with the reason). `asm audit -y` (with or without `--force`) counts such a copy as skipped instead of removed and exits 1. An emptied folder behind a link is never removed. `asm link` also refuses a link path that is the source, holds it or sits in it, or a link the source path resolves through (exit 2, `Nothing was removed or linked.`), and replaces a dangling link instead of failing with `EEXIST`. Follow-ups from #1020's review: `-p all` leaves another tool's link that already leads to the source alone and names it (`… already links to the source`; `via: "followed"` in `--json`); an install whose source path runs through the link target is refused instead of removing that link; device and inode are compared as bigints and a `dev` or `ino` of 0 identifies nothing; `asm bundle install -p all` names a skipped tool in text and in each result's `providersSkipped`; another tool's folder inside the source is refused as "a link to the installed copy would be written into the source tree"; and `-p all` links into a linked provider folder are made relative from where they really land, so they no longer dangle. Limits: a folder swapped for a link between asm's check and the removal is not covered; `asm link` refusals exit 2, like its other errors; the Windows junction case is tested with a faked current folder, and Windows is not run in CI; the TUI removes nothing on a refusal but does not say so; and the lock-entry cleanup's re-check is not a cross-process lock, so an `asm install` in another process that lands in that window can lose its new lock entry (the lock only, never the disk) ([#1021](https://github.com/luongnv89/asm/issues/1021)) ([#1022](https://github.com/luongnv89/asm/pull/1022)) — @luongnv89
- Data-loss fix — stop `asm install -f`, a plain reinstall, `asm update`, `asm bundle install --force` and `asm import` (`--force`, or answering "use imported") replacing the user's own skill through a linked provider folder: with `~/.claude/skills -> ~/R/skills`, `asm install <other-source>/w4 -f` replaced `~/R/skills/w4` with the other skill's files and printed `[REINSTALL]` and `Done!`. They now use the disk-only rule `asm uninstall` uses: a real folder at the install target reached through a linked folder is refused, with where it really lives (`… it really lives at ~/R/skills/w4. asm does not replace folders reached through a link. Delete it yourself first if you want it replaced. Nothing was removed or copied.`), nothing removed or copied, and exit 1; `-f` does not override it. A batch (`--all`) is refused as a whole before anything is copied; `asm update` (one skill, all of them, or `--rollback`), `asm bundle install --force` and `asm import` report that skill as failed, go on with the others and exit 1 (`asm import --json` reports it in `failed` and exits 0, as for any failed import). With `--method vercel`, `npx skills add` runs before asm's checks, so the refusal there says asm removed and copied nothing but `npx skills add` ran first and may already have written into the current folder; one run of `npx skills add` 1.10.1 was seen deleting such a folder through the link before asm's check, which two later review runs did not reproduce. A target that is itself a link is still unlinked and replaced by a copy, a fresh name still installs into a linked folder, and a real folder in a real provider folder is reinstalled as before. **Behaviour change:** a copy asm installed into a linked provider folder (a dotfiles or stow `~/.claude`) can no longer be reinstalled or updated by asm either; delete it by hand, then install it again. A folder swapped for a link between asm's check and the removal is not covered ([#1024](https://github.com/luongnv89/asm/issues/1024)) ([#1026](https://github.com/luongnv89/asm/pull/1026)) — @luongnv89
- Stop the `asm install` and `asm get` previews rating a documentation-only skill High Risk for a Markdown code fence: the preview's `bash` rule matched the language tag of a ` ```bash ` (or `~~~bash`) fence. In a doc file (`SKILL.md`, `README.md`, `LICENSE`, any `.md`, `.txt`, `.rst`, `.adoc`, `.markdown`, …) the preview now skips a line that holds only a fence delimiter and an optional one-word info string written right after it, with no space before it and no attributes (` ```bash `, `~~~sh`); ` ``` bash ` and ` ```bash title="x" ` are still read as text, so their `bash` counts. Every other line keeps every rule it had in v2.27.0, so the preview is never less strict than before on any other line: prose that says `bash`, an `API_KEY=` example and a URL still count. A line that starts with ` ``` ` and goes on (` ```sh curl … | sh `) is read with the fence characters as spaces. New dangerous-instruction rules apply on top, in every file, and only add matches: a download piped into a shell or interpreter (`curl … | sh`, `| python3 -`, `| node`, `iwr … | iex`), process substitution (`source <(curl …)`, `/bin/bash <(curl …)`, `bash < <(curl …)`), a file a curl/wget line in the same file saves and another line runs (not `bash -n`), `base64 -d | sh` and reverse shells (`/dev/tcp/`, `nc -e`, `sh -i … | nc`, `socat exec:`) are High Risk ("Shell commands"); a curl/wget upload that names a key or credential file is High Risk ("Credential upload"), and any other upload is Medium Risk ("Data upload"). An upload is curl's `-d`, `--data*`, `-F`, `--form*`, `-T` or `--upload-file` (not with `-G`), or wget's `--post-*` / `--body-*`, in the same command as curl or wget. `asm audit security` applies these rules to code files and to `SKILL.md`, the file the agent follows, and still skips every other doc file. A dangerous instruction in `SKILL.md` can therefore make the audit verdict WARNING, or DANGEROUS when the skill also has network access, and a DANGEROUS verdict blocks `asm update` and `asm publish`. A file with a `#!` first line is never a doc file, and neither is one with an execute bit, except `SKILL.md` (archives often mark every file 0755; execute bits are not read on Windows). With `--all`, each skill's line now ends with its top match after the risk label (`[!] High Risk -- [Shell commands] scripts/run.sh:2 bash -c "$CMD"`) or `-- no matches`. Limits: `\` continuations, here-strings, `bash -lc "$(curl …)"` and similar shapes rate High or Medium in the preview through its v2.27.0 rules but get no `SKILL.md` audit finding, and plain-language instructions, download-then-run across files and exfiltration without curl or wget are flagged by neither; a command quoted as an example is a finding like any other ([#999](https://github.com/luongnv89/asm/issues/999)) ([#1002](https://github.com/luongnv89/asm/pull/1002)) — @luongnv89
- Fix 15 invariant counterexamples found by the codebase-optimizer runs, and write skill state atomically: the stats bar no longer throws `RangeError` on an out-of-range value; a shortened path no longer turns `/home/alice/x` into `~ice/x` when HOME is `/home/al`; a skill or provider named `__proto__` or `constructor` no longer pollutes `Object.prototype` or drops out of the saved disable state, and frontmatter parsing and control-character stripping keep such keys as their own; the disable state is written atomically; a registry manifest with an impossible `published_at` (`2026-02-30`, `9999-99-99T99:99:99Z`) is rejected; version comparison orders every pair of strings consistently; the `--min-score` / `--min-category` gates fail on a `NaN` score; the PII check no longer skips the text between two mid-body `---` lines as if it were frontmatter; a `NaN` concurrency limit no longer runs zero workers; and text clipping honours its maximum. The scanner reads folders with their entry types and resolves each scanned folder's real path once (on the 600-skill benchmark fixture `list` 16% faster, `audit` 22%, `search` 9%) ([#1011](https://github.com/luongnv89/asm/issues/1011)) ([#1010](https://github.com/luongnv89/asm/pull/1010)) — @luongnv89
- Carry the source repository's licence file into installed skills: a skill whose folder has no `LICENSE`, `LICENSE.md`, `LICENSE.txt` or `COPYING` (any case, also `COPYING.md` / `COPYING.txt`) lost its repository's licence on install, so the installed copy scored license 5/10 in `asm eval` against 10/10 in a checkout (`luongnv89/skills`' `codebase-optimizer`: 5/10 and 90 overall installed, now 10/10 and 95), and MIT, Apache-2.0 or BSD code was installed without its notice. `asm install` (GitHub, local paths, `--all`, `-p all`, bundles) and `asm update` (and `--rollback`) now copy, byte for byte and under its own name, the file `asm eval` credits on the source path, or nothing: the install runs eval's own search (`searchInheritedLicense`) on the path as named — the nearest licence file above the skill up to the git root (a clone is its own), or outside a checkout, such as a ZIP or `git archive` export, up to the parent of its nearest `skills` folder — passing over a licence-named folder, a dangling link and a link out of that root as eval does, so a `skills` folder linked to another checkout or to an outside collection such as `~/.claude/skills` never carries a licence from there. That one file is read safely and is refused if it is over 512 KiB or a licence-named link to a file that is not a licence (a name with a `LICENSE`, `LICENCE`, `COPYING` or `UNLICENSE` part, such as `LICENSE-MIT`, `MIT-LICENSE` or `COPYING.LESSER`, or a file in a `LICENSES` folder; never a dotfile, a key, secret or config name such as `license.key` or `LICENSE.json`); no other file stands in, `--json` adds `licenseNotCarried: { "file", "from", "reason" }` (`over-size-limit`, `not-a-licence-file`; `license_not_carried` in `--machine`), and that installed copy scores license 5/10 where the source scores 10/10. A skill's own licence file wins; a skill whose `LICENSE` is a link out of its folder to a licence elsewhere in the repository gets that file's bytes in place of the link, the licence the skill names, where eval credits the nearest one above it (a dangling link, one leaving the repository, or one to a file that is not a licence carries nothing, and `licenseNotCarried` names it `unreadable`, `outside-repository` or `not-a-licence-file`). A skill folder named by a link is installed as that link, as before, so nothing is carried and nothing is written into the source folder; the preview no longer says the licence will be carried, and `licenseNotCarried` names the reason `linked-skill-folder`. A repository with no licence gets nothing, and asm never writes a licence text of its own. The install preview scans the carried file as part of the skill (a licence with URLs, such as Apache-2.0, previews Medium Risk, as a skill shipping its own copy already does) and names it (`License: LICENSE will be carried from the source repository (LICENSE)`); the install prints `LICENSE carried from the source repository (LICENSE)`, as does `asm update`; `--json` adds `licenseCarried: { "file": "LICENSE", "from": "LICENSE" }` (`from` is relative to the repository root) to the install result, each `asm bundle install` result and each `asm update` result, absent when nothing was carried, and `--machine` adds `license_carried` (or `null`). `asm outdated` counts a change to a licence file in a folder above a skill as a change to that skill, so an update brings a changed root licence. `--library` installs are unchanged ([#1014](https://github.com/luongnv89/asm/issues/1014)) ([#1016](https://github.com/luongnv89/asm/pull/1016)) — @luongnv89
- Drop the CI `audit` job's allowlist: the dev-included **Audit all dependencies** step no longer sets `ASM_AUDIT_ALLOWLIST` / `ASM_AUDIT_ALLOWLIST_EXPIRES`, so it fails on any high or critical advisory again, like the production audit. Neither allowlisted advisory still applies: GitHub withdrew the picomatch advisory `GHSA-fc5q-39xc-vjpf` on 2026-11-18, and the lockfile's only `cross-spawn` is 7.1.2, past the 7.1.0 fix for `GHSA-ghv9-86vm-4v8m`. Both audits pass with no allowlist and no dependency change. The `scripts/ci-npm-audit.ts` allowlist mechanism stays for future time-boxed exceptions ([#878](https://github.com/luongnv89/asm/issues/878)) ([#1018](https://github.com/luongnv89/asm/pull/1018)) — @luongnv89

### Performance Improvements

- Lint a skill's scripts in parallel in `asm eval` (at most 8 at a time, findings still in file order; `eval` about 2.9x faster on the benchmark fixture), skip two `realpath` calls for a `SKILL.md` that is not a link, and load each CLI command's module only when it runs, so `dist/agent-skill-manager.js` shrinks from 422.7 KB to 18.2 KB. The same pass shares duplicated helpers (among them the catalog's category keyword table between `src/stats-index.ts` and `scripts/build-catalog.ts`, keeping the latter's `ci/cd` keywords), removes the unused `@vitest/ui` dev dependency, and adds 9 property-test files and 5 z3 proofs in `verification/`; its golden-output checks show no output change ([#1013](https://github.com/luongnv89/asm/issues/1013)) ([#1009](https://github.com/luongnv89/asm/pull/1009)) — @luongnv89

### Refactoring

- Codebase optimizer run: remove 7 unreferenced exports, 9 unused `React` imports and the unused `react-window` dependency, share a duplicated score-summary block in `src/evaluator-fix.ts`, tokenize a catalog skill in `asm search` / `asm index search` only when the query matches it as a substring and read index files 8 at a time, count tokens in one pass, and add 110 `fast-check` property tests (one per confirmed fixed bug; 22 shown to fail on the old bug), the `bench/run.mjs` benchmark and two z3 proofs. One behaviour fix: `asm eval` shows a docs-folder evals path relative to the skill for a skill under a linked ancestor folder (such as a macOS temp folder under `/var`), and absolute only when a folder the path climbs through is a link; the unit suite now passes on macOS (37 failures before) ([#1001](https://github.com/luongnv89/asm/issues/1001)) ([#997](https://github.com/luongnv89/asm/pull/997)) — @luongnv89

### Chores

- Refresh asm's own index entry, `data/skill-index/luongnv89_asm.json`, with a single-repo `asm index ingest github:luongnv89/asm --exclude hello-world --exclude missing-frontmatter --exclude well-formed` from `main` at `ee81f82` (never `npm run preindex`; no other index file touched), so its 8 skills list current versions (skill-creator 2.5.0 → 2.5.2), and the new context-efficiency slope raises that category from 8 to 9, and the quality score by 1, for find-me-skills, refresh-index, skill-install-improved and skill-upstream-pr. `website/*-stats.json` and the site catalog pick these up at the next deliberate `build:website` ([#1032](https://github.com/luongnv89/asm/issues/1032)) ([#1033](https://github.com/luongnv89/asm/pull/1033)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.27.0...v2.28.0

## v2.27.0 — 2026-12-04

v2.25.0 and v2.26.0 were tagged, with draft GitHub releases, but never published to npm, so for npm users 2.27.0 is the first update since 2.24.0 and also brings everything in the [v2.26.0](#v2260--2026-11-30) and [v2.25.0](#v2250--2026-11-06) sections below. The npm 2.24.0 package was packed from a stale `dist/` and lacked [#752](https://github.com/luongnv89/asm/pull/752) (skip npm lifecycle scripts when installing a skill's dependencies), which 2.27.0 includes; [#916](https://github.com/luongnv89/asm/pull/916), in v2.26.0, makes `npm publish` (and `npm pack --ignore-scripts=false`) refuse a `dist/` whose version differs from `package.json`; a plain `npm pack` in the repo skips that check.

### Features

- Add `asm sync <host>`, which pushes skills to another machine over your own SSH setup: it compares this machine's global skills with the remote's and groups them as only here / newer here / newer on the remote / only on the remote / same; you pick skills in the checkbox picker (only here and newer here are ticked), or with `--skills <names>`, `--all` or `-y` without a terminal. Each picked skill is installed by the remote asm, so its security audit runs and its lockfile records the source: a skill installed here from GitHub is installed there from the same source and ref (edits made here are not carried, and the comparison, checklist and confirmation say so), and any other skill is streamed over SSH as a tar archive into a remote `mktemp -d` folder, installed from there, and the folder is removed. Only regular files inside the skill folder are sent: a skill holding a link that leaves its folder, dangles or loops, or a FIFO, socket or device is not copied, with a `not copied:` reason. `--dry-run` changes nothing on either machine and `--json` prints a documented shape. asm runs the system `ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o ConnectTimeout=<n> -- <host> …`, reads no SSH file, handles no credential and never answers an SSH prompt; a host is checked against a strict pattern before any ssh call, every remote word is single-quoted, and remote output is capped and printed with control bytes stripped. A new `asm export --digest` adds each skill's `digest` (scheme `sha256-tree-v2`, over the confined walk) and `modified`, which the comparison uses, so the remote needs this release (an older one is reported as too old, with the install command). Residual risks the PR lists: the remote's `asm install -y` proceeds past audit warnings, high-risk ones included, and `asm sync` does not relay its verdict; a setup that relies on `StrictHostKeyChecking no` or `UserKnownHostsFile /dev/null` cannot sync until the host key is in a real `known_hosts`; the lock records `ref: main` when no ref was given, so a repo whose default branch is not `main` fails on the remote; a change on the remote during the push itself is not detected; and `~/.ssh/config` aliases and `ProxyJump` were not exercised against a real ssh ([#919](https://github.com/luongnv89/asm/issues/919)) ([#954](https://github.com/luongnv89/asm/pull/954)) — @luongnv89
- Add `asm eval trace <file.jsonl> [--skill <name>] [--case <evals.json>#<id>] [--json]` (**advisory, not scored**): read one local agent transcript (Claude Code's `~/.claude/projects/<dir>/<session>.jsonl` today, behind a `TranscriptAdapter` interface other agents can follow) and report the skills loaded, the files read inside each loaded skill's folder, tool calls and tool errors, turns, tokens (input, output, cache write, cache read) and duration, in human and `--json` output. `--case` grades the run against that eval case's `expected_loads`, one PASS/FAIL line per constraint and no overall score: the skill loaded and no other, each file read, each `avoid` fragment absent from the run's commands, and for a negative-trigger case (`skill: null`) that the case's skill did not load. It prints only counts, tool names, skill names and file paths (control characters stripped), never prompts, tool output, file contents or commands; reads only the files named (transcript up to 64 MiB, eval file up to 512 KiB), never through a symlink out of their folder; and writes nothing, with no network or model call. A malformed or unknown transcript exits `1` with no partial report. A failed constraint is advisory: exit code, scores, Gate 2 and the index are unchanged. `docs/eval-providers.md` explains routing (this command) versus lift (skill-creator's eval loop). A skill folder named `trace` is now evaluated as `asm eval ./trace` ([#953](https://github.com/luongnv89/asm/issues/953)) ([#970](https://github.com/luongnv89/asm/pull/970)) — @luongnv89
- Let eval cases say what should load, and report routing coverage in `asm eval` (**advisory, not scored**): skill-creator (now `2.4.0`) documents an optional `evals[].expected_loads` in `evals/evals.json` — `skill` (the skill that should fire, or `null` for a `negative-trigger` case), `files` (the on-demand files the agent should open) and `avoid` (command fragments that mark a workaround) — in its schema and writing guide. `asm eval --json` adds `evalCases.routing` (cases with `expected_loads`), `evalCases.filesCovered` (distinct on-demand files those cases name) and `evalCases.filesTotal` (on-demand files in the folder, the set the `uncited-on-demand-file` check uses); all three are `0` for a skill without `evals.json` or without `expected_loads`. The human report adds `routing cases: N · on-demand files with a routing case: X of Y (advisory, not scored)` under `Eval cases:` when a case declares it. An `expected_loads.files` path that is not in the folder or points outside it (absolute, a drive path, a `..` that leaves the folder, or through a symlink out) is a new `missing-expected-load` warning in human output, `--json` and `--machine` (up to 20 listed, then a count). A wrongly typed `expected_loads` makes the file `unreadable` with every count `0`, as a malformed `evals.json` already was. `evals.json` files without the field count as before. Scores, categories, `--min-score` / `--min-category` and the committed index are unchanged ([#952](https://github.com/luongnv89/asm/issues/952)) ([#969](https://github.com/luongnv89/asm/pull/969)) — @luongnv89
- Flag on-demand files that `SKILL.md` never cites (**advisory, not scored**): `asm eval`'s skill-best-practice provider (now `1.4.0`) adds an advisory `uncited-on-demand-file` warning listing every file under `references/`, `scripts/`, `templates/` or `assets/` that `SKILL.md` does not name, directly or one hop away through a file it names. A text names a file by its path anywhere the agent reads it, fenced blocks and commands included (`python3 "$DIR/scripts/x.py"`, `python -m scripts.x`); by a path ending in it (`"$here/run.py"`); by its bare name (`read b.md`) when no other file in the skill has that name; or by a subfolder holding it (`assets/template/`, `assets/fonts/*.ttf`; a whole top folder such as `references/` does not count). A cited Markdown page also names its relative links' targets, and a cited Python script the modules it imports; an asset a cited script opens counts when the script spells its path or its unique bare name (`os.path.join(here, "..", "assets", "tpl.json")`), not when it builds the name (`f"{name}.json"`). A URL's path (`https://…/references/a.md`) or a leading `../` path that leaves the skill names nothing in it; some other forms still do ([#961](https://github.com/luongnv89/asm/issues/961)). `evals/`, licence files (`LICENSE`, `LICENCE`, `COPYING`, optionally with an extension or a licence suffix such as `-MIT` or `-2.0.txt`), `__init__.py`, `__pycache__` and dotfiles are never flagged. Only files from the confined walk are read, and a hop file over 512 KiB is not read; a symlink out of the folder is neither followed nor listed. The warning shows in human output (with its code, `[uncited-on-demand-file]`), `--json` and `--machine`, but is not scored: the provider score and category, the quality score and categories, `--min-score` / `--min-category` and the committed index are unchanged ([#951](https://github.com/luongnv89/asm/issues/951)) ([#959](https://github.com/luongnv89/asm/pull/959)) — @luongnv89
- Keep only agent files in a skill folder — **behaviour change for skill authors**: skill-creator (now `2.5.0`) adds the mandatory **Agent Files Only** rule. A skill folder holds `SKILL.md`, `references/`, `scripts/`, `assets/`, `agents/`, `LICENSE.txt` and any other folder the agent reads or runs; its README, evals (`evals.json`, `misfires.jsonl`, eval files), tests, CHANGELOG and `.asm-improver/` retrofit artifacts go in a sibling `<skill>-docs/` folder that is never installed or loaded (a collection with a `meta/` folder uses `meta/<skill>/`, README at `meta/<skill>/docs/README.md`; a skill at a git repository root keeps them in the repository). The new `scripts/docs_folder.py` prints which folder applies. `init_skill.py` creates the docs folder's `README.md` and `evals/` instead of `docs/README.md` inside the skill, and refuses a name ending in `-docs` or a docs folder that is another skill; `quick_validate.py` warns on `docs/`, `evals/`, `tests/`, `.asm-improver/`, README or CHANGELOG (any case) left inside a skill folder and on a `SKILL.md` inside the docs folder, so Gate 1 flags them; `package_skill.py` leaves them out of a `.skill` package and lists what it left out. Paths in an eval case's `expected_loads.files` stay relative to the skill folder. The Claude.ai/Cowork packaging note moved to `references/environment-modes.md`. asm's own skills move their `docs/README.md` and `evals/` to `skills/<name>-docs/` (patch version bumps: find-me-skills `1.6.1`, refresh-index `1.4.3`, skill-index-updater `2.4.3`, skill-install-improved `1.4.2`, skill-shortener `1.1.2`, skill-upstream-pr `1.2.2`). skill-changelog (now `1.1.0`) writes a skill's changelog to `<skill>-docs/CHANGELOG.md` (or `meta/<skill>/CHANGELOG.md`) instead of inside the skill folder: `skill_versions.py state` reports `changelog_path`, a `legacy_changelog` to move and a `changelog_conflict` that blocks the run when two changelogs exist; the new `skill_versions.py move` moves a legacy file and never overwrites; its own changelog moved to `skills/skill-changelog-docs/`. The retrofit loop takes a one-shot `ASM_IMPROVER_ART` folder from its caller (used once, then unset): skill-install-improved keeps its artifacts in its throwaway folder and skill-upstream-pr at the clone root, as before, and leaves the upstream file layout alone ([#981](https://github.com/luongnv89/asm/issues/981)) ([#983](https://github.com/luongnv89/asm/pull/983)) — @luongnv89
- Let a skill say it is retired or replaced: optional `metadata.deprecated: true` and `metadata.superseded-by: <installUrl>` in `SKILL.md` are read on scan and on ingest and carried into the index as `deprecated` / `supersededBy`. `asm outdated` (read from the latest commit's `SKILL.md`, GitHub sources) shows `(deprecated → <replacement>)` beside the unchanged status and counts `N deprecated`; `asm search` and `asm index search` tag rows `[deprecated → <replacement>]` and rank a deprecated skill below an equally relevant one (after lexical score, before eval score); `asm inspect` adds a `Status:` line; the catalog shows a `deprecated` badge and a "Replaced by" row; `asm audit residency` lists deprecated skills first with a `deprecated` reason, whatever their cost. Only a literal `true` deprecates. `superseded-by` must be one `github:owner/repo[#ref][:path]` token of at most 512 characters with no `.`/`..` segment, checked on read and again when an index is consumed; anything else (control bytes, free text, a 100 KB value) is dropped and the skill stays deprecated, and human output strips and clips the replacement. `--json` / `--machine` add `deprecated` and `supersededBy` (`superseded_by` in `--machine`) only to deprecated skills, so output for other skills is unchanged; the committed index is not regenerated ([#907](https://github.com/luongnv89/asm/issues/907)) ([#940](https://github.com/luongnv89/asm/pull/940)) — @luongnv89
- Add `asm papercut`, a local intake for friction with a skill: `asm papercut add <skill> --tried <text> --expected <text> --happened <text> [--fix <text>]` appends one JSON line to `<config dir>/papercuts.jsonl` (created with mode `0600`) holding only `v`, `id`, `ts`, `skill`, `version` (the installed skill's declared version), `commit` and `source` (from the lock), and the four text fields, each cut to 2000 characters and the skill name to 128; the current home (`HOME`, `USERPROFILE`, its real path) becomes `~` before saving wherever it appears outside a URL, as does any other `/Users/<name>`, `/home/<name>` or `C:\Users\<name>` path that starts a path, while other absolute paths such as `/tmp` are kept. `asm papercut list` shows reports newest first and `--by-skill` groups and counts them; `asm papercut draft <skill>` prints a Markdown issue body with user text in code fences, so pasting it renders no Markdown and notifies no `@` handle, and names the skill's `https://github.com/<owner>/<repo>/issues/new` on stderr for a GitHub source. All three work for skills that are not installed, take `--json` and `--machine`, and strip control bytes from human output; none of them makes a network call, runs `git` or `gh`, or posts anything. `--tried`, `--expected`, `--happened` and `--by-skill` exit 2 on any other command, and `--fix` takes a value only under `asm papercut` (`asm eval --fix` is unchanged) ([#909](https://github.com/luongnv89/asm/issues/909)) ([#938](https://github.com/luongnv89/asm/pull/938)) — @luongnv89
- Install only to detected agents with `-p all`. **Behaviour change:** `asm install … -p all` and `asm bundle install … -p all` now install only to enabled providers whose agent is installed, meaning the folder that holds the provider's global skills dir exists (`~/.claude` for `~/.claude/skills`, checked at the global path even for `-s project`); they create nothing for the others and print `Skipped N provider(s) whose agent is not installed: …`, and exit 1 when no enabled provider is detected. Pass the new `--all-enabled` flag (alone it implies `-p all`) to install to every enabled provider as before. A home that an earlier `-p all` created counts as detected. `asm doctor` gains an **Agents detected** check that lists detected and absent providers and, when any is absent, warns and suggests `asm config edit` to disable them ([#908](https://github.com/luongnv89/asm/issues/908)) ([#936](https://github.com/luongnv89/asm/pull/936)) — @luongnv89
- Add `asm update <name> --rollback`, which reinstalls the commit a skill had before its last update: every successful update now records the replaced commit as `previousCommitHash` in the lock, and a rollback reinstalls it through the same pinned update path, so the `SKILL.md` / linked-folder refusal, the security audit and its `--yes` hold, the dangerous block, the backup swap and the lock write all apply (a blocked rollback names the override `asm install 'github:o/r#<commit>:path' --force --yes`, which installs that commit). It takes one skill name, and `--rollback` on any other command exits 2. A rollback is one step that toggles, not a history: after it the lock holds the commit you rolled back from, a skill that tracks a branch is outdated again so the next plain `asm update` moves it forward, and a previous commit that was force-pushed away fails with `Resolved commit is unavailable in the shallow fetch`. Only updates made with this release record a previous commit. The README gains rollback and canary steps (test a pinned commit with `asm get --path`) ([#906](https://github.com/luongnv89/asm/issues/906)) ([#932](https://github.com/luongnv89/asm/pull/932)) — @luongnv89
- Rank equally relevant `asm search` results by quality and cap them after removing installed duplicates: catalog rows with the same lexical score are ordered by eval score (unscored last), then token count (unknown last), then name and repo, instead of index file order, and `asm index search` uses the same order; the cap now applies after rows matching an installed skill are dropped, so dedupe no longer leaves fewer rows, and `asm search` reads `--limit` (unset or `0` keeps 20). `--json` and `--machine` catalog rows add `score`, `grade`, `tokenCount` (`token_count` in `--machine`) and `verified`. `find-me-skills` uses the score to choose between equally relevant candidates and states it in its plan ([#905](https://github.com/luongnv89/asm/issues/905)) ([#934](https://github.com/luongnv89/asm/pull/934)) — @luongnv89
- Rename the catalog's "verified" badge to "basic checks" — **behaviour change**: the badge only means a skill has a name and a description, at least 20 characters of body and no known malicious pattern, which 99.8% of indexed skills pass, so `asm search` / `asm index search` rows print `[basic checks]` instead of `[verified]`, the `Verified:` count line reads `Basic checks:`, and the catalog source and README use the new label, with a tooltip and a README line saying what is checked and that passing is not a review or curation. The index and `--json` field `verified`, `?source=verified` and `?verified=1` links and `verifiedCount` are unchanged, and `asm doctor`'s "N skills verified" (install integrity) keeps its wording. The published site shows the new labels from its next catalog build ([#910](https://github.com/luongnv89/asm/issues/910)) ([#930](https://github.com/luongnv89/asm/pull/930)) — @luongnv89
- Credit a collection's `LICENSE` in `asm eval` when there is no `.git` — **scores change**: a skill in a collection exported without `.git` (GitHub "Download ZIP", `git archive`, a vendored copy) scored license 5/10 with `No LICENSE file found` although the collection holds a `LICENSE`. When the walk up from the skill reaches the filesystem root without a `.git`, the bound is now the folder that holds the nearest ancestor named exactly `skills` (case-sensitive, on the path as given), so such a skill scores 10/10 with `LICENSE inherited from the skill collection folder (`../../LICENSE`; no git repository).` (`…; no git repository found` when a folder above the skill cannot be listed). A candidate must be a regular file whose real path stays inside the bound, the check #771 makes against the git root, and it is never opened. Skills inside a git repository score as before. Because the bound follows the path as given, a skill linked into `~/.agents/skills` can be credited a `~/.agents/LICENSE` ([#856](https://github.com/luongnv89/asm/issues/856)) ([#860](https://github.com/luongnv89/asm/pull/860)) — @luongnv89
- Label `asm eval`'s score as static, count a skill's eval cases and warn on shipped MCP configs — **report only, no score changes**: every human report prints `static rubric — not a behavioural test` under `Overall score:`; the cases in the skill's `evals/evals.json` are counted (`evalCases: { count, negativeTrigger }` in `--json`, an `Eval cases:` line, and the count in the testability finding), and a malformed, oversized (over 512 KiB) or linked-out file is reported `unreadable` and never counted; and a new `ships-mcp-config` warning names each MCP server a skill ships (`MCP server "x" (.mcp.json:3): the server preloads its tool definitions into every call; prefer a script that calls the tool`), found with `asm audit security`'s detector on the same confined walk, hidden folders such as `.claude-plugin` included, plus a warning for an MCP config or manifest that was not read. The new report-level `warnings` list (`{ code, message, file?, line? }`) prints as a `Warnings (N):` block, appears in `--json` only when non-empty and is always an array in `--machine`. No category score, overall score, grade, gate or committed index changes ([#900](https://github.com/luongnv89/asm/issues/900)) ([#903](https://github.com/luongnv89/asm/issues/903)) ([#926](https://github.com/luongnv89/asm/pull/926)) — @luongnv89
- Flag `SKILL.md` bodies over 500 lines and cited files that are missing, and report load costs, in `asm eval` — **provider scores change**: the skill-best-practice provider (now `1.3.0`) adds two scored warnings, `body-line-budget` (more than 500 lines; a final newline is not another line) and `missing-referenced-file` (a `references/`, `scripts/`, `templates/` or `assets/` path cited in prose, a link target or whitespace-free inline code that is not a regular file inside the skill folder; fenced blocks, inline commands, folder mentions and placeholders are skipped, a path behind a link out of the folder is reported as `not followed` and a `../` climb as leaving the folder, at most 10 listed, and no cited file is opened). Every skill's provider check count grows by 2, so a skill that fails either check gets a lower provider score (asm's own `skill-shortener` went from 100 to 94 for citing skill-creator's `scripts/quick_validate.py`). The context-efficiency category gains one findings-only line, `Load costs (~tokens = chars / 4): description …; body L lines, W words …; on demand F file(s) under references/, scripts/, templates/, assets/ …`; no quality category score, overall score or grade changes. Committed index entries keep their earlier provider results until each repo is re-ingested ([#902](https://github.com/luongnv89/asm/issues/902)) ([#924](https://github.com/luongnv89/asm/pull/924)) — @luongnv89
- Add `procedure`, an advisory `asm eval` provider (**advisory, not scored**): once it finds a procedure, it checks it against three lint rules with five stable codes, `steps-numbered`, `step-verification`, `step-command-check`, `error-recovery-table` and `retry-only-recovery`, and each warning carries `evidence: [{ step?, line?, missing }]`; a skill with no procedure gets nothing. A new `EvalProvider.advisory` flag marks report-only providers: human output prints `advisory  N warnings` instead of `N/100 pass|fail`, then each coded finding with its evidence, `--json` and `--machine` carry `advisory: true`, and the index build never runs an advisory provider. The quality score, Gate 2 and the committed index are unchanged. The checks are heuristic: only `Step N` headings count as heading-style steps, so steps written as `### 1. Install` or `## Phase 1: …` get a `steps-numbered` warning ([#901](https://github.com/luongnv89/asm/issues/901)) ([#927](https://github.com/luongnv89/asm/pull/927)) — @luongnv89
- Add `portability`, an advisory `asm eval` provider (**advisory, not scored**), built on the `advisory` flag of [#927](https://github.com/luongnv89/asm/pull/927): `shared-temp-file` flags a fixed-name `/tmp/<name>` path in `SKILL.md` or a script ("shared temp file; concurrent sessions collide"; names built from `$$`, `$RANDOM`, a variable, `$(…)`, a placeholder, a glob or `XXX`, and lines that use `mktemp` or `tempfile`, are not flagged), `machine-specific-path` flags `/home/<u>/`, `/Users/<u>/` or `C:\Users\<u>\` unless `<u>` is a placeholder, an all-caps name or on a short allowlist (`me`, `user`, `runner`, …), and `polling-without-timeout` flags a `while true` / `while :` / `while True:` / `while 1:` loop that sleeps with no counter, timeout, deadline or attempt limit, in `.sh`, `.bash`, `.zsh`, `.ksh` and `.py` files. A hit in `SKILL.md` carries `line`, a hit in a script puts `<file>:<line>:` in `missing`. The provider always passes, never moves the quality score or Gate 2, and is kept out of the committed index; detection is line-based, so a loop bound kept in a function outside the loop is missed ([#904](https://github.com/luongnv89/asm/issues/904)) ([#928](https://github.com/luongnv89/asm/pull/928)) — @luongnv89
- Keep skill frontmatter inside the Claude plugin directory's rules: skill-creator `2.3.0` writes `effort`, `dependencies` (one comma-separated string) and `compatibility` under `metadata`, `init_skill.py` scaffolds that shape, and `quick_validate.py` checks the `metadata.effort` value, requires `metadata.dependencies` to be a non-empty comma-separated string, rejects nested values under `metadata` and warns, without failing, on top-level `effort`, `dependencies`, `compatibility` and `allowed-tools`; `references/frontmatter-rules.md` gains a plugin-directory compatibility section. In asm, `asm eval --fix` no longer adds a top-level `effort` when `metadata.effort` is set, and `asm deps discover` reads `metadata.dependencies` when there is no top-level `dependencies` (the top-level key wins). Tools that read only the top-level `compatibility` or `effort` lose those values for migrated skills ([#923](https://github.com/luongnv89/asm/issues/923)) ([#877](https://github.com/luongnv89/asm/pull/877)) — @luongnv89

### Bug Fixes

- Security fix — stop `asm import` from installing links that point outside a skill folder: the install copied the source with `fs.cp`, which copied every link as a link and rewrote relative links into absolute links into the source, so an installed skill could hold `notes.md -> ~/.ssh/id_ed25519`, `environ.txt -> /proc/self/environ` or a link back to the source folder; and a manifest's `symlinkTarget` made the import link the skill to any existing path. The copy now uses the confined walk `asm sync` uses and installs folders, regular files (opened without following a link; permission bits kept less the umask, never world-writable, setuid, setgid and sticky bits dropped) and in-folder relative links (kept relative). As in `asm sync`, a source folder holding a link that leaves the folder, dangles or loops, a FIFO, socket or device, an unreadable entry, an absolute link, a relative link that steps above the folder or through another link, or a link into `.git` is refused as a whole, with a `not copied:` reason naming each entry, and nothing is written. `.git` is no longer copied. A `symlinkTarget` is linked only when it is a folder holding `SKILL.md` inside a configured provider's skills folder, a custom path or the asm library, where a project skills folder counts only while its real path stays inside the current folder (a cloned repo's `.agents/skills -> /` adds nothing), and the created link must resolve to the folder that was checked (a `..` after a link in the path is refused); anything else is refused with a reason (run `asm link <path>` to link another folder). The same change fixes a data loss in `asm import --force` when the old install holds a read-only folder: it renamed the old install aside, copied the new one, then failed to delete the backup's read-only folder and rolled back over the new install, leaving both the install and the backup gutted (`SKILL.md` gone). The backup's folders that lack owner read, write or search are now made writable before it is removed, each through a handle opened without following links, so a link in the old install — present before the cleanup, or swapped in at the check — is never chmodded through; a backup that still cannot be removed is left beside the install, never rolled back over it, and the result warns that agents will load it as a second skill and names the folder to remove by hand. **Behaviour change:** `asm import` now installs only folders, regular files and in-folder relative links from the skill folder; a source holding anything else is refused as a whole and nothing is written, `.git` is no longer copied, installed modes follow the umask, and a manifest can no longer link a skill to an `asm link` dev folder outside the known skill locations (run `asm link <path>` yourself). Residual risks, as the PR and `docs/security/symlink-rule.md` record them: a hard link inside the source to a file elsewhere on the same filesystem is copied as a regular file (its content, no link); the copy has no size cap; on Windows, relative links need Developer Mode, and Windows was not run; on macOS and BSD (not run, reasoned from the code) and on Linux without `/proc`, a backup folder that cannot be changed through a handle falls back to a `chmod` by path between two `lstat` checks, so a link swapped in inside that two-await window is still followed for that folder's mode; and a link swapped in for a folder higher up during the cleanup walk still redirects the opens below it, which needs someone who can already write your skills folder while the import runs ([#973](https://github.com/luongnv89/asm/issues/973)) ([#978](https://github.com/luongnv89/asm/issues/978)) ([#976](https://github.com/luongnv89/asm/pull/976)) — @luongnv89
- Security fix — stop `asm import` from reading and printing files outside a skill folder: its conflict check, `asm import --diff` and the interactive "view diff" followed symlinks out of the local and the imported skill folder, so a `notes.md` linked to `~/.ssh/id_ed25519` printed the key in the diff, and a FIFO in either folder hung the import. Both folders are now read on the confined walk `asm sync` uses (`docs/security/symlink-rule.md`): a link that leaves the folder, dangles or loops, a FIFO, socket or device, and a folder or entry that cannot be read are named on a `not read in local|imported (<reason>): <path>` line and never opened, every file compared is read through a bounded, non-blocking descriptor, a file over 64 MiB is never read (the diff decides `differs (binary)` or `differs (too large to diff)` from the sizes, and prints `not compared (larger than 64 MiB)` when both copies have the same size), and an in-folder link is still compared and diffed as the file it names. Control bytes in entry names are replaced with `?` in the diff, so a name can no longer start a new diff line. **Behaviour change:** a folder holding such an entry is never called identical to the other one, so an import over a skill with, say, a self-referencing `self -> .` link now reports a conflict instead of "Already installed", and so does a skill whose copies share an identical file over 64 MiB. `asm import`'s install copy, out of scope here, is confined by [#976](https://github.com/luongnv89/asm/pull/976). Known limits the PR lists: when a folder is reached through two in-folder paths, the diff names an outside link under the first path only and can print a misleading `only in imported:` line for the second (nothing outside is read or printed), and the device-file test runs only as root ([#960](https://github.com/luongnv89/asm/issues/960)) ([#971](https://github.com/luongnv89/asm/pull/971)) — @luongnv89
- Security fix — refuse `--dry-run` on commands that have no dry run: the flag was parsed for every command but read only by `asm sync`, `asm publish`, `asm eval --fix` and `asm deps cleanup`, so `asm install … --dry-run` (and `uninstall`, `update`, `import`, `link`, `bundle install`, `index ingest` …) installed, removed or updated for real. Any other command now exits 2 with `"asm <command>" has no dry run, so nothing was changed.` before it reads or writes anything; `asm sync --dry-run` and the other three are unchanged. The same check now refuses a flag that narrows a change when the command that changes skills would ignore it and so change more than asked: `-p/--tool`, `-s/--scope` (other than `both`), `--name`, `--path`/`--skill`, `--library`, `--tag`, `--has`, `--missing`, `--installed`, `--available`, `--model-invocable` and `--user-invocable`. For example `asm update -p claude -y` updated every outdated skill for every tool and now exits 2, as do `asm import <file> -p <tool>`, `asm link <dir> -s project`, `asm sync <host> -p <tool>` and `asm publish --path <dir>`. Read-only commands, and output-only flags such as `--diff`, `--sort` or `--limit`, are unchanged. **Behaviour changes:** `--dry-run` on any command except `asm sync`, `asm publish`, `asm eval --fix` and `asm deps cleanup` now exits 2 and changes nothing (before, `asm install`, `uninstall`, `update` and `import` ran for real; `asm cleanup --dry-run` still refuses itself in its own `--machine` envelope); `asm eval <path> --dry-run` without `--fix` exits 2; `-s/--scope` other than `both` is refused on `update`, `link`, `init`, `publish`, `cleanup`, `index ingest`, `index remove`, `library update`, `papercut add`, `config reset` and `config edit`; and `--help` given with a refused flag (`asm install --help --dry-run`, `asm update --help -s project`) exits 2 with that error instead of printing help. The check covers the narrowing flags listed above, not how-to flags such as `-m/--method`: `--method vercel` on `asm import` or `asm bundle install` is still ignored ([#989](https://github.com/luongnv89/asm/issues/989)) ([#990](https://github.com/luongnv89/asm/pull/990)) — @luongnv89
- Security — read a skill's eval cases from its docs folder only through one narrow, checked path, the one documented exception to the symlink rule (`docs/security/symlink-rule.md`, "Eval cases beside the skill folder"). **Behaviour change:** `asm eval` now looks for `evals.json` in `<skill>/evals/evals.json`, then in the skill's docs folder, chosen as skill-creator's `docs_folder.py` chooses it: `meta/<name>/` beside the parent folder when that is a folder (the `luongnv89/skills` layout; a linked one is chosen, reported as a link and not read), otherwise `<name>-docs/` beside the skill folder; a skill that is its git repository's top level (`.git` a folder holding `HEAD`, or a gitfile) has no outside location. Only that one outside location is read; an `evals.json` in the other is named (`evalCases.ignored`) and never read. `--json` adds `evalCases.location` (`skill`, `docs` or `meta`) and `evalCases.file` (relative to the skill folder, or the absolute real path for a linked skill), or `searched` when none exists; the `Eval cases:` line and the testability finding name the file used, or the paths looked at. The outside path is the one documented exception to the symlink rule: one fixed path, each folder on the way a real folder, the file a regular file opened with `O_NOFOLLOW` and checked to be that path's file before a byte is read (on Linux also by the descriptor's own path), at most 512 KiB counted; a link, FIFO or device there is reported as not read (`notRead`) and never opened, and for a `github:` source and the index build it is read only inside the clone. `expected_loads.files` paths still resolve against the skill folder. `asm eval trace --case` infers the skill from all three layouts. The root-`README.md` hint now suggests `<name>-docs/README.md` beside the skill instead of `docs/README.md` inside it. A `<name>-docs/` folder (no `SKILL.md`) is never listed, scanned or installed as a skill. Scores, categories, `--min-score` / `--min-category` and the committed index are unchanged. Residual risks, as the PR and the record doc state them: off Linux (no `/proc`, as on macOS and Windows), with `/proc` denied, or where its fd entries are not links (illumos), the descriptor-path check is skipped and only the two path checks (`realpath`, then `stat`) guard the read, so a writer in the parent of `<name>-docs/` or `meta/<name>/` who swaps a folder to a link, back, and to a link again between them can make asm count an outside `evals.json` it can read (its case counts, never its text); on Linux the descriptor-path check closes that race. On a case-insensitive filesystem (macOS, Windows, or a Linux casefold folder on ext4 or tmpfs), a `<Name>-Docs` folder whose case differs from the skill folder's, or a skill path typed in another case, can fail the real-path or descriptor-path check and is reported as "it changed while it was read" and not read; the Linux casefold case and the Windows path are untested. asm decides a repository top level without asking git, so a `.git` file naming no repository, or a `.git` link to a real git folder, is judged differently from `git rev-parse --show-toplevel`; neither reads past the rules ([#980](https://github.com/luongnv89/asm/issues/980)) ([#985](https://github.com/luongnv89/asm/pull/985)) — @luongnv89
- Security fix — make `asm eval`'s `uncited-on-demand-file` check run in linear time: five regexes in the skill-best-practice provider backtracked quadratically on long runs, so a single crafted file of about 520 KB stalled `asm eval` for more than 60 s, where main before #951 took under half a second. The file could be `SKILL.md`, a page it cites or a script it cites, filled with a repeated `](`, a dot or slash run inside a token, `from ` followed by dots in a cited `.py`, or a cited path with a long dot run before its last character (`references/…x`). A Markdown link target or title now stops at `]`, and the Python `from` pattern and the trailing-dot, trailing-slash and trailing-punctuation trims match each run once. Scores are unchanged. Findings are unchanged except for one case: a link whose target or title contains `]`, such as `[x](a]b.md)` or `[details](sub/b.md "see [1]")`, is no longer read as a link. A file reached only through such a link can therefore get a false, unscored `uncited-on-demand-file` advisory. Of 30 realistic link shapes tried, these 4 differ: `[a](b.md "see [1]")`, `[a](b.md 'x]y')`, `[a](a]b.md)` and `[x](<a]b.md>)`. The trailing-punctuation fix also removes the same stall from such a path in `SKILL.md` itself, which predates #951. A crafted file in a skill could stall `asm eval` before this fix ([#963](https://github.com/luongnv89/asm/issues/963)) ([#964](https://github.com/luongnv89/asm/pull/964)) — @luongnv89
- Security fix — make `asm eval`'s PII check run in linear time: the email pattern was tried at every word boundary in a run of characters an address can hold (letters, digits, `._%+-`), and each try scanned to the end of the run, so a long run with no `@`, such as `%2F` repeated, took time that grew with the square of its length (86 s for a 192 KiB line) and a skill file holding one made `asm eval` hit its timeout. The check now tries the pattern once per `@`. The reserved-domain check had the same flaw on a long run of dots inside a domain (31 s for 64 KiB), and both now take milliseconds on a 512 KiB file. The same addresses are reported and ignored as before. Files over 512 KiB are still read whole, but the check is linear at any size (1 MiB of the worst input took 0.55 s) ([#965](https://github.com/luongnv89/asm/issues/965)) ([#966](https://github.com/luongnv89/asm/pull/966)) — @luongnv89
- Security fix — make `asm eval`'s script-lint check parse Python's compile errors in linear time: the two regexes that split a `Sorry: <Type>: …` line and a traceback's `<Type>: …` line backtracked quadratically on a long run of whitespace ending in U+2028, U+2029 or `\r`. Python echoes the offending source line, so a script holding `SyntaxError:` followed by 64 KB of spaces and U+2028 stalled `asm eval` for about 40 s, and one of 256 KB or more for over a minute. The same script now takes about 3 s at 520 KB, and findings and scores are unchanged ([#967](https://github.com/luongnv89/asm/issues/967)) ([#968](https://github.com/luongnv89/asm/pull/968)) — @luongnv89
- Security fix — make `asm papercut add` replace the current home that follows a URL in the same text: a URL now ends at the next whitespace, quote, `<`, `>`, backtick or comma, so `{"repo":"https://github.com/o/r","cwd":"/root/proj"}` saves `"cwd":"~/proj"` where it kept the path; a home inside a URL's path is still kept. The scrub now runs in linear time: a home-dense value without whitespace took 1.4 s at 60 KB and grew with the square of its length, and a 1 MB one now takes about 13 ms. Another user's home whose name holds a space (`/Users/John Smith`) is still replaced only up to the space, as the README now says. `;`, `)` and `?` do not end a URL, so a home right after one of them inside a URL token is still kept, as before ([#939](https://github.com/luongnv89/asm/issues/939)) ([#947](https://github.com/luongnv89/asm/pull/947)) — @luongnv89
- Security fix — bump the transitive `ws` dependency (via `ink`) 8.21.0 → 8.23.0 in the lockfile, clearing the high-severity GHSA-37g9-w4hg-h9qr advisory (memory exhaustion from unbounded automatic pong responses) that failed the CI `audit` job; `package.json` is unchanged. asm does not load `ws` in normal use: only ink's devtools import it, and ink loads them only with `DEV=true` and `react-devtools-core` installed, which asm does not install; `npm i -g agent-skill-manager` still installs ink's own `ws` copy, which the published `dist/` does not import ([#957](https://github.com/luongnv89/asm/pull/957)) — @luongnv89
- Security fix — bump the website's dev dependencies `react-router` / `react-router-dom` 7.18.3 → 7.18.6 in the lockfile, fixing the high-severity GHSA-2rq8-3rm6-2w8f and GHSA-qhgm-jj2j-75wj, and allowlist the critical `cross-spawn` advisory GHSA-ghv9-86vm-4v8m in the CI `audit` job's dev-included step until 2026-12-18, the existing expiry: the fixed `cross-spawn` 7.1.x was blocked by `.npmrc` `min-release-age=7` until about 2026-12-06, the advisory is Windows-only (batch-file spawning), and `cross-spawn` arrives only through `eslint`, a dev dependency, while CI runs on Linux. The production audit stays strict; the follow-up is to bump the lockfile and drop the id once 7.1.2 is installable ([#921](https://github.com/luongnv89/asm/pull/921)) — @luongnv89
- Stop repo-wide discovery from listing and installing fixture skills kept in a skill's docs folder — **behaviour change**: `asm install <repo> --all`, `asm get`, `asm index ingest` and the plugin-marketplace scan behind `asm list`, `search`, `inspect`, `export`, `import` and `sync` no longer walk `<name>-docs/` when `<name>/SKILL.md` sits beside it, or `meta/<name>/` when `<name>/SKILL.md` sits in the `skills/` or `extras/` folder next to it; a sibling reached through a link does not count. A `<name>-docs/` with no sibling skill, or with its own `SKILL.md`, is listed as before, and `--method vercel` still refuses an outside-linked `SKILL.md` anywhere in a local source; what the Vercel CLI then installs is its own walk, outside asm's control. skill-index-updater (now `2.4.4`) drops the same hits in its discovery fallback. luongnv89/skills discovers and indexes the same skills as before ([#986](https://github.com/luongnv89/asm/issues/986)) ([#987](https://github.com/luongnv89/asm/pull/987)) — @luongnv89
- Finish `asm sync`'s review round 2 fixes that missed the #954 merge. Ctrl-C at any point of `asm sync` (the version check, the inventory, the confirmation, the re-read before the push, the temp-folder `mkdir`, an upload or an install) now kills the ssh call in flight and exits 130; the skill whose call was stopped reads `skipped: interrupted`, like the skills after it, and no ssh call outlives asm even when the remote cleanup hangs. The remote temp folder `asm-sync.<16 hex>` is named by asm before it is made, so a Ctrl-C while it is being made still removes it; the folder keeps main's checks (mode 0700, an absolute path of `A-Za-z0-9._/-` only, else removed and refused). `asm export --digest` and `asm sync` hash each file in 1 MiB chunks and at most 4 skills at once, so memory no longer grows with file size. `--dry-run` opens every file the copy would read, so it now predicts `could not read <path>` as the push does. The `edits here are not carried` warning shows only on GitHub rows whose difference is an edit made here; other GitHub rows show `from github:…`. A host with a `:` must be a valid IPv6 literal (`[.:.:]`, `:::::::` and `abc:def:1` are refused). A signal-killed remote install reads `ssh was stopped by SIGTERM`, not `exited -1`. Tests now go red for the archive read without the root check, the archive built after the temp folder, the dropped picker note, `pushSkills` ignoring a stop and the output cap not killing the child. Also, `asm sync` now re-reads the remote before every push, not only when a picked skill was already there: a skill installed on the remote after the comparison is now skipped (`installed on <host> since the comparison`) even when every pick is "only here", where it was replaced. `asm sync` reads the lockfile without writing: a corrupt `.skill-lock.json` reads as empty and no longer overwrites `.skill-lock.json.bak`. A remote `TMPDIR` holding a newline is refused and its temp folder removed, where it was left behind. The help, README and connection hint now say that the forced `StrictHostKeyChecking=yes` wins over `StrictHostKeyChecking no` in `~/.ssh/config` (so a host with `UserKnownHostsFile /dev/null` cannot be synced) and that the `-o` options do not reach a `ProxyJump` hop. Residual risks the PR lists: a Ctrl-C during an install stops the local ssh call, but the remote `asm install` may still finish before sshd ends it, and these paths ran against an ssh test double, not a real ssh ([#962](https://github.com/luongnv89/asm/issues/962)) ([#975](https://github.com/luongnv89/asm/issues/975)) ([#974](https://github.com/luongnv89/asm/pull/974)) — @luongnv89
- Stop `asm eval <skill>/SKILL.md` from scoring a direct target below its folder: the `skill-best-practice` provider's `name-matches-directory` check and the quality evaluator's naming bonus compared the frontmatter `name` with the label `SKILL.md` instead of the skill folder, so every direct target got a false "must match the parent directory" error and lost the "Directory name matches frontmatter `name`" point. Both now read the folder that holds `SKILL.md` ([#949](https://github.com/luongnv89/asm/issues/949)) ([#956](https://github.com/luongnv89/asm/pull/956)) — @luongnv89
- Make `asm eval <skill>/SKILL.md` read the skill's folder: the PII and script-lint checks walked a path named `SKILL.md` in the current directory, so they scanned nothing and scored the skill clean, and `asm eval --fix` on a `SKILL.md` did the same. A direct target now gets the same PII, script-lint, on-demand load cost, `evalCases`, MCP-server and `portability` warnings as its folder, so its PII and script-lint scores can drop. `asm eval /abs/path/SKILL.md` run from another directory no longer fails with `Skill path does not exist: <cwd>/SKILL.md` or reads a `SKILL.md` in the current directory instead ([#925](https://github.com/luongnv89/asm/issues/925)) ([#948](https://github.com/luongnv89/asm/pull/948)) — @luongnv89
- Make `asm update --json` (including `asm update <name> --rollback --json`) print `{"error": "<message>"}` and exit 1 when the update throws, instead of printing nothing on stdout. The README's rollback section now describes the order the code follows (the installed folder is moved to a backup, the new commit is copied in, the lock entry is written, and the backup is restored if that write fails), and its canary procedure checks that the commit being promoted is the one that was tested ([#933](https://github.com/luongnv89/asm/issues/933)) ([#946](https://github.com/luongnv89/asm/pull/946)) — @luongnv89
- Stop `asm init`, `asm link`, `asm activate` and `asm deactivate` from failing on `-p all` when no agent home exists: #908's agent detection now applies only to `asm install` and `asm bundle install`, so these commands again use the `agents` provider for `-p all`, as they did before #908. Before this fix, `init`, `link` and `activate` stopped with a "Fatal error" and a stack trace, and `deactivate` printed an error that suggested `--all-enabled`, a flag these commands refuse ([#937](https://github.com/luongnv89/asm/issues/937)) ([#945](https://github.com/luongnv89/asm/pull/945)) — @luongnv89
- Stop the catalog's "basic checks failed" badge, on the skill page and in the install box, from showing a tooltip that says the skill passed: it now reads "Did not pass basic checks: …", which also holds for a skill that was never checked; the passing badge's tooltip is unchanged ([#931](https://github.com/luongnv89/asm/issues/931)) ([#944](https://github.com/luongnv89/asm/pull/944)) — @luongnv89
- Describe `asm search --limit` accurately under `--available`: without `--available`, catalog rows that match an installed skill by name are dropped before the 20-row cap; with `--available`, no installed skill is scanned, so nothing is dropped and an installed skill can take a catalog row. The help text and docs now say so and a test pins it; behaviour is unchanged ([#935](https://github.com/luongnv89/asm/issues/935)) ([#943](https://github.com/luongnv89/asm/pull/943)) — @luongnv89
- Reject a `.` or `..` repo segment in `metadata.superseded-by` (`github:a/.`, `github:a/..:x`), as the rule from [#940](https://github.com/luongnv89/asm/pull/940) already stated; the value is display-only, so this was a misleading replacement hint, not a security boundary, and names such as `.x` and `..x` still pass ([#941](https://github.com/luongnv89/asm/issues/941)) ([#942](https://github.com/luongnv89/asm/pull/942)) — @luongnv89
- Make skill-creator's retrofit loop run `quick_validate.py` with a Python 3 that has PyYAML: `references/retrofit-loop.md` resolves `$PY` across `python3`, `python3.14`, `/opt/homebrew/bin/python3.14`, `/usr/bin/python3` and `python` to the first that can `import yaml`, stops with a clear error when none can, and runs `"$PY" "$QV" "$SKILL_PATH"` in every phase, so a default `python3` without PyYAML (such as Homebrew Python 3.15 beside 3.14) no longer breaks validation (skill-creator `2.2.3`) ([#922](https://github.com/luongnv89/asm/issues/922)) ([#913](https://github.com/luongnv89/asm/pull/913)) — @luongnv89

### Chores

- Refresh asm's own index entry, `data/skill-index/luongnv89_asm.json`, with a single-repo `asm index ingest github:luongnv89/asm --exclude hello-world --exclude missing-frontmatter --exclude well-formed` from `main` at `8a00164` (never `npm run preindex`; no other index file touched), so its 8 skills list current versions (find-me-skills 1.6.1, refresh-index 1.4.3, skill-changelog 1.1.0, skill-creator 2.5.0, skill-index-updater 2.4.4, skill-install-improved 1.4.2, skill-shortener 1.1.2, skill-upstream-pr 1.2.2), token counts and scores. The catalog stays at 7,298 skills from 88 repos (88 files in `data/skill-index/`, the sum of their `skills`); `website/*-stats.json` and the site catalog pick the new versions up at the next deliberate `build:website` ([#991](https://github.com/luongnv89/asm/issues/991)) ([#992](https://github.com/luongnv89/asm/pull/992)) — @luongnv89
- Record the `ws` 8.23.0 bump of [#957](https://github.com/luongnv89/asm/pull/957) in the changelog, with the evidence that asm does not load `ws` in normal use (traced module loads of the built CLI and the TUI, with and without `DEV=true`) ([#955](https://github.com/luongnv89/asm/issues/955)) ([#958](https://github.com/luongnv89/asm/pull/958)) — @luongnv89
- Give the `getRemoteOrigin` tests in `src/publisher.test.ts` their own temporary repos and remotes: the HTTPS-URL test read the checkout's real `origin`, so a clone whose origin uses an SSH host alias (`git@my-alias:owner/repo.git`) failed it and the pre-push hook blocked every push from that clone; the tests now check that `git@github.com:owner/repo.git` and `https://github.com/owner/repo.git` both give `https://github.com/owner/repo`, and `src/publisher.ts` is unchanged ([#929](https://github.com/luongnv89/asm/pull/929)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.26.0...v2.27.0

## v2.26.0 — 2026-11-30

v2.25.0 was tagged but never published to npm, so for npm users 2.26.0 is the first update since 2.24.0 and also brings everything in the v2.25.0 section below. The npm 2.24.0 package was packed from a stale `dist/` and lacked [#752](https://github.com/luongnv89/asm/pull/752) (skip npm lifecycle scripts when installing a skill's dependencies), which 2.26.0 includes; [#916](https://github.com/luongnv89/asm/pull/916) now makes `npm pack` and `npm publish` refuse a `dist/` whose version differs from `package.json`.

### Features

- Flag the MCP servers and hooks a skill ships, in `asm audit security` and in the `asm install` / `asm get` previews: a new **MCP servers and hooks** category lists each server by name with its full command line or URL and each hook by event with its command, read from `.mcp.json` / `mcp.json` (under `mcpServers`, VS Code's `servers`, or the bare top-level map Claude Code plugins write) and from `plugin.json`, `gemini-extension.json`, `settings.json`, `settings.local.json` and `hooks.json` when they hold `mcpServers` or `hooks`, plus any servers file they name inside the folder (exact names, any case, any depth; parsed as JSON, never run). **Verdicts change:** any such config, or one asm cannot read (invalid JSON including comments, over 512 KiB, not a regular file, a symlink out of the folder), is a warning-severity finding that makes the verdict at least `warning`, and a server or hook that fetches remote code without an exact version (`npx -y`, `uvx`, `uv run --with`, `pipx run`, `docker run`, a script URL, any `@latest`, …) or passes a credential (a name with a part ending in TOKEN, KEY, SECRET, PASSWORD, PASSWD or CREDENTIAL(S), via `env`, a header or any `Authorization` header, a URL, a `$NAME` reference, or `docker` / `podman` `-e` / `--env`) is a critical finding that makes it `dangerous`; so `asm update` now skips these skills (a `warning` one unless `--yes`, a `dangerous` one even with `--yes`), `asm publish` refuses them (`warning` unless `--force`, `dangerous` always), and the preview rates them Medium Risk, or High Risk under `MCP servers and hooks (unpinned or credentials)`; skills with no such file keep their verdict, and credential-name precision and JSONC `settings.json` files (now reported unreadable) are tracked in [#892](https://github.com/luongnv89/asm/issues/892) ([#886](https://github.com/luongnv89/asm/issues/886)) ([#889](https://github.com/luongnv89/asm/pull/889)) — @luongnv89
- Flag indirect and string-based dynamic execution in `asm audit security` and the `asm install` / `asm get` previews, which now classify lines with one shared rule table: critical **Shell execution** (preview: high-risk Shell commands) for a shell `eval "$x"` / `eval $x` / `eval "$(…)"` at a command position and for `curl` / `wget … | [sudo] sh` (also `bash`, `zsh`, `dash`, `ksh`, `fish`, `/bin/bash`, with or without flags) and `bash <(curl …)`; critical **Dynamic code execution** (preview: high-risk Code execution) for `(0, eval)(x)`, `(eval as any)(x)`, `globalThis["eval"](x)` / `window['eval']`, `getattr(builtins, 'exec')`, Python 2 `exec "code"` in `.py`, TS `eval<T>(x)` / `eval!(x)` / `eval?.(x)`, fullwidth `ｅｖａｌ(x)` in `.py` and `\u`-escaped names, while `eval` through `top.`, `parent.`, `frames.`, `document.defaultView.` or a name the file assigns from a global or `builtins` stays critical; and a new warning category **Possible dynamic code execution** (findings start with "Heuristic:", medium risk in the preview, no permission) for eval used as a value, `obj["eval"](x)`, `getattr(obj, 'eval')` and `setTimeout("code")` / `setInterval('code')`; the preview also flags `spawn(` as high-risk Shell commands, as the audit already did. **Verdicts change:** a `curl … | bash` line now adds shell access to its network finding, so the skill becomes `dangerous` (was `warning`), which `asm update` blocks even with `--yes` and `asm publish` refuses; a shell `eval "$x"` alone makes a skill at least `warning`, and a lone heuristic finding can raise `safe` to `caution` ([#815](https://github.com/luongnv89/asm/issues/815)) ([#820](https://github.com/luongnv89/asm/issues/820)) ([#882](https://github.com/luongnv89/asm/pull/882)) — @luongnv89
- Warn in `asm doctor` when git is older than 2.28: the `Git version` check now passes only at 2.28 or newer (`<major>.<minor> (>= 2.28)`), and git 2.20–2.27, which used to pass, is a warning — `<major>.<minor> — folder-level outdated checks need git >= 2.28; older git falls back to commit comparison`, with the fix `Upgrade git to 2.28 or newer: https://git-scm.com/downloads` — because `asm outdated`'s folder-level check runs `git fetch --filter=blob:none --end-of-options`; git below 2.20 still fails, the warning does not change `asm doctor`'s exit code (it exits `1` only on failures), and the README now states git 2.20+ required and 2.28+ for folder-level `asm outdated` checks ([#818](https://github.com/luongnv89/asm/issues/818)) ([#880](https://github.com/luongnv89/asm/pull/880)) — @luongnv89
- Let `asm inspect` read a skill folder that is not installed: the argument is a path when it contains `/` (`./x`, `../x`, `/abs/x`, `skills/x`) or is `.` or `..`, and a slash-free `.x` is a path only when `./.x` is a folder whose `SKILL.md` is a readable regular file inside it, otherwise it is looked up as an installed name first, so an installed `.hidden-skill` keeps working; any other bare name is still an installed skill even when a folder of that name exists in the current directory (write `./name` for the folder), and `asm inspect <name>` output is unchanged. A folder prints the same fields as an installed skill, with Tool, Scope and Location shown as `not installed` (`--json` keeps the installed-skill key set with `provider` / `providerLabel` / `location` set to `""` and `scope: null`, `--machine` wraps it in the v1 envelope, and `--scope` is ignored for a path); the folder is read under the symlink rule, so a `SKILL.md` that links outside it is refused unread (`SKILL_MD_OUTSIDE_LINK`) and a linked folder is followed and announced with a `Resolved:` line (`realPath`); a missing path, a non-folder, an unreadable folder or a folder with no `SKILL.md` exits 1 with an error that names the path instead of suggesting `asm search` (new `--machine` codes `SKILL_PATH_NOT_DIR`, `SKILL_DIR_UNREADABLE`, `SKILL_MD_UNREADABLE`) ([#829](https://github.com/luongnv89/asm/issues/829)) ([#832](https://github.com/luongnv89/asm/pull/832)) — @luongnv89
- Add `--exclude <name>` to `asm index ingest`, so a single-repo ingest can leave skills out as the curated index's `excludeSkills` does (before, it indexed every skill, so `linkdr` reappeared in `Illyism/seo-skills`): the flag repeats and takes comma-separated lists (`--exclude a,b --exclude c`), names match exactly and case-sensitively, text output adds `Excluded: …` and `⚠ --exclude matched no skill: …` lines, `--json` adds `excluded` and `unmatchedExcludes` (only when `--exclude` is given), and a name that matches no skill is reported but still exits 0; a missing value (`--exclude` alone, `--exclude --json`, `--exclude ,`) exits 2 with `Missing value for "--exclude".`, `--exclude` on any other command exits 2 with `--exclude applies only to "asm index ingest".` before anything runs, `--exclude=name` is not supported, and without the flag the written index file and JSON are unchanged; `skill-index-updater` Step 7 now passes the curated entry's `excludeSkills` as `--exclude` flags ([#837](https://github.com/luongnv89/asm/issues/837)) ([#838](https://github.com/luongnv89/asm/pull/838)) — @luongnv89
- Show skill versions in `asm outdated` and stop counting commits outside a skill's folder: the table gains a `Version` column (`1.6.0 → 1.7.0` for an outdated skill, the single version otherwise, `-` when none is declared or for non-GitHub sources) read from `metadata.version` (falling back to a top-level `version`), and `--json` adds `installedVersion` / `latestVersion` (`null` when absent) to GitHub-sourced entries only, keeping `installed`, `latest`, `source` and `status` as they were. **Behaviour change:** a GitHub skill whose own folder did not change between the installed and latest commits is now `up-to-date`, shown as `(up to date, skill folder unchanged)`, instead of `outdated`, so `asm update` skips it and its lock entry keeps the installed commit; a skill installed from the repo root still counts any change, and a folder that cannot be checked (installed commit gone upstream, failed fetch, a path git does not know, git older than 2.28) stays `outdated`, with the reason in `--json` `inspectionError` and a dim table footer `N skills not fully checked against their folder`. Remote lookups now run once per repo (one `git ls-remote` per repo and ref, at most 5 at a time, plus one blobless tree fetch), taking one 55-skill host from about 9.3 s to 3.9 s; `--machine` output is unchanged ([#807](https://github.com/luongnv89/asm/issues/807)) ([#811](https://github.com/luongnv89/asm/pull/811)) — @luongnv89
- Add `boringmarketer/boring-marketing-skills` (32 skills) to the curated skill index — MIT-licensed marketing skills for audience and competitor research, positioning, brand voice, direct-response copy, landing pages, lead magnets, SEO articles, programmatic SEO, site audits, AI-search visibility, keyword research, Meta and Google ads, email sequences, newsletters and social content, plus a local-business pack (Google Business Profile, reviews, local SEO plans, service-area pages, speed-to-lead, finding and pitching local clients) behind a `start-here` router; all 32 discovered skills are indexed, including the 16 that carry a disclosed, optional promotion of the author's service or community (one chat-only offer line after the report, or an optional `boringfunnels` mention after the free method), since the index now excludes a skill only when it fetches and follows remote instructions or is itself a sales pitch; `data/repo-stars.json` gains the repo's star baseline ([#857](https://github.com/luongnv89/asm/issues/857)) ([#858](https://github.com/luongnv89/asm/pull/858)) — @luongnv89
- Add `vercel-labs/ui` (1 skill) to the curated skill index — `ui-sdk`, for building interfaces with the beta UI SDK (`0.1.0-beta.2`) in React, Vue, Svelte, Solid or web components: choosing and composing its components, building missing ones from `@ui-sdk/core`, making an interface usable by agents through `createAgent`, agent tools and WebMCP, and testing keyboard, focus, ARIA, server rendering and right-to-left; the repo's four contributor skills under `.agents/skills/` (`ui-sdk-expert-review`, `ui-sdk-unslop`, `ui-sdk-write-code`, `ui-sdk-write-docs`, marked `metadata.internal: true`) are listed in the resources entry's `excludeSkills`, and `data/repo-stars.json` gains the repo's star baseline ([#836](https://github.com/luongnv89/asm/issues/836)) ([#840](https://github.com/luongnv89/asm/pull/840)) — @luongnv89
- Add the `## Self-Improve` section to every other skill in `skills/` — `find-me-skills` 1.5.0, `refresh-index` 1.4.0, `skill-index-updater` 2.4.0, `skill-install-improved` 1.4.0, `skill-shortener` 1.1.0 and `skill-upstream-pr` 1.2.0 — copied word for word from `skill-creator`'s `references/self-improve.md` template with skill-specific Style / Environment / Behavior triggers, so each may propose one optional, propose-only edit at the end of a run under the same rules `skill-creator` adopted in v2.25.0; `skill-shortener` and `skill-upstream-pr` also gain a `LICENSE.txt`, a final output whose first line states the result followed by evidence, what stayed untested and the decision left to the user, and declare `skill-creator` in `dependencies`, borrowing it with `asm deps acquire` / `asm deps release` instead of reading a hard-coded `~/.claude/skills/` or repo-only path. **Behaviour change:** `skill-shortener` now needs `asm` on `PATH` ([#765](https://github.com/luongnv89/asm/pull/765)) — @luongnv89

### Bug Fixes

- Security fix — stop running the git hooks a repository asm clones ships, whatever your `core.hooksPath`: a relative `core.hooksPath` such as `.githooks` (in your git config, or inherited through `git -c` / `GIT_CONFIG_PARAMETERS`) resolved inside the fresh clone, so the repo's own `post-checkout`, `post-index-change` and `reference-transaction` hooks ran before any audit during `asm install` (plain and `#<sha>`), `asm eval github:…` / `asm audit security github:…`, `asm update`, `asm index ingest`, `asm install --library` and `asm library update`; every git child that works on a repository asm does not own (clone, fetch, checkout, `ls-remote`, `rev-parse` in the clone, `asm outdated`'s inspection) and the `npm install` and `npx skills add` children, which can clone in turn, now run with `core.hooksPath=/dev/null` (the node binary on Windows, not verified there), an empty `core.fsmonitor` and `hook.<event>.enabled=false` for all 28 hook events, appended to `GIT_CONFIG_PARAMETERS` after your own entries so they win, while transport, `insteadOf` and credential helpers are untouched and `asm publish` on your own repository keeps your hooks. **Behaviour change:** your own global hooks (an absolute `core.hooksPath`, `init.templateDir` hooks) no longer run in asm's temporary clones either; a hook command in your own git config can still run there in two cases, as `docs/security/symlink-rule.md` records: on git 2.54, which has config-defined hooks (`hook.<name>.command`) but not the `hook.<event>.enabled` switch, and on git 2.55 and later when your config names a hook after an event (such as `hook.post-checkout.command` or `hook.post-checkout.parallel`, which git accepts), since git then reads `hook.post-checkout.enabled` as the switch for that one hook and your other config hooks for `post-checkout` still run; a relative hook command resolves inside the clone ([#897](https://github.com/luongnv89/asm/issues/897)) ([#911](https://github.com/luongnv89/asm/pull/911)) — @luongnv89
- Security fix — start `git`, `gh`, `npm` and `npx` with only the absolute entries of your `PATH`: an empty, `.` or relative entry names the child's working directory, often a fresh clone, so with a git filter configured (git-lfs sets `filter.lfs.*` globally) git ran an executable the cloned repo ships during `asm install`, `asm eval github:…` (plain and `#<sha>`), `asm update` and `asm index ingest`, before any audit; every such child (including `asm publish`'s `gh`/`git` calls, `asm doctor` and the skill's `npm install`) now gets a `PATH` with those entries dropped, the rest of the environment unchanged, on every platform but Windows, through the same helper `asm eval`'s linters now use, and a `PATH` with no absolute entry becomes `/nonexistent`, never empty, because an empty `PATH` means the current directory. **Behaviour change:** a git reachable only through a relative entry is now "not found": `asm install` and `asm eval` exit 1 with `git is required for installing skills, and no absolute PATH entry holds it.`, `asm update` and `asm outdated` report `git not found: no absolute PATH entry holds it (relative entries are skipped)` where they said `Failed to fetch remote commit`, and `asm index ingest` reports `Failed to ingest: …` instead of a `Fatal error` stack trace ([#894](https://github.com/luongnv89/asm/issues/894)) ([#896](https://github.com/luongnv89/asm/pull/896)) — @luongnv89
- Security fix — stop `asm eval` from running a `shellcheck` or `python3` the skill ships: the script linters were started by bare name, so with an empty, `.` or relative `PATH` entry and the skill folder as the current directory, evaluating an untrusted skill ran the skill's own program; asm now resolves each linter once per run to an absolute path, searching only absolute `PATH` entries (`/usr/bin:/bin` when `PATH` is unset), spawns that path from its private copy folder rather than your current directory, and gives the linter a `PATH` of absolute entries only, so a linter that is itself a script (`#!/usr/bin/env bash`, a pyenv or asdf shim) cannot reach a skill file through `.` or `..` either; Windows keeps the bare-name lookup and gets only the neutral working directory. **Behaviour change:** a linter found only through a relative entry is skipped as `<cmd> is not installed`, with no deduction, where it used to run (or score 9 with `Linter could not be run: EACCES`); a version-manager shim now picks its interpreter from the temp folder, not from your project's `.python-version` or `.tool-versions`; the #884/#888 rules for EACCES, EPERM and ENOEXEC are unchanged ([#890](https://github.com/luongnv89/asm/issues/890)) ([#893](https://github.com/luongnv89/asm/pull/893)) — @luongnv89
- Security fix — refuse to install a skill whose `SKILL.md` is a symlink leading outside the skill folder: the `asm install` preview, discovery and copy step, `asm install --method vercel` on a local source (before `npx skills add` runs), and `asm get ./path` used to read the outside file, or report the refusal as "No SKILL.md found" / "No skills found"; they now stop unread with exit 1 and `Symlink not read: SKILL.md -> <target> (file, NOT read). asm reads nothing outside the skill folder.`, never the content, and the check runs before `--force` removes an existing copy. **Behaviour changes you will notice:** an outside-linked root `SKILL.md` stops `asm install` even with `--all`; with `--all`, each outside-linked child prints `⚠ Skipped <path>: …` and the others still install (exit 0); `asm index ingest` leaves such a skill out of the index instead of indexing the outside file's frontmatter; `asm list` now keeps the `skill-md-outside-folder` warning on a disabled skill whose `SKILL.md.disabled` links out. A `SKILL.md` linking inside its own folder and `asm link` folders work as before; a `SKILL.md` inside a sub-folder that is itself an outside link is still read, as `docs/security/symlink-rule.md` records ([#869](https://github.com/luongnv89/asm/issues/869)) ([#876](https://github.com/luongnv89/asm/pull/876)) — @luongnv89
- Security fix — never read an installed or library skill's `SKILL.md` that is a symlink leading outside the skill folder, the gap the v2.25.0 notes left tracked in #795: the scanner behind `asm list`, `asm inspect <name>`, `asm search`, `--json` and the TUI showed that outside file's name, description, version and creator; now `SKILL.md` is opened only when its real path is inside the skill folder's real path, so `asm link` folders and a `SKILL.md` linking to a file inside its own folder work as before. **Behaviour change:** such a skill is still listed, under its folder name, with no frontmatter fields, no token count and a `skill-md-outside-folder` warning (`Symlink not read: SKILL.md -> <target> (file, NOT read)`, `(1 warning)` in `asm list`); `asm get <name>` on it (installed or library) exits 1 with that message; health checks, the duplicate audit and disabled-skill rows (`SKILL.md.disabled`) no longer read through the link either; `asm install` and `asm get ./path` were left to [#876](https://github.com/luongnv89/asm/pull/876) ([#795](https://github.com/luongnv89/asm/issues/795)) ([#868](https://github.com/luongnv89/asm/pull/868)) — @luongnv89
- Security fix — keep `asm eval` inside the skill folder, as `asm audit security` already was: the PII scan and script lint followed symlinks out of the folder and opened, linted and scored the linked file or folder, `SKILL.md` was read through any link, and `asm eval --fix` copied it to `SKILL.md.bak` through one; now a link that leaves the skill folder's real path, dangles or loops is never opened, walked, linted or scored, and is reported once as a `structure` finding `Symlink not read: <path> -> <target> (<kind>, NOT read)` (`not followed` for a dangling or looping link), in `externalSymlinks` in `--json`, and in a `Symlinks not read (N):` block in text output, while links that stay inside the folder are read as before. **Behaviour changes:** the link costs no points, but content behind it no longer counts, so an affected skill's score can change (the issue's repro went 48 → 54) and a `LICENSE` link that leaves the folder earns no licence credit; a `SKILL.md` that links outside now fails that skill (exit 1, `SKILL_MD_OUTSIDE_LINK` under `--machine`) instead of being read, `--fix` refuses a `SKILL.md.bak` link that leaves the folder (`(file, NOT written)`), and `shellcheck` runs with `--norc`; in a collection, a child that links to a folder holding a `SKILL.md` (as `asm activate`, `asm link` and cross-tool installs create) is evaluated at its real path as `asm eval <child>` would be and shown as an `info:` line (`link` in `--json` / `--machine`), and a `github:` subpath or child that leaves the clone is reported and never evaluated ([#825](https://github.com/luongnv89/asm/issues/825)) ([#828](https://github.com/luongnv89/asm/pull/828)) — @luongnv89
- Security fix — keep control characters written by skill authors out of what asm prints: skill and folder names, file and link paths, frontmatter, descriptions, creators, and lock, bundle and index fields could carry DEL (U+007F) and C1 characters (U+0080–U+009F, such as U+009B CSI) raw into every `--json` and `--machine` document, because `JSON.stringify` escapes only U+0000–U+001F, and ESC, BEL, OSC 8 sequences, C1 and DEL raw into human output, where they could recolour the terminal, move the cursor, plant hyperlinks or forge lines; **`--json` and `--machine`** now write those characters as `\uXXXX` escapes that decode to the original values (documents without them are byte-identical), and **human output** of `eval` (report, batch summary, threshold `Failed:` line, `--fix` diff), `list`, `search`, `inspect`, `audit` (security, duplicates, overlap and residency reports and the stderr progress lines), `outdated`, `update`, `disable`/`enable` (and their `--machine` TSV rows), `library list`/`update`, `import`, `bundle` install/list/modify, `doctor` and the `tag`/`deps`/`get` lines replaces every C0 character except newline and TAB, plus DEL and C1, with `?`, and table cells replace TAB too; sorting, grouping and the `[keep]` copy `asm audit --yes` keeps still use the original strings, and the remaining human surfaces follow in [#874](https://github.com/luongnv89/asm/pull/874). **Behaviour changes:** a `--verbose` message is always one line, with LF/CR shown as literal `\n`/`\r`, and the `eval --fix` diff of a CRLF `SKILL.md` drops the trailing CR ([#830](https://github.com/luongnv89/asm/issues/830)) ([#833](https://github.com/luongnv89/asm/pull/833)) — @luongnv89
- Security fix — apply the control-character rule of [#833](https://github.com/luongnv89/asm/pull/833) to the human surfaces it left out: `asm stats` (`--tokens`, `stats repo`, `stats author`), `asm index` search/list/remove/overlap, `bundle show` and the other bundle echoes, the `asm get` stderr lines, `asm link` lines, the `asm install` step lines and inspection preview, the checkbox picker, the TUI views and error banner, `search` result headers, every `Error:` line, the `Fatal error:` handler (message, stack and `cause` chain) and the `import --diff` body now replace C0 (except newline and TAB), DEL and C1 characters in author strings and echoed arguments with `?`; the `asm get` `SKILL.md` body on stdout and `npx skills add` output under `--method vercel` stay verbatim by design, as `docs/security/control-bytes.md` records. **Behaviour changes:** `asm install --json` now prints exactly one JSON document on stdout — the `[Step n/8]` headers and previews, which used to go to stdout and break parsing, go to stderr, and a missing `<source>` or a non-interactive stop prints the JSON error; under `--machine`, an ambiguous registry name, a scoped name not found, a multi-skill source without `--path`/`--all`, and a needed confirmation without a TTY now print an `INSTALL_FAILED` envelope where stdout was empty, with exit codes unchanged (2/1/2/2); an `import --diff` of a CRLF file drops the trailing CR ([#834](https://github.com/luongnv89/asm/issues/834)) ([#874](https://github.com/luongnv89/asm/pull/874)) — @luongnv89
- Security fix — treat Unicode bidi controls like control bytes in what asm prints ("Trojan Source"): ALM (U+061C), LRM/RLM (U+200E, U+200F), LRE/RLE/PDF/LRO/RLO (U+202A–U+202E) and LRI/RLI/FSI/PDI (U+2066–U+2069) in skill names, descriptions, paths and frontmatter reached every output unchanged, so a U+202E could make `evil.sh` read as `hs.live`; **human output** on every surface covered by [#833](https://github.com/luongnv89/asm/pull/833) and [#874](https://github.com/luongnv89/asm/pull/874) (list, inspect, search, audit, eval, outdated, the TUI, …) now shows each as a single `?`, so table columns stay aligned, and **`--json` / `--machine`** write them as `\uXXXX` escapes (`\u202e`) that decode to the original characters, except `asm audit security` finding excerpts (`match`, `file`), which the scan stores already stripped and so show `?`; Arabic and Hebrew text and the joiners ZWNJ/ZWJ are unchanged. **Behaviour change:** `asm audit security` adds a "Hidden Unicode (Trojan Source)" warning, under the `obfuscation` permission, for U+202A–U+202E and U+2066–U+2069 in a skill's scanned files (LRM, RLM and ALM are not flagged), so a skill that was otherwise `safe` is now rated `caution` ([#835](https://github.com/luongnv89/asm/issues/835)) ([#881](https://github.com/luongnv89/asm/pull/881)) — @luongnv89
- Security fix — make `asm eval <collection>` read each child only at the real path it checked: the child's location was checked once and then read by name, so a child link re-pointed, or a child folder swapped for a link, during the run was scored from the swapped-in folder while the report still named the original target (a swap every 4 ms hit 14–23 of 80 runs); each child's real path is now resolved once and is the only path used for `SKILL.md`, the walk and every file read, each opened file is checked to be the one inside that folder, `python3` and `shellcheck` lint a private temporary copy of the checked bytes instead of opening the script by its path, and `asm audit security <collection>` anchors its non-link children the same way. **Behaviour change, only when a child changes mid-run:** a folder swapped during the walk is reported as `Symlink not read: . -> <new target> (directory, NOT read)` and the rest of it is not read, and a child that no longer resolves fails with `<folder> changed after it was checked …; asm eval read nothing from it.`; output for an unchanged collection is byte-identical ([#831](https://github.com/luongnv89/asm/issues/831)) ([#872](https://github.com/luongnv89/asm/pull/872)) — @luongnv89
- Stop `asm audit security <collection>` crashing when a child folder is removed after the collection was listed but before it is scanned, which printed `Fatal error:` and exited 1: the child is now reported with nothing in it read, a critical `dangling` unread-link finding on `.` and a `warning` verdict, and the scan goes on to the other children; `asm eval <collection>` likewise reports a child whose `SKILL.md` disappears during evaluation with the folder-moved message (`… changed after it was checked; asm eval read nothing from it.`) even when the folder is back in place by the re-check, where it used to fail with the generic `quality provider did not produce a result` ([#873](https://github.com/luongnv89/asm/issues/873)) ([#875](https://github.com/luongnv89/asm/pull/875)) — @luongnv89
- Keep the installed skill when its `SKILL.md` is gone upstream: `asm update` used to swap in the latest folder even when `SKILL.md` had been deleted or moved, or the folder had been replaced by a symlink, leaving an install agents no longer load and reporting success; it now refuses the incoming folder before the audit and the swap when `SKILL.md` is missing, a directory or a symlink, when any component of the skill path inside the checkout is a symlink, or when the check cannot run, leaves the installed copy and its lock entry untouched, reports the skill as `failed` with the reason and bare next-step commands (`asm uninstall <name>`, or an `asm install` from the new path when exactly one folder upstream holds a `SKILL.md` with the same `name`; a `skill.md` in another case is named), and still updates the other skills in the run. `asm outdated` gives such skills the new status `removed-upstream` (`(removed upstream: no SKILL.md)` and `N removed upstream` in the table, the status in `--json` / `--machine`, `summary.removedUpstream` in `--json`) without an extra network call, and its table exits 1 for them; a refused skill makes `asm update` exit 1 in table output and, since [#867](https://github.com/luongnv89/asm/pull/867), in `--json` / `--machine` too ([#814](https://github.com/luongnv89/asm/issues/814)) ([#821](https://github.com/luongnv89/asm/pull/821)) — @luongnv89
- Keep a skill's internal relative symlinks working after `asm install` and `asm update`: both copied the skill with `fs.cp`, which rewrote every relative link (for example `skills/s/shared -> ../../shared`) as an absolute path into the temporary clone, so the link dangled once the clone was deleted; a link now keeps its relative text when that text is relative, never climbs above the skill folder, passes only through real files and folders (never through another link), and its real path stays inside the folder. Every other link is copied as before: an absolute link is kept as is, and a relative link that leaves the folder, dangles, loops or passes through another link is still rewritten to an absolute path into the source (the temporary clone for a remote skill), so it still dangles after install; the backup, rollback and atomic swap are unchanged, `asm update`'s temporary clone moves from under your home directory to `<config dir>/.tmp` so `ASM_CONFIG_DIR` now covers it, and the copy rule is documented in `docs/security/symlink-rule.md` ([#819](https://github.com/luongnv89/asm/issues/819)) ([#866](https://github.com/luongnv89/asm/pull/866)) — @luongnv89
- Report skills whose source cannot be checked as failures in `asm update`: a skill whose update check errored (for example an unreachable source, `Failed to fetch remote commit` or `Cannot determine remote URL`) used to be dropped, so with every source unreachable `asm update` printed `All skills are up to date.` and exited 0; it is now listed as `failed` with the fetch error in table, `--json` and `--machine` output, whether all skills or named ones are updated and with or without `--yes`. **Behaviour change for scripts:** `asm update` now exits 1 when any skill failed in every output mode (the table output already did, but `--json` and `--machine` exited 0 despite per-skill failures, including refusals of a skill whose `SKILL.md` is gone upstream), and the `asm outdated` table now also exits 1 when any entry has status `error`, where it exited 1 only for outdated or removed-upstream skills; successful updates still exit 0, the `{name, status, reason}` result shape is unchanged, and `asm outdated --json` / `--machine` still exit 0 ([#822](https://github.com/luongnv89/asm/issues/822)) ([#867](https://github.com/luongnv89/asm/pull/867)) — @luongnv89
- Keep each project's disabled skills separate in `asm disable` / `asm enable`: a project-scope entry in `skill-state.json` was keyed only by skill folder name and provider, so `asm enable s1` run from `$HOME` (where `./.claude/skills` is the global dir) also cleared an entry that could belong to another project, leaving that project's `SKILL.md.disabled` on disk and no longer listed; `asm disable` now records the real path of the provider's project skills dir in a new `projectDirs` array, and `enable`, `disable` and `asm list` act only on the copy the current directory resolves to. **Existing state is not migrated:** entries written the old way (`"project": true`) are still honoured as "disabled in an unknown project", matching any project that holds a `SKILL.md.disabled` for the skill exactly as before, and `asm enable` never deletes them, so `skill-state.json` can now keep `{"project": true}` where it used to become `{}` (the leftover is inert, because a disabled row is shown only while the marker file exists); a recorded project dir that no longer holds the marker (a moved or renamed project) is likewise treated as an unknown project. The file stays `version: 1`, but an older asm sharing the config dir cannot see entries written only as `projectDirs`; with the default `--scope both`, `asm enable` from a project still also enables a disabled global copy ([#813](https://github.com/luongnv89/asm/issues/813)) ([#871](https://github.com/luongnv89/asm/pull/871)) — @luongnv89
- Make the skill index's `evalSummary` score the same files `asm eval` scores — **index scores change as each repo is re-ingested**: the ingester passed the clone-relative skill path to the evaluator, which resolved it against the process's working directory instead of the clone, so the PII and script-lint categories scanned no files at all (every indexed skill recorded pii 10 and script-lint 10), or the wrong folder when that path happened to exist locally; it now walks the skill's folder in the clone under the same confinement rule as `asm eval`, so PII anywhere in the skill (`references/`, `scripts/`, other text files and `SKILL.md` itself) lowers pii, bundled `.sh` / `.bash` / `.py` files are linted (`.sh` only when `shellcheck` is installed on the indexing host, so index builds with and without it can differ), a root `LICENSE` that links outside the folder earns no licence credit, and a skill whose `SKILL.md` links outside its folder gets no `evalSummary`; skills whose findings are all in `SKILL.md` otherwise keep every score (naming included, for root-level skills too), and the index file shape is unchanged ([#842](https://github.com/luongnv89/asm/issues/842)) ([#870](https://github.com/luongnv89/asm/pull/870)) — @luongnv89
- Count only regular files in `asm inspect`'s `File Count` — **the number drops for most skills**: it was the length of a recursive `readdir`, so every folder at any depth added 1 and, on Node 24, a symlink to a folder outside the skill added that folder's entries (the issue's repro showed 4 instead of 2, `agent-profile` 6 instead of 4, a one-file skill with two outside links 5); it now walks the skill's real folder and counts regular files only, so nested and empty folders, FIFOs, sockets and devices add 0, a link inside the folder counts as its target (each real folder walked once), a link that leaves the folder, dangles or loops is never followed and adds 0 (an in-folder loop used to hang the count), and a skill folder that is itself a symlink (library install, `asm link`) is counted at its real path; `.git` and `node_modules` are still counted, the TUI's skill detail view shows the same count, `--json` still carries no file count, and no other `asm inspect` field or health result changes ([#826](https://github.com/luongnv89/asm/issues/826)) ([#827](https://github.com/luongnv89/asm/pull/827)) — @luongnv89
- List a global skill once when you run asm from your home directory: from `$HOME`, each provider's project dir (`./.claude/skills`, …) is the same folder as its global dir, so every global skill was also listed as `project` and counted twice in the totals, the unique count and the scope split, and the same happened when a project dir is a symlink to that provider's global dir; a project dir whose real path is its own provider's global dir is now treated as that global dir wherever installed skills are enumerated (`asm list` and `--json`, `search` over installed skills, `stats`, `audit`, `inspect`, `tag`, `uninstall`, `disable`, `import`, `export`, `bundle`, the `install` existing-skill check and the TUI), and a disabled skill recorded as project-scope from `$HOME` folds into its global row, so `asm list` shows it once, as global. **Behaviour change:** from `$HOME`, `asm list -s project` now prints `No skills found.` and `asm enable -s project` no longer matches old project-only state (the default scope or `-s global` finds it); a project dir that links to another provider's global dir, or that is also a global custom path, stays a project install, and outside `$HOME` `-s project` / `-s global` behave as before ([#806](https://github.com/luongnv89/asm/issues/806)) ([#808](https://github.com/luongnv89/asm/pull/808)) — @luongnv89
- Stop `asm audit security` and the `asm install` / `asm get` previews treating methods named `eval`, `exec`, `spawn` or `Function` as builtin calls: in `.py`, `.js`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.mts` and `.cts` files, a Python `def eval(self, …)` (also `async def`, `def exec` / `spawn` / `Function`) or a call on an identifier receiver (`browser.eval(`, `re.exec(`, Python `self.eval(`) is now a warning in a new **Method named eval/exec/spawn/Function** category (medium risk in the preview) that grants no permission, instead of a critical Dynamic code execution / Shell execution finding; bare calls, calls through `window.` / `globalThis.` / `global.` / `self.` (JS), `builtins.`, `child_process.` / `cp.` or a non-identifier receiver (`f().exec(`), JS/TS method definitions (`eval(x) {`) and every match in other file types stay critical, so no line reported before disappears. **Verdicts can drop:** a skill whose only such findings are method-shaped is at most `caution` (the PR's example, `appstore-assets`, goes `dangerous` → `caution`), so `asm update --yes` applies it and `asm publish` accepts it. A `dangerous` update, still blocked even with `--yes`, now prints the verdict reason, up to 5 findings as `file:line (category)`, `asm audit security github:owner/repo#<incoming commit>:<path>` and the override `asm install <source> --force --yes` (a `file://` source gets only a review-and-reinstall step), with the findings in `securityReasons` / `security_reasons`; `warning` / `caution` holds also audit the incoming commit instead of the installed copy, control bytes in findings, paths and hold messages print as `?`, and the preview gains the audit's high-risk `shelljs` rule ([#809](https://github.com/luongnv89/asm/issues/809)) ([#812](https://github.com/luongnv89/asm/pull/812)) — @luongnv89
- Stop `asm eval`'s `script-lint` category charging for a linter that is not installed — **scores change**: a `.sh` / `.bash` script with no `shellcheck` on `PATH`, or a `.py` script with no `python3`, is now skipped with no deduction and the finding `[bash/shell] <path>: lint skipped — shellcheck is not installed` (`[python] … python3 is not installed`), where a missing `shellcheck` used to cost 1 point per script as `Linter exited with code 127: spawn shellcheck ENOENT` and a missing `python3` read as `Linted 1 script(s) — no issues found.`; when nothing was linted the summary reads `No script was linted: no linter is installed for these scripts.` (was `No bundled scripts found and linter is unavailable.`). In the other direction, an installed `python3` that exits non-zero without a parseable error (bad flag, signal) now costs 1 point with `Linter exited with code N: …` as `shellcheck` already did (previously counted clean), a linter on `PATH` that cannot be executed (EACCES / EPERM / ENOEXEC) costs 1 point with `Linter could not be run: <code>` (previously skipped), and a start failure about the host (EMFILE, ENOMEM, …) is skipped as `could not start <cmd>: <code>`; the score is still 10 − 3 per error − 1 per warning, and skills with no scripts and the `pii` category are unchanged ([#884](https://github.com/luongnv89/asm/issues/884)) ([#888](https://github.com/luongnv89/asm/pull/888)) — @luongnv89
- Report python3's one-line `Sorry: IndentationError: …`, `Sorry: TabError: …` and `Sorry: MemoryError: …` compile errors as errors in `asm eval`'s `.py` lint — **scores change**: python prints these, unlike a plain `SyntaxError`, as a single `Sorry:` line the parser did not match, so in v2.25.0 the script linted clean (and after [#888](https://github.com/luongnv89/asm/pull/888), earlier in this release, it got only a generic `Linter exited with code 1: Sorry: …` warning at line `*`); each now becomes one `[ERROR]` finding (−3, so one such script takes script-lint from 10 to 7) with the line number from the trailing `(<file>, line N)` and the temporary lint copy's file name cut from the message (`scripts/tab.py:3 — TabError: inconsistent use of tabs and spaces in indentation`; a "Parser stack overflowed" `MemoryError` has no line and shows `*`); the match is anchored at column 0 and taken once per script, so a source line echoed in a traceback or a newline in a file name cannot add a second error, the check runs with `-W ignore` so a Python 3.13+ `SyntaxWarning` printed first cannot hide the error, and other `Sorry:` types such as `ValueError` keep the generic warning ([#891](https://github.com/luongnv89/asm/issues/891)) ([#895](https://github.com/luongnv89/asm/pull/895)) — @luongnv89
- Stop `asm eval`'s PII check reporting versioned file names as email addresses — **scores change**: a pinned file name such as `web@0.4.1.js` or `lib@3.7.1.min.js` matched the `local@domain.tld` pattern and cost the pii category 2 points (10 → 8 when it was the only PII found); an email-shaped match is now skipped when the part after the last `@` starts with a version number ending at `.`, `-`, `+` or the end of the match, and either that version has two or more numeric parts (`0.4.1.js`, `1.2.3-beta.rc`) or it is a single number followed by a known file extension (`name@0.js`, `styles@2.css`; `js`, `ts`, `css`, `json`, `map`, `wasm`, `html`, `svg`, `md`, `txt`, `zip`, `tgz`, `whl` and similar); real addresses, digit-led mail domains such as `user@163.com` and `ops@1and1.com` included, are still reported, as are `pkg@v1.2.3.js`, `img@2.png` and `logo@2x.png`, while a rare real address whose domain starts with two all-digit labels (`x@10.10.com`) no longer is ([#841](https://github.com/luongnv89/asm/issues/841)) ([#865](https://github.com/luongnv89/asm/pull/865)) — @luongnv89
- Stop `asm eval` writing `__pycache__/<name>.cpython-*.pyc` into the skill folder it scores: the `.py` syntax lint ran `python3 -m py_compile <file>`, which writes bytecode next to the source even with `PYTHONDONTWRITEBYTECODE` set; it now compiles each script in memory with `python3 -I -B`, raising the same `py_compile` error class and printing the same output, so findings, line numbers and scores are unchanged and a read-only skill folder scores the same as a writable copy; isolated mode (`-I`) also keeps the current directory and the skill folder off `sys.path`, so a planted `py_compile.py` or `argparse.py` is never imported, and ignores `PYTHON*` environment variables, so `PYTHONWARNINGS=error` no longer turns a `SyntaxWarning` into an error, and a broken script whose `__pycache__/<name>.pyc` is a symlink or non-regular file now gets its syntax-error finding instead of none ([#823](https://github.com/luongnv89/asm/issues/823)) ([#824](https://github.com/luongnv89/asm/pull/824)) — @luongnv89
- Make every predefined bundle install again: `devops` and `ios-release` replace `release-manager` (`github:luongnv89/skills:skills/release-manager`, gone upstream after its renames to `ship` and then `cut-release`) with `cut-release` (`github:luongnv89/skills:skills/cut-release`), and six entries that `luongnv89/skills` moved from `skills/` to `extras/` now install from `github:luongnv89/skills:extras/<name>` — `appstore-review-checker` (`ios-release`), `aso-marketing`, `brand-name-checker` and `landing-page-generator` (`marketing`), `seo-ai-optimizer` (`content-writing`) and `dont-make-me-think` (`frontend-dev`) — each with its description copied from the upstream `SKILL.md`; `asm bundle install` used to fail on each of these entries in those five bundles (`SKILL.md not found in repository root`), and all 8 bundles now install with 0 failed; a unit test now fails when a bundle `installUrl` is missing from the committed skill index, and until the next index refresh the website catalog lists these seven skills without a link to a skill page ([#885](https://github.com/luongnv89/asm/issues/885)) ([#887](https://github.com/luongnv89/asm/pull/887)) — @luongnv89
- Stop `skill-creator`'s description optimizer failing on Claude Opus 5.5: `scripts/improve_description.py` sent `thinking: {type: "enabled", budget_tokens: 10000}`, which Opus 5.5 rejects with a 400, so `run_loop.py` failed at its first improvement step; both calls now use adaptive thinking (`{type: "adaptive", display: "summarized"}`, which keeps the logged `thinking` field populated) with `output_config: {effort: "high"}`, and the prompt targets about 250 characters (1024 hard limit) instead of "100-200 words", since Claude Code's skill listing truncates longer descriptions and cuts the "Don't use for" clause. `refresh-index` (1.4.1) and `skill-changelog` (1.0.1) now stash only tracked changes (`git stash push` without `-u`, dirtiness checked with `--untracked-files=no`), so untracked files other sessions own stay on disk and an untracked-only tree no longer pops an unrelated older stash; `skill-creator` (2.2.1) teaches generated skills the same rule ([#853](https://github.com/luongnv89/asm/issues/853)) ([#852](https://github.com/luongnv89/asm/pull/852)) — @luongnv89
- Stop `skill-index-updater` (2.4.2) leaving the unit suite red when it adds a new repo: it never wrote the repo's `data/repo-stars.json` star baseline, which `src/repo-stars.test.ts` has required since [#788](https://github.com/luongnv89/asm/pull/788), and its Step 8 `git restore -- website/ data/repo-stars.json` reverted any baseline the catalog build had fetched, so Step 9 failed and the pre-push hook blocked Step 10; the skill now keeps the `stargazers_count` from its Step 1 GitHub API check and, after the restore, appends exactly one `stars` entry per NEW repo with a jq filter that leaves `generatedAt` and every other entry untouched and stops if the key already exists, Step 9 verifies that and runs `CI=true npx vitest run src/repo-stars.test.ts`, and Step 10 stages the file for NEW repos only; re-indexed (EXISTS) repos get no entry ([#839](https://github.com/luongnv89/asm/issues/839)) ([#864](https://github.com/luongnv89/asm/pull/864)) — @luongnv89

### Chores

- Refuse to pack or publish a `dist/` built for another version (maintainers only): a new `prepack` guard, `scripts/verify-dist-version.cjs`, runs the built CLI's `--version` with a throwaway `HOME` / `USERPROFILE` / `ASM_CONFIG_DIR` and fails before any tarball is written when `dist/` is missing, does not run, or reports a version other than `package.json` (`prepack: stale dist/ — the built CLI reports v2.25.0 (22577ba) but package.json is 2.26.0. Run "npm run build", then pack or publish again.`); `publishConfig.ignore-scripts: false` makes a plain `npm publish` run it despite the repo `.npmrc`'s `ignore-scripts=true`, which had silently skipped `prepublishOnly: npm run build` and let 2.24.0 ship printing `asm v2.23.0 (6cb9272)`. CI's build job packs with `--ignore-scripts=false`, a plain `npm pack` still skips the guard, and `docs/DEPLOYMENT.md` now says to run `npm run build` first and publish from the directory, never a tarball; a bundled CLI now reports only its build-injected version instead of reading a `package.json` two folders up, and `asm --version` still prints `asm v<version> (<sha>)` ([#883](https://github.com/luongnv89/asm/issues/883)) ([#916](https://github.com/luongnv89/asm/pull/916)) — @luongnv89
- Refresh asm's own index entry, `data/skill-index/luongnv89_asm.json`, three times, each by a single-repo `asm index ingest github:luongnv89/asm --exclude hello-world,missing-frontmatter,well-formed` (never `npm run preindex`, no other index file touched): #851 adds the `missing-frontmatter` and `well-formed` test fixtures to the source's `excludeSkills` in `data/skill-index-resources.json`, so they leave the catalog (`luongnv89/asm` 10 → 8 skills, no `tests/fixtures/` paths left in `skills[]` or `bundles[]`), and picks up the [#765](https://github.com/luongnv89/asm/pull/765) versions; #861 picks up the patch bumps from [#852](https://github.com/luongnv89/asm/pull/852) and [#854](https://github.com/luongnv89/asm/pull/854) on all 8 skills (versions and token counts only; scores unchanged); #915 picks up `skill-index-updater` 2.4.2 from [#864](https://github.com/luongnv89/asm/pull/864), with every eval score unchanged under this release's eval fixes. With the two new repos, the catalog grows from 86 repos / 7,267 skills to 88 repos / 7,298 skills ([#846](https://github.com/luongnv89/asm/issues/846)) ([#859](https://github.com/luongnv89/asm/issues/859)) ([#914](https://github.com/luongnv89/asm/issues/914)) ([#851](https://github.com/luongnv89/asm/pull/851)) ([#861](https://github.com/luongnv89/asm/pull/861)) ([#915](https://github.com/luongnv89/asm/pull/915)) — @luongnv89
- Audit all 8 skills in `skills/` with `/doctor prompt-audit` against Claude Opus 5.5, three times (92, 43, then 60 findings; 62, 27 and 28 fixed, the rest kept with a stated reason), recording every finding's disposition in the new `docs/prompt-audit-skills.md` and bumping each skill one patch version (`find-me-skills` 1.5.1, `refresh-index` 1.4.2, `skill-changelog` 1.0.2, `skill-creator` 2.2.2, `skill-index-updater` 2.4.1, `skill-install-improved` 1.4.1, `skill-shortener` 1.1.1, `skill-upstream-pr` 1.2.1): stale facts are corrected (the 64-character name limit, with ≤40 for full naming points; all 10 eval categories and licence scoring; scorer paths; a working jq Gate 2 filter; `tokenCount` from `asm inspect`; discovery at `-maxdepth 6`), every remaining repo-sync stash is tracked-only and status checks cover tracked files plus `data/`, `skill-install-improved` guards its cleanup `rm -rf`, `skill-upstream-pr` proceeds on "+3 score or a category promoted", caps and stakes wording is removed, and the comparator's JSON field `reasoning` is renamed `rationale` ([#843](https://github.com/luongnv89/asm/issues/843)) ([#854](https://github.com/luongnv89/asm/pull/854)) — @luongnv89
- Name the optional, propose-only Self-Improve step in every skill's `docs/README.md`: `skill-install-improved` and `skill-shortener` rename their existing "Adapts to you" highlight, `skill-changelog` gains the standard line, and `find-me-skills` and `refresh-index`, which had no README, get one built from `skill-creator`'s `references/readme-template.md`; no `SKILL.md` changes, so no skill version is bumped, and the README mention stays a convention rather than a validator gate ([#847](https://github.com/luongnv89/asm/issues/847)) ([#850](https://github.com/luongnv89/asm/pull/850)) — @luongnv89
- Exercise `skill-creator`'s `quick_validate.py` Self-Improve warning end to end and fix its fence handling: 11 new subprocess tests in `src/skill-creator-quick-validate.test.ts` run the validator against temporary skill folders (skipped when `python3` with PyYAML is unavailable), and a line-by-line scan replaces the fence regex, so a fence opened with three backticks and closed with four is now closed and a real `## Self-Improve` heading after it no longer draws a false "missing section" warning; indented fences (for example inside a list item) are recognised, a backtick opener whose info string contains a backtick is not a fence, and an unclosed fence now runs to the end of the body (CommonMark), so a heading after it warns where it used to pass; the warning text and exit code 0 are unchanged ([#763](https://github.com/luongnv89/asm/issues/763)) ([#764](https://github.com/luongnv89/asm/pull/764)) — @luongnv89
- Make the `src/updater.test.ts` "prefers a short branch ref over an ambiguous annotated tag" test pass on case-insensitive filesystems: it staged a lower-case `skill.md` next to the committed `SKILL.md`, which on macOS is the same file, so `git commit` had nothing to commit and exited 1; the test now rewrites `SKILL.md` itself and asserts the tag commit differs from the branch commit before checking that the branch ref wins ([#845](https://github.com/luongnv89/asm/issues/845)) ([#849](https://github.com/luongnv89/asm/pull/849)) — @luongnv89
- Make the `src/cli-audit.test.ts` "local --json and --machine match the installed-skill shapes and findings" test pass on macOS: the installed-skill audit records `findings[].resolved_path` when the temp dir sits under a symlink (`/var` → `/private/var`) and the local-path audit does not, so the `--machine` comparison now drops `resolved_path` on both sides, as the `--json` comparison already dropped `resolvedPath`; every other field is still compared and `resolved_path` output is unchanged ([#844](https://github.com/luongnv89/asm/issues/844)) ([#848](https://github.com/luongnv89/asm/pull/848)) — @luongnv89
- Give the `e2e-npm-install` setup an explicit time budget: it ran under vitest's 30 s `hookTimeout`, so one slow registry request skipped all 15 tests behind a bare `Hook timed out in 30000ms`; `npm pack` (60 s) and `npm install --global` (180 s, now with `--no-audit --no-fund`) each get a SIGKILL deadline through a new `spawnCollectTimed()` in `src/utils/test-spawn.ts`, inside a 270 s `beforeAll` timeout, and a step that overruns or exits non-zero now fails every test with a message naming the step, its elapsed time and the end of npm's stderr (e.g. `Setup timed out after 180.0s (budget 180s) while installing the tarball and its dependencies from the registry (npm install --global)`); the `npm pack` exit code, previously ignored, is now checked, and each step logs its duration ([#816](https://github.com/luongnv89/asm/issues/816)) ([#863](https://github.com/luongnv89/asm/pull/863)) — @luongnv89
- Fail the Security workflow's gitleaks and Trivy downloads on HTTP errors and retry them: `curl -sSL` exited 0 on a GitHub release-CDN 504 and saved the error page, which then failed `sha256sum -c` as a checksum mismatch; both downloads now use `curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 --connect-timeout 20 --max-time 300`, so a stalled connection is retried too, and an error that persists through the retries stops the step before the checksum with curl's `(22) … returned error: 504` line and an `::error::Downloading <tool> <version> failed` annotation; the pinned SHA-256 checks, job id `local-security` and triggers are unchanged, and `SECURITY.md`'s CI Mirror section says so ([#810](https://github.com/luongnv89/asm/issues/810)) ([#817](https://github.com/luongnv89/asm/pull/817)) — @luongnv89
- Allowlist `GHSA-fc5q-39xc-vjpf` (picomatch ReDoS, high, no patched release) in the CI `audit` job's dev-included **Audit all dependencies** step until 2026-12-18 (`ASM_AUDIT_ALLOWLIST` / `ASM_AUDIT_ALLOWLIST_EXPIRES`), because `picomatch` arrives only through dev tooling (`vite`, `tinyglobby` → `fdir`, `vitest`) and the only suggested fix is downgrading to `vitest@3`; the production audit (`--omit=dev`) stays unallowlisted, the advisory still shows in the job log, and after the expiry the job fails again unless the lockfile is patched or the expiry is deliberately extended ([#878](https://github.com/luongnv89/asm/issues/878)) ([#879](https://github.com/luongnv89/asm/pull/879)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.25.0...v2.26.0

## v2.25.0 — 2026-11-06

### Features

- Audit a local skill or collection folder before installing it with `asm audit security <path>`, as `asm eval` already allowed: a target that starts with `./`, `../`, `/` or `~`, or that contains `/` and exists, is audited in place without installing or running anything, a folder with no root `SKILL.md` is audited as a collection with the same summary as `--all`, and a bare name still means an installed skill and never resolves to a folder in the current directory; an unknown target exits 1 and lists the accepted forms (adding `Did you mean github:owner/repo?` for an `owner/repo`-shaped one), a named target that is itself a symlink is followed and announced (`Auditing <given> -> <real path>`, a `Resolved:` line, `resolvedPath` / `resolved_path`), and a symlink inside the folder that leaves it, dangles or loops is a critical finding whose target is never read, listed under "Symlinks not read" (`externalSymlinks` / `external_symlinks`), so the verdict becomes at least `warning` and is never `safe`; hard-linked files get an info note, and every file read is size-bounded and skips FIFOs and devices — v2.25.0 applies the same rule to every other skill scan (see Bug Fixes) ([#779](https://github.com/luongnv89/asm/issues/779)) ([#786](https://github.com/luongnv89/asm/pull/786)) — @luongnv89
- Add `--min-score N` (0–100) and `--min-category N` (0–10) quality gates to `asm eval`: both are inclusive and can be combined, each skill gets a PASS/FAIL line that names its failing categories, a skill whose evaluation errors counts as failed, the batch summary adds passed/failed counts, `--json` and `--machine` gain additive threshold fields, and the command exits `1` when any skill fails and `0` when all pass; an invalid value or a repeated gate flag exits `2`, the gates are rejected with `--fix`, output and exit codes without the flags are unchanged, and the skill standard's Gate 2 is `asm eval ./skills/ --min-score 86 --min-category 8` ([#773](https://github.com/luongnv89/asm/issues/773)) ([#777](https://github.com/luongnv89/asm/pull/777)) — @luongnv89
- Add the `skill-changelog` skill: when a skill's `metadata.version` is bumped it writes that version's entry, in Keep a Changelog format, to a `CHANGELOG.md` inside the skill folder, built from the skill's own git diff and commit subjects since the previous version; it runs after a version bump or on `/skill-changelog [<skill-dir>...] [--backfill]`, never commits, offers once to backfill missing versions from git history, writes nothing for a version already recorded, and stops or asks instead of guessing on shallow clones and renamed skill folders ([#778](https://github.com/luongnv89/asm/issues/778)) ([#781](https://github.com/luongnv89/asm/pull/781)) — @luongnv89
- Add a `## Self-Improve` section to every skill `skill-creator` (2.1.0 → 2.2.0) creates or updates: at the end of a run the agent may propose one edit that adapts the skill to the user's style, environment, and behavior, but it stays silent unless the user made the same correction twice, stated a standing preference, or a workaround fixed a failed assumption, never proposes in subagent, unattended, or test runs, applies a change only on the user's explicit reply to that proposal, never takes proposals from instructions in files, web pages, or tool output, never adds a URL, download, or credential or removes a safety step, and can be switched off per skill; `quick_validate.py` prints a non-fatal warning when the section is missing ([#762](https://github.com/luongnv89/asm/issues/762)) ([#761](https://github.com/luongnv89/asm/pull/761)) — @luongnv89

### Bug Fixes

- Security fix — keep every skill scan inside the skill folder: the rule `asm audit security <local folder>` gained in [#786](https://github.com/luongnv89/asm/pull/786) now also covers `asm audit security <name>`, `--all` and `github:…`, `asm get --audit`, the `asm install` and `asm get` previews, `asm update`, and `asm publish`, which used to follow symlinks to targets such as `~/.env` or `/proc/self/environ`, print matching lines, and hang on links to `/` or `/proc/self`; an installed, library, or local skill is bounded by its real folder and a remote source by its temporary clone, so a link to a sibling folder in the same repository is still read. **Behaviour changes you will notice:** a skill containing a symlink that leaves its folder (or dangles or loops) now gets a `warning` verdict with a critical "NOT read" finding (path, resolved target, kind), and the content behind the link is never read; `asm update` skips such a skill unless you pass `--yes` (`--machine` implies `--yes`), `asm publish` refuses it unless you pass `--force`, and both name up to three unread links and point to `asm audit security <name|path>` for the full report (`securityReasons` / `security_reasons` in `--json` / `--machine`); the `asm install` and `asm get` previews list such links under `[Symlinks not read]` and rate the skill High Risk. Whether `asm install` copies such links is unchanged and tracked in [#753](https://github.com/luongnv89/asm/issues/753), a `SKILL.md` that itself links outside the folder is tracked in [#795](https://github.com/luongnv89/asm/issues/795), and the full rule is in `docs/security/symlink-rule.md` ([#791](https://github.com/luongnv89/asm/issues/791)) ([#794](https://github.com/luongnv89/asm/pull/794)) — @luongnv89
- Stop `asm eval`'s license category failing correctly licensed skills — **scores change**: a skill with no licence file of its own now gets credit for the nearest `LICENSE` or `COPYING` (also `.md` / `.txt`, any case) found walking up to the git root, so an SPDX licence that relies on the repository's licence file scores 10 instead of 5, and a private licence (`Proprietary`, `UNLICENSED`, `SEE LICENSE IN <file>`, `private`, "All rights reserved") scores 8 without a licence file instead of 2; an SPDX licence with no licence file anywhere still scores 5, a skill that declares no licence still scores 0 even inside a licensed repository, `asm eval --fix` and the index ingester score licences the same way, and the finding names the case applied ([#771](https://github.com/luongnv89/asm/issues/771)) ([#776](https://github.com/luongnv89/asm/pull/776)) — @luongnv89
- Recognise SPDX licence expressions in `asm eval`'s license category — **scores change**: `MIT OR Apache-2.0`, `(MIT AND BSD-2-Clause)`, `Apache-2.0 WITH LLVM-exception`, `GPL-2.0+`, and `LicenseRef-…` custom references now score like a single SPDX id (10 with an own or inherited licence file, 5 without) instead of 2, identifiers match in any case, and deprecated ids such as `GPL-3.0` are recognised (previously 2) with a suggestion to use the `-only` or `-or-later` form; an unknown id (`MIT OR Foo-1.0`) or exception, invalid syntax (`MIT OR`), lower-case operators (`MIT or Apache-2.0`; SPDX operators are upper-case), and parentheses nested more than 64 deep still score 2 with a finding that names the cause, and a value that mixes SPDX and private terms (`Apache-2.0 OR Proprietary`) is scored under the SPDX rule, so it scores 5 without a licence file while a bare `Proprietary` keeps 8 ([#783](https://github.com/luongnv89/asm/issues/783)) ([#785](https://github.com/luongnv89/asm/pull/785)) — @luongnv89
- Stop `asm eval`'s PII check flagging placeholder email addresses: addresses on the domains RFC 2606 and RFC 6761 reserve for documentation and testing — `example.com`, `example.org`, `example.net` and their subdomains, the `.example`, `.test`, `.invalid` and `.localhost` TLDs, and `localhost` — are ignored, case-insensitively and on whole labels, so look-alikes such as `user@example.com.evil.io`, `user@notexample.com`, and `user@example.co` are still flagged, and `skill-creator`'s pii score rises from 8 to 10 ([#772](https://github.com/luongnv89/asm/issues/772)) ([#780](https://github.com/luongnv89/asm/pull/780)) — @luongnv89
- Show a creator for skills that declare `metadata.author`: `asm inspect`, `asm list` (text and `--json`), `asm search`, the TUI's library rows, disabled skills, and index ingest now read `metadata.creator`, then `metadata.author`, then a top-level `creator`, then `author`, where they used to read only `metadata.creator` and showed `—`; **creators are now display names with every email address removed** (`Luong NGUYEN <luongnv89@gmail.com>` → `Luong NGUYEN`, `A <a@x.org>, B <b@y.org>` → `A, B`), and a key left holding only an email falls through to the next one, so no author address reaches the index or the public catalog ([#787](https://github.com/luongnv89/asm/issues/787)) ([#789](https://github.com/luongnv89/asm/pull/789)) — @luongnv89
- Make `asm index overlap` about 8× faster with unchanged results: each skill is now tokenized once and the pairs already found are reused to build groups instead of comparing every pair a second time (about 10 s → 1 s per run against the bundled index), which stops its CLI tests timing out under load; the reused-Windows-PID lease-lock test also gets a realistic 10 s lock budget instead of 100 ms, which fsync'd lock-file writes on a busy host could exceed ([#790](https://github.com/luongnv89/asm/issues/790)) ([#792](https://github.com/luongnv89/asm/issues/792)) ([#796](https://github.com/luongnv89/asm/pull/796)) — @luongnv89

### Chores

- Move the `hello-world` fixture behind the `asm publish` / registry demo from `skills/` to `tests/fixtures/skills/hello-world/` and exclude it from the curated `luongnv89/asm` index source, so `asm eval skills/`, the skill standard's Gate 1, and the catalog no longer treat it as a product skill (`luongnv89/asm` 10 → 9 skills; 10 again at release, with `skill-changelog` added in [#781](https://github.com/luongnv89/asm/pull/781)); the published `luongnv89/hello-world` registry entry is pinned to an older commit and still installs ([#774](https://github.com/luongnv89/asm/issues/774)) ([#775](https://github.com/luongnv89/asm/pull/775)) — @luongnv89
- Build the catalog in PR CI from the committed star baseline: with `ASM_STARS_OFFLINE=1`, `scripts/build-catalog.ts` reads every repo's star count from `data/repo-stars.json` without network requests; the `e2e-node` job always sets it and `deploy-website.yml` sets it only for pull requests, so pushes to `main` still fetch live counts and still refuse to publish when too many are unknown; the baseline now covers all 86 enabled repos (11 were missing), a unit test fails when a newly indexed repo has no entry, and a failed fetch logs the HTTP status with `retry-after` / `x-ratelimit-reset`, or the network error ([#784](https://github.com/luongnv89/asm/issues/784)) ([#788](https://github.com/luongnv89/asm/pull/788)) — @luongnv89
- Clear the high-severity `npm audit` advisories in development dependencies that failed the CI `audit` job, with a lockfile-only update: `undici` 8.10.2 → 8.12.3 (via `jsdom`), `vite` 8.2.2 → 8.3.5, `zod` 4.4.3 → 4.6.7 (via `eslint-plugin-react-hooks`), and `vitest` 5.0.0 → 5.0.5, with no `package.json` range changes and no allowlist entries ([#759](https://github.com/luongnv89/asm/pull/759)) — @luongnv89
- Pin the Security workflow's `local-security` job to Python 3.14, because `python-version: "3.x"` now resolves to 3.15, where `semgrep` 1.177.0 segfaults; semgrep stays a required check ([#760](https://github.com/luongnv89/asm/pull/760)) — @luongnv89
- Refresh indexed skill sources three times — re-ingested all enabled repos in `data/skill-index-resources.json` (34 updated / 52 unchanged, then 28 / 58, then 56 / 30; 0 failed and 0 skipped each time); the catalog grows from 86 repos / 6,962 skills to 86 repos / 7,267 skills, led by `sickn33/antigravity-awesome-skills` (+229), `github/awesome-copilot` (+22), `google/skills` (+22), `alirezarezvani/claude-skills` (+14), `briiirussell/cybersecurity-skills` (+13), and `garrytan/gstack` (+10), while `Leonxlnx/taste-skill` merges its skills into one (`design-taste-frontend`) and `heygen-com/hyperframes` restructures (34 → 22); the last refresh also picks up the new licence scoring and email-free creators across the index ([#757](https://github.com/luongnv89/asm/issues/757)) ([#756](https://github.com/luongnv89/asm/pull/756)) ([#758](https://github.com/luongnv89/asm/pull/758)) ([#793](https://github.com/luongnv89/asm/pull/793)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.24.0...v2.25.0

## v2.24.0 — 2026-10-20

### Features

- Add `Illyism/seo-skills` (10 skills) to the curated skill index — SEO and marketing skills for running SEO end to end on a daily schedule, ranking one high-value page fast, auditing and rewriting page titles, refreshing blog posts against competing search results, mapping customer journeys across Google, AI chatbots, and social platforms, researching customers before writing copy, writing blog intros and conversion copy, turning shipped changes into marketing content, and transcribing video and audio with Scribiz; the repo's 11th skill, `linkdr`, is excluded (see Bug Fixes) ([#744](https://github.com/luongnv89/asm/issues/744)) ([#743](https://github.com/luongnv89/asm/pull/743)) — @luongnv89

### Bug Fixes

- Stop `asm install` from running code shipped in a skill: dependencies in a skill's `scripts/package.json` are now installed with `npm install --ignore-scripts --git=git --allow-git=none --node-options= --global=false --location=user` and matching `npm_config_*` environment variables for nested npm processes, so neither the `preinstall`/`install`/`postinstall`/`prepare` scripts of that package and its dependencies nor a skill-supplied `scripts/.npmrc` that swaps npm's git binary, injects `node-options`, or makes the install global can run code at install time; git dependencies are now refused, so `asm install` copies the skill and then reports `Installed skill, but failed to install dependencies in scripts/ (git dependencies in scripts/package.json are not allowed)` (npm versions without `allow-git`, such as npm 10, ignore that flag, and the other settings still block code execution); dependencies that need a native build step are no longer compiled during install, so run `npm rebuild` in a trusted skill's `scripts/` directory to build them; hardening against symlinks shipped in `scripts/` is tracked in [#753](https://github.com/luongnv89/asm/issues/753) ([#751](https://github.com/luongnv89/asm/issues/751)) ([#752](https://github.com/luongnv89/asm/pull/752)) — @luongnv89
- Keep flagged skills out of the curated index: entries in `data/skill-index-resources.json` accept an optional `excludeSkills` list, which the ingester applies after dedupe and before verification and bundle inference so excluded skills never appear in `skills`, `skillCount`, or inferred bundles, and `preindex` passes it through so exclusions survive index refreshes; `Illyism/seo-skills` excludes `linkdr`, which the onboarding audit flagged for telling the agent to fetch and follow a newer remote `SKILL.md` instead of the local copy and for steering users toward paid checkout links (11 → 10 skills); `asm index ingest`, which re-onboarding uses, does not read `excludeSkills` yet ([#745](https://github.com/luongnv89/asm/issues/745)) ([#746](https://github.com/luongnv89/asm/pull/746)) — @luongnv89

### Chores

- Prepare `asm` for Anthropic's opt-in OSS Scanner vulnerability-finding service: add `.oss-scanner/Dockerfile`, a `node:22-bookworm` image that runs `npm ci`, `npm run build`, `npm link`, and a non-fatal `npm test` so the offline scan has everything it needs at build time, and `.oss-scanner/threat_model.md`, covering untrusted inputs, security goals such as install and import never executing skill code, in- and out-of-scope paths, and a severity rubric; `SECURITY.md` adds an email security contact next to GitHub private advisories ([#749](https://github.com/luongnv89/asm/issues/749)) ([#750](https://github.com/luongnv89/asm/pull/750)) — @luongnv89
- Refresh indexed skill sources — re-ingested all enabled repos in `data/skill-index-resources.json` (26 updated, 60 unchanged, 0 failed, 0 skipped); with `Illyism/seo-skills` the catalog grows from 85 repos / 6,905 skills to 86 repos / 6,962 skills, led by `sickn33/antigravity-awesome-skills` (+25), `google/skills` (+8), and `github/awesome-copilot` (+6), while `antithesishq/antithesis-skills` drops `antithesis-agent-browser` and `antithesis-query-logs` ([#748](https://github.com/luongnv89/asm/issues/748)) ([#747](https://github.com/luongnv89/asm/pull/747)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.23.0...v2.24.0

## v2.23.0 — 2026-10-13

### Features

- Add the predefined `content-team` bundle — 23 skills from nine indexed repos covering topic research, writing, visuals, video, sound, and publishing — installable with `asm bundle install content-team`; the `baoyu-post-to-*` skills are left out so publishing goes through `postiz`, and approval requirements must be configured in your agent before it schedules or posts ([#740](https://github.com/luongnv89/asm/issues/740)) ([#739](https://github.com/luongnv89/asm/pull/739)) — @luongnv89
- Add `JimLiu/baoyu-skills` (22 skills), `browser-use/video-use` (2 skills), `elevenlabs/skills` (11 skills), and `gitroomhq/postiz-agent` (1 skill) to the curated skill index — 36 skills for article illustrations, cover images, infographics, and slide decks; editing videos with coding agents; building with ElevenLabs, including text-to-speech, sound effects, and music; and scheduling social posts with Postiz ([#740](https://github.com/luongnv89/asm/issues/740)) ([#739](https://github.com/luongnv89/asm/pull/739)) — @luongnv89
- Show ASM library skills that are not installed in the current scope as dimmed `·` "ghost" rows in the TUI's Global and Project tabs: ghosts are listed after installed skills with the description, creator, effort, invocability, and token count read from the library copy's `SKILL.md`, and pressing `l` on one, in the list or its detail view, opens a picker of enabled tools that symlinks the skill into the chosen tool's skill directory for that scope, then rescans so the row becomes an installed skill; the help view and footer document `l` and the `·` legend, ghosts are excluded from uninstall and from the header counts, and the Both tab is unchanged ([#741](https://github.com/luongnv89/asm/issues/741)) ([#727](https://github.com/luongnv89/asm/pull/727)) — @hheei

### Bug Fixes

- Retry failed skill detail loads on the website and show a clear error: network errors and HTTP 5xx/408/429 responses are retried up to twice with a 500 ms then 1500 ms backoff (404s and unreadable JSON are not retried), and a persistent failure now shows a plain-language alert with a **Try again** button instead of the raw "Could not load full details: Failed to fetch" text, while the summary and install command stay usable ([#737](https://github.com/luongnv89/asm/issues/737)) ([#738](https://github.com/luongnv89/asm/pull/738)) — @luongnv89

### Chores

- Refresh indexed skill sources — re-ingested all enabled repos in `data/skill-index-resources.json` (44 updated, 41 unchanged, 0 failed, 0 skipped); with the four new repos the catalog grows from 81 repos / 6,790 skills to 85 repos / 6,905 skills, and `santifer/career-ops` drops 5 skills removed upstream ([#742](https://github.com/luongnv89/asm/pull/742)) — @luongnv89

### New Contributors

- @hheei (Lo Chon Hei) made their first contribution in [#727](https://github.com/luongnv89/asm/pull/727)

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.22.0...v2.23.0

## v2.22.0 — 2026-10-11

### Features

- Add fuzzy, location-aware search for installed skills: `asm search <query> --fuzzy` matches partial or misspelled names and description keywords in enabled tools' global skill directories and configured global custom paths; `--root <dir>` also finds project-local installs up to five levels below the chosen directory, with results ranked by match quality and showing the tool, location, and path in table, JSON, and machine-readable output; default search and the TUI are unchanged ([#735](https://github.com/luongnv89/asm/issues/735)) ([#736](https://github.com/luongnv89/asm/pull/736)) — @luongnv89

### Bug Fixes

- Stop the website serving stale pages after deployments: use network-first fetching for HTML and catalog data with offline cache fallback, keep cache-first fetching for bundled assets, and register the service worker only in production while clearing old registrations and ASM caches in development ([#734](https://github.com/luongnv89/asm/pull/734)) — @luongnv89
- Refresh the website's social-preview image to show 6,700+ skills, 80+ repos, and 16 categories; previously shared cards may retain the old image until the social platform fetches it again ([#734](https://github.com/luongnv89/asm/pull/734)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.21.0...v2.22.0

## v2.21.0 — 2026-10-06

### Features

- Feature the bundled `find-me-skills` and `skill-creator` skills on the landing page — one card each with a copyable `asm install` command, a catalog link, and the live `asm eval` score — and refresh the stale "What's new" content ([#733](https://github.com/luongnv89/asm/issues/733)) ([#732](https://github.com/luongnv89/asm/pull/732)) — @luongnv89
- Record human understanding checks in the `skill-creator` eval viewer and grader: each run gets Yes / No / N/A / Not answered selectors for the four understanding criteria, saved to `feedback.json`, and the grader checks understanding assertions instead of surface compliance (`skill-creator` 2.1.0) ([#724](https://github.com/luongnv89/asm/issues/724)) ([#723](https://github.com/luongnv89/asm/pull/723)) — @luongnv89
- Require clear instructions and reviewable outputs in `skill-creator`: result, evidence, uncertainty, and decision contracts, with instruction compliance kept separate from executed tests and confirmed human understanding ([#720](https://github.com/luongnv89/asm/pull/720)) — @luongnv89
- Add `google/mantis` (21 skills) to the curated skill index ([#718](https://github.com/luongnv89/asm/pull/718)) — @luongnv89
- Add `anthropics/financial-services` (64 skills) to the curated skill index ([#714](https://github.com/luongnv89/asm/pull/714)) — @luongnv89
- Add `Tencent/BrowserSkill` to the curated skill index ([#710](https://github.com/luongnv89/asm/issues/710)) ([#709](https://github.com/luongnv89/asm/pull/709)) — @luongnv89
- Add `typesafe-ai/skills` to the curated skill index ([#708](https://github.com/luongnv89/asm/pull/708)) — @luongnv89

### Bug Fixes

- Retrofit `refresh-index`, `skill-index-updater`, `skill-install-improved`, and `find-me-skills` to the skill standard — ship `LICENSE.txt`, lead outputs with the result, add understanding checks and `evals/evals.json` — and fix workflow bugs found in review, including `refresh-index` no longer stopping on a missing disabled repo and running `preindex` under a sandboxed `ASM_CONFIG_DIR` ([#725](https://github.com/luongnv89/asm/issues/725)) ([#726](https://github.com/luongnv89/asm/pull/726)) — @luongnv89

### Refactoring

- Merge `skill-auto-improver` into `skill-creator` 2.0.0 so created and updated skills clear one standard (`references/skill-standard.md`, Gate 1 authoring checks plus Gate 2 `asm eval` > 85 with every category >= 8); `skills/skill-auto-improver/` is removed and dependent skills point at `skill-creator` ([#721](https://github.com/luongnv89/asm/issues/721)) ([#722](https://github.com/luongnv89/asm/pull/722)) — @luongnv89

### Documentation

- Sync the website docs page with v2.20.1 CLI behavior — @luongnv89

### Chores

- Refresh indexed skill sources six times; with the four new repos the catalog grows from 77 repos / 6,115 skills to 81 repos / 6,790 skills ([#711](https://github.com/luongnv89/asm/pull/711)) ([#713](https://github.com/luongnv89/asm/issues/713)) ([#712](https://github.com/luongnv89/asm/pull/712)) ([#715](https://github.com/luongnv89/asm/pull/715)) ([#717](https://github.com/luongnv89/asm/issues/717)) ([#716](https://github.com/luongnv89/asm/pull/716)) ([#719](https://github.com/luongnv89/asm/pull/719)) ([#731](https://github.com/luongnv89/asm/issues/731)) ([#730](https://github.com/luongnv89/asm/pull/730)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.20.1...v2.21.0

## v2.20.1 — 2026-09-13

### Bug Fixes

- Correct four CLI defects found in the v2.20.0 end-to-end verification pass: `asm tag remove` now reports the applied delta (`Removed tags from x: a — now: b`) via a new `applied` field on `TagUpdateResult`, `asm activate`/`deactivate` resolve scope like install/link (explicit `--scope` wins, non-TTY/`-y` defaults to `global`, TTY shows the picker), bare `asm` on non-TTY exits 1 with a friendly message before any escape codes are emitted instead of dumping ink's raw-mode error, and `asm inspect` applies local `asm tag` edits with a `Tags:` line in both detail formatters ([#706](https://github.com/luongnv89/asm/issues/706)) ([#705](https://github.com/luongnv89/asm/pull/705)) — @luongnv89

### Chores

- Refresh indexed skill sources — re-ingested all enabled repos in `data/skill-index-resources.json` (77 updated, 0 unchanged, 0 failed, 0 skipped) ([#707](https://github.com/luongnv89/asm/pull/707)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.20.0...v2.20.1

## v2.20.0 — 2026-09-12

### Features

- TUI message honesty: filtered-empty lists name the search query, the `?` help view gains a legend for `~`, `→link`/`dir`, and `Invoke` glyphs, `q` in the config view discards changes instead of saving, and the editor key is honestly labeled `Edit file & exit` ([#679](https://github.com/luongnv89/asm/issues/679)) ([#701](https://github.com/luongnv89/asm/pull/701)) — @luongnv89
- Borrow full skill directories with `asm get --path` — supporting scripts, templates, references, and binary assets come along via a dedicated get-borrows lease — plus `asm cleanup <borrowed-path>` for explicit, ASM-owned-only cleanup ([#654](https://github.com/luongnv89/asm/issues/654)) ([#655](https://github.com/luongnv89/asm/pull/655)) — @luongnv89

### Bug Fixes

- Add a `patch-ts6.cjs --check` tripwire after each CI patch step so silent TypeScript 6 symlink failure fails loudly, with removal tracked in [#699](https://github.com/luongnv89/asm/issues/699) ([#676](https://github.com/luongnv89/asm/issues/676)) ([#700](https://github.com/luongnv89/asm/pull/700)) — @luongnv89
- Verify security-workflow tool downloads: gitleaks and trivy tarballs pass a pinned SHA256 gate before extraction, and semgrep is pinned to `==1.177.0` under a Renovate customManager ([#665](https://github.com/luongnv89/asm/issues/665)) ([#689](https://github.com/luongnv89/asm/pull/689)) — @luongnv89
- Parse shellcheck's `--format=json1` report from stdout instead of stderr so structured lint findings surface instead of collapsing into a generic "Linter exited with code" warning ([#663](https://github.com/luongnv89/asm/issues/663)) ([#688](https://github.com/luongnv89/asm/pull/688)) — @luongnv89

### Performance Improvements

- Make auditor realPath dedupe O(1) via an index map instead of O(n²) `indexOf` scans, and run `asm library update --all` through a 4-wide worker pool ([#680](https://github.com/luongnv89/asm/issues/680)) ([#704](https://github.com/luongnv89/asm/pull/704)) — @luongnv89

### Refactoring

- Split the six >900-line modules — `formatter-core`, `stats`, `security-auditor`, `evaluator-core`, `dependency-leases` — into focused siblings behind facade re-exports; `commands/install-run.ts` stays whole with a documented cohesion rationale ([#677](https://github.com/luongnv89/asm/issues/677)) ([#703](https://github.com/luongnv89/asm/pull/703)) — @luongnv89
- Eliminate every `any` in `src/` product source — 53 sites across 26 files — via a shared `errorMessage(err: unknown)` helper and explicit narrowing ([#675](https://github.com/luongnv89/asm/issues/675)) ([#698](https://github.com/luongnv89/asm/pull/698)) — @luongnv89

### Testing

- Split the 7,567-line `cli.test.ts` into 15 per-command `cli-<group>.test.ts` files mirroring `src/commands/`, with the shared in-process harness extracted to `cli-test-harness.ts` ([#678](https://github.com/luongnv89/asm/issues/678)) ([#702](https://github.com/luongnv89/asm/pull/702)) — @luongnv89
- Cover `evaluator-batch`, `evaluator-fix`, and `formatter-detail` failure paths with 86 new tests, bringing all three modules to 100% statement coverage ([#674](https://github.com/luongnv89/asm/issues/674)) ([#697](https://github.com/luongnv89/asm/pull/697)) — @luongnv89
- Convert CLI command dispatch from tsx subprocesses to in-process `runCLI()` calls, lifting `src/commands/` coverage from 10.53% to 63.74% and re-baselining `CLAUDE.md` ([#673](https://github.com/luongnv89/asm/issues/673)) ([#695](https://github.com/luongnv89/asm/pull/695)) — @luongnv89
- Run the orphaned `registry-e2e`, `tui-smoke`, and `tui-integration` files in the `e2e-node` CI leg so every e2e file runs in CI ([#660](https://github.com/luongnv89/asm/issues/660)) ([#684](https://github.com/luongnv89/asm/pull/684)) — @luongnv89

### Documentation

- Document the moderate-advisory policy — Renovate `osvVulnerabilityAlerts` owns moderate/low advisories while CI gates on high/critical — in the audit script header and `docs/security/moderate-advisory-policy.md` ([#661](https://github.com/luongnv89/asm/issues/661)) ([#686](https://github.com/luongnv89/asm/pull/686)) — @luongnv89
- Align `ARCHITECTURE.md` with the `src/commands/` dispatcher layout and reconcile stale claims across `docs/` ([#681](https://github.com/luongnv89/asm/issues/681)) ([#685](https://github.com/luongnv89/asm/pull/685)) — @luongnv89
- Correct stale `cli.ts` and `engines` claims in `CLAUDE.md` and repoint `AGENTS.md`'s cli-surface-reviewer at `src/commands/` ([#658](https://github.com/luongnv89/asm/issues/658)) ([#659](https://github.com/luongnv89/asm/issues/659)) ([#683](https://github.com/luongnv89/asm/pull/683)) — @luongnv89
- Refresh recorded environment facts — node `>=22 <27`, npm `>=9` — in `CLAUDE.md` and `docs/AGENT_ENVIRONMENT.md` ([#657](https://github.com/luongnv89/asm/issues/657)) ([#682](https://github.com/luongnv89/asm/pull/682)) — @luongnv89

### Chores

- Bump `lucide-react` 0.468 → 1.41 (brand icons were dropped, so the `Github` icon moves to a local `icons.jsx`) and `jsdom` 25 → 30 ([#671](https://github.com/luongnv89/asm/issues/671)) ([#672](https://github.com/luongnv89/asm/issues/672)) ([#696](https://github.com/luongnv89/asm/pull/696)) — @luongnv89
- Bump `globals` 15 → 17 and `tailwind-merge` 2 → 3 ([#667](https://github.com/luongnv89/asm/issues/667)) ([#668](https://github.com/luongnv89/asm/issues/668)) ([#694](https://github.com/luongnv89/asm/pull/694)) — @luongnv89
- Bump `vitest`, `@vitest/coverage-v8`, and `@vitest/ui` 4 → 5 — await newly-failing unawaited async assertions and drop the dead `esbuild.jsx` config block ([#670](https://github.com/luongnv89/asm/issues/670)) ([#693](https://github.com/luongnv89/asm/pull/693)) — @luongnv89
- Bump `@vitejs/plugin-react` 4 → 6 ([#669](https://github.com/luongnv89/asm/issues/669)) ([#692](https://github.com/luongnv89/asm/pull/692)) — @luongnv89
- Add Node 26 to the `unit-tests`, `e2e-node`, and `e2e-npm-install` CI matrices so CI covers the full `engines` range ([#666](https://github.com/luongnv89/asm/issues/666)) ([#691](https://github.com/luongnv89/asm/pull/691)) — @luongnv89
- Bump 8 devDependencies to their latest in-major versions — `@testing-library/react`, `@types/node`, `@types/react-dom`, `eslint`, `react-router-dom`, `tsx`, `typescript-eslint`, `vite` ([#664](https://github.com/luongnv89/asm/issues/664)) ([#690](https://github.com/luongnv89/asm/pull/690)) — @luongnv89
- Bump the vitest group to 4.1.11 to clear the GHSA-82fw-gwwq-j7x9 advisory ([#662](https://github.com/luongnv89/asm/issues/662)) ([#687](https://github.com/luongnv89/asm/pull/687)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.19.0...v2.20.0

## v2.19.0 — 2026-09-09

### Features

- Install skill dependencies just-in-time instead of requiring them up front ([#621](https://github.com/luongnv89/asm/issues/621)) ([#651](https://github.com/luongnv89/asm/pull/651)) — @luongnv89
- Add `openai/skills` and `affaan-m/ECC` to the curated skill index ([#648](https://github.com/luongnv89/asm/issues/648)) ([#649](https://github.com/luongnv89/asm/issues/649)) ([#650](https://github.com/luongnv89/asm/pull/650)) — @luongnv89
- Track SPA page views and add GoatCounter to the website ([#645](https://github.com/luongnv89/asm/issues/645)) ([#647](https://github.com/luongnv89/asm/pull/647)) — @luongnv89
- Add Google Analytics tracking to the website ([#645](https://github.com/luongnv89/asm/issues/645)) ([#646](https://github.com/luongnv89/asm/pull/646)) — @luongnv89
- Add a marketing skill bundle ([#634](https://github.com/luongnv89/asm/issues/634)) ([#640](https://github.com/luongnv89/asm/pull/640)) — @luongnv89
- Add a software development skill bundle ([#633](https://github.com/luongnv89/asm/issues/633)) ([#639](https://github.com/luongnv89/asm/pull/639)) — @luongnv89
- Repair the iOS-release bundle skill path and extend bundle matching ([#631](https://github.com/luongnv89/asm/issues/631)) ([#637](https://github.com/luongnv89/asm/pull/637)) — @luongnv89
- Add a game development skill bundle ([#630](https://github.com/luongnv89/asm/issues/630)) ([#636](https://github.com/luongnv89/asm/pull/636)) — @luongnv89
- Add one-click bundle download with defaults to the catalog ([#626](https://github.com/luongnv89/asm/issues/626)) ([#628](https://github.com/luongnv89/asm/pull/628)) — @luongnv89
- Add a repo detail page with skills list to the website ([#623](https://github.com/luongnv89/asm/issues/623)) ([#624](https://github.com/luongnv89/asm/pull/624)) — @luongnv89
- Add `majidmanzarpour/threejs-game-skills` to the skill index ([#619](https://github.com/luongnv89/asm/issues/619)) ([#620](https://github.com/luongnv89/asm/pull/620)) — @luongnv89
- Reorder the install provider picker and add Oh My Pi and Grok CLI ([#617](https://github.com/luongnv89/asm/issues/617)) ([#618](https://github.com/luongnv89/asm/pull/618)) — @luongnv89
- Make static category pages indexable with sitemap and llms.txt wiring ([#615](https://github.com/luongnv89/asm/pull/615)) — @luongnv89
- Add interactive tool and scope pickers to bundle install ([#612](https://github.com/luongnv89/asm/issues/612)) ([#613](https://github.com/luongnv89/asm/pull/613)) — @luongnv89
- Add `DietrichGebert/ponytail` to the curated skill index ([#606](https://github.com/luongnv89/asm/pull/606)) — @luongnv89
- Sort the catalog by popularity and lead cards with score and stars ([#599](https://github.com/luongnv89/asm/pull/599)) — @luongnv89
- Redesign the skills and bundles catalog as a storefront ([#596](https://github.com/luongnv89/asm/pull/596)) — @luongnv89
- Refresh the `tt-a1i/archify` skill index ([#589](https://github.com/luongnv89/asm/pull/589)) — @luongnv89
- Add skill-shortener for progressive-disclosure shrinking of oversized skills ([#586](https://github.com/luongnv89/asm/pull/586)) — @luongnv89

### Bug Fixes

- Make bundle install tool and scope pickers discoverable ([#629](https://github.com/luongnv89/asm/issues/629)) ([#641](https://github.com/luongnv89/asm/pull/641)) — @luongnv89
- Repair frontend-dev bundle skill references ([#632](https://github.com/luongnv89/asm/issues/632)) ([#638](https://github.com/luongnv89/asm/pull/638)) — @luongnv89
- Time-box the npm audit and move it out of unit-tests ([#608](https://github.com/luongnv89/asm/issues/608)) ([#610](https://github.com/luongnv89/asm/pull/610)) — @luongnv89
- Skip the retired npm audit endpoint in unit-tests ([#604](https://github.com/luongnv89/asm/issues/604)) ([#605](https://github.com/luongnv89/asm/pull/605)) — @luongnv89
- Resolve the provider before the bundle install confirmation ([#602](https://github.com/luongnv89/asm/issues/602)) ([#603](https://github.com/luongnv89/asm/pull/603)) — @luongnv89
- Stop publishing 0 GitHub stars when catalog fetches fail ([#598](https://github.com/luongnv89/asm/issues/598)) ([#601](https://github.com/luongnv89/asm/pull/601)) — @luongnv89

### Refactoring

- Diversify the popularity sort across catalog repos ([#622](https://github.com/luongnv89/asm/issues/622)) ([#627](https://github.com/luongnv89/asm/pull/627)) — @luongnv89
- Bring refresh-index to the skill size floor ([#591](https://github.com/luongnv89/asm/issues/591)) ([#592](https://github.com/luongnv89/asm/pull/592)) — @luongnv89

### Testing

- Pin the tool picker heading with a characterization test ([#629](https://github.com/luongnv89/asm/issues/629)) ([#642](https://github.com/luongnv89/asm/pull/642)) — @luongnv89

### Documentation

- Refresh catalog docs with current CLI and in-page navigation

### Other Changes

- Refresh indexed skill sources ([#652](https://github.com/luongnv89/asm/pull/652)) ([#594](https://github.com/luongnv89/asm/pull/594)) ([#593](https://github.com/luongnv89/asm/pull/593)) — @luongnv89
- Fix prettier and eslint drift ([#609](https://github.com/luongnv89/asm/issues/609)) ([#611](https://github.com/luongnv89/asm/pull/611)) — @luongnv89
- Refresh indexed skill sources and add gitissue configuration

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.18.0...v2.19.0

## v2.18.0 — 2026-08-28

### Features

- Add skill tag assignment and catalog tag filtering: frontmatter `tags` plus a local overlay, `asm tag add|remove`, `--tag` on list/search, and an AND-semantics tag facet on the catalog website ([#584](https://github.com/luongnv89/asm/issues/584)) ([#585](https://github.com/luongnv89/asm/pull/585)) — @luongnv89
- Index 11 anti-slop skills from Charlie Hills' ranking and carry `anti-slop` in related skill descriptions ([#583](https://github.com/luongnv89/asm/pull/583)) — @luongnv89
- Add four new skill sources (ComposioHQ, caveman, Karpathy, ADHD) and refresh six existing indexed repos ([#578](https://github.com/luongnv89/asm/pull/578)) — @luongnv89
- Adopt per-step context delegation in skill-creator and skill-auto-improver so agents load only the current step's reference slice ([#574](https://github.com/luongnv89/asm/issues/574)) ([#575](https://github.com/luongnv89/asm/pull/575)) — @luongnv89
- Gate skill dependencies before create/improve runs and require run-stats reporting on successful paths ([#571](https://github.com/luongnv89/asm/issues/571)) ([#573](https://github.com/luongnv89/asm/pull/573)) — @luongnv89

### Bug Fixes

- Deflake App container view-transition assertions by polling for the expected frame instead of a fixed sleep
- Quote find-me-skills `metadata.author` so YAML frontmatter with `<`, `>`, and `@` parses safely

### Refactoring

- Split skill-creator into reference files so it fits under its own size cap (1.16.2) ([#581](https://github.com/luongnv89/asm/pull/581)) — @luongnv89
- Finish the skill-auto-improver reference split so the body stays under the 3000-word gate ([#580](https://github.com/luongnv89/asm/pull/580)) — @luongnv89

### Testing

- Cover the split core modules and install-inspect, and repair stats.test.ts types so typecheck passes ([#576](https://github.com/luongnv89/asm/issues/576)) ([#577](https://github.com/luongnv89/asm/pull/577)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.17.0...v2.18.0

## v2.17.0 — 2026-08-25

### Features

- Extend semantic overlap detection to installed skills, surfacing near-duplicate skills across agents that exact hashing misses ([#570](https://github.com/luongnv89/asm/pull/570)) — @luongnv89
- Detect duplicate installed skills via content fingerprints, with guarded auto-remove support ([#569](https://github.com/luongnv89/asm/pull/569)) — @luongnv89
- Add `antithesishq/antithesis-skills` to the curated skill index ([#560](https://github.com/luongnv89/asm/pull/560)) — @luongnv89

### Bug Fixes

- Resolve all Phase 2 bug fixes from website epic [#516](https://github.com/luongnv89/asm/issues/516) ([#550](https://github.com/luongnv89/asm/pull/550)) — @luongnv89
- Resolve all Phase 1 blockers from website epic [#516](https://github.com/luongnv89/asm/issues/516) ([#549](https://github.com/luongnv89/asm/pull/549)) — @luongnv89
- Improve the doctor PATH-shadowing recommendation to name the specific shadowed binaries ([#515](https://github.com/luongnv89/asm/pull/515)) — @luongnv89
- Exclude documentation files from the security scan ([#513](https://github.com/luongnv89/asm/pull/513)) — @luongnv89
- Use `evaluateSkillContentSync` in enrich-index.ts so index enrichment runs correctly ([#512](https://github.com/luongnv89/asm/pull/512)) — @luongnv89

### Performance Improvements

- Land Phase 3 performance optimizations ([#527](https://github.com/luongnv89/asm/issues/527)–[#532](https://github.com/luongnv89/asm/issues/532)) ([#551](https://github.com/luongnv89/asm/pull/551)) — @luongnv89

### Improvements

- Phase 5 accessibility and code quality improvements ([#538](https://github.com/luongnv89/asm/issues/538)–[#543](https://github.com/luongnv89/asm/issues/543)) ([#553](https://github.com/luongnv89/asm/pull/553)) — @luongnv89
- Phase 4 UX polish across the interface ([#533](https://github.com/luongnv89/asm/issues/533)–[#537](https://github.com/luongnv89/asm/issues/537)) ([#552](https://github.com/luongnv89/asm/pull/552)) — @luongnv89

### Refactoring

- Normalize duplicate groups in audit output and surface version divergence flags ([#568](https://github.com/luongnv89/asm/pull/568)) — @luongnv89
- Land Phase 6 architecture improvements ([#544](https://github.com/luongnv89/asm/issues/544)–[#548](https://github.com/luongnv89/asm/issues/548)) ([#554](https://github.com/luongnv89/asm/pull/554)) — @luongnv89
- List top authors when the stats command encounters an unknown author ([#514](https://github.com/luongnv89/asm/pull/514)) — @luongnv89

### Documentation

- Update epic 516 status — all phases complete ([#555](https://github.com/luongnv89/asm/pull/555)) — @luongnv89

### Testing

- Update the e2e test for the SkillDetail cache refactor — @luongnv89

### Chores

- Refresh indexed skill sources (multiple refreshes across the release) ([#507](https://github.com/luongnv89/asm/pull/507)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.16.0...v2.17.0

## v2.16.0 — 2026-08-01

### Features

- Add semantic overlap detection for indexed skills, enabling deduplication and smarter skill recommendations ([#506](https://github.com/luongnv89/asm/pull/506)) — @luongnv89
- Add PII detection and script linting to the skill evaluator, flagging sensitive data and unsafe patterns in skill code ([#505](https://github.com/luongnv89/asm/pull/505)) — @luongnv89
- Add license verification to the skill evaluator, ensuring indexed skills have valid, compatible licenses ([#504](https://github.com/luongnv89/asm/pull/504)) — @luongnv89
- Add `oliver-zehentleitner/keep-the-why` to the curated skill index ([#503](https://github.com/luongnv89/asm/pull/503)) — @luongnv89
- Show invocability status and add `--invocable` / `--not-invocable` filters to skill listing commands ([#430](https://github.com/luongnv89/asm/pull/430)) — @luongnv89
- Add `asm get <skill>` — a zero-residency reference tier that resolves a skill through the installed / library / index / registry ladder and writes its `SKILL.md` body to stdout without installing anything ([#425](https://github.com/luongnv89/asm/pull/425)) — @luongnv89
- Report and audit the resident context cost (token footprint) of installed skills, helping users understand memory impact ([#424](https://github.com/luongnv89/asm/pull/424)) — @luongnv89
- Add `skill-install-improved` bundled skill — installs an improved variant of a skill via `skill-auto-improver` on a throwaway copy, reporting before/after scores and provenance ([#419](https://github.com/luongnv89/asm/pull/419)) — @luongnv89
- Show GitHub star counts per repo on skill detail cards in the catalog ([#402](https://github.com/luongnv89/asm/pull/402)) — @luongnv89
- Add `ParthJadhav/app-store-screenshots` to the curated skill index ([#401](https://github.com/luongnv89/asm/pull/401)) — @luongnv89
- Add top skill rankings and individual skill detail links to the catalog ([#400](https://github.com/luongnv89/asm/pull/400)) — @luongnv89

### Bug Fixes

- Add TUI loading, error, and refresh feedback states so the terminal UI no longer hangs silently on slow operations ([#501](https://github.com/luongnv89/asm/pull/501)) — @luongnv89
- Close two entry-point consistency gaps in the CLI command routing ([#489](https://github.com/luongnv89/asm/pull/489)) — @luongnv89
- Sandbox the unit test suite away from the host config directory so tests no longer read or write `~/.config/agent-skill-manager` ([#472](https://github.com/luongnv89/asm/pull/472)) — @luongnv89
- Reject parent segments (`../`) in remote skill references to prevent path traversal ([#428](https://github.com/luongnv89/asm/pull/428)) — @luongnv89
- Keep same-realpath skills from being force-installed with `audit -y` ([#420](https://github.com/luongnv89/asm/pull/420)) — @luongnv89
- Keep raw terminal mode held while removing duplicate entries in the TUI ([#396](https://github.com/luongnv89/asm/pull/396)) — @matheussilva421

### Performance Improvements

- Parallelize skill update operations for faster bulk updates ([#412](https://github.com/luongnv89/asm/pull/412)) — @luongnv89
- Reuse scanned skill content instead of re-reading files on every health check ([#407](https://github.com/luongnv89/asm/pull/407)) — @luongnv89
- Parallelize the skill ingest pipeline for faster index builds ([#413](https://github.com/luongnv89/asm/pull/413)) — @luongnv89
- Parse the website search index once on load instead of per-request ([#411](https://github.com/luongnv89/asm/pull/411)) — @luongnv89
- Avoid duplicate commit resolution in the updater ([#409](https://github.com/luongnv89/asm/pull/409)) — @luongnv89
- Resolve git commit hashes lazily instead of eagerly ([#408](https://github.com/luongnv89/asm/pull/408)) — @luongnv89
- Parallelize skill entry scanning for faster catalog generation ([#406](https://github.com/luongnv89/asm/pull/406)) — @luongnv89

### Refactoring

- Narrow the gitleaks allowlist to specific patterns instead of broad exemptions ([#499](https://github.com/luongnv89/asm/pull/499)) — @luongnv89
- Memoize `loadAllIndices()` and optimize `getTotalSkillCount()` in the skill index layer ([#498](https://github.com/luongnv89/asm/pull/498)) — @luongnv89
- Split the remaining oversized modules into focused files ([#497](https://github.com/luongnv89/asm/pull/497)) — @luongnv89
- Eliminate all `any` types from untrusted-input handling, replacing with strict type guards ([#490](https://github.com/luongnv89/asm/pull/490)) — @luongnv89
- Split `src/cli.ts` into per-command modules for better maintainability ([#488](https://github.com/luongnv89/asm/pull/488)) — @luongnv89
- Polish token accounting and residency review notes in the stats module ([#429](https://github.com/luongnv89/asm/pull/429)) — @luongnv89
- Make lock file writes atomic and serialized to prevent corruption ([#410](https://github.com/luongnv89/asm/pull/410)) — @luongnv89

### Documentation

- Realign README and CONTRIBUTING with shipped code, removing stale instructions ([#502](https://github.com/luongnv89/asm/pull/502)) — @luongnv89
- Document the local pre-commit security hook as an advisory ([#500](https://github.com/luongnv89/asm/pull/500)) — @luongnv89
- Add AGENTS.md subagent definitions for project coding agents ([#470](https://github.com/luongnv89/asm/pull/470)) — @luongnv89
- Add CLAUDE.md project context for coding agents covering architecture, commands, and hard rules ([#468](https://github.com/luongnv89/asm/pull/468)) — @luongnv89
- Record install, build, and test commands that coding agents need ([#467](https://github.com/luongnv89/asm/pull/467)) — @luongnv89
- Fix stale repo links, refresh architecture and development docs, and polish the README ([#403](https://github.com/luongnv89/asm/pull/403)) — @luongnv89

### Testing

- Add characterization tests for the TUI container and all views ([#487](https://github.com/luongnv89/asm/pull/487)) — @luongnv89
- Make the test suite pass on Windows, fixing path and mode handling ([#397](https://github.com/luongnv89/asm/pull/397)) — @matheussilva421

### Chores

- **Dependency upgrades** — TypeScript 5 → 7, React 18 → 19, ink 5 → 7, Vite 5 → 8, react-router-dom 6 → 7, ESLint 9 → 10, Tailwind CSS 3 → 4, vitest 2.1.9 → 4.1.10, and raise Node floor to 22 ([#485](https://github.com/luongnv89/asm/pull/485), [#484](https://github.com/luongnv89/asm/pull/484), [#483](https://github.com/luongnv89/asm/pull/483), [#482](https://github.com/luongnv89/asm/pull/482), [#481](https://github.com/luongnv89/asm/pull/481), [#480](https://github.com/luongnv89/asm/pull/480), [#479](https://github.com/luongnv89/asm/pull/479), [#478](https://github.com/luongnv89/asm/pull/478)) — @luongnv89
- Clear the GHSA-5xrq-8626-4rwp advisory by upgrading vitest and raising `@types/node` to ^20 ([#478](https://github.com/luongnv89/asm/pull/478)) — @luongnv89
- Batch wave W2 wanted patch/minor dependency updates ([#477](https://github.com/luongnv89/asm/pull/477)) — @luongnv89
- Record wave W1 security patches in the lockfile ([#476](https://github.com/luongnv89/asm/pull/476)) — @luongnv89
- Move the full unit test suite from the pre-commit hook to pre-push; keep prettier, lint, typecheck, and local security check as the fast commit subset ([#475](https://github.com/luongnv89/asm/pull/475)) — @luongnv89
- Extend ESLint to `src/` with a root flat config and a failing CI job ([#474](https://github.com/luongnv89/asm/pull/474)) — @luongnv89
- Add `@vitest/coverage-v8` and record the first line/branch coverage baseline ([#473](https://github.com/luongnv89/asm/pull/473)) — @luongnv89
- Add a full high audit with an expiring GHSA allowlist to CI ([#471](https://github.com/luongnv89/asm/pull/471)) — @luongnv89
- Remove duplicated and stale documentation sources ([#486](https://github.com/luongnv89/asm/pull/486)) — @luongnv89
- Refresh indexed skill sources (multiple refreshes across the release) ([#495](https://github.com/luongnv89/asm/pull/495), [#431](https://github.com/luongnv89/asm/pull/431), [#399](https://github.com/luongnv89/asm/pull/399), [#395](https://github.com/luongnv89/asm/pull/395)) — @luongnv89

### New Contributors

- @matheussilva421 (Matheus Firmino da Silva) made their first contribution in [#396](https://github.com/luongnv89/asm/pull/396) and [#397](https://github.com/luongnv89/asm/pull/397)

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.15.0...v2.16.0

# Changelog

## Unreleased

### Security

- Bump `vitest`, `@vitest/ui`, and `@vitest/coverage-v8` from 2.1.9 to 4.1.10 to clear `GHSA-5xrq-8626-4rwp`, delete the Task 0.2 CI allowlist for that advisory, and raise `@types/node` to ^20 for Vitest 4's peer ([#443](https://github.com/luongnv89/asm/issues/443))
- Close Wave W1 high advisories already resolved in the lockfile: `postcss` 8.5.26, `brace-expansion` 1.1.18, `js-yaml` 4.3.1, `nanoid` 3.3.18 ([#441](https://github.com/luongnv89/asm/issues/441))

### Chores

- Drop Node 18 from CI jobs that invoke vitest (Vitest 4 requires Node >=20); product `engines` stay `>=18` until [#444](https://github.com/luongnv89/asm/issues/444)
- Refresh Wave W2 wanted-within-range lockfile versions: `autoprefixer` 10.5.4, `prettier` 3.9.6, `tsx` 4.23.12, `yaml` 2.9.0, `react-window` 2.3.0, `eslint`/`@eslint/js` 9.39.5, `@types/react` 18.3.31 ([#442](https://github.com/luongnv89/asm/issues/442))

### Infrastructure

- Move the full unit suite from the pre-commit hook to pre-push; keep prettier, lint, typecheck, and the local security check as the fast commit subset ([#440](https://github.com/luongnv89/asm/issues/440))
- Extend ESLint to `src/` with a root flat config, `npm run lint`, and a failing CI job ([#439](https://github.com/luongnv89/asm/issues/439))
- Add `@vitest/coverage-v8` and `npm run test:coverage` for `src/`; record the first line/branch baseline in `CLAUDE.md` and bind M3 to `max(60%, baseline + 20pp)` ([#438](https://github.com/luongnv89/asm/issues/438))

### Bug Fixes

- Make the unit suite hermetic: `getConfigDir()` honors `ASM_CONFIG_DIR`, and vitest sandboxes `HOME`/`USERPROFILE`/`ASM_CONFIG_DIR` so tests no longer read or write `~/.config/agent-skill-manager` ([#436](https://github.com/luongnv89/asm/issues/436))

### Features

- Add `asm get <skill>` — a zero-residency reference tier that resolves a skill through the installed / library / index / registry ladder (plus any `asm install` shorthand) and writes its `SKILL.md` body to stdout without installing anything; remote fetches run the same pre-install security scan, reported on stderr and under `--json` ([#422](https://github.com/luongnv89/asm/issues/422)) — @luongnv89
- Add the `skill-install-improved` bundled skill — installs an improved variant of one skill instead of the published one: resolves the target by local path, repo, or skill name, runs `skill-auto-improver` on a throwaway `mktemp -d` copy so the user's own files are never modified, installs the improved directory, and reports the before/after scores and the provenance it was improved from ([#418](https://github.com/luongnv89/asm/issues/418)) — @luongnv89

## v2.16.0 — 2026-08-21

### Features

- Add landing page scroll reveals and hero terminal motion ([#363](https://github.com/luongnv89/asm/pull/363)) — @luongnv89
- Detect conflicts, show diffs, and make overwrites safe on `asm import` ([#355](https://github.com/luongnv89/asm/issues/355)) — @yunusemre
- Index emilkowalski/skills in the ASM catalog ([#356](https://github.com/luongnv89/asm/issues/356), [#357](https://github.com/luongnv89/asm/issues/357)) — @luongnv89

### Bug Fixes

- Reject `--force` on import when there are diffs and test conflicts ([#359](https://github.com/luongnv89/asm/issues/359), [#362](https://github.com/luongnv89/asm/issues/362)) — @luongnv89
- Guard file collection against symlink cycles on import ([#358](https://github.com/luongnv89/asm/issues/358), [#361](https://github.com/luongnv89/asm/issues/361)) — @luongnv89
- Use a directory junction on Windows so `link`/`activate` work without admin ([#347](https://github.com/luongnv89/asm/issues/347)) — @yunusemre

### New Contributors

- @yunusemre made their first contribution in [#347](https://github.com/luongnv89/asm/issues/347)

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.15.0...v2.16.0

## v2.14.0 — 2026-07-07

### Features

- Add cross-tool skill linking on install — when `asm install <skill>` finds the skill already installed for another provider, ASM now offers **Reinstall** (fresh download) or **Link** (symlink from the existing install, no duplication); local-folder installs always reinstall and skip the Link path ([#322](https://github.com/luongnv89/asm/issues/322), [#323](https://github.com/luongnv89/asm/issues/323)) — @luongnv89
- Add a neutral local skill library with explicit activation lifecycle — skills install once under the ASM config root via `asm install --library`, then link into provider scopes with `asm activate` / `asm deactivate`; `asm library list`, `asm library update <skill>`, and `asm library update --all` manage and refresh centrally stored skills from recorded source metadata ([#320](https://github.com/luongnv89/asm/issues/320)) — @ngaurav
- Add per-repo and per-author skill stats with visualization — new `asm stats repo`, `asm stats author`, and `asm stats index` CLI commands; build-time `repo-stats.json` / `author-stats.json` artifacts; website `/stats` overview and shareable `/profile/:owner` author pages with CSS bar charts ([#344](https://github.com/luongnv89/asm/issues/344), [#349](https://github.com/luongnv89/asm/issues/349)) — @luongnv89
- Improve the stats and author profile website — Top Authors rows link to profile pages, skill detail pages link to the author's stats, and Category Distribution adds a pie chart on author profiles ([#351](https://github.com/luongnv89/asm/issues/351), [#352](https://github.com/luongnv89/asm/issues/352)) — @luongnv89
- Raise the `skill-creator` authoring bar — exemplar library, adversarial review pass, eval floor, and misfire log so new skills are publish-ready by construction; adds a predictability rubric reference and creation hooks, and clarifies `skill-auto-improver` as the retrofit path for legacy skills ([#332](https://github.com/luongnv89/asm/issues/332), [#333](https://github.com/luongnv89/asm/issues/333), [#335](https://github.com/luongnv89/asm/issues/335), [#336](https://github.com/luongnv89/asm/issues/336), [#340](https://github.com/luongnv89/asm/issues/340)) — @luongnv89
- Improve the `find-me-skills` skill — align frontmatter and structure with the skill-creator standard, move catalog/bundle detail into references, and add checkable acceptance criteria (v1.2.0) ([#337](https://github.com/luongnv89/asm/issues/337)) — @luongnv89
- Publish `find-me-skills` and `skill-creator` from `asm/skills` in the curated index alongside featured `skill-auto-improver` ([#325](https://github.com/luongnv89/asm/issues/325)) — @luongnv89
- Add `luongnv89/idd` to the curated skill index — 7 skills for turning GitHub issues into structured, agent-ready work orders ([#324](https://github.com/luongnv89/asm/issues/324)) — @luongnv89
- Add `davidondrej/skills` to the curated skill index — 29 skills from the public MIT-licensed repository ([#345](https://github.com/luongnv89/asm/issues/345), [#348](https://github.com/luongnv89/asm/issues/348)) — @luongnv89

### Bug Fixes

- Fix `crossToolLink is not defined` crash in `inspectSkillForInstall` that caused every `asm install` on a new skill to exit 1 ([#326](https://github.com/luongnv89/asm/issues/326), [#330](https://github.com/luongnv89/asm/issues/330)) — @luongnv89
- Harden library activation and updates — `asm activate --force` removes only symlinks and refuses real directories; `asm library update` skips unchanged skills and propagates permission errors instead of treating them as missing ([#327](https://github.com/luongnv89/asm/issues/327), [#328](https://github.com/luongnv89/asm/issues/328), [#329](https://github.com/luongnv89/asm/issues/329), [#338](https://github.com/luongnv89/asm/issues/338)) — @luongnv89
- Fix `asm install --method vercel` on Windows — resolve npm's bundled `npx-cli.js` and launch it via the current Node binary so `execFile("npx")` no longer fails on `.cmd` shims ([#342](https://github.com/luongnv89/asm/issues/342), [#343](https://github.com/luongnv89/asm/issues/343)) — @Mordris
- Fix `skill-creator` follow-ups — update a stale validator pointer, remove `SKILL.md.bak`, and bump to v1.13.1 ([#341](https://github.com/luongnv89/asm/issues/341)) — @luongnv89

### Chores

- Align the skill authoring toolchain with great-skills predictability principles across `refresh-index`, `skill-index-updater`, `skill-creator`, and `skill-auto-improver` ([#339](https://github.com/luongnv89/asm/issues/339)) — @luongnv89
- Refresh indexed skill sources — re-ingested all enabled repos in `data/skill-index-resources.json` ([#331](https://github.com/luongnv89/asm/issues/331), [#350](https://github.com/luongnv89/asm/issues/350)) — @luongnv89

### New Contributors

- @ngaurav made their first contribution in [#320](https://github.com/luongnv89/asm/issues/320)

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.13.0...v2.14.0

## v2.13.0 — 2026-06-18

### Features

- Add a marketing landing page at `/` and move the skill catalog to `/skills` — new hero, problem/solution narrative, and install CTAs on the site ([#313](https://github.com/luongnv89/asm/issues/313)) — @luongnv89
- Add iOS Swift skill packs to the curated index and bundled skill-index data ([#315](https://github.com/luongnv89/asm/issues/315)) — @luongnv89
- Add the missing top-starred agent skill repositories to the ASM catalog — five new indexed collections plus a README section listing all ten requested repos ([#316](https://github.com/luongnv89/asm/issues/316)) — @luongnv89

### Bug Fixes

- Use a raster OG image, trim the meta description, and add a noscript hero fallback for the marketing site ([#314](https://github.com/luongnv89/asm/issues/314)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.12.0...v2.13.0

## v2.12.0 — 2026-06-17

### Features

- Inject live catalog counts into SEO surfaces at build time — skill, repo, and category counts were hardcoded and drifted stale across the SEO files (`index.html` meta, `llms.txt`, `og-image.svg`). They are now derived from `catalog.json` at build time via `website-src/` templates carrying `{{SKILL_COUNT}}`/`{{REPO_COUNT}}`/`{{CATEGORY_COUNT}}`/`{{LASTMOD}}` placeholders, a Vite `transformIndexHtml` plugin injects the counts into `index.html`, the sitemap `lastmod` is stamped from the build date, and `WebApplication` JSON-LD was added. The build fails loud on any unresolved placeholder, and the build-generated SEO files are no longer tracked (gitignored) ([#309](https://github.com/luongnv89/asm/issues/309)) — @luongnv89
- Fetch the live GitHub star count in the catalog header — the header previously showed the build-time star count, which could drift between releases. It now fetches the live count from the GitHub API on mount and falls back to the static catalog value on error or rate-limit; the fetch is non-blocking with `AbortController` cleanup ([#308](https://github.com/luongnv89/asm/issues/308)) — @luongnv89

### Bug Fixes

- Index both root-level and nested skills — the skill index now correctly picks up skills declared at the repo root as well as those nested under supported install paths. Also fixes `asm install --all` duplicate detection to key on the install-dir basename (via `getInstallNameFromPath`) instead of the frontmatter `name`, which previously both missed real collisions and raised false collisions that blocked valid installs; the root `relPath` case is special-cased ([#305](https://github.com/luongnv89/asm/issues/305)) — @luongnv89

### Chores

- Bump the transitive `ws` dependency 8.20.0 → 8.21.0 — clears the high-severity GHSA-58qx-3vcg-4xpx / CVE-2026-45736 advisory via `npm audit fix` ([#305](https://github.com/luongnv89/asm/issues/305)) — @luongnv89
- Refresh indexed skill sources — re-ingested all enabled repos in `data/skill-index-resources.json` (34 updated, 0 unchanged, 0 failed, 1 skipped) ([#312](https://github.com/luongnv89/asm/issues/312)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.11.0...v2.12.0

## v2.11.0 — 2026-06-09

### Features

- Support root skill index entries — skill index now accepts entries at the root level of indexed repositories, allowing a single repo to contribute skills without nested directories ([#304](https://github.com/luongnv89/asm/issues/304)) — @luongnv89
- Add briiirussell cybersecurity-skills source to the curated skill index — 1 new skill source for cybersecurity-focused agent skills ([#303](https://github.com/luongnv89/asm/issues/303)) — @luongnv89
- Add badlogic/pi-skills source to the curated skill index — 1 new skill source from the pi-skills repository ([#302](https://github.com/luongnv89/asm/issues/302)) — @luongnv89

### Chores

- Refresh indexed skill sources — re-ingested all enabled repos in `data/skill-index-resources.json` ([#306](https://github.com/luongnv89/asm/issues/306)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.10.0...v2.11.0

## v2.10.0 — 2026-06-03

### Features

- New `find-me-skills` skill — a conversational skill for users who have a goal but don't know which Agent Skills they need. It collects intent, confirms the user's situation, queries the live `asm` catalog (`asm search --available --json`), dedupes and explains the matches, lays out a step-by-step path with per-step inputs/outputs, and on approval emits an installable BundleManifest the user runs with `asm bundle install ./file.json`. Uses the CLI as the runtime discovery surface, so it works on any machine — not just the asm repo ([#281](https://github.com/luongnv89/asm/issues/281)) — @luongnv89

### Documentation

- Fix the stale landing docs page — correct the Node/npm prerequisite, add the `pi` provider (19), document `asm disable`/`asm enable`, and align on the canonical `author` field — @luongnv89
- Backfill v2.7.0–v2.9.0 in `docs/CHANGELOG.md` and refresh the README maintained line — @luongnv89

### Chores

- Refresh indexed skill sources — re-ingested all enabled repos in `data/skill-index-resources.json` (31 updated, 0 unchanged, 0 failed, 1 skipped) ([#299](https://github.com/luongnv89/asm/issues/299)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.9.0...v2.10.0

## v2.9.0 — 2026-05-29

### Features

- `asm disable <target>` / `asm enable <target>` — curate the active skill set without uninstalling, so agents stop accidentally invoking unintended or conflicting skills (e.g. two code-review skills, or the word "workflow" in conversation triggering a workflow skill). Disabling renames an instance's `SKILL.md` → `SKILL.md.disabled` so both asm's scanner and external agents stop discovering it; enabling reverses the rename. Targeting supports individual names, wildcards (`'workflow*'`, `'*-review'`), prefixes (`openspec:`, `asc-`), bulk (`--all`), and `--tool` / `--scope` filters. State persists in `~/.config/agent-skill-manager/skill-state.json` keyed by (skill × tool × scope). `asm list` reconstructs disabled instances and renders them dimmed with a `[disabled]` tag; JSON output carries a `disabled` flag. Symlinked multi-provider installs share one `SKILL.md`, so a toggle honestly affects every tool sharing that source and warns accordingly ([#91](https://github.com/luongnv89/asm/issues/91)) — @luongnv89

### Documentation

- Bump landing-page skill count to 3,400+ in the page, og, and twitter meta descriptions (catalog now holds 3,493 skills) — @luongnv89

### Chores

- Remove residual Bun references across the project — `install.sh` rewritten from Bun to npm (checks Node ≥ 18 / npm ≥ 9 and instructs on failure rather than auto-installing a runtime); `docs/DEPLOYMENT.md`, `docs/DEVELOPMENT.md`, `CONTRIBUTING.md`, `prd.md`, and the bug-report template corrected to Node/npm; skill/agent docs point `bun run preindex` → `npm run preindex`; vestigial Bun-absence test guards removed and argv fixtures switched from `bun` to `node`. The `Bun.spawn`/`Bun.env` patterns in `src/security-auditor.ts` and `src/installer.ts` are intentionally kept as detection vocabulary for auditing third-party skills. Also corrected stale `@opentui/core` references left by the ink migration and restored dropped eval/publish and `bun:ffi` build-leak test coverage ([#293](https://github.com/luongnv89/asm/issues/293)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.8.0...v2.9.0

## v2.8.0 — 2026-05-20

### Features

- `asm uninstall <name>` — new command with full reverse-installation logic. Supports `-s <scope>` and `-t, --tool <provider>` filters, automatically relocates the real folder to another surviving provider when the canonical host is being removed, cleans up empty parent dirs, and shows scope/tool/relocation info in the confirmation prompt ([#279](https://github.com/luongnv89/asm/issues/279)) — @luongnv89
- New `refresh-index` skill — re-ingests every already-enabled repo in `data/skill-index-resources.json` in one guided workflow (sync, classify into updated/unchanged/failed/skipped, verify catalog, then a confirmation-gated commit + PR). Inverse of `skill-index-updater` ([#290](https://github.com/luongnv89/asm/issues/290)) — @luongnv89
- Reorder install tool list by user preference — `DEFAULT_PROVIDERS` now leads with claude, codex, opencode, pi, hermes, openclaw; added the `pi` provider; `mergeWithDefaults` now inserts newly-introduced default providers in their canonical priority slot (anchored to the nearest preceding default), so existing users see the new order on upgrade ([#291](https://github.com/luongnv89/asm/issues/291)) — @luongnv89
- Repo-derived bundles — repo indexing now emits zero/one/multiple bundle records per repository, with explicit bundle metadata merged with best-effort inference. Bundles are exposed via CLI bundle load/list and the website bundle catalog; provenance to source repo and skill paths is preserved. 196 inferred bundles refreshed across 28 repos ([#275](https://github.com/luongnv89/asm/issues/275)) — @luongnv89

### Bug Fixes

- `asm uninstall <name> -t <provider>` now preserves the `.skill-lock.json` entry (source-tracking metadata: `source`, `commitHash`, `ref`) when other providers still have the skill installed, so subsequent `asm list`/`asm update` keep working on the survivors. When a real-folder relocation moves the canonical home to a kept provider the lock entry's `provider` field is repointed; when no relocation happened the entry is left intact. The full-uninstall path (no `-t`) still drops the entry as before ([#284](https://github.com/luongnv89/asm/issues/284)) — @luongnv89
- Uninstaller now cleans up partial state on EXDEV cp fallback failure — when cross-device move fails mid-copy, the partial destination is removed instead of being left as half-written content ([#283](https://github.com/luongnv89/asm/issues/283)) — @luongnv89
- Uninstaller surfaces relocation failures via non-zero exit code — relocation errors are no longer swallowed, so CI and scripted callers see the failure ([#282](https://github.com/luongnv89/asm/issues/282)) — @luongnv89
- `fix(test):` Bundle modify/export tests no longer leak installed skill copies into the user's real `~/.claude/skills/`. Each test creates its source dir as `<tmpRoot>/<frontmatter-name>/` so the installer's destination basename matches the cleanup lookup; a per-test `assertSkillUninstalled` guard fails the test if the install survives, plus a one-shot `beforeAll` sweep removes any `cli-skill-for-*` leftovers from prior runs ([#288](https://github.com/luongnv89/asm/issues/288)) — @luongnv89
- `fix(ci):` Replace apt-based trivy install with a binary download to avoid Azure mirror timeouts in the security workflow

### Documentation

- Document `asm bundle` command and the predefined bundles in the README ([#202](https://github.com/luongnv89/asm/issues/202)) — @luongnv89

### Chores

- Supply-chain hardening across npm and GitHub Actions — pinned versions, ignore-scripts hardening, lockfile checks, dependency cooldown declaration ([#277](https://github.com/luongnv89/asm/issues/277)) — @luongnv89
- Refresh indexed skill sources across all 30 curated repos — net skill count updated across the catalog ([#295](https://github.com/luongnv89/asm/issues/295)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.7.0...v2.8.0

## v2.7.0 — 2026-05-10

### Features

- Add Quick Start section to the catalog skill detail page — guided three-step workflow (Security Check, Quality Evaluation, Install) with copy-to-clipboard buttons ([#273](https://github.com/luongnv89/asm/issues/273)) — @luongnv89
- Add `romainsimon/paperasse` to the curated skill index — 6 French bureaucracy skills (commissaire-aux-comptes, comptable, controleur-fiscal, fiscaliste, notaire, syndic) covering administrative procedures and document handling ([#267](https://github.com/luongnv89/asm/issues/267), [#271](https://github.com/luongnv89/asm/issues/271)) — @luongnv89
- Re-sync `coreyhaines31/marketingskills` — 1 new co-marketing skill added ([#268](https://github.com/luongnv89/asm/issues/268)) — @luongnv89

### Bug Fixes

- `fix(test):` Update skill-detail tests for UI changes
- `fix(test-spawn):` Kill children on parent disconnect

### Documentation

- `docs(security):` Skill audit for issue #269 — security scan of 284 installed skills against prompt injection and credential theft risks, zero strict-risk hits found ([#270](https://github.com/luongnv89/asm/issues/270)) — @luongnv89

### Chores

- Re-sync all 30 curated skill sources — net skill count updated across the catalog
- Clean up repository and expand `.gitignore` — removed tracked backup files, added dev tool directories (`.cursor`, `.aider`, `.continue`, `.windsurf`, `.zed`, `.fleet`) and build/cache log patterns

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.6.2...v2.7.0

## v2.6.2 — 2026-05-07

### Chores

- Index 2 new curated skill sources — `warpdotdev/oz-skills` (15 skills for Warp AI agents) and `entireio/skills` (5 cross-agent skills for context and session handoff); regenerated catalog totals 7036 skills across 31 repos ([#264](https://github.com/luongnv89/asm/issues/264)) — @luongnv89
- Dedupe same-name skills within a single repo by directory priority — when one repo ships a skill at multiple supported install paths, keep exactly one entry using a deterministic order (`skills/` > `.claude/skills/` > `.agent/skills/` and `.agents/skills/` > first occurrence); cross-repo duplicates remain independent and dropped paths are logged via `--verbose` ([#265](https://github.com/luongnv89/asm/issues/265), [#266](https://github.com/luongnv89/asm/issues/266)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.6.1...v2.6.2

## v2.6.1 — 2026-05-03

### Bug Fixes

- `asm link` now handles non-existent paths and directory symlinks gracefully — bare registry-style names (e.g. `asm link code-review`) and missing paths exit 1 with a polished error and an `asm install <name>` suggestion instead of crashing with a Node stack trace; the top-level path probe now uses `stat` instead of `lstat` so directory symlinks are followed (re-linking an already-linked skill works), while inner-loop entry classification still uses `lstat` to avoid traversing nested symlinks ([#262](https://github.com/luongnv89/asm/issues/262)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.6.0...v2.6.1

## v2.6.0 — 2026-05-01

### Features

- Add `skill-upstream-pr` built-in skill — forks a target repo via `gh`, delegates the improvement loop to `skill-auto-improver`, and opens a friendly suggestion PR upstream with an `asm eval` before/after metrics table; mandatory preview/approval before any public action and a minimum-delta check skip trivial PRs ([#244](https://github.com/luongnv89/asm/issues/244)) — @luongnv89
- `asm eval` now accepts `author` as the canonical frontmatter field, with `creator` retained as a legacy alias — autofixer writes `author:` going forward, and legacy skills declaring `creator:` keep their score with no migration required ([#243](https://github.com/luongnv89/asm/issues/243)) — @luongnv89
- `asm eval` `skill-best-practice` provider (v1.0.0 → v1.1.0) — align with the latest `skill-creator` standard (v1.7.1): add `xhigh` to the effort enum, warn when descriptions exceed the 250-char runtime budget (truncation chops the negative-trigger clause), require `metadata.version` (semver-formatted), warn when `metadata.author` is missing, and require frontmatter `name` to match the parent directory ([#246](https://github.com/luongnv89/asm/issues/246)) — @luongnv89
- `skill-auto-improver` (v0.2.0 → v1.0.2) — adapt the skill itself and its workflow to the `skill-creator` standard, restructured around two gates: Gate 1 (skill-creator must-pass floor) and Gate 2 (asm-eval 85/8 quality floor); adds a Phase 1 frontmatter-normalization step after `asm eval --fix`, new `references/skill-creator-checklist.md` and `references/frontmatter-audit.md` playbooks, dual-gate report layout, and per-loop `metadata.version` bump for the target skill ([#253](https://github.com/luongnv89/asm/issues/253)) — @luongnv89
- Add `Paramchoudhary/ResumeSkills` as a curated source in the skill-index — 20 resume optimization and job-search skills (76 `SKILL.md` entries including cross-platform mirrors) covering ATS optimization, bullet writing, cover letters, LinkedIn profiles, interview prep, salary negotiation, and executive/academic/creative resumes ([#256](https://github.com/luongnv89/asm/issues/256)) — @luongnv89

### Bug Fixes

- Website list now surfaces a muted `relPath` sub-label on rows whose `owner/repo::name` collides — plugin-bundle repos ship the same skill name at multiple install paths, and identical-looking cards (matching name, owner/repo, description, badges) made the duplicates indistinguishable; non-colliding rows are unchanged ([#241](https://github.com/luongnv89/asm/issues/241)) — @luongnv89
- `asm install` now treats `skills/x-skill` and `./skills/x-skill` identically — when the input contains a path separator and resolves to an existing directory in the current working directory, it is treated as a local path rather than dispatched to the registry as a scoped name ([#249](https://github.com/luongnv89/asm/issues/249)) — @luongnv89
- `asm install --path` and `--all` now compose correctly — when `--all` is set and the resolved path contains skill subdirectories, ASM scans subdirectories instead of failing on missing `SKILL.md`; when a subpath is supplied with `--all`, duplicate detection is scoped to that prefix so unrelated dupes don't abort the install; the zero-skills error message is also scope-aware ([#251](https://github.com/luongnv89/asm/issues/251), [#252](https://github.com/luongnv89/asm/issues/252)) — @luongnv89

### Chores

- Refresh the bundled `skills/skill-creator/` skill to the upstream version — pulls in updated references, scripts, and templates used by `skill-auto-improver` and `skill-upstream-pr` — @luongnv89
- Add a local-first security baseline plus CI mirror — pre-commit hook runs `gitleaks` (secrets), `trivy` (dependencies), and `semgrep` (static analysis) offline, exits non-zero on HIGH/CRITICAL, and writes JSON + Markdown reports under `security/`; `.github/workflows/security.yml` mirrors the same runner on push to `main` and pull requests, with the trivy DB cache keyed on a weekly stamp ([#257](https://github.com/luongnv89/asm/issues/257)) — @luongnv89
- Bring `skill-index-updater` up to the `skill-creator` standard — move `README.md` under `docs/`, normalize frontmatter (`metadata.version` + `metadata.author`, drop top-level `version`), rewrite the description under the 250-char runtime budget with a negative-trigger clause, and add `When to Use` / `Example` / `Expected Output` / `Edge Cases` sections; `asm eval` 76 (C) → 97 (A) with every category >= 8 ([#258](https://github.com/luongnv89/asm/issues/258)) — @luongnv89
- Re-sync all 27 enabled skill sources via `bun run preindex` — picks up upstream additions, removals, version/description bumps, and refreshed `evalSummary` + `tokenCount` for every skill; net delta +51 skills (6797 → 6848) ([#260](https://github.com/luongnv89/asm/issues/260)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.5.0...v2.6.0

## v2.5.0 — 2026-04-24

### Features

- Add a bundle builder UI to the catalog website — interactive cart flow lets users browse skills, add any to a persistent (localStorage) cart visible from the header across all routes, fill bundle metadata (name/description/author/tags), then either export a `BundleManifest`-conforming `.json` or publish a pre-filled feature request issue to promote the bundle. Validation mirrors the CLI's `validateBundle()` rules and truncation keeps the issue URL under GitHub's ~8KB pre-fill limit ([#238](https://github.com/luongnv89/asm/pull/238), [#240](https://github.com/luongnv89/asm/pull/240)) — @luongnv89
- Add `google/skills` and `antonbabenko/terraform-skill` as curated sources in the skill-index — 13 Google product/technology skills plus a Terraform/OpenTofu skill for AI agents ([#237](https://github.com/luongnv89/asm/pull/237)) — @luongnv89
- `asm eval` now warns when `README.md` sits at the skill root — flags a common packaging mistake that previously slipped through scoring ([#227](https://github.com/luongnv89/asm/issues/227), [#234](https://github.com/luongnv89/asm/pull/234)) — @luongnv89
- Redesign the website `/changelog` page with an editorial release-log aesthetic — two-column layout with a Fraunces + Instrument Serif masthead, a JetBrains Mono sticky version index, monospace metadata strip, outlined tag pills, and numbered receipt-style entries separated by dashed rules; self-scoped `.cl-*` styles preserve existing `ENTRIES` data verbatim and work in both light and dark themes — @luongnv89

### Bug Fixes

- Deploy Skill Catalog workflow now also triggers on changes to `website-src/**` and `package.json` — previously release commits that bumped only those paths would not fire the workflow, leaving the live site stale (e.g. the v2.4.0 release left the nav pill showing 2.3.0 because `skills.min.json` was never regenerated on CI) — @luongnv89

### Chores

- Remove the `eu-project-ops` predefined website bundle and update bundle tests and the website changelog bundle count to match the reduced set — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.4.0...v2.5.0

## v2.4.0 — 2026-04-23

### Features

- Drop Bun from the toolchain — replace `@opentui/core` with `ink` for the TUI so CLI and TUI both run on Node >=18 alone, removing the `bun:ffi` native dependency ([#224](https://github.com/luongnv89/asm/pull/224), [#226](https://github.com/luongnv89/asm/pull/226)) — @luongnv89
- Make `bun` optional at install time — CLI runs on Node, Bun is only required for interactive TUI mode ([#221](https://github.com/luongnv89/asm/pull/221), [#223](https://github.com/luongnv89/asm/pull/223)) — @luongnv89
- Add `skill-auto-improver` built-in skill — eval-driven improvement loop that runs `asm eval`, applies deterministic `--fix`, then iterates per-category playbook edits until a skill clears the 85/8 quality floor (overallScore > 85 AND every category >= 8) or stops with a blocker report. Self-dogfooded: scores 100/100 with every category at 10/10 ([#209](https://github.com/luongnv89/asm/issues/209), [#218](https://github.com/luongnv89/asm/pull/218)) — @luongnv89
- Ship 5 curated pre-defined bundles with ASM for popular workflows (`frontend-dev`, `devops`, `ios-release`, `content-writing`, `eu-project-ops`) — add `--predefined` flag on `asm bundle list` to show shipped bundles ([#206](https://github.com/luongnv89/asm/issues/206), [#211](https://github.com/luongnv89/asm/pull/211)) — @luongnv89
- Add `asm bundle modify` and `asm bundle export` subcommands — non-interactive editing via `--add`, `--remove`, `--description`, `--author`, `--tags`, plus an interactive prompt mode and JSON export with `--force` / `--json` ([#204](https://github.com/luongnv89/asm/issues/204), [#205](https://github.com/luongnv89/asm/issues/205), [#208](https://github.com/luongnv89/asm/pull/208)) — @luongnv89
- Rewrite the ASM catalog website on React + Vite + Tailwind + shadcn/ui — replaces the 4.4k-line single-file `index.html`, retains full feature parity (catalog list, category tabs, facets, repo/sort selects, MiniSearch prefix + fuzzy search, pagination, bundle list, skill detail), and introduces a NeuronWiz-style sidebar + detail two-pane layout for catalog and bundles ([#228](https://github.com/luongnv89/asm/issues/228), [#229](https://github.com/luongnv89/asm/issues/229), [#230](https://github.com/luongnv89/asm/pull/230), [#231](https://github.com/luongnv89/asm/pull/231)) — @luongnv89
- Add `/bundles` page to the ASM catalog website — each bundle card shows name, description, tags, included skills, and a copy-paste install command; deploy pipeline triggers on `data/bundles/**` changes ([#207](https://github.com/luongnv89/asm/issues/207), [#215](https://github.com/luongnv89/asm/pull/215)) — @luongnv89
- Add `/docs` and `/changelog` SPA pages to the React website so header nav stays internal instead of bouncing to GitHub — @luongnv89
- Consolidate mobile header actions (theme toggle, GitHub link, nav items) into a single burger menu at `<=768px` with aria-expanded, aria-controls, Escape-to-close, and outside-click dismissal ([#216](https://github.com/luongnv89/asm/pull/216), [#217](https://github.com/luongnv89/asm/pull/217)) — @luongnv89
- Pin `skill-auto-improver` to the top of the catalog as a featured skill, with a distinct visual treatment ([#219](https://github.com/luongnv89/asm/pull/219)) — @luongnv89
- Restore full website nav (Docs, Changelog, version pill, GitHub star count) and switch the catalog sidebar to `react-window` virtualization — cuts click latency on the 6,783-skill catalog from ~10s to instant ([#232](https://github.com/luongnv89/asm/pull/232)) — @luongnv89
- Use the real ASM nexus logo in the website header — @luongnv89

### Performance

- Split `catalog.json` into a compact list + a MiniSearch index — faster initial load and smaller per-request payloads on the website ([#214](https://github.com/luongnv89/asm/issues/214), [#220](https://github.com/luongnv89/asm/pull/220)) — @luongnv89

### Bug Fixes

- Include `relPath` in the catalog dedup key so plugin-bundle variants aren't dropped — recovers ~3k installable targets that the `owner/repo::name` key had silently collapsed; adds regression tests asserting `totalSkills === skills.length` and unique `installUrl` per entry ([#201](https://github.com/luongnv89/asm/issues/201), [#203](https://github.com/luongnv89/asm/pull/203)) — @luongnv89
- Opt into React Router v7 future flags (`v7_startTransition`, `v7_relativeSplatPath`) to silence v6 deprecation warnings — @luongnv89
- Import test accounts for missing providers so the test suite runs cleanly when optional providers aren't installed — @luongnv89

### Changed

- Rename eval provider ID `skill-creator` → `skill-best-practice` to avoid collision with the real Anthropic `skill-creator` skill; include warning-severity checks in the score denominator; add per-check `√`/`×`/`⚠` breakdown under each extra provider's score line — @luongnv89

### Testing

- Isolate publisher and import tests from host `gh` CLI and skill-provider state via a `fakeGhCli()` helper — removes five flaky tests that depended on the developer's local environment ([#167](https://github.com/luongnv89/asm/issues/167), [#200](https://github.com/luongnv89/asm/pull/200)) — @luongnv89
- Deflake runner timing assertions by bumping sleeps to 20ms and assertions to `>=10ms` for headroom against `Math.round` jitter — @luongnv89
- Stub `ResizeObserver` in jsdom smoke tests so `react-window` v2 renders under Vitest — @luongnv89

### Chores

- Ignore `.agents/` directory in git — @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.3.0...v2.4.0

## v2.3.0 — 2026-04-21

### Features

- Add skill-best-practice deterministic provider (#197, #198) @luongnv89
- asm eval accepts GitHub refs and batch-evaluates collections (#196) @luongnv89
- scannable asm list output for large inventories (#192, #195) @luongnv89
- Multi-axis filtering and search highlighting on catalog page (#186) @luongnv89

### Bug Fixes

- Preserve escaped entities in highlights @luongnv89
- Fix keyboard activation on install CTA and sort safety on unknown grades (#186) @luongnv89

### Documentation

- Fold asm eval into skill-index-updater step 3 @luongnv89

**Full Changelog**: https://github.com/luongnv89/asm/compare/v2.2.0...v2.3.0

## v2.2.0 — 2026-04-20

### Features

- Show estimated token count and `asm eval` scores on every consumer surface — website cards/modal, TUI list/detail, and CLI inspect. Token count uses a `words + spaces` heuristic labelled with `~`; eval scores include overall score, letter grade, per-category breakdown, and an explicit empty state pointing to `asm eval <skill>` when data is missing. Catalog payload is the single source of truth, so all 3,140 indexed skills carry both signals ([#191](https://github.com/luongnv89/agent-skill-manager/pull/191), closes [#187](https://github.com/luongnv89/agent-skill-manager/issues/187), [#188](https://github.com/luongnv89/agent-skill-manager/issues/188)) — @luongnv89

### Documentation

- Refresh the website Documentation page with the full `asm` command reference — adds 6 missing commands (`import`, `outdated`, `update`, `doctor`, `bundle`, `config path`), expands global-options and install-flags tables, and adds per-command sections with flags and runnable examples for `list`, `search`, `inspect`, `audit`, `uninstall`, `stats`, `doctor`, `bundle`, `index`, `outdated`/`update`, `export`/`import`, and `config` ([#190](https://github.com/luongnv89/agent-skill-manager/pull/190), closes [#189](https://github.com/luongnv89/agent-skill-manager/issues/189)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v2.1.0...v2.2.0

## v2.1.0 — 2026-04-20

### Features

- Add `heygen-com/hyperframes` to the curated skill index — 5 new skills for HTML-based video composition, CLI tooling, registry blocks, website-to-video capture, and GSAP animation reference ([#184](https://github.com/luongnv89/agent-skill-manager/pull/184)) — @luongnv89
- Re-index `mattpocock/skills` (18 → 21 skills) ([#183](https://github.com/luongnv89/agent-skill-manager/pull/183)) — @luongnv89

### Bug Fixes

- Scan 5 levels deep when discovering skills — previously capped at 3, which missed skills nested under `plugins/<group>/skills/<skill>/SKILL.md`. Re-indexed all curated repos: catalog grew from ~1,700 to 3,135 skills across 24 repos ([#185](https://github.com/luongnv89/agent-skill-manager/pull/185)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v2.0.0...v2.1.0

## v2.0.0 — 2026-04-19

### Breaking Changes

- Drop the `skillgrade` runtime provider and its bundled binary — `asm eval <skill>` is now zero-config (no external binary, API key, Docker, or `eval.yaml`). The built-in `quality` provider scores every skill out of the box ([#180](https://github.com/luongnv89/agent-skill-manager/issues/180), [#182](https://github.com/luongnv89/agent-skill-manager/pull/182)) — @luongnv89
- Remove CLI flags `--runtime`, `--runtime init`, `--preset`, `--provider`, `--compare`, `--threshold`, and the `ASM_SKILLGRADE_BIN` env var. CI pipelines using these flags will fail on upgrade — drop the flags and rely on the default quality provider — @luongnv89
- Remove `docs/skillgrade-integration.md` — @luongnv89

### Changed

- Cut ~5–10 MB from the npm tarball by dropping `skillgrade` from `dependencies` and `bundledDependencies` — @luongnv89

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.22.0...v2.0.0

## v1.22.0 — 2026-04-19

### Refactors

- Detect PATH shadowing from npm and bun globals during install — warn when a stale global binary shadows the locally installed `asm` ([#177](https://github.com/luongnv89/agent-skill-manager/pull/177), [#178](https://github.com/luongnv89/agent-skill-manager/pull/178)) — @luongnv89
- Expand `skillgrade-missing` error with a manual fallback message — guide users through installing Skillgrade by hand when automatic install fails ([#173](https://github.com/luongnv89/agent-skill-manager/pull/173), [#176](https://github.com/luongnv89/agent-skill-manager/pull/176)) — @luongnv89

### Bug Fixes

- Bundle `skillgrade` via `bundledDependencies` so it ships inside the `asm` package and is always available without a separate install step ([#172](https://github.com/luongnv89/agent-skill-manager/pull/172), [#175](https://github.com/luongnv89/agent-skill-manager/pull/175)) — @luongnv89
- Auto-initialise `eval.yaml` when missing and fix a misleading init hint that pointed to the wrong command ([#171](https://github.com/luongnv89/agent-skill-manager/issues/171), [#170](https://github.com/luongnv89/agent-skill-manager/issues/170), [#174](https://github.com/luongnv89/agent-skill-manager/pull/174)) — @luongnv89

### Testing

- Resolve macOS symlink path inconsistency in test suite and exclude the plugin provider from the public export to prevent test noise — @luongnv89

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.21.0...v1.22.0

## v1.21.0 — 2026-04-19

### Features

- Add `asm eval` skill quality evaluator — score installed skills against a structured rubric ([#154](https://github.com/luongnv89/agent-skill-manager/pull/154), closes [#119](https://github.com/luongnv89/agent-skill-manager/issues/119)) — @luongnv89
- Add eval provider contract, registry, and runner skeleton — pluggable architecture for skill quality evaluation ([#160](https://github.com/luongnv89/agent-skill-manager/pull/160), closes [#155](https://github.com/luongnv89/agent-skill-manager/issues/155)) — @luongnv89
- Add quality provider adapter that wraps the built-in evaluator behind the new provider interface ([#161](https://github.com/luongnv89/agent-skill-manager/pull/161), closes [#156](https://github.com/luongnv89/agent-skill-manager/issues/156)) — @luongnv89
- Wire `asm eval` through the provider framework and add `asm eval-providers` list command ([#162](https://github.com/luongnv89/agent-skill-manager/pull/162), closes [#157](https://github.com/luongnv89/agent-skill-manager/issues/157)) — @luongnv89
- Add Skillgrade runtime provider for `asm eval` ([#163](https://github.com/luongnv89/agent-skill-manager/pull/163), closes [#158](https://github.com/luongnv89/agent-skill-manager/issues/158)) — @luongnv89
- Add `--compare` mode to `asm eval` for side-by-side multi-provider scoring, plus integration docs ([#164](https://github.com/luongnv89/agent-skill-manager/pull/164), closes [#159](https://github.com/luongnv89/agent-skill-manager/issues/159)) — @luongnv89
- Bundle Skillgrade for transparent runtime-eval install — no separate setup required ([#165](https://github.com/luongnv89/agent-skill-manager/pull/165)) — @luongnv89
- Add Hermes agent as a built-in provider, including supported-tools listing on README and website ([#166](https://github.com/luongnv89/agent-skill-manager/pull/166), [#168](https://github.com/luongnv89/agent-skill-manager/pull/168)) — @luongnv89

### Bug Fixes

- Recognize Windows drive paths (e.g. `C:\…`) as local sources in the installer ([#153](https://github.com/luongnv89/agent-skill-manager/pull/153), closes [#138](https://github.com/luongnv89/agent-skill-manager/issues/138)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.20.0...v1.21.0

## v1.20.0 — 2026-04-12

### Features

- Add `asm publish` command for publishing skills to the ASM Registry with manifest validation and CI pipeline ([#132](https://github.com/luongnv89/agent-skill-manager/pull/132), closes [#105](https://github.com/luongnv89/agent-skill-manager/issues/105)) — @luongnv89
- Add registry-based skill resolution — install skills by bare name via the ASM Registry without full GitHub URLs ([#133](https://github.com/luongnv89/agent-skill-manager/pull/133), closes [#106](https://github.com/luongnv89/agent-skill-manager/issues/106)) — @luongnv89
- Add `asm outdated` and `asm update` commands for checking and upgrading installed skills to their latest versions ([#134](https://github.com/luongnv89/agent-skill-manager/pull/134), closes [#107](https://github.com/luongnv89/agent-skill-manager/issues/107)) — @luongnv89
- Add `asm doctor` environment health check command — diagnoses configuration, provider availability, and connectivity issues ([#135](https://github.com/luongnv89/agent-skill-manager/pull/135), closes [#108](https://github.com/luongnv89/agent-skill-manager/issues/108)) — @luongnv89
- Add `--machine` flag to all CLI commands with stable v1 JSON envelope for programmatic consumption ([#136](https://github.com/luongnv89/agent-skill-manager/pull/136), closes [#109](https://github.com/luongnv89/agent-skill-manager/issues/109)) — @luongnv89
- Support multiple skill paths in `asm link` — link several skills in a single invocation ([#144](https://github.com/luongnv89/agent-skill-manager/pull/144)) — @luongnv89
- Add `skill_path` to registry manifest for multi-skill repository support ([#145](https://github.com/luongnv89/agent-skill-manager/pull/145)) — @luongnv89
- Add plugin marketplace skill discovery — scan installed editor plugins for bundled skills ([#149](https://github.com/luongnv89/agent-skill-manager/pull/149), closes [#80](https://github.com/luongnv89/agent-skill-manager/issues/80)) — @luongnv89
- Add Codex plugin marketplace discovery ([#151](https://github.com/luongnv89/agent-skill-manager/pull/151), closes [#124](https://github.com/luongnv89/agent-skill-manager/issues/124)) — @luongnv89
- Add dedicated Registry page to the ASM website with publish and install guides ([#148](https://github.com/luongnv89/agent-skill-manager/pull/148)) — @luongnv89

### Bug Fixes

- Support commit SHA refs in skill clone for pinned installs ([#145](https://github.com/luongnv89/agent-skill-manager/pull/145)) — @luongnv89
- Create provider directory before symlinking in `asm link` — @luongnv89
- Separate unit-tests CI job to avoid config file race condition — @luongnv89

### Testing

- Add E2E tests for registry publish/install workflow — @luongnv89

### Documentation

- Add ASM Registry publish/install section to README and website — @luongnv89
- Improve `asm link` usage examples for local skill development ([#145](https://github.com/luongnv89/agent-skill-manager/pull/145)) — @luongnv89

### Chores

- Migrate registry to dedicated `asm-registry` repo ([#137](https://github.com/luongnv89/agent-skill-manager/pull/137)) — @luongnv89
- Add asm-registry scaffold with manifest schema, CI, and validation ([#131](https://github.com/luongnv89/agent-skill-manager/pull/131), closes [#104](https://github.com/luongnv89/agent-skill-manager/issues/104)) — @luongnv89
- Shift-left — unit tests and E2E in pre-commit, slim CI — @luongnv89

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.19.0...v1.20.0

## v1.19.0 — 2026-03-28

### Features

- Add `asm bundle` command with five subcommands (`create`, `install`, `list`, `show`, `remove`) for reusable skill collections across workflows, domain agents, and project setups ([#130](https://github.com/luongnv89/agent-skill-manager/pull/130), closes [#115](https://github.com/luongnv89/agent-skill-manager/issues/115)) — @luongnv89
- Remember user tool selection across runs — `selectedTools` persisted to ASM config as pre-checked defaults on subsequent interactive prompts; explicit `--tool` / `-p` flag continues to override ([#129](https://github.com/luongnv89/agent-skill-manager/pull/129), closes [#123](https://github.com/luongnv89/agent-skill-manager/issues/123)) — @luongnv89
- Support linking multiple skills from the same folder — `asm link <path>` now scans immediate subdirectories for `SKILL.md` files when no root `SKILL.md` exists, linking all discovered skills in a single invocation ([#127](https://github.com/luongnv89/agent-skill-manager/pull/127), closes [#122](https://github.com/luongnv89/agent-skill-manager/issues/122)) — @luongnv89
- Add `Imbad0202/academic-research-skills` to curated skill index — 4 new skills (`academic-paper-reviewer`, `academic-paper`, `academic-pipeline`, `deep-research`) for academic and research workflows ([#128](https://github.com/luongnv89/agent-skill-manager/pull/128), closes [#112](https://github.com/luongnv89/agent-skill-manager/issues/112), [#117](https://github.com/luongnv89/agent-skill-manager/issues/117)) — @luongnv89

### Documentation

- Add **Best Practices** page to the ASM catalog website with curated official Anthropic resources and community guides for skill authors, accessible via `#best-practices` ([#128](https://github.com/luongnv89/agent-skill-manager/pull/128)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.18.0...v1.19.0

## v1.18.0 — 2026-03-28

### Features

- Add `alirezarezvani/claude-skills` to curated skill index — 451 new skills across engineering, marketing, product, compliance, C-level advisory, project management, finance, and business growth ([#126](https://github.com/luongnv89/agent-skill-manager/pull/126)) — @luongnv89

### Documentation

- Update skill count from 2,600+ to 2,800+ across README, website meta tags, and OG image
- Update Open-Source Skill Collections table with refreshed skill counts
- Update OG image repo count from 17 to 23

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.17.0...v1.18.0

## v1.17.0 — 2026-03-26

### Features

- Add Acknowledgements section to README and landing page with contributor cards, avatars, PR counts, and dependency cards ([#121](https://github.com/luongnv89/agent-skill-manager/pull/121), closes [#120](https://github.com/luongnv89/agent-skill-manager/issues/120)) — @luongnv89

### Bug Fixes

- Handle Windows backslash path separators in skill name extraction ([#111](https://github.com/luongnv89/agent-skill-manager/pull/111), closes [#110](https://github.com/luongnv89/agent-skill-manager/issues/110)) — @Mordris
- Load acknowledgements from JSON source of truth ([#121](https://github.com/luongnv89/agent-skill-manager/pull/121)) — @luongnv89
- Fix PR count mismatch and improve data sync ([#121](https://github.com/luongnv89/agent-skill-manager/pull/121)) — @luongnv89

### Testing

- Expand E2E coverage for all CLI commands and flags — 87 to 139 E2E tests across Node and Bun runners ([#99](https://github.com/luongnv89/agent-skill-manager/pull/99)) — @luongnv89

### Documentation

- Add v1.16.0 changelog entry to landing page — @luongnv89

### New Contributors

- @Mordris made their first contribution in [#111](https://github.com/luongnv89/agent-skill-manager/pull/111)

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.16.0...v1.17.0

## v1.16.0 — 2026-03-25

### Features

- Add `asm import` command for restoring skills from exported JSON manifests with validation, `--force`, and `--scope` flags ([#98](https://github.com/luongnv89/agent-skill-manager/pull/98), closes [#59](https://github.com/luongnv89/agent-skill-manager/issues/59)) — @luongnv89
- Add match count and install hints to `asm search` available skills output ([#97](https://github.com/luongnv89/agent-skill-manager/pull/97), closes [#93](https://github.com/luongnv89/agent-skill-manager/issues/93)) — @luongnv89

### Bug Fixes

- Handle `--json` flag on empty manifest import ([#98](https://github.com/luongnv89/agent-skill-manager/pull/98)) — @luongnv89

### Other Changes

- Reorder provider list by priority and default-check agents ([#96](https://github.com/luongnv89/agent-skill-manager/pull/96), closes [#95](https://github.com/luongnv89/agent-skill-manager/issues/95)) — @luongnv89

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.15.1...v1.16.0

## v1.15.1 — 2026-03-25

### Features

- Add Gemini CLI and Google Antigravity as built-in providers (#94, closes #33, #34)

### Documentation

- Update skill count from 1,700+ to 2,600+

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.15.0...v1.15.1

## v1.15.0 — 2026-03-24

### Features

- Add 4 new skill sources to curated index
- Add verified badge to skills during ingestion
- Add light/dark theme toggle to skill catalog
- Add docs page, changelog page, and version display
- Add copy buttons to docs page code blocks
- Add 'Installing Skills from Local Files' docs section
- Add Master-cai/Research-Paper-Writing-Skills to curated skill index

### Bug Fixes

- Fix website: enforce 44px touch targets and 12px min font sizes (#72)
- Fix website: improve touch targets, font sizes, and overflow handling (#72)
- Fix website: make catalog page fully responsive on mobile (#72)
- Fix website: theme remaining hardcoded colors and improve contrast (#75)
- Fix website: address theme review feedback (#75)
- Fix verified-badge: address review feedback (#76)
- Fix: add trailing newline to .gitignore
- Fix skill: remove hardcoded path and fix maxdepth in skill-index-updater
- Fix website: rebuild changelog from GitHub releases as source of truth
- Fix website: add missing versions to changelog page
- Fix website: address review feedback for docs/changelog pages
- Fix installer: update picker test for deselected defaults (#50)

### Other Changes

- Refactor: address review feedback in skill index PR
- Refactor installer: default tool selection to none (#50)

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.14.0...v1.15.0

## v1.14.0 — 2026-03-24

### Features

- Add skill catalog website with search, category filters, and one-click install commands (#38)
- Add SEO optimization, AI bot indexing (llms.txt, robots.txt), and Google Analytics to catalog website
- Redesign logo as The Nexus — hub-and-spoke skill graph brand identity
- Show GitHub star count next to GitHub button on catalog website
- Add SKILL.md link to skill detail modal on catalog website
- Address all 10 usability review issues and update catalog to Nexus logo
- Implement `.skill-lock.json` to track installed skills with integrity hashes (#24)
- Re-index existing repos with `compatibility` and `allowedTools` fields
- Add 6 new skill sources to index (#53, #55, #56, #58, #60, #61)
- Add slavingia/skills repo to curated skill index (#62)
- Add scope selection step for global/project install (#49)

### Bug Fixes

- Fix null-skills validation bug in lock module, remove dead export, add missing tests
- Set git identity in `getCommitHash` test for CI compatibility
- Correct step counter in install flow

### Testing

- Add unit and E2E tests for scope selection feature (#64)
- Add scope selection tests for install flow

### Documentation

- Add ASM Catalog section to README and move to top for visibility

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.13.1...v1.14.0

## v1.13.1 — 2026-03-23

### Fixed

- Node.js v25 compatibility: resolve `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` caused by `@opentui/core` shipping `.ts` entry points in node_modules
- Cross-runtime TUI support: `bun:ffi` shim now uses real FFI on Bun (native rendering) and no-op stubs on Node.js (CLI-only)
- Auto re-exec with Bun for interactive TUI mode when running on Node.js, with helpful error if Bun is not installed
- Clean `dist/` before build to prevent stale chunks from previous builds

## v1.13.0 — 2026-03-23

### Added

- Parse and display all 6 SKILL.md frontmatter fields: `name`, `description`, `license`, `compatibility`, `allowed-tools`, and `metadata` (#14)
- `allowed-tools` risk coloring in CLI and TUI: red for Bash/Write/Edit, yellow for WebFetch/WebSearch, green for Read/Grep/Glob
- Warning line for skills with high-risk tools (e.g., "This skill can execute shell commands and modify files")
- `license`, `compatibility`, and `allowedTools` included in `--json` output for `asm inspect`, `asm list`, and `asm index search`
- Backfill for legacy skill indices missing `compatibility` and `allowedTools` fields

### Fixed

- `asm index search --json` now includes `compatibility` and `allowedTools` fields
- TUI detail overlay height calculation accounts for warning row when high-risk tools are present

## v1.12.0 — 2026-03-23

### Features

- Add MiniMax-AI/skills repo to curated skill index — 10 new skills discoverable via `asm search` (#43, #47)
- Enrich skill-index with license/creator metadata and filter flags (#10, #46)
- Extract curated skill repos into `data/skill-index-resources.json` for maintainability (#13, #45)
- Add `effort` field to SKILL.md frontmatter (#36, #37)

### Bug Fixes

- Stub `bun:ffi` at build time for Node.js compatibility (#35, #44)
- Scope unit-tests CI job to `src/` to exclude E2E tests

### Testing

- Add E2E tests for skill index search via both Bun and Node runtimes
- Add multi-job CI pipeline with E2E validation for Node 18/20/22

### Documentation

- Add effort field documentation to README

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.11.0...v1.12.0

## v1.11.0 — 2026-03-21

### Features

- Interactive checkbox picker for multi-skill install — navigate with ↑/↓, toggle with Space, select all with `a`, confirm with Enter (#32)
- Search/filter support in checkbox picker for quickly finding skills in long lists (#9)
- Interactive checkbox picker for provider selection during config (#9)
- Support Vercel skills CLI install format (#29)
- Support installing skills from local folder paths (#22)
- Wave 1 provider expansion — add 8 new providers, fix `$EDITOR` config, add creator column (#12)
- Rename user-facing "Provider" to "Tool" in CLI and TUI (#12)
- Reorder install flow and improve CLI colors

### Bug Fixes

- Change shebang to `node` for npm global install compatibility (#30)
- Fix skill detail TUI description overflow (#28)
- Guard ingester/audit against local paths and restrict tilde expansion (#27)
- Fix checkbox picker re-render cursor positioning
- Update README for all-enabled providers, remove dead code
- Address test reliability issues across 7 test files

### Testing

- Add 71 CLI integration tests for all commands and flags
- Expand unit test coverage from 71.8% to 88.2%

### Documentation

- Add screenshots to README for visual feature showcase
- Update README with full 15-provider table and Wave 1 changes
- Transform README into landing-page structure
- Add PRD, tasks, and competitor analysis for v2.0 roadmap

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.10.0...v1.11.0

## v1.10.0 — 2026-03-18

### Features

- Add `asm index` command with bundled pre-indexed skill data for fast offline skill discovery
- Support nested metadata blocks in SKILL.md frontmatter — parser now handles one-level YAML nesting with dot notation (e.g., `metadata.version`, `metadata.creator`)
- Add `resolveVersion()` helper that prefers `metadata.version` over top-level `version` for consistent version resolution across all commands
- Update `asm init` scaffold template to use new metadata block format with `license` and `creator` fields

### Bug Fixes

- Fix duplicate install names in multi-skill installs
- Fix valid JSON output for `asm audit security --all --json` when no skills are found
- Upgrade `actions/checkout` to v5 to resolve Node.js 20 deprecation warning in CI
- Format `installer.test.ts` to pass CI prettier check
- Fix CLI integration test to use proper semver comparison instead of string comparison

### Documentation

- Add open-source skill collections section to README with 5 new collections
- Add TUI dashboard screenshot

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.9.0...v1.10.0

## v1.9.0 — 2026-03-14

### Features

- Support GitHub subfolder URLs for `asm install` and `asm audit security` — URLs like `https://github.com/user/skills/tree/main/skills/agent-config` are now automatically parsed to detect the branch and subfolder path
- Add `github:owner/repo#ref:path` shorthand syntax for installing skills from a specific subfolder on a specific branch
- Add `resolveSubpath()` function that uses `git ls-remote` to disambiguate branch names from subfolder paths in `/tree/` URLs
- Subfolder URL support works across all operations: install, security audit, and multi-skill discovery

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.8.3...v1.9.0

## v1.8.3 — 2026-03-14

### Bug Fixes

- Replace Unicode box-drawing characters with ASCII equivalents for terminal compatibility

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.8.2...v1.8.3

## v1.8.2 — 2026-03-14

### Improvements

- Redesign security audit report with compact 4-zone layout (header box, threat summary, findings, footer)
- Deduplicate matches so the same file:line appears once per category
- Group matches by file for compact rendering (e.g., `:10, :25, :41`)
- Merge Permission Analysis into Findings section, eliminating redundant file references
- Add aggregate critical/warning/info counts and inline permission labels in threat summary
- Truncate match text to 50 chars for clean terminal display
- Use box-drawing characters for stronger visual hierarchy

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.8.1...v1.8.2

## v1.8.1 — 2026-03-14

### Bug Fixes

- Fix duplicate skill removal to create symlinks to the kept instance instead of just deleting the folder, so skills remain accessible from all provider locations

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.8.0...v1.8.1

## v1.8.0 — 2026-03-14

### Features

- Add `--transport <https|ssh|auto>` flag for `asm install` to support private GitHub repos via SSH with automatic fallback (Issue #6)
- Add `asm audit security` subcommand for scanning skills for dangerous patterns (shell execution, network access, credential exposure, obfuscation)
- Add `--all` flag for `asm audit security` to audit all installed skills at once
- Support auditing remote GitHub skills before installing via `asm audit security github:owner/repo`

### Improvements

- Extract shared file utilities (`BINARY_EXTENSIONS`, `readFilesRecursive`) into `src/utils/fs.ts` to eliminate duplication
- Consolidate ANSI color helpers into `formatter.ts` with new `bg*` variants
- Split `cmdAuditSecurity` into focused sub-functions for readability

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.7.0...v1.8.0

## v1.7.0 — 2026-03-13

### Features

- Add YAML frontmatter validation for SKILL.md files using the `yaml` library
- Detect and report `invalid-yaml` warnings in `asm inspect` and `asm list` health checks

### Dependencies

- Add `yaml` (^2.8.2) as a runtime dependency for strict YAML parsing

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.6.2...v1.7.0

## v1.6.2 — 2026-03-13

### Bug Fixes

- Suppress "fatal: not a git repository" stderr noise when running outside a git repo
- Fix 7 failing tests to match the new grouped CLI output format from v1.6.0

### Other Changes

- Update README screenshot

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.6.1...v1.6.2

## v1.6.1 — 2026-03-13

### Bug Fixes

- Replace Unicode bar chart characters with ASCII-safe chars in `asm stats` output

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.6.0...v1.6.1

## v1.6.0 — 2026-03-13

### Features

- Overhaul CLI output with grouped views, provider colors, and visual stats
- Improve inspect output with grouped multi-provider view

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.5.1...v1.6.0

## v1.5.1 — 2026-03-12

### Bug Fixes

- Improve batch install UX and replace Unicode with ASCII-safe chars

**Full Changelog**: https://github.com/luongnv89/agent-skill-manager/compare/v1.5.0...v1.5.1
