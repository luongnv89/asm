#!/usr/bin/env python3
"""Read a skill's version history from git and check its CHANGELOG.md.

Stdlib only. Four subcommands, all print JSON on stdout:

  skill_versions.py state   <skill-dir> [--accept-rename]   version state, range, changelog status
  skill_versions.py history <skill-dir> [--accept-rename]   every version transition in git history
  skill_versions.py check   <skill-dir>                     validate the skill's CHANGELOG.md (in <skill>-docs/)
  skill_versions.py move    <skill-dir>                     move a legacy CHANGELOG.md to changelog_path (never overwrites)

--accept-rename follows history across a folder rename that also changed the
skill's `name:` (reported as `rename_candidate`); pass it only after the user
confirms the old skill is the same skill.

Errors go to stderr as "Error: <what> (<input>). Fix: <how>." with exit 1.
`check` exits 1 when the changelog has findings; the JSON lists them.
Every git command printed by `state` uses `git -C <repo-root>`, so it works
from any working directory.
"""

from __future__ import annotations

import json
import os
import re
import shlex
import subprocess
import sys
from pathlib import Path

SEMVER = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")
HEADING = re.compile(
    r"^## \[?(?P<ver>[^\]\s]+)\]?(?: - (?P<date>\S+))?(?: \[YANKED\])?\s*$")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def fail(what: str, where: str, fix: str) -> None:
    print(f"Error: {what} ({where}). Fix: {fix.rstrip('.')}.", file=sys.stderr)
    sys.exit(1)


def run_git(cwd: Path, *args: str) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(["git", *args], cwd=cwd, capture_output=True,
                              text=True, errors="surrogateescape", check=False)
    except FileNotFoundError:
        fail("git is not installed", "PATH", "install git, then re-run")
        raise


def git(cwd: Path, *args: str, check: bool = True) -> str:
    res = run_git(cwd, *args)
    if check and res.returncode != 0:
        fail(f"git {' '.join(args)} failed: {res.stderr.strip()}", str(cwd),
             "run on a skill folder inside a git work tree")
    return res.stdout if res.returncode == 0 else ""


def frontmatter(text: str) -> dict:
    """Return name, version and whether frontmatter exists.

    version = metadata.version at metadata's first indent level, or a legacy
    top-level `version:`. Handles `metadata:  # comment` and flow maps.
    """
    out = {"name": None, "version": None, "has_frontmatter": False}
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return out
    out["has_frontmatter"] = True
    meta_indent = None
    in_meta = False
    top_version = None
    for line in lines[1:]:
        if line.strip() == "---":
            break
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        indent = len(line) - len(line.lstrip(" "))
        if indent == 0:
            in_meta = False
            m = re.match(r"^metadata:\s*(\{.*\})?\s*(#.*)?$", line)
            if m:
                in_meta = m.group(1) is None
                meta_indent = None
                if m.group(1):
                    fm = re.search(r"\bversion:\s*['\"]?([^'\",}\s]+)", m.group(1))
                    if fm:
                        out["version"] = fm.group(1)
                continue
            m = re.match(r"^name:\s*['\"]?([^'\"#\s]+)", line)
            if m:
                out["name"] = m.group(1)
            m = re.match(r"^version:\s*['\"]?([^'\"#\s]+)", line)
            if m:
                top_version = m.group(1)
            continue
        if in_meta:
            if meta_indent is None:
                meta_indent = indent
            if indent == meta_indent:
                m = re.match(r"^\s+version:\s*['\"]?([^'\"#\s]+)", line)
                if m:
                    out["version"] = m.group(1)
    if out["version"] is None:
        out["version"] = top_version
    return out


def semver_key(v: str | None) -> tuple[int, int, int] | None:
    m = SEMVER.match(v or "")
    return (int(m.group(1)), int(m.group(2)), int(m.group(3))) if m else None


def skill_dir_arg(argv: list[str]) -> Path:
    renames = argv[1] != "move"
    if len(argv) not in (3, 4) or (len(argv) == 4 and (argv[3] != "--accept-rename" or not renames)):
        fail("wrong arguments", " ".join(argv[1:]) or "none",
             "use: skill_versions.py state|history [--accept-rename] | check|move <skill-dir>")
    d = Path(argv[2]).expanduser().resolve()
    if not (d / "SKILL.md").is_file():
        fail("no SKILL.md found", str(d), "pass the skill folder that holds SKILL.md")
    return d


