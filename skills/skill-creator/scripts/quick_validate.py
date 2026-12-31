#!/usr/bin/env python3
"""
Quick validation script for skills - minimal version
"""

import sys
import os
import re
import yaml
from pathlib import Path

try:  # python -m scripts.quick_validate / scripts.package_skill
    from scripts.docs_folder import docs_layout, docs_target
except ImportError:  # python scripts/quick_validate.py
    from docs_folder import docs_layout, docs_target

VALID_EFFORT_LEVELS = {'low', 'medium', 'high', 'xhigh', 'max'}
MAX_COMPATIBILITY_LENGTH = 500
# Human and test material that belongs in <skill>-docs/, not the skill folder.
HUMAN_DIRS = {"docs", "evals", "tests", "test", ".asm-improver"}
HUMAN_STEMS = {"readme", "changelog"}
HUMAN_SUFFIXES = {"", ".md", ".txt", ".rst"}


def is_human_entry(name):
    """True for a top-level skill-folder entry that is human or test material.

    Case-insensitive: README.md, Readme.MD, CHANGELOG, docs/, Tests/, ...
    """
    low = name.lower()
    if low in HUMAN_DIRS:
        return True
    stem, dot, suffix = low.partition(".")
    return stem in HUMAN_STEMS and (dot + suffix) in HUMAN_SUFFIXES


# Most folders to walk in the docs folder when looking for a stray SKILL.md.
DOCS_WALK_LIMIT = 10000


def _strip_fenced_code(body):
    """Drop fenced code blocks (opener through closer) from a markdown body.

    A fence opens on a line that starts, after any indentation, with 3+
    backticks or 3+ tildes; a backtick opener whose info string holds a
    backtick is not a fence. It closes on a line holding only a run of the
    same character at least as long as the opener. An unclosed fence runs to
    the end of the body, as in CommonMark.
    """
    kept = []
    fence = None  # (char, run length) of the open fence
    for line in body.split('\n'):
        stripped = line.lstrip(' \t')
        if fence is None:
            opener = re.match(r'(`{3,}|~{3,})(.*)$', stripped)
            if opener and not (opener.group(1)[0] == '`' and '`' in opener.group(2)):
                fence = (opener.group(1)[0], len(opener.group(1)))
            else:
                kept.append(line)
            continue
        char, length = fence
        closer = re.match(r'(`+|~+)[ \t]*$', stripped)
        if closer and closer.group(1)[0] == char and len(closer.group(1)) >= length:
            fence = None
    return '\n'.join(kept)


def _missing_error_recovery(body):
    """True when a body runs ordered steps but has no failure -> fix table.

    Two or more "Step N" / "Phase N" headings mark ordered steps; a knowledge
    skill has none, so it is exempt. The "## Error recovery" section counts
    when it holds a table with a data row, or points to one in references/.
    The body must already be free of fenced code.
    """
    if len(re.findall(r'^#{2,4}[ \t]+(?:Step|Phase)[ \t]+\d', body, re.IGNORECASE | re.MULTILINE)) < 2:
        return False
    section = re.search(
        r'^##[ \t]+Error recovery\b[^\n]*\n(.*?)(?=^#{1,2}[ \t]|\Z)',
        body,
        re.IGNORECASE | re.MULTILINE | re.DOTALL,
    )
    if not section:
        return True
    rows = re.findall(r'^[ \t]*\|', section.group(1), re.MULTILINE)
    return len(rows) < 3 and 'references/' not in section.group(1)


