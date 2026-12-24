# Frontmatter Rules

Mandatory rules for `metadata.version`, YAML safety, and the frontmatter audit that runs on every review.

## Version Management

Every skill must have a `metadata.version` field in its YAML frontmatter using semantic versioning (`MAJOR.MINOR.PATCH`). This version tracks the evolution of the skill itself — it tells users and tooling which iteration they're running.

**When creating a new skill**, set `metadata.version: 1.0.0` in the frontmatter:

```yaml
---
name: my-skill
description: ...
metadata:
  version: 1.0.0
---
```

**When updating or modifying an existing skill**, always bump the version before saving. Read the current version from the frontmatter and increment it:

- **Patch** (`x.y.Z`): Bug fixes, typo corrections, minor wording tweaks that don't change behavior
- **Minor** (`x.Y.0`): New capabilities, added sections, new subagents, expanded trigger phrases
- **Major** (`X.0.0`): Breaking changes to the skill's workflow, output format changes, restructured architecture

If the frontmatter has no `metadata.version` field, add one starting at `1.0.0`.

This applies every time you write or edit a SKILL.md — whether creating from scratch, improving after eval feedback, optimizing the description, or any other modification. The version bump is part of the edit, not a separate step.

## YAML Frontmatter Safety

YAML is surprisingly easy to break. An unquoted value containing a colon (`:`) causes many parsers to treat the rest of the line as a new mapping, silently producing wrong output or a hard parse error.

**Rule: quote every frontmatter string that contains any of these characters: `:`, `#`, `{`, `}`, `[`, `]`, `,`, `&`, `*`, `?`, `|`, `-`, `<`, `>`, `=`, `!`, `%`, `@`, `` ` ``.**

In practice, the safest approach is to quote all multi-word string values in frontmatter by default — it costs nothing and prevents the whole class of bugs.

```yaml
# BROKEN — the : after "workflow" starts a new mapping in strict parsers
description: Follows a 5-step workflow: Analyze -> Design -> Plan -> Execute -> Summarize.

# FIXED
description: "Follows a 5-step workflow: Analyze -> Design -> Plan -> Execute -> Summarize."
```

```yaml
# BROKEN — the : after "B+C" breaks strict parsers
architecture: subagent (Pattern B+C: Parallel Workers + Review Loop)

# FIXED
architecture: "subagent (Pattern B+C: Parallel Workers + Review Loop)"
```

When writing or editing any SKILL.md frontmatter, scan every value for colons and other special characters and wrap the value in double quotes if any are present. If the value itself contains double quotes, escape them with `\"`.

## Frontmatter Audit on Review/Evaluation

Whenever this skill is used to **review, evaluate, improve, or iterate on an existing skill** (not just author a new one), audit the target skill's YAML frontmatter as part of the review. Broken or outdated frontmatter is one of the most common defects in published skills, and it silently degrades triggering, validation, and catalog display — so reviewers should not let it slide.

**What to check on every review:**

- **Required fields present**: `name` and `description` exist and are non-empty strings.
- **`name` matches the parent directory** exactly (e.g., `skills/my-skill/SKILL.md` → `name: my-skill`). `scripts/quick_validate.py` does not compare the two, so check this by hand; `asm eval` awards its naming bonus point only on a match.
- **`name` format**: 1–64 chars, lowercase letters/digits/hyphens only, no leading/trailing or consecutive hyphens. 64 is the validator maximum, but keep `name` **≤40 chars**: `asm eval` awards its 4 kebab-case naming points only at ≤40, so a 41–64 char name caps `naming` at 6 and cannot meet Gate 2's `min(categories) >= 8`.
- **`description` is a single line** (no newlines), with no angle brackets. Target **≤250 characters** to stay within the runtime context budget; **1024 is a hard ceiling** but only the spec-level limit.
- **Negative-trigger clause**: description names adjacent domains that should _not_ trigger the skill (e.g., "Don't use for …"). `quick_validate.py` emits a warning when it's missing — treat that as a review finding, not noise.
- **Only `name`, `description`, `license` and `metadata` at the top level.** `effort`, `dependencies` and `compatibility` go under `metadata` (see "Plugin-directory compatibility" below). `quick_validate.py` still accepts the legacy top-level `effort`, `dependencies`, `compatibility` and `allowed-tools` and warns on each; anything else is a typo or stale field.
- **`metadata.dependencies`** (if present) is one comma-separated string of optional skill references accepted by `asm get`; it declares discovery metadata and never causes eager installation.
- **`metadata.version`** is present and follows `MAJOR.MINOR.PATCH`. If missing, flag it and propose `1.0.0`.
- **`metadata.author`** is present when the skill is published/shared. Normalize alternate keys (`creator`, `owner`, `maintainer`) to `author` under `metadata:`.
- **`metadata.effort`** (if set) is one of `low | medium | high | xhigh | max`.
- **YAML safety**: any string value containing the special characters listed above is wrapped in double quotes.
- **Consistency with the docs-folder `README.md`** (`<skill>-docs/README.md`): skill name, description summary, and author shown to humans should match the frontmatter.

