# Category Playbook (Gate 2)

Per-category fix patterns for the asm-eval scoring used in **Gate 2 of the skill standard** (`skill-standard.md`), worked in `retrofit-loop.md` Phase 3. Each section lists what the evaluator rewards, common failure modes, and concrete edits that move the score up.

For Gate 1 (`quick_validate.py`, frontmatter audit, ≤500-line body, AI-skip README, etc.), see `skill-standard.md`. **Always clear Gate 1 before working on Gate 2** — a Gate 1 failure blocks publish regardless of asm-eval score.

All scoring rules below mirror the asm-eval scorers in the ASM repo: `src/evaluator-scorers.ts` (structure, description, prompt-engineering, context-efficiency), `src/evaluator-scorers-policy.ts` (safety, testability, license, naming), and `src/evaluator-pii-lint.ts` (pii, script-lint). Gate 2's `min(categories) >= 8` applies to all ten. Numbers change when the evaluator evolves — re-read those files if scores behave unexpectedly.

## 1. Structure & completeness (`structure`)

**What it rewards (10 pts):**

- YAML frontmatter block present (2 pts)
- `name` and `description` filled (3 pts)
- `version` (top-level or `metadata.version`) set and not default `0.0.0` (1 pt)
- `author` (or `metadata.author`; `creator` accepted as legacy alias) present (1 pt)
- `license` present (1 pt)
- Body has >=20 chars of content (1 pt)
- Body has at least one markdown heading (1 pt)

**Fix patterns:**

- Missing frontmatter fields: run `asm eval --fix` first — it adds `version` (`0.1.0`) and `author` (from `git config user.name`) automatically. Note that --fix writes them at the top level; Phase 1 normalization moves them under `metadata:`.
- Missing `license`: add `license: MIT` (or whatever the repo uses)
- Empty body: write at least a `## When to Use` section
- No headings: add `## Instructions`, `## Prerequisites`, `## Example` as appropriate

## 2. Description quality (`description`)

**What it rewards (10 pts):**

- Length between 8 and 40 words (4 pts)
- Starts with an action verb (see `ACTION_VERBS` in `src/evaluator-scorers.ts`) (3 pts)
- Contains a trigger phrase: "use when", "when", "for", "before", "after", "during", "trigger" (3 pts)

**Fix patterns:**

- Too short (<8 words): rewrite to name the action AND the trigger
- Too long (>40 words by asm-eval, but Gate 1 also caps at 250 chars target / 1024 hard): trim hedge words and collapse synonyms first; move detail to the body
- Doesn't start with a verb: rewrite so the first word is an imperative. Good first words: `Analyze`, `Audit`, `Build`, `Check`, `Create`, `Debug`, `Deploy`, `Evaluate`, `Find`, `Fix`, `Generate`, `Improve`, `Index`, `Install`, `Migrate`, `Optimize`, `Plan`, `Publish`, `Refactor`, `Remove`, `Review`, `Run`, `Scan`, `Search`, `Summarize`, `Sync`, `Test`, `Update`, `Validate`, `Verify`, `Write`
- No trigger phrase: append `Use when...` or `...for <situation>` to the description
- **No negative-trigger clause (Gate 1 finding via `quick_validate.py` warning)**: append `Don't use for X, Y, Z.` naming 2–3 adjacent domains. Example: a Tailwind skill should say "Don't use for Vue, Svelte, vanilla CSS, or plain HTML projects."

**Example rewrite:**

- Before: `A minimal test skill that greets the user and demonstrates the ASM publish workflow.`
- After: `Generate a personalized greeting. Use when testing the ASM publish workflow or demoing skill scaffolding.`

## 3. Prompt engineering (`prompt-engineering`)

**What it rewards (10 pts):**