def has_commits(root: Path) -> bool:
    return run_git(root, "rev-parse", "--verify", "-q", "HEAD").returncode == 0


def head_path(root: Path, rel: str) -> str:
    """Path of this SKILL.md at HEAD, following an uncommitted (staged) rename."""
    if run_git(root, "cat-file", "-e", f"HEAD:{rel}").returncode == 0:
        return rel
    out = git(root, "diff", "--cached", "-M", "--name-status", "HEAD", check=False)
    for line in out.splitlines():
        parts = line.split("\t")
        if parts[0].startswith("R") and len(parts) == 3 and parts[2] == rel:
            return parts[1]
    return rel


def history(root: Path, rel: str, accept_rename: bool = False) -> tuple[list[dict], dict | None]:
    """Version transitions of SKILL.md at `rel` (a path at HEAD), oldest first.

    Follows renames. A name change inside the same folder is the same skill.
    A folder change that also changes `name:` may be a rename or a deleted
    look-alike skill that `--follow` paired with this one; git cannot tell
    them apart, so history stops there and the older side is returned as
    `rename_candidate`, unless accept_rename is set.
    """
    if not has_commits(root):
        return [], None
    out = git(root, "log", "--follow", "--date=short",
              "--format=%x00%H%x09%cd%x09%s", "--name-only", "--", rel, check=False)
    commits = []
    for block in out.split("\x00")[1:]:
        head, _, rest = block.partition("\n")
        sha, date, subject = (head.split("\t", 2) + ["", ""])[:3]
        names = [n for n in rest.splitlines() if n.strip()]
        commits.append((sha, date, subject, names[0] if names else rel))
    kept: list = []
    candidate = None
    name = None
    folder = None
    for sha, date, subject, path in commits:  # newest first
        text = git(root, "show", f"{sha}:{path}", check=False)
        fm = frontmatter(text) if text else {"name": None, "version": None}
        pdir = Path(path).parent.as_posix()
        if kept and fm["name"] and name and fm["name"] != name and pdir != folder \
                and not accept_rename:
            candidate = {"path": pdir, "name": fm["name"], "version": fm["version"],
                         "commit": sha}
            break
        name = fm["name"] or name
        folder = pdir
        kept.append((sha, date, subject, path, fm["version"]))
    transitions, prev = [], None
    for sha, date, subject, path, ver in reversed(kept):
        if ver and ver != prev:
            transitions.append({"version": ver, "previous": prev, "commit": sha,
                                "date": date, "subject": subject,
                                "path": Path(path).parent.as_posix()})
        if ver:
            prev = ver
    return transitions, candidate


# How many meta/ entries to inspect when deciding whether meta/ is a collection.
META_SCAN_LIMIT = 500


def docs_folder(d: Path) -> Path:
    """The skill's docs folder. Same rules as skill-creator scripts/docs_folder.py
    (keep the two in step): meta/<n>/ when it exists, or when <n>-docs/ does not
    and meta/ already holds a docs folder (meta/*/docs/README.md or meta/*/evals/);
    otherwise the sibling <n>-docs/. A skill at a git repository root keeps its
    changelog in the repository itself (<repo>/CHANGELOG.md); Step 2 asks first."""
    if is_repo_root(d):
        return d
    sibling = d.parent / f"{d.name}-docs"
    meta_root = d.parent.parent / "meta"
    meta = meta_root / d.name
    if meta.is_dir() or (not sibling.exists() and is_collection_meta(meta_root)):
        return meta
    return sibling


def is_collection_meta(meta_root: Path) -> bool:
    if not meta_root.is_dir() or meta_root.is_symlink():
        return False
    found = False
    try:
        for n, entry in enumerate(sorted(meta_root.iterdir())):
            if n >= META_SCAN_LIMIT:
                break
            if not entry.is_dir() or entry.is_symlink():
                continue
            if (entry / "SKILL.md").exists():  # a skills category, not a collection
                return False
            if (entry / "docs" / "README.md").is_file() or (entry / "evals").is_dir():
                found = True
    except OSError:
        return False
    return found


