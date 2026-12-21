import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

const hasPython =
  spawnSync("python3", ["--version"], { stdio: "ignore" }).status === 0;
const checker = resolve("scripts/check-commit-msg.py");

describe.skipIf(!hasPython)("commit-msg hook", () => {
  it.each([
    ["# template\n\nfeat(ui)!: change layout", "#", 0],
    ["; template\nfeat: valid subject", ";", 0],
    ["# actual subject\nfeat: second line", ";", 1],
    ["; template only", ";", 1],
    ["invalid subject\n\nfix: body", "#", 1],
    ["fixup! original subject", "#", 0],
    ['Revert "original subject"', "#", 0],
  ] as const)(
    "checks %s with comment prefix %s",
    (message, prefix, expected) => {
      const cwd = mkdtempSync(join(tmpdir(), "asm-commit-msg-"));
      onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
      const path = join(cwd, "COMMIT_EDITMSG");
      writeFileSync(path, message + "\n");
      const result = spawnSync("python3", [checker, path], {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "core.commentChar",
          GIT_CONFIG_VALUE_0: prefix,
        },
      });
      expect(result.status, result.stderr).toBe(expected);
      if (expected === 1)
        expect(result.stderr).toContain("subject is not a Conventional Commit");
    },
  );
});