- Progressive disclosure cues: "when to use", "quick start", "overview", "instructions", "steps", "workflow", "phases" (3 pts if >=2, 1 pt if 1)
- Uses lists or numbered steps (2 pts)
- Has code block AND mentions "example" (2 pts if both, 1 pt if one)
- Imperative voice cues: `Do`, `Use`, `Run`, `Call`, `Check`, `Validate`, `Return`, `Emit`, `Write`, `Read`, `Ask`, `Confirm`, `Avoid`, `Never`, `Always` — at least 3 occurrences (2 pts for >=3, 1 pt for 1-2)
- Body length between 80 and 3000 words (1 pt); the finding calls 120–1500 words the healthy range, the same bounds as `context-efficiency`

**Fix patterns:**

- Missing section structure: add `## When to Use` and `## Instructions` headings
- No lists: use numbered steps where order matters and lists or tables for reference data (checklists, options); keep judgment guidance in prose with its reason
- No examples: add `## Example` section with a fenced code block (`bash ... ` or similar)
- Passive voice: rewrite to imperative. "The user might want to run..." becomes "Run..."
- Apply `human-review-audit.md` → _Write controlled instructions_ when rewriting: one action, stable terms, explicit conditions, and observable checks.
- Body too short (<80 words): expand — underspecified skills give the agent too much freedom
- Body too long (>3000 words): split into `references/*.md` files and link

## 4. Context efficiency (`context-efficiency`)

**What it rewards (10 pts):**

- Body length: 4 pts from 120 to 1500 words, then falling linearly to 0 at 4500 (`4 × (4500 − words) / 3000`, unrounded; the category total is rounded once); 60–119 words earn 2, under 60 or over 4500 earn 0. The finding reports the margin, e.g. `Body is 3,200 words (1,700 over the 1,500 ideal; length score 1.7/4, 0 at 4,500).`
- References external files: "reference", "references", "see", "template", "templates", "script", "scripts", "helper", "helpers", "link" — at least 2 mentions (3 pts for >=2, 1 pt for 1)
- No code blocks longer than 60 lines (2 pts)
- Mentions "token", "budget", or "context window" (1 pt)

**Fix patterns:**

- Body too long: move large sections (>80 lines) into `references/<topic>.md`, replace with `See references/<topic>.md for...`
- No reference links: add phrases like `See references/examples.md` or `Run scripts/foo.sh`
- Code block >60 lines: save to `scripts/<name>.sh` or `templates/<name>.md`, link from SKILL.md
- Miss the token-bonus: if the skill makes a real context-cost choice (what to load, what to delegate), state it in one sentence that names the context budget rather than adding a keyword-only sentence (see the anti-pattern note under Testability). With every other point earned, a body over 2625 words needs this point to reach 8, and over 3375 words it cannot reach 8 even with it; moving detail into `references/` is the alternative

## 5. Safety & guardrails (`safety`)

**What it rewards (10 pts):**

- Safety keywords: "confirm", "error", "fail", "caution", "warning", "prerequisite", "requires", "rollback", "dry-run", "safety", "validate", "check", "backup" — at least 4 (4 pts), 2-3 (2 pts), 1 (1 pt)
- Destructive action paired with confirmation/dry-run/backup (3 pts if both mentioned, 1.5 pts if no destructive actions)
- Prerequisites section (3 pts for any of: "prerequisite", "require", "depend")

**Fix patterns:**

- Add `## Prerequisites` listing tools, creds, env state
- Mention error-handling: "If X fails, do Y"
- Pair any destructive command with a confirmation or dry-run: "Run `rm -rf X` only after `--dry-run` confirms the path is correct"
- Add a "Validate" or "Check" step before committing

## 6. Testability (`testability`)

**What it rewards (10 pts):**

- Testability keywords: "acceptance criteria", "expected output", "expected result", "edge case", "test", "verify", "assert", "example input", "example output", "given", "then" — 4+ (5 pts), 2-3 (3 pts), 1 (1 pt)
- Describes expected output/result (3 pts for "expected output/result/response")
- Mentions edge cases, gotchas, pitfalls, limitations (2 pts)