def is_repo_root(d: Path) -> bool:
    """True when the skill folder is its git repository's top level."""
    if not (d / ".git").exists():
        return False
    out = run_git(d, "rev-parse", "--show-toplevel")
    return out.returncode == 0 and Path(out.stdout.strip()).resolve() == d.resolve()


def changelog_target(d: Path) -> Path:
    """Where this skill's changelog lives: its docs folder, never the skill folder."""
    return docs_folder(d) / "CHANGELOG.md"


def changelog_layout(d: Path) -> tuple[Path, Path | None, str | None]:
    """(target, legacy, conflict).

    legacy: the one other changelog to move to target (inside the skill folder,
    or in the docs folder of the other layout). conflict: a reason the run must
    stop and let a person merge files by hand, never overwrite one.
    """
    target = changelog_target(d)
    docs = target.parent
    # A repo-root skill's docs folder is the repository itself: never look at
    # (or move from) folders outside it.
    others = [] if docs == d else [
        d / "CHANGELOG.md", d.parent / f"{d.name}-docs" / "CHANGELOG.md",
        d.parent.parent / "meta" / d.name / "CHANGELOG.md"]
    found = [o for o in dict.fromkeys(others)
             if o != target and (o.is_file() or o.is_symlink())]
    if docs.is_symlink():
        return target, None, f"{docs} is a symlink; use a real folder"
    if any(o.is_symlink() for o in found) or target.is_symlink():
        return target, None, "a CHANGELOG.md is a symlink; replace it with the file"
    if target.is_file() and found:
        names = ", ".join(str(o) for o in found)
        return target, None, f"{target} and {names} both exist; merge them by hand into {target}"
    if len(found) > 1:
        names = ", ".join(str(o) for o in found)
        return target, None, f"{names} all exist; merge them by hand into {target}"
    return target, (found[0] if found else None), None


def legacy_changelog(d: Path) -> Path | None:
    """The one changelog outside the target that the run moves first, if any."""
    return changelog_layout(d)[1]


def changelog_source(d: Path) -> Path:
    """The file to read entries from: the target, or the legacy file until it moves."""
    target, legacy, _ = changelog_layout(d)
    return legacy if legacy and not target.is_file() else target


def move_legacy(d: Path) -> dict:
    """Move the legacy changelog to the target. Never overwrites."""
    target, legacy, conflict = changelog_layout(d)
    if conflict:
        fail("changelog conflict", conflict, "merge the files by hand, then re-run")
    if legacy is None:
        return {"moved": False, "changelog_path": str(target)}
    docs = target.parent
    if docs.exists() and not docs.is_dir():
        fail("docs folder is not a folder", str(docs), "move that file away, then re-run")
    # Never move a changelog out of the repository (symlinked parents included).
    root = Path(git(d, "rev-parse", "--show-toplevel").strip()).resolve()
    if root not in docs.resolve().parents and docs.resolve() != root:
        fail("docs folder is outside the repository", str(docs), "move the changelog by hand")
    try:
        docs.mkdir(parents=True, exist_ok=True)
        os.link(legacy, target)          # fails if target exists: no overwrite
    except FileExistsError:
        fail("changelog conflict", f"{target} appeared", "merge the files by hand, then re-run")
    except OSError:
        try:
            with open(legacy, "rb") as src, open(target, "xb") as dst:
                dst.write(src.read())
        except FileExistsError:
            fail("changelog conflict", f"{target} appeared", "merge the files by hand, then re-run")
        except OSError as e:
            if target.is_file():
                target.unlink()          # never leave a partial copy behind
            fail("cannot copy the changelog", f"{target}: {e.strerror}", "fix the folder, then re-run")
    try:
        legacy.unlink()
    except OSError as e:
        fail("moved, but cannot remove the old file", f"{legacy}: {e.strerror}",
             f"delete {legacy} by hand (its content is now in {target})")
    return {"moved": True, "from": str(legacy), "changelog_path": str(target)}


