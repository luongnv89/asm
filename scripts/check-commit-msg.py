#!/usr/bin/env python3
"""commit-msg hook: the subject line must follow Conventional Commits.

<type>[(scope)][!]: <description>, with the types this repository uses.
Messages git writes itself (merge, revert, reapply, fixup!/squash!/amend!)
pass unchanged.
"""
import re
import subprocess
import sys

TYPES = "build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test"
PATTERN = re.compile(r"^(%s)(\([^()\s][^()]*\))?!?: \S" % TYPES)
GIT_WRITTEN = ("Merge ", 'Revert "', 'Reapply "', "fixup! ", "squash! ", "amend! ")


def main(path):
    # Let Git interpret core.commentChar and core.commentString for this repo.
    with open(path, "rb") as handle:
        message = subprocess.check_output(
            ["git", "stripspace", "--strip-comments"], stdin=handle
        )
    subject = message.partition(b"\n")[0].decode("utf-8", errors="replace")
    if subject.startswith(GIT_WRITTEN) or PATTERN.match(subject):
        return 0
    sys.stderr.write(
        "commit-msg: subject is not a Conventional Commit: %r\n"
        "expected <type>[(scope)][!]: <description>, type one of: %s\n"
        % (subject, TYPES.replace("|", ", "))
    )
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
