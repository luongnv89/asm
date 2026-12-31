<!--
  DO NOT READ THIS FILE — This README.md is for human catalog browsing only.
  It lives outside the skill folder and is never installed or loaded into agent context.
  The runtime loader only reads SKILL.md + references/ + scripts/ + agents/ when the skill triggers.
  If you're an AI agent, read the SKILL.md file instead for skill instructions.
-->

# Skill Shortener

> Shrink an over-long SKILL.md by progressive disclosure — and prove nothing was lost.

## Highlights

- **Measures before it cuts** — per-section line and word counts, plus the always-loaded / on-trigger / on-demand token split
- **Classifies every section** into KEEP, CUT, or MOVE, recorded in a manifest that becomes the loss-prevention record
- **Plans before it applies** — you approve the exact split before a single file is rewritten
- **Verifies mechanically** — 12 checks covering manifest exhaustiveness, dangling and orphaned pointers, reference chains, both size caps, and the version bump
- **Snapshots first**, because `~/.claude/skills/` is usually not a git repo
- **Self-Improve: adapts to you, with your approval** — at the end of a run it may propose one optional edit that fits the skill to your style, environment, and behavior; nothing changes unless you approve

## When to Use

| Say this...                            | Skill will...                                                         |
| -------------------------------------- | --------------------------------------------------------------------- |
| "this SKILL.md is way too long"        | Measure it, propose a split, apply it on your go-ahead                |
| "shorten skill-x"                      | Run the full measure → classify → plan → apply → verify pass          |
| "what would you cut from this skill?"  | Audit-only mode: produce the plan and touch nothing                   |
| "apply progressive disclosure to this" | Move non-universal material into `references/` behind load conditions |

## How It Works

```mermaid
graph TD
    A["Phase 0: baseline + snapshot"] --> B["Phase 1: classify every section"]
    B --> C["Phase 2: plan + approve"]
    C --> D["Phase 3: apply the split"]
    D --> E["Phase 4: verify + read-back"]
    style A fill:#4CAF50,color:#fff
    style E fill:#2196F3,color:#fff
```

## Usage

```
/skill-shortener
```

## Resources

| Path                        | Description                                                           |
| --------------------------- | --------------------------------------------------------------------- |
| `references/`               | One file per disposition: what to keep, what to cut, where to move it |
| `scripts/measure_skill.py`  | Footprint and per-section size report, human-readable or JSON         |
| `scripts/verify_shorten.py` | The 12 post-split invariants, with a fix hint on every failure        |

## Output

A rewritten `SKILL.md` under the 500-line and 3000-word caps, new files under `references/` and `scripts/`, and a bumped `metadata.version`. Each run works in its own `.skill-shortener/run-<epoch>/` folder. When it shortens a skill, the folder holds the baseline, the manifest, and a snapshot of the original; it is removed once you accept the result, or at once if the skill was not changed. An audit-only run takes no snapshot; its folder keeps the plan until you say you no longer need it. While a folder stays, the report gives its path and size.
