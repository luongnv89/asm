/**
 * Guards the vitest sandbox wired in src/test-setup.ts (vitest setupFiles):
 * in-process tests must never resolve the developer's real home or
 * ~/.config/agent-skill-manager.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { getConfigDir } from "./config";

const under = (child: string, parent: string) =>
  realpathSync(child).startsWith(realpathSync(parent) + sep);

describe("unit-test sandbox (src/test-setup.ts)", () => {
  it("runs as a vitest setupFile before every test file", () => {
    expect(process.env.ASM_TEST_HOST_HOME).toBeDefined();
  });

  it("points HOME and USERPROFILE at a temp dir, not the host home", () => {
    for (const key of ["HOME", "USERPROFILE"] as const) {
      const value = process.env[key];
      expect(value, key).toBeTruthy();
      expect(under(value!, tmpdir()), `${key}=${value}`).toBe(true);
      expect(value).not.toBe(process.env.ASM_TEST_HOST_HOME);
    }
  });

  // Vacuous unless the suite is launched with these exported, as git does for
  // the pre-push hook: `GIT_DIR=/some/repo/.git npx vitest run src/` (#1050).
  it("clears the git location variables a hook inherits", () => {
    for (const key of ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE"]) {
      expect(process.env[key], key).toBeUndefined();
    }
  });

  it("lets git resolve a temp repo from its cwd", () => {
    const repo = mkdtempSync(join(tmpdir(), "asm-test-setup-git-"));
    try {
      execFileSync("git", ["init", "-q", repo]);
      const gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], {
        cwd: repo,
        encoding: "utf8",
      }).trim();
      expect(realpathSync(gitDir)).toBe(realpathSync(join(repo, ".git")));
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("routes getConfigDir() through ASM_CONFIG_DIR inside the sandbox home", () => {
    const configDir = process.env.ASM_CONFIG_DIR;
    expect(configDir).toBeTruthy();
    expect(under(configDir!, process.env.HOME!)).toBe(true);
    expect(getConfigDir()).toBe(configDir);
    expect(getConfigDir()).not.toBe(
      join(
        process.env.ASM_TEST_HOST_HOME ?? "",
        ".config",
        "agent-skill-manager",
      ),
    );
  });
});
