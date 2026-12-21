import { describe, test, expect, vi, afterEach } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { runCliInProcess } from "../cli-test-harness";
import * as shared from "./shared";

// Interactive `config reset` and `config edit`: the paths cli-config.test.ts
// cannot reach without a TTY or an editor.
describe("asm config: interactive reset and edit", () => {
  let dir: string | null = null;
  const origIsTTY = process.stdin.isTTY;

  afterEach(async () => {
    vi.restoreAllMocks();
    process.stdin.isTTY = origIsTTY;
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = null;
  });

  async function configDirWith(content: string): Promise<string> {
    dir = await mkdtemp(join(tmpdir(), "asm-config-cmd-"));
    await writeFile(join(dir, "config.json"), content, "utf-8");
    return dir;
  }

  test("reset prompt answered 'n' aborts and leaves the config alone", async () => {
    const cfg = await configDirWith('{"version":1,"providers":[]}');
    process.stdin.isTTY = true;
    const ask = vi.spyOn(shared, "readLine").mockResolvedValue("n");
    const res = await runCliInProcess(["config", "reset"], {
      env: { ASM_CONFIG_DIR: cfg },
    });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(res.exitCode).toBe(0);
    expect(res.stderr).toContain("Reset config to defaults?");
    expect(res.stderr).toContain("Aborted.");
    expect(await readFile(join(cfg, "config.json"), "utf-8")).toBe(
      '{"version":1,"providers":[]}',
    );
  });

  test("reset prompt answered 'YES' resets to the defaults", async () => {
    const cfg = await configDirWith('{"version":1,"providers":[]}');
    process.stdin.isTTY = true;
    vi.spyOn(shared, "readLine").mockResolvedValue("YES");
    const res = await runCliInProcess(["config", "reset"], {
      env: { ASM_CONFIG_DIR: cfg },
    });
    expect(res.exitCode).toBe(0);
    expect(res.stderr).toContain("Config reset to defaults.");
    const saved = JSON.parse(await readFile(join(cfg, "config.json"), "utf-8"));
    expect(saved.providers.length).toBeGreaterThanOrEqual(4);
  });

  test("edit opens $VISUAL on the config file path", async () => {
    const cfg = await configDirWith('{"version":1,"providers":[]}');
    const configPath = join(cfg, "config.json");
    // The editor records the path it was given, so the test sees what asm passed.
    const res = await runCliInProcess(["config", "edit"], {
      env: {
        ASM_CONFIG_DIR: cfg,
        VISUAL: `sh -c 'printf %s "$0" > "$0.seen"'`,
      },
    });
    expect(res.exitCode).toBe(0);
    expect(await readFile(configPath + ".seen", "utf-8")).toBe(configPath);
  });

  test("edit with a missing editor binary fails instead of hanging", async () => {
    const cfg = await configDirWith('{"version":1,"providers":[]}');
    const res = await runCliInProcess(["config", "edit"], {
      env: { ASM_CONFIG_DIR: cfg, VISUAL: "asm-test-no-such-editor-xyz" },
    });
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("Fatal error");
  });
});
