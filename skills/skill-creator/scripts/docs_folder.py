#!/usr/bin/env python3
"""Where a skill's human and test material lives (skill-creator 'Agent Files Only').

Stdlib only. One source of truth for quick_validate.py, init_skill.py and the
retrofit loop's $ART:

  docs_folder.py <skill-dir>          print the docs folder path
  docs_folder.py <skill-dir> --kind   print "sibling", "meta" or "repo-root"

Layouts, checked in this order:
  repo-root  the skill folder is a git repository's top level (checked with
             `git rev-parse --show-toplevel`; a stray .git folder does not count).
             A sibling folder would sit outside the repository, so the human
             files stay in the repository root and package_skill.py leaves
             them out of the .skill package.
  meta       a collection with a meta/ folder beside its skills folder
             (repo/skills/<n>/ + repo/meta/): meta/<n>/ is used when it already
             exists, or when <n>-docs/ does not and meta/ already holds a docs
             folder (a meta/*/docs/README.md or meta/*/evals/), so an unrelated
             folder named meta (a skills category) is never taken for one.
             README: meta/<n>/docs/README.md.
  sibling    <n>-docs/ next to the skill folder. README: <n>-docs/README.md.

evals/, tests/, CHANGELOG.md and .asm-improver/ sit directly in the docs folder
in every layout.
"""

import subprocess
import sys
from pathlib import Path

# How many meta/ entries to inspect when deciding whether meta/ is a collection.
META_SCAN_LIMIT = 500


def docs_layout(skill_path):
    """Return (kind, docs_dir) for a skill folder. The path is resolved first,
    so `.` and `./` give the real folder name."""
    if not str(skill_path).strip():
        raise ValueError("empty skill path")
    skill = Path(skill_path).resolve()
    if is_repo_root(skill):
        return "repo-root", skill
    sibling = skill.parent / f"{skill.name}-docs"
    meta_root = skill.parent.parent / "meta"
    meta = meta_root / skill.name
    if meta.is_dir() or (not sibling.exists() and is_collection_meta(meta_root)):
        return "meta", meta
    return "sibling", sibling


def is_repo_root(skill):
    """True when the skill folder is its git repository's top level (same
    check as skill-changelog's skill_versions.py; a stray .git does not count)."""
    if not (skill / ".git").exists():
        return False
    try:
        out = subprocess.run(["git", "rev-parse", "--show-toplevel"], cwd=skill,
                             capture_output=True, text=True, errors="surrogateescape",
                             check=False)
    except OSError:
        return True  # no git: fall back to the .git check
    return out.returncode == 0 and Path(out.stdout.strip()).resolve() == skill


def is_collection_meta(meta_root):
    """True when meta_root holds at least one docs folder and no skill."""
    if not meta_root.is_dir() or meta_root.is_symlink():
        return False
    found = False
    try:
        for n, entry in enumerate(sorted(meta_root.iterdir())):
            if n >= META_SCAN_LIMIT:
                break
            if not entry.is_dir() or entry.is_symlink():
                continue
            # A folder holding a SKILL.md is a skill: this meta/ is a skills
            # category, never a collection's docs folders.
            if (entry / "SKILL.md").exists():
                return False
            if (entry / "docs" / "README.md").is_file() or (entry / "evals").is_dir():
                found = True
    except OSError:
        return False
    return found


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
    if not args[0].strip() or not Path(args[0]).is_dir():
        print(f"Error: not a directory: {args[0]}", file=sys.stderr)
        sys.exit(2)
    kind, docs = docs_layout(args[0])
    print(kind if len(args) == 2 else docs)
