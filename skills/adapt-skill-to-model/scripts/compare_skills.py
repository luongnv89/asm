#!/usr/bin/env python3
"""Compare an original skill folder with its adapted version.

Usage: python compare_skills.py ORIGINAL_DIR NEW_DIR

Prints ERROR lines for things that break a skill, and REVIEW lines for content
that disappeared and needs a reason. Exits 1 if there is any ERROR.
Standard library only. Reads both folders and writes nothing.
"""
import re
import sys
from pathlib import Path

SKIP_DIRS = {".git", "__pycache__", "node_modules"}
RESERVED = ("claude", "anthropic")  # rejected in skill names on upload
LINK = re.compile(r"\]\(([^)\s#]+)(?:#[^)]*)?\)")
BARE_PATH = re.compile(r"(?<![\w/.-])((?:references|scripts|assets)/[\w./-]*\w)")
FENCE = re.compile(r"^[ \t]*(`{3,}|~{3,})[^\n]*\n(.*?)^[ \t]*\1[ \t]*$", re.M | re.S)
NUMBER = re.compile(r"[$€£]?\d[\d,.]*\d%?|[$€£]?\d%?")
PROHIBITION = re.compile(r"\b(never|must not|do not|don't|cannot|only (?:if|when|after)|without (?:approval|asking|confirm\w*)|approv\w+|confirm\w*)\b", re.I)


def files(root):
    return {
        p.relative_to(root).as_posix(): p
        for p in sorted(root.rglob("*"))
        if p.is_file() and not SKIP_DIRS & set(p.relative_to(root).parts)
    }


def read(path):
    return path.read_text(encoding="utf-8", errors="replace").replace("\r\n", "\n")


def frontmatter(text):
    """Return top-level frontmatter keys and values, or None if there is none."""
    m = re.match(r"---\n(.*?)\n---[ \t]*(?:\n|$)", text, re.S)
    if not m:
        return None
    out, key = {}, None
    for line in m.group(1).split("\n"):
        k = re.match(r"([A-Za-z][\w-]*):[ \t]*(.*)", line)
        if k:
            key = k.group(1)
            out[key] = "" if re.fullmatch(r"[>|][+-]?\d?", k.group(2)) else k.group(2).strip("\"'")
        elif key and line.strip():
            out[key] = (out[key] + " " + line.strip()).strip()
    return out


def yaml_faults(text):
    """Name top-level frontmatter values that a YAML parser would reject."""
    m = re.match(r"---\n(.*?)\n---[ \t]*(?:\n|$)", text, re.S)
    faults = []
    for key, value in re.findall(r"^([A-Za-z][\w-]*):[ \t]*(\S.*(?:\n[ \t]+.*)*)", m.group(1) if m else "", re.M):
        if value[0] in "\"'":
            closed = r'"(?:[^"\\]|\\.)*"' if value[0] == '"' else r"'(?:[^']|'')*'"
            if not re.fullmatch(closed + r"\s*(?:\s#.*)?", value, re.S):
                faults.append(f"{key} has an unclosed quote, or text after the closing quote")
        elif value[0] not in "|>[{&*!#" and re.search(r":(?:\s|$)", re.split(r"\s#", value)[0]):
            faults.append(f"{key} contains a colon followed by a space, so it must be quoted")
    return faults


def norm(s):
    return " ".join(s.split())


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    old, new = Path(sys.argv[1]), Path(sys.argv[2])
    for d in (old, new):
        if not (d / "SKILL.md").is_file():
            sys.exit(f"ERROR no SKILL.md in {d}. Pass the skill folder itself: ORIGINAL_DIR, then NEW_DIR.")
    errors, review = [], []
    of, nf = files(old), files(new)
    ofm = frontmatter(read(of["SKILL.md"])) or {}
    nfm = frontmatter(read(nf["SKILL.md"]))

    if nfm is None:
        errors.append("SKILL.md has no frontmatter block")
        nfm = {}
    errors.extend(yaml_faults(read(nf["SKILL.md"])))
    name, desc = nfm.get("name", ""), nfm.get("description", "")
    if not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", name) or len(name) > 64:
        errors.append(f"name {name!r} must be lowercase words joined by hyphens, 64 characters or fewer")
    for word in RESERVED:
        if word in name and word not in ofm.get("name", ""):
            errors.append(f"name contains reserved word {word!r}")
    if not desc:
        errors.append("description is empty")
    if len(desc) > 1024:
        errors.append(f"description is {len(desc)} characters, limit 1024")
    if re.search(r"<[A-Za-z/]", desc):
        errors.append("description contains an XML-style tag")
    for key in sorted(set(ofm) | set(nfm)):
        if ofm.get(key) != nfm.get(key):
            review.append(f"frontmatter {key!r}: {ofm.get(key)!r} -> {nfm.get(key)!r}")

    old_md = {n: read(p) for n, p in of.items() if n.endswith(".md")}
    new_md = {n: read(p) for n, p in nf.items() if n.endswith(".md")}

    for n, text in new_md.items():
        prose = FENCE.sub("", text)
        targets = {t for t in LINK.findall(prose) if not re.match(r"[a-z][a-z0-9+.-]*:|/", t, re.I)}
        for t in sorted(targets | set(BARE_PATH.findall(prose))):
            if not ((nf[n].parent / t).exists() or (new / t).exists()):
                # A path already broken in the original isn't this adaptation's fault.
                known = n in of and ((of[n].parent / t).exists() or (old / t).exists())
                (errors if known or t not in old_md.get(n, "") else review).append(
                    f"{n} points to {t}, which doesn't exist")

    for n in sorted(set(of) - set(nf)):
        review.append(f"file removed: {n}")
    for n in sorted(set(nf) - set(of)):
        review.append(f"file added: {n}")
    for n in sorted(set(of) & set(nf)):
        if not n.endswith(".md") and of[n].read_bytes() != nf[n].read_bytes():
            review.append(f"non-Markdown file changed: {n}")

    new_all = norm("\n".join(new_md.values()))
    new_numbers = set(NUMBER.findall(new_all))
    for n, text in old_md.items():
        for m in FENCE.finditer(text):
            if norm(m.group(2)) and norm(m.group(2)) not in new_all:
                review.append(f"{n}: code block changed or gone: {norm(m.group(2))[:110]}")
        # Frontmatter fields are compared one by one above.
        prose = re.sub(r"\A---\n.*?\n---[ \t]*(?:\n|$)", "", text, flags=re.S) if n == "SKILL.md" else text
        for line in FENCE.sub("", prose).split("\n"):
            body = re.sub(r"^\s*(?:\d+[.)]|[-*+]|#+)\s+", "", line).strip()
            if not body or norm(body) in new_all:
                continue
            gone = [x for x in NUMBER.findall(body) if x not in new_numbers]
            if gone:
                review.append(f"{n}: number {', '.join(gone)} gone: {norm(body)[:140]}")
            elif PROHIBITION.search(body):
                review.append(f"{n}: rule reworded or gone: {norm(body)[:140]}")
            else:
                review.append(f"{n}: text reworded or gone: {norm(body)[:140]}")

    ow = sum(len(t.split()) for t in old_md.values())
    nw = sum(len(t.split()) for t in new_md.values())
    for e in errors:
        print("ERROR ", e)
    for r in review:
        print("REVIEW", r)
    print(f"Markdown words: {ow} -> {nw}. {len(errors)} errors, {len(review)} items to review.")
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
