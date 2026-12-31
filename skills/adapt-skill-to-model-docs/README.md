<!--
  DO NOT READ THIS FILE — This README.md is for human catalog browsing only.
  It lives outside the skill folder and is never installed or loaded into agent context.
  The runtime loader only reads SKILL.md + references/ + scripts/ + agents/ when the skill triggers.
  If you're an AI agent, read the SKILL.md file instead for skill instructions.
-->

# Adapt Skill to Model

> Updates an existing skill for a specific AI model, using that vendor's current prompting guide, and explains every change.

## Highlights

- Reads the vendor's guide at run time, or the one you supply; bundled notes on six recent models are only a fallback
- Targets Anthropic's latest model when you name none
- Keeps business rules, limits, approval steps, exact commands and output formats
- Moves skills between agents: tool names, folders, frontmatter and invocation
- Says so and changes nothing when a skill already suits the model

## When to Use

| Say this...                                            | Skill will...                                             |
| ------------------------------------------------------ | --------------------------------------------------------- |
| "Update my invoice skill for the new Opus"             | Read the guide and write a new version, or say it is fine |
| "Convert this Claude Code skill to Codex with GPT-6.3" | Replace agent-specific parts and apply the model's guide  |
| "Here is the model's prompting guide, adapt my skill"  | Use your guide as the main source                         |
| "This skill got worse since we switched models"        | Find the lines that no longer fit                         |

## How It Works

```mermaid
graph TD
    A["Settle skill, model and agent"] --> B["Read the vendor's current guide"]
    B --> C["List what must be kept"]
    C --> D["Decide line by line"]
    D --> E["Write the new version"]
    E --> F["Compare old and new (compare_skills.py)"]
    F --> G["Report every change with its source"]
    style A fill:#4CAF50,color:#fff
    style G fill:#2196F3,color:#fff
```

## Usage

```
/adapt-skill-to-model <skill> [model] [guide URL or file]
```

## Resources

| Path                            | Description                                                      |
| ------------------------------- | ---------------------------------------------------------------- |
| `references/finding-guides.md`  | Where each vendor publishes its guides                           |
| `references/audit-patterns.md`  | Instruction types that go stale, and ones that only look stale   |
| `references/model-notes.md`     | Dated notes on recent models, used when a guide can't be fetched |
| `references/report-template.md` | Layout of the change report                                      |
| `scripts/compare_skills.py`     | Lists broken links and content that disappeared (stdlib Python)  |

## Running the Evals

The fixture skills in `evals/files/` are stored as `SKILL.md.fixture`, so that skill discovery does not list them. Before each run, copy the case folder to a new location, rename `SKILL.md.fixture` to `SKILL.md` in the copy, and give the run the copy's path. Leave the committed files unchanged.

## Output

A new skill folder and `ADAPTATION.md` beside it, with every change, its source, suggested model settings and open questions. The original is left untouched.