**How to apply the findings:**

1. Run `PYTHONDONTWRITEBYTECODE=1 python scripts/quick_validate.py <skill-path>` first — it catches mechanical issues without LLM reasoning.
2. For each issue found:
   - If the user asked to **fix** the skill, apply the correction directly and **bump `metadata.version`** per the Version Management rules above. Frontmatter fix → patch bump; renaming a field or restructuring metadata → minor.
   - If the user asked only to **review / evaluate**, surface issues as concrete suggestions in the review output — include the exact before/after YAML so the user can paste it. Do not silently edit the file in review-only mode.
3. Include the frontmatter audit in the step-completion report under a check named `Frontmatter valid` (pass/fail with a brief note on what was fixed or suggested).

This audit is cheap and catches real regressions, so run it on every review pass — not just on the first one.

## Normalizing `asm eval --fix` output

`asm eval --fix` (retrofit-loop Phase 1) writes top-level keys only when one is missing. It appends a top-level `effort:` (inferred from body size) only when neither `effort` nor `metadata.effort` is set; move an appended one under `metadata:` as `effort: "<level>"`. The two keys below always need migrating:

- **No authorship anywhere** (no `author`, `metadata.author`, `creator`, or `metadata.creator`) → `--fix` appends top-level `author: <git user.name>`.
- **No version anywhere** (no `metadata.version` or top-level `version`) → `--fix` appends top-level `version: 0.1.0`.

`quick_validate.py` rejects both as unexpected keys. Migrate them under `metadata:`:

```yaml
# Before (post-`--fix`, fails Gate 1)
author: alice # written by --fix when no authorship existed
version: 0.1.0 # written by --fix when no version existed

# After (passes Gate 1)
metadata:
  version: 0.1.0
  author: alice
```

Migration rules:

1. **`author` → `metadata.author`.** The value carries over verbatim. A legacy top-level `creator:` (older fixer output) migrates the same way. If `metadata.author` already exists, prefer the non-empty value; if both have values, prefer the top-level one (that's what `--fix` just wrote) and drop the duplicate.
2. **`version` → `metadata.version`.** Same carryover rule. If `metadata.version` already exists with a different semver, prefer the higher one (the retrofit loop bumped it).
3. **Other unexpected top-level keys.** Drop anything outside the allowed set. The current `--fix` does not write `tags:`, but legacy skills sometimes carry it — surface non-trivial drops to the user before deleting.
4. **Quote any value** containing the YAML special characters listed above.
5. **Re-run `quick_validate.py`** after migration to confirm clean.

### Allowed-key drift

Published skills sometimes carry fields invented by older tooling, such as `architecture`, `model`, or `category`. They are not in the allowed set. If the field encodes information used at runtime (rare), move it under `metadata:` — any nested key is accepted. Otherwise drop it and surface the drop as a finding. Never silently delete a non-trivial field.

## Plugin-directory compatibility

The Claude plugin directory applies two rules to plugins from organizations Anthropic hasn't verified. A skill that may ship in such a plugin has to meet both at the source:

- **Frontmatter (`LOCAL_CODE_FRONTMATTER_KEY`).** The allow-list isn't published, so this is the conservative shape. Plain `key: value` lines between two `---` lines. In `SKILL.md`, only `name`, `description`, `license` and `metadata` at the top level, and `metadata` is a one-level map of quoted strings: `version`, `author`, `effort`, `dependencies` (comma-separated) and `compatibility`. Skill-local `agents/*.md` keep only `name` and `description` at the top level; put `role`, `wave` or `version` under `metadata`. Leave out `allowed-tools`.
- **Files (`LOCAL_CODE_FILE_TYPE`).** Only Markdown, text, JSON, YAML and PNG/JPEG/GIF/WebP/ICO images. Nothing that starts with `#!`, no package-manager configuration (`package.json`, `requirements.txt`, `.npmrc`, …), no NUL bytes, no `:` or `\` in a path. A skill that needs `scripts/`, HTML/JS/CSS templates or other code can't ship in such a plugin: write the steps as instructions the agent follows with its own tools, or ship the skill in a separate plugin offered from your own marketplace. Don't wrap code in a `.md` or `.txt` file to get past the rule.
