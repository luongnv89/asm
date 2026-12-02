#!/usr/bin/env python3
"""Where a skill's human and test material lives (skill-creator 'Agent Files Only').

Stdlib only. One source of truth for quick_validate.py, init_skill.py and the
retrofit loop's $ART:

  docs_folder.py <skill-dir>          print the docs folder path
  docs_folder.py <skill-dir> --kind   print "sibling", "meta" or "repo-root"

Layouts, checked in this order:
  repo-root  the skill folder is a git repository root (<skill>/.git exists).
             A sibling folder would sit outside the repository, so the human
             files stay in the repository root and package_skill.py leaves
             them out of the .skill package.
  meta       a collection with a meta/ folder beside its skills folder
             (repo/skills/<n>/ + repo/meta/): meta/<n>/ is used when it already
             exists, or when <n>-docs/ does not. README: meta/<n>/docs/README.md.
  sibling    <n>-docs/ next to the skill folder. README: <n>-docs/README.md.

evals/, tests/, CHANGELOG.md and .asm-improver/ sit directly in the docs folder
in every layout.
"""

import sys
from pathlib import Path


def docs_layout(skill_path):
    """Return (kind, docs_dir) for a skill folder. The path is resolved first,
    so `.` and `./` give the real folder name."""
    skill = Path(skill_path).resolve()
    if (skill / ".git").exists():
        return "repo-root", skill
    sibling = skill.parent / f"{skill.name}-docs"
    meta_root = skill.parent.parent / "meta"
    meta = meta_root / skill.name
    if meta.is_dir() or (meta_root.is_dir() and not sibling.exists()):
        return "meta", meta
    return "sibling", sibling


def readme_path(skill_path):
    """Where the skill's human README lives."""
    kind, docs = docs_layout(skill_path)
    if kind == "meta":
        return docs / "docs" / "README.md"
    return docs / "README.md"


def docs_target(skill_path, entry):
    """Where a legacy in-folder entry (docs, evals, README.md, ...) should go."""
    kind, docs = docs_layout(skill_path)
    low = entry.lower()
    if low == "docs" or low.startswith("readme"):
        return f"{readme_path(skill_path)} (README) in the docs folder {docs}"
    return str(docs / entry)


if __name__ == "__main__":
    args = sys.argv[1:]
    if len(args) not in (1, 2) or (len(args) == 2 and args[1] != "--kind"):
        print("Usage: docs_folder.py <skill-dir> [--kind]", file=sys.stderr)
        sys.exit(2)
    if not Path(args[0]).is_dir():
        print(f"Error: not a directory: {args[0]}", file=sys.stderr)
        sys.exit(2)
    kind, docs = docs_layout(args[0])
    print(kind if len(args) == 2 else docs)
