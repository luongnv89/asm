/**
 * Per-file vitest sandbox so in-process tests never touch the developer's
 * real home or ~/.config/agent-skill-manager.
 *
 * HOME/USERPROFILE cover os.homedir() (scanner, uninstaller, ~ expansion).
 * ASM_CONFIG_DIR is the explicit product override read by getConfigDir().
 */
import { afterAll } from "vitest";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const hostHome = process.env.HOME ?? process.env.USERPROFILE ?? "";
const sandboxHome = mkdtempSync(join(tmpdir(), "asm-vitest-"));
const sandboxConfigDir = join(sandboxHome, ".config", "agent-skill-manager");

process.env.ASM_TEST_HOST_HOME = hostHome;
process.env.HOME = sandboxHome;
process.env.USERPROFILE = sandboxHome;
process.env.ASM_CONFIG_DIR = sandboxConfigDir;
mkdirSync(sandboxConfigDir, { recursive: true });

// No background git maintenance in any repo a test builds: after a commit git
// holds .git/objects/maintenance.lock for a moment, and tests that compare
// whole-tree snapshots saw it come and go (#1044). Appended, so a git
// configuration already passed through the environment is kept.
const gitConfigCount = Number(process.env.GIT_CONFIG_COUNT ?? "0") || 0;
process.env[`GIT_CONFIG_KEY_${gitConfigCount}`] = "maintenance.auto";
process.env[`GIT_CONFIG_VALUE_${gitConfigCount}`] = "false";
process.env[`GIT_CONFIG_KEY_${gitConfigCount + 1}`] = "gc.auto";
process.env[`GIT_CONFIG_VALUE_${gitConfigCount + 1}`] = "0";
process.env.GIT_CONFIG_COUNT = String(gitConfigCount + 2);

afterAll(() => {
  rmSync(sandboxHome, { recursive: true, force: true });
});
