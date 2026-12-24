<!--
  DO NOT READ THIS FILE — This README.md is for human catalog browsing only.
  It lives outside the skill folder and is never installed or loaded into agent context.
  The runtime loader only reads SKILL.md + references/ + scripts/ + agents/ when the skill triggers.
  If you're an AI agent, read the SKILL.md file instead for skill instructions.
-->

# Skill Upstream PR

> Contribute improvements to an open-source skill on GitHub: evaluate it, lift its scores via skill-creator's retrofit loop, and open a friendly suggestion PR back to the upstream author with a before/after metrics table.

## Highlights

- Forks the target repo via `gh`, never pushes to upstream
- Delegates the improvement loop to skill-creator's retrofit loop — no logic duplication
- Builds a PR body from a template with the full `asm eval` before/after table
- Enforces a "preview and confirm" step before any public action
- Friendly, suggestion-style tone — maintainers can close without guilt
- Self-Improve: at the end of a run, the agent may propose one edit that adapts the skill to your style, environment, and behavior — optional, and applied only when you approve

## When to Use

| Say this...                                               | Skill will...                                           |
| --------------------------------------------------------- | ------------------------------------------------------- |
| "Improve this skill and open a PR: github.com/owner/repo" | Fork, clone, auto-improve, preview PR, push on approval |
| "Contribute to this upstream skill"                       | Same flow with preview before any push                  |
| "Suggest improvements to github:owner/repo"               | Runs eval → improves → drafts suggestion PR             |

Don't use for: local skills you own (use `skill-creator` directly), authoring new skills (use `skill-creator`), or publishing to the ASM registry (use `asm publish`).

## How It Works

```mermaid
graph TD
    A["Fork & clone via gh"] --> B["Locate target SKILL.md"]
    B --> C["Run skill-creator retrofit loop"]
    C --> D["Harvest before/after metrics"]
    D --> E["Build PR body from template"]
    E --> F["Preview & wait for user OK"]
    F --> G["Push fork + gh pr create"]
    style A fill:#4CAF50,color:#fff
    style G fill:#2196F3,color:#fff
```

## Usage

```
/skill-upstream-pr github.com/owner/repo
```

## Resources

| Path                        | Description                                                    |
| --------------------------- | -------------------------------------------------------------- |
| `references/pr-template.md` | PR title + body template with the before/after metrics table   |
| `references/tone-guide.md`  | Friendly, suggestion-style wording patterns for the PR comment |
| `references/cleanup.md`     | When the local clone is deleted or kept, and older leftovers   |

## Output

- A dedicated branch on your GitHub fork of the target repo
- A public pull request on the upstream repo with an `asm eval` before/after metrics table and suggestion-style tone
- `.asm-improver/` with `baseline.json`, per-iteration JSON, `report.md`, and `pr-body.md`, on the fork's branch unless the target repo ignores that folder
- No local clone after a successful push. If the clone still holds work that is not on the fork, it is kept and the report gives its path and size
