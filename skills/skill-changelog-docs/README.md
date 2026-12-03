<!--
  DO NOT READ THIS FILE — This README.md is for human catalog browsing only.
  It lives outside the skill folder and is never installed or loaded into agent context.
  The runtime loader only reads SKILL.md + references/ + scripts/ + agents/ when the skill triggers.
  If you're an AI agent, read the SKILL.md file instead for skill instructions.
-->

# Skill Changelog

> Writes a skill's own CHANGELOG.md entry from its git diff every time its version is bumped.

## Highlights

- Builds the entry from the skill's git diff and commit subjects since the previous version, not from memory
- Keep a Changelog 1.1.0 format, newest first, in `<skill>-docs/CHANGELOG.md` beside the skill folder (or `meta/<skill>/CHANGELOG.md`), never inside the skill folder, which holds agent files only; a changelog left inside is moved there
- Offers once to backfill missing versions from git history, or backfills on request
- Stops or asks instead of guessing: shallow clones, unstaged or ambiguous renames; never writes a version twice
- Writes files only; never commits
- Self-Improve: at the end of a run, the agent may propose one edit that adapts the skill to your style, environment, and behavior — optional, and applied only when you approve

## When to Use

| Say this...                                     | Skill will...                                      |
| ----------------------------------------------- | -------------------------------------------------- |
| (automatic, right after a skill's version bump) | Write the entry for the bumped version             |
| "/skill-changelog skills/my-skill"              | Write the entry for that skill's current version   |
| "write the changelog entry for this skill"      | Find the bumped skill and write its entry          |
| "/skill-changelog skills/x --backfill"          | Reconstruct every missing version's entry from git |

## How It Works

```mermaid
graph TD
    A["Select bumped skills"] --> B["Read version state (skill_versions.py state)"]
    B --> C["Collect the diff and commits since the previous version"]
    C --> D["Write the Keep a Changelog entry"]
    D --> E["Validate (skill_versions.py check)"]
    E --> F["Offer backfill once, then report"]
    style A fill:#4CAF50,color:#fff
    style F fill:#2196F3,color:#fff
```

## Usage

```
/skill-changelog [<skill-dir>...] [--backfill]
```

## Resources

| Path                         | Description                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------- |
| `references/entry-format.md` | Header, entry template, diff-to-section mapping, bullet rules                   |
| `references/backfill.md`     | Reconstructing earlier entries from git history                                 |
| `references/edge-cases.md`   | Expected result for renames, double bumps, shallow clones and other edge inputs |
| `scripts/skill_versions.py`  | `state`, `history` and `check` subcommands (stdlib Python, JSON output)         |

## Output

An updated (or new) `<skill>-docs/CHANGELOG.md`, left uncommitted, and a short report: result, range, sections written, the check result, and what was inferred.