def changelog_entries(d: Path) -> list[dict]:
    path = changelog_source(d)
    if not path.is_file():
        return []
    entries = []
    for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if line.startswith("## "):
            m = HEADING.match(line)
            if m:
                entries.append({"version": m.group("ver"), "date": m.group("date"), "line": n})
            else:
                entries.append({"version": None, "date": None, "line": n, "raw": line})
    return entries


def pathspec(dirs: list[str], cl_dir: str) -> str:
    parts = [shlex.quote(p) for p in dict.fromkeys(dirs)]
    parts.append(shlex.quote(":(exclude,glob)**/CHANGELOG.md"))
    return "-- " + " ".join(parts)


def possible_rename(root: Path, rel: str, hpath: str) -> list[str]:
    """SKILL.md paths deleted (staged or not) while this SKILL.md is new to HEAD.

    A non-empty list means git has not paired this skill with its old folder,
    so its history cannot be trusted until the rename is staged as a rename.
    """
    if hpath != rel or run_git(root, "cat-file", "-e", f"HEAD:{rel}").returncode == 0:
        return []
    unstaged = git(root, "ls-files", "--deleted", "--", "*SKILL.md", check=False)
    staged = git(root, "diff", "--cached", "--diff-filter=D", "--name-only", "HEAD",
                 "--", "*SKILL.md", check=False)
    return sorted({p for p in (unstaged + staged).splitlines() if p.strip()})


def state(d: Path, accept_rename: bool = False) -> dict:
    root = Path(git(d, "rev-parse", "--show-toplevel").strip())
    rel = (d / "SKILL.md").relative_to(root).as_posix()
    rel_dir = Path(rel).parent.as_posix()
    fm = frontmatter((d / "SKILL.md").read_text(encoding="utf-8"))
    shallow = git(root, "rev-parse", "--is-shallow-repository", check=False).strip() == "true"
    commits = has_commits(root)
    hpath = head_path(root, rel) if commits else rel
    head_text = git(root, "show", f"HEAD:{hpath}", check=False) if commits else ""
    head = frontmatter(head_text)["version"] if head_text else None
    trans, candidate = history(root, hpath, accept_rename) if commits else ([], None)
    version = fm["version"]
    uncommitted = version is not None and version != head
    if uncommitted:
        base = trans[-1]["commit"] if trans else None
        end = "WORKTREE"
        previous = head
    else:
        base = trans[-2]["commit"] if len(trans) >= 2 else None
        end = trans[-1]["commit"] if trans else None
        previous = trans[-1]["previous"] if trans else None
    dirs = [t["path"] for t in trans[-2:]] + [Path(hpath).parent.as_posix(), rel_dir]
    spec = pathspec(dirs, rel_dir)
    g = f"git -C {shlex.quote(str(root))}"
    if base and end == "WORKTREE":
        diff_cmd = f"{g} diff -M {base} {spec}"
        log_cmd = f"{g} log --format='%h %cd %s' --date=short {base}..HEAD {spec}"
    elif base:
        diff_cmd = f"{g} diff -M {base} {end} {spec}"
        log_cmd = f"{g} log --format='%h %cd %s' --date=short {base}..{end} {spec}"
    else:
        diff_cmd = log_cmd = None
    target, legacy, conflict = changelog_layout(d)
    exists = target.is_file() or legacy is not None
    released = [e["version"] for e in changelog_entries(d)
                if e["version"] not in (None, "Unreleased")]
    hist_versions = [t["version"] for t in trans]
    top = released[0] if released else None
    phantom = bool(uncommitted and top and top != version and top not in hist_versions
                   and semver_key(top) and semver_key(head)
                   and semver_key(top) > semver_key(head))
    vk, pk = semver_key(version), semver_key(previous)
    return {
        "skill_dir": str(d),
        "repo_root": str(root),
        "name": fm["name"],
        "has_frontmatter": fm["has_frontmatter"],
        "version": version,
        "valid_semver": bool(vk),
        "head_version": head,
        "previous_version": previous,
        "downgrade": bool(vk and pk and vk < pk),
        "uncommitted_bump": uncommitted,
        "shallow": shallow,
        "has_commits": commits,
        "renamed_from": Path(hpath).parent.as_posix() if hpath != rel else None,
        "unpaired_deletions": possible_rename(root, rel, hpath) if commits else [],
        "rename_candidate": candidate,
        "skill_at_repo_root": rel_dir == ".",
        "base": base,
        "end": end,
        "diff_cmd": diff_cmd,
        "log_cmd": log_cmd,
        "dirty_cmd": f"{g} status --porcelain --untracked-files=all {spec}",
        "versions_in_history": len(trans),
        "changelog_exists": exists,
        # Where the entry is written: the skill's docs folder, outside the skill.
        "changelog_path": str(target),
        # One changelog elsewhere (inside the skill folder, or the other layout's
        # docs folder); `move` puts it at changelog_path.
        "legacy_changelog": str(legacy) if legacy else None,
        # Set when the files can't be reconciled automatically: block the run.
        "changelog_conflict": conflict,
        "recorded": version in released,
        "recorded_on_top": bool(top) and top == version,
        "phantom_top_entry": top if phantom else None,
        # Versions from git history (excluding the current one) with no entry.
        "missing_versions": list(dict.fromkeys(
            v for v in hist_versions if v != version and v not in released)),
    }