def validate_skill(skill_path):
    """Basic validation of a skill"""
    # Resolve so `.` and `./` give the real folder name (docs folder naming).
    skill_path = Path(skill_path).resolve()

    # Check SKILL.md exists
    skill_md = skill_path / 'SKILL.md'
    if not skill_md.exists():
        return False, "SKILL.md not found"

    # Read and validate frontmatter
    content = skill_md.read_text()
    if not content.startswith('---'):
        return False, "No YAML frontmatter found"

    # Extract frontmatter
    match = re.match(r'^---\n(.*?)\n---', content, re.DOTALL)
    if not match:
        return False, "Invalid frontmatter format"

    frontmatter_text = match.group(1)

    # Parse YAML frontmatter
    try:
        frontmatter = yaml.safe_load(frontmatter_text)
        if not isinstance(frontmatter, dict):
            return False, "Frontmatter must be a YAML dictionary"
    except yaml.YAMLError as e:
        return False, f"Invalid YAML in frontmatter: {e}"

    # Define allowed properties
    ALLOWED_PROPERTIES = {'name', 'description', 'license', 'allowed-tools', 'metadata', 'compatibility', 'effort', 'dependencies'}

    # Validate effort field if present (optional)
    effort = frontmatter.get('effort', None)
    if effort is not None:
        if not isinstance(effort, str):
            return False, f"Effort must be a string, got {type(effort).__name__}"
        if effort not in VALID_EFFORT_LEVELS:
            return False, f"Effort '{effort}' is not valid. Allowed values: {', '.join(sorted(VALID_EFFORT_LEVELS))}"

    dependencies = frontmatter.get('dependencies', None)
    if dependencies is not None:
        if not isinstance(dependencies, list) or not dependencies:
            return False, "Dependencies must be a non-empty YAML list"
        if any(not isinstance(dependency, str) or not dependency.strip() for dependency in dependencies):
            return False, "Each dependency must be a non-empty skill reference string"

    # Same checks for the plugin-directory form: effort/dependencies/compatibility under metadata.
    metadata = frontmatter.get('metadata', None)
    if metadata is not None and not isinstance(metadata, dict):
        return False, "Metadata must be a YAML mapping"
    metadata = metadata or {}
    meta_effort = metadata.get('effort', None)
    if meta_effort is not None:
        if not isinstance(meta_effort, str) or meta_effort not in VALID_EFFORT_LEVELS:
            return False, f"metadata.effort '{meta_effort}' is not valid. Allowed values: {', '.join(sorted(VALID_EFFORT_LEVELS))}"
    meta_dependencies = metadata.get('dependencies', None)
    if meta_dependencies is not None:
        if not isinstance(meta_dependencies, str) or not [d for d in meta_dependencies.split(',') if d.strip()]:
            return False, "metadata.dependencies must be a non-empty comma-separated string of skill references"
    meta_compatibility = metadata.get('compatibility', None)
    if meta_compatibility is not None:
        if not isinstance(meta_compatibility, str):
            return False, f"metadata.compatibility must be a string, got {type(meta_compatibility).__name__}"
        if len(meta_compatibility) > MAX_COMPATIBILITY_LENGTH:
            return False, f"metadata.compatibility is too long ({len(meta_compatibility)} characters). Maximum is {MAX_COMPATIBILITY_LENGTH} characters."
    for key, value in metadata.items():
        if isinstance(value, (dict, list)):
            return False, f"metadata.{key} must be a plain value, not a nested {type(value).__name__}"

    # Legacy top-level keys still validate, but the Claude plugin directory refuses them
    # from community plugins (LOCAL_CODE_FRONTMATTER_KEY).
    legacy = sorted(set(frontmatter) & {'effort', 'dependencies', 'compatibility', 'allowed-tools'})
    if legacy:
        print(
            f"WARNING: top-level {', '.join(legacy)} in frontmatter. The Claude plugin directory "
            "refuses frontmatter keys outside its unpublished allow-list from community plugins; "
            "to be safe, keep only name, description, license and metadata at the top level and "
            "move effort, dependencies (comma-separated) and compatibility under metadata. "
            "See skill-creator references/frontmatter-rules.md 'Plugin-directory compatibility'.",
            file=sys.stderr,
        )

    # Check for unexpected properties (excluding nested keys under metadata)
    unexpected_keys = set(frontmatter.keys()) - ALLOWED_PROPERTIES
    if unexpected_keys:
        return False, (
            f"Unexpected key(s) in SKILL.md frontmatter: {', '.join(sorted(unexpected_keys))}. "
            f"Allowed properties are: {', '.join(sorted(ALLOWED_PROPERTIES))}"
        )

    # Check required fields
    if 'name' not in frontmatter:
        return False, "Missing 'name' in frontmatter"
    if 'description' not in frontmatter:
        return False, "Missing 'description' in frontmatter"

    # Extract name for validation
    name = frontmatter.get('name', '')
    if not isinstance(name, str):
        return False, f"Name must be a string, got {type(name).__name__}"
    name = name.strip()
    if name:
        # Check naming convention (kebab-case: lowercase with hyphens)
        if not re.match(r'^[a-z0-9-]+$', name):
            return False, f"Name '{name}' should be kebab-case (lowercase letters, digits, and hyphens only)"
        if name.startswith('-') or name.endswith('-') or '--' in name:
            return False, f"Name '{name}' cannot start/end with hyphen or contain consecutive hyphens"
        # Check name length (max 64 characters per spec)
        if len(name) > 64:
            return False, f"Name is too long ({len(name)} characters). Maximum is 64 characters."

    # Extract and validate description
    description = frontmatter.get('description', '')
    if not isinstance(description, str):
        return False, f"Description must be a string, got {type(description).__name__}"
    description = description.strip()
    if description:
        # Description must be a single line (no newlines) for correct parsing by external tools
        if '\n' in description or '\r' in description:
            return False, "Description must be a single line (no newlines or line breaks). This is required for correct parsing by external tools and automation."
        # Check for angle brackets
        if '<' in description or '>' in description:
            return False, "Description cannot contain angle brackets (< or >)"
        # Check description length (max 1024 characters per spec)
        if len(description) > 1024:
            return False, f"Description is too long ({len(description)} characters). Maximum is 1024 characters."
        # Soft warning: descriptions over 250 chars often get truncated tail-first
        # by the runtime when the harness exceeds its skills context budget (~2%).
        # Tail-first truncation tends to chop off the negative-trigger clause,
        # which is the part that prevents false-positive triggering.
        # See references/description-guide.md "Description length budget" for guidance.
        DESCRIPTION_RUNTIME_TARGET = 250
        if len(description) > DESCRIPTION_RUNTIME_TARGET:
            print(
                f"WARNING: description is {len(description)} characters, over the "
                f"recommended runtime target of {DESCRIPTION_RUNTIME_TARGET}. "
                "When the harness exceeds its skills context budget, descriptions "
                "get truncated tail-first — usually chopping the negative-trigger "
                "clause. Consider trimming. See skill-creator "
                "references/description-guide.md 'Description length budget' "
                "for techniques.",
                file=sys.stderr,
            )
        # Warn (non-fatal) if the description appears to lack a "negative trigger" clause.
        # Descriptions benefit from explicitly naming adjacent domains that should NOT
        # trigger the skill — this reduces false positives. See SKILL.md "Writing a good
        # description" for guidance and examples.
        negative_trigger_pattern = re.compile(
            r"don'?t use (?:for|when|if|on)"
            r"|not (?:for|intended for|suitable for|meant for)\b"
            r"|skip (?:for|when|if)"
            r"|avoid (?:using )?(?:for|when|on)"
            r"|never (?:use )?for\b"
            r"|only (?:use )?for\b",
            re.IGNORECASE,
        )
        if not negative_trigger_pattern.search(description):
            print(
                "WARNING: description appears to lack a negative-trigger clause "
                "(e.g., \"Don't use for X, Y, Z\"). Consider naming adjacent domains "
                "that should NOT trigger this skill to reduce false positives. "
                "See skill-creator SKILL.md 'Writing a good description' for examples.",
                file=sys.stderr,
            )

    # Validate compatibility field if present (optional)
    compatibility = frontmatter.get('compatibility', '')
    if compatibility:
        if not isinstance(compatibility, str):
            return False, f"Compatibility must be a string, got {type(compatibility).__name__}"
        if len(compatibility) > MAX_COMPATIBILITY_LENGTH:
            return False, f"Compatibility is too long ({len(compatibility)} characters). Maximum is {MAX_COMPATIBILITY_LENGTH} characters."

    # Warn (non-fatal) if the body lacks a "## Self-Improve" section. Every skill
    # skill-creator creates or updates carries one: an optional, propose-only
    # closing check that adapts the skill to the user's style, environment, and
    # behavior. Fenced code is ignored, so a heading quoted in an example does not count.
    body = content[match.end():]
    body_outside_fences = _strip_fenced_code(body)
    if not re.search(r'^##[ \t]+Self-Improve\b', body_outside_fences, re.IGNORECASE | re.MULTILINE):
        print(
            f"WARNING: {skill_md} has no '## Self-Improve' section. Every skill "
            "skill-creator creates or updates carries one: an optional, propose-only "
            "closing check that adapts the skill to the user's style, environment, "
            "and behavior. Copy the template from skill-creator "
            "references/self-improve.md and place it after the skill's final step.",
            file=sys.stderr,
        )

    # Warn (non-fatal) if a skill that runs ordered steps has no recovery table.
    if _missing_error_recovery(body_outside_fences):
        print(
            f"WARNING: {skill_md} runs ordered steps but has no '## Error recovery' "
            "failure -> fix table. Add one row per step that can fail, with a fix "
            "other than trying again. See skill-creator references/error-recovery.md.",
            file=sys.stderr,
        )

    # Warn (non-fatal) on human or test material kept inside the skill folder.
    # The skill folder is what gets installed and loaded; README, evals, tests,
    # CHANGELOG and retrofit artifacts belong in the docs folder (docs_folder.py).
    kind, docs_dir = docs_layout(skill_path)
    legacy = sorted(
        e.name for e in skill_path.iterdir() if is_human_entry(e.name)
    )
    if kind == "repo-root" and legacy:
        print(
            f"NOTE: {skill_path} is a git repository root, so its human files "
            f"({', '.join(legacy)}) stay here: a sibling docs folder would sit "
            "outside the repository. package_skill.py leaves them out of the "
            ".skill package.",
            file=sys.stderr,
        )
    elif kind != "repo-root":
        for name in legacy:
            print(
                f"WARNING: {skill_path / name} is human or test material inside "
                f"the skill folder. Move it to {docs_target(skill_path, name)} "
                "so it is never installed or loaded; if SKILL.md loads it, move "
                "it under references/ or assets/ instead and update the paths. "
                "See skill-creator SKILL.md 'Agent Files Only'.",
                file=sys.stderr,
            )
        # A SKILL.md anywhere in the docs folder makes that folder (or an eval
        # fixture inside it) installable as a skill by repo-wide discovery.
        if docs_dir.is_symlink():
            print(
                f"WARNING: the docs folder {docs_dir} is a symlink. Make it a "
                "real folder, so docs and changelogs never land in another skill.",
                file=sys.stderr,
            )
        elif docs_dir.is_dir():
            walked = 0
            for root, dirs, files in os.walk(docs_dir):
                walked += 1
                if walked > DOCS_WALK_LIMIT:
                    print(
                        f"NOTE: stopped looking for SKILL.md in {docs_dir} after "
                        f"{DOCS_WALK_LIMIT} folders.",
                        file=sys.stderr,
                    )
                    break
                dirs[:] = [d for d in dirs if not (Path(root) / d).is_symlink()]
                if "SKILL.md" in files:
                    print(
                        f"WARNING: {Path(root) / 'SKILL.md'} is inside the docs "
                        "folder, so tools that discover skills across a "
                        "repository would install it. Rename fixture skills "
                        "(for example SKILL.md.fixture) and restore the name "
                        "when the test runs.",
                        file=sys.stderr,
                    )

    return True, "Skill is valid!"


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("Usage: python quick_validate.py <skill_directory>")
        sys.exit(1)

    valid, message = validate_skill(sys.argv[1])
    print(message)
    sys.exit(0 if valid else 1)