**Fix patterns:**

- Add `## Acceptance Criteria` with a checklist of verifiable outputs
- Include an `Expected output:` code block under the main example
- Add `## Edge Cases` listing inputs the skill rejects or handles specially
- Use "verify" / "assert" / "check" in the instructions
- Add the four understanding criteria from `human-review-audit.md` to evaluation guidance. Distinguish instruction inspection from executed tests and actual human feedback; asm keyword scores do not measure understanding.

**Anti-pattern to avoid:** do not pad the body with "acceptance criteria" filler just to hit the keyword. Write real, testable statements — "produces a JSON report with `overallScore`", "exits 0 on success", "creates `.asm-improver/report.md`".

## 7. Naming & conventions (`naming`)

**What it rewards (10 pts):**

- `name` is lowercase kebab-case, <=40 chars (4 pts)
- Body headings use action/imperative labels: `## When to Use`, `## Instructions`, `## Examples`, `## Steps`, `## Acceptance Criteria`, etc. (3 pts if >=50% of headings match, 1 pt otherwise)
- Description has no TODO/FIXME/double-space/stray `??` (2 pts)
- Bonus: directory basename matches frontmatter `name` (+1 pt)

**Fix patterns:**

- Rename directory to match `name` (or vice versa)
- `name: foo_bar` → `name: foo-bar` (kebab-case)
- `## About this skill` → `## When to Use`
- `## Details` → `## Instructions`
- `## Notes` → `## Edge Cases` or `## Prerequisites`
- Strip TODO/FIXME comments from the description field

## 8. License (`license`)

**What it rewards (10 pts):** a frontmatter `license` that is a recognised SPDX identifier or expression scores 10 with a LICENSE file (at the skill root or inherited from the enclosing repo), 5 without. A private licence scores 10 with a LICENSE file, 8 without. An unrecognised value, or a LICENSE file at the skill root with no frontmatter `license`, scores 2. An inherited repo LICENSE with no frontmatter `license`, or nothing at all, scores 0.

**Fix pattern:** add `license: MIT` (or the repo's SPDX id) to frontmatter and keep a LICENSE file at the skill root or repo root.

## Tradeoff awareness

Fixes in one category can regress another. The common collisions:

| Fix applied                           | Possible regression                                  |
| ------------------------------------- | ---------------------------------------------------- |
| Add big "Acceptance Criteria" section | `context-efficiency` slopes down past 1500 words     |
| Add long example code                 | `context-efficiency` drops for code blocks >60 lines |
| Shorten description to fix length     | `description` regresses if trigger or verb lost      |
| Split body into references            | `prompt-engineering` drops if word count <80         |

When in doubt, prefer **linking to `references/*.md`** over inlining. The evaluator rewards reference mentions in `context-efficiency`; the costs are `context-efficiency`, which drops from 4 to 2 points if the body falls under 120 words (0 under 60), and `prompt-engineering`, which loses 1 point under 80 words (table above).

## Re-eval checklist

After every edit, check **both gates**:

1. Run `PYTHONDONTWRITEBYTECODE=1 "$PY" "$QV" "$SKILL_PATH"` — must exit 0 with no warnings. Re-check the manual Gate 1 requirements, including the five target checks in `human-review-audit.md`; the script alone cannot clear Gate 1
2. Run `asm eval "$SKILL_PATH" --json | jq '{overallScore, minCategory: ([.categories[].score] | min), categories: [.categories[] | {id, score}]}'` (or read the full JSON) — Gate 2 scoring. For a pass/fail exit code, run `asm eval "$SKILL_PATH" --min-score 86 --min-category 8`
3. Compare each category against the previous iteration
4. If anything regressed in either gate, revert that specific edit and try a different pattern from this playbook
5. If both Gate 1 is clean AND the 85/8 floor is cleared on Gate 2, stop — do not over-optimize