def check(d: Path) -> dict:
    current = frontmatter((d / "SKILL.md").read_text(encoding="utf-8"))["version"]
    path = changelog_source(d)
    findings: list[str] = []
    if not path.is_file():
        return {"ok": False, "findings": [f"{path} does not exist"], "entries": []}
    lines = path.read_text(encoding="utf-8").splitlines()
    if not lines or lines[0].strip() != "# Changelog":
        findings.append("line 1 must be '# Changelog'")
    entries = changelog_entries(d)
    for e in entries:
        if e["version"] is None:
            findings.append(f"line {e['line']}: heading is not '## [X.Y.Z] - YYYY-MM-DD': {e['raw']!r}")
        elif e["version"] != "Unreleased":
            if not semver_key(e["version"]):
                findings.append(f"line {e['line']}: version {e['version']!r} is not MAJOR.MINOR.PATCH")
            if not e["date"] or not DATE.match(e["date"]):
                findings.append(f"line {e['line']}: version {e['version']} needs a date as YYYY-MM-DD")
    released = [e for e in entries if e["version"] not in (None, "Unreleased")]
    seen: set[str] = set()
    for e in released:
        if e["version"] in seen:
            findings.append(f"line {e['line']}: duplicate entry for {e['version']}")
        seen.add(e["version"])
    keys = [semver_key(e["version"]) for e in released]
    for a, b, e in zip(keys, keys[1:], released[1:]):
        if a and b and not a > b:
            findings.append(f"line {e['line']}: {e['version']} is not older than the entry above it")
    if not released:
        findings.append("no released version entry found")
    elif current and released[0]["version"] != current:
        findings.append(f"top entry is {released[0]['version']} but SKILL.md metadata.version is {current}")
    return {"ok": not findings, "current_version": current, "findings": findings,
            "entries": [{k: v for k, v in e.items() if k != "raw"} for e in entries]}


def main(argv: list[str]) -> int:
    if len(argv) < 2 or argv[1] not in {"state", "history", "check", "move"}:
        fail("unknown or missing subcommand", " ".join(argv[1:]) or "none",
             "use: skill_versions.py state|history [--accept-rename] | check|move <skill-dir>")
    d = skill_dir_arg(argv)
    accept = len(argv) == 4
    if argv[1] == "state":
        print(json.dumps(state(d, accept), indent=2))
        return 0
    if argv[1] == "move":
        print(json.dumps(move_legacy(d), indent=2))
        return 0
    if argv[1] == "history":
        root = Path(git(d, "rev-parse", "--show-toplevel").strip())
        rel = (d / "SKILL.md").relative_to(root).as_posix()
        trans, _ = history(root, head_path(root, rel) if has_commits(root) else rel, accept)
        print(json.dumps(trans, indent=2))
        return 0
    result = check(d)
    print(json.dumps(result, indent=2))
    if not result["ok"]:
        print("Error: CHANGELOG.md has findings (see JSON 'findings'). "
              "Fix: correct each listed line, then re-run check.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
