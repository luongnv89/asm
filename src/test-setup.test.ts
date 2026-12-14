/**
 * Guards the vitest sandbox wired in src/test-setup.ts (vitest setupFiles):
 * in-process tests must never resolve the developer's real home or
 * ~/.config/agent-skill-manager.
 */
import { describe, expect, it } from "vitest";
import { realpathSync } from "node:fs";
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
