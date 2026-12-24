// Property test for 7643228 (#629, #641): `asm bundle install` resolved the
// tool outside its try/catch, so dismissing the tool picker with Esc ended in
// a "Fatal error:" stack trace while the skill and scope pickers aborted
// cleanly. The fix states the rule ("dismissing any of the three pickers
// aborts with a friendly message, not a stack trace"; "an Esc dismissal aborts
// with a message and exit 1"), as does src/commands/bundle.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadBundle: vi.fn(),
  checkboxPicker: vi.fn(),
  promptInstallScope: vi.fn(),
  selectBundleSkills: vi.fn(),
  readLine: vi.fn(),
}));

vi.mock("../bundler", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../bundler")>()),
  loadBundle: (...a: unknown[]) => mocks.loadBundle(...a),
}));
vi.mock("../utils/checkbox-picker", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/checkbox-picker")>()),
  checkboxPicker: (...a: unknown[]) => mocks.checkboxPicker(...a),
}));
vi.mock("../commands/install-prompts", () => ({
  promptInstallScope: (...a: unknown[]) => mocks.promptInstallScope(...a),
  selectBundleSkills: (...a: unknown[]) => mocks.selectBundleSkills(...a),
}));
vi.mock("../commands/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../commands/shared")>()),
  readLine: (...a: unknown[]) => mocks.readLine(...a),
}));

import fc from "fast-check";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "../cli";
import { cmdBundle } from "../commands/bundle";
import { getDefaultConfig } from "../config";

const SEED = 0x7643228;
const TOOL_COUNT = getDefaultConfig().providers.length;

class ExitError extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

let err: string[];
const origIsTTY = process.stdin.isTTY;

function setTTY(value: boolean | undefined): void {
  Object.defineProperty(process.stdin, "isTTY", {
    value,
    configurable: true,
  });
}

/**
 * Runs `asm bundle install demo <flags>` against a saved config with the
 * given tools enabled, in a throwaway config dir. The tool picker, when it
 * renders, is dismissed (it answers with no selection, as Esc does).
 */
async function bundleInstall(
  isTTY: boolean,
  enabled: boolean[],
  skillCount: number,
  flags: string[],
) {
  const dir = await mkdtemp(join(tmpdir(), "asm-prop-629-"));
  const before = process.env.ASM_CONFIG_DIR;
  process.env.ASM_CONFIG_DIR = dir;
  try {
    const config = getDefaultConfig();
    config.providers.forEach((p, i) => {
      p.enabled = enabled[i];
    });
    await writeFile(join(dir, "config.json"), JSON.stringify(config), "utf-8");

    err = [];
    vi.clearAllMocks();
    mocks.loadBundle.mockResolvedValue({
      name: "demo",
      description: "demo bundle",
      skills: Array.from({ length: skillCount }, (_, i) => ({
        name: `skill-${i}`,
        installUrl: `/nonexistent-asm-property/skill-${i}`,
      })),
    });
    mocks.checkboxPicker.mockResolvedValue([]);
    mocks.promptInstallScope.mockResolvedValue("global");
    mocks.selectBundleSkills.mockImplementation(
      async (skills: unknown) => skills,
    );
    mocks.readLine.mockResolvedValue("y");
    setTTY(isTTY);

    const thrown: unknown = await cmdBundle(
      parseArgs(["node", "asm", "bundle", "install", "demo", ...flags]),
    ).then(
      () => null,
      (e: unknown) => e,
    );
    return thrown;
  } finally {
    if (before === undefined) delete process.env.ASM_CONFIG_DIR;
    else process.env.ASM_CONFIG_DIR = before;
    await rm(dir, { recursive: true, force: true });
  }
}

// Which tools are enabled: any mix with at least two enabled.
const severalEnabled = fc
  .tuple(
    fc.array(fc.boolean(), { minLength: TOOL_COUNT, maxLength: TOOL_COUNT }),
    fc.nat(TOOL_COUNT - 1),
    fc.nat(TOOL_COUNT - 2),
  )
  .map(([flags, first, gap]) =>
    flags.map(
      (flag, i) => flag || i === first || i === (first + 1 + gap) % TOOL_COUNT,
    ),
  );

// Flags that leave the tool unresolved: -y does not skip the tool picker.
const flags = fc.subarray(["-y", "--scope global", "--scope project"], {
  maxLength: 2,
});

/** The run stopped as a clean abort: exit 1 and one plain message. */
function expectCleanAbort(thrown: unknown, message: string): void {
  expect(thrown).toBeInstanceOf(ExitError);
  expect((thrown as ExitError).code).toBe(1);
  expect(err.join("\n")).toContain(message);
  // Nothing after the tool step ran.
  expect(mocks.selectBundleSkills).not.toHaveBeenCalled();
  expect(mocks.promptInstallScope).not.toHaveBeenCalled();
  expect(mocks.readLine).not.toHaveBeenCalled();
}

beforeEach(() => {
  err = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => {
    err.push(a.join(" "));
  });
  vi.spyOn(process.stderr, "write").mockImplementation(
    (() => true) as typeof process.stderr.write,
  );
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new ExitError(code ?? 0);
  }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  setTTY(origIsTTY);
});

describe("bundle install aborts cleanly when the tool is not resolved (7643228, #629)", () => {
  it("dismissing the tool picker exits 1 with its message, never an escaped error", async () => {
    await fc.assert(
      fc.asyncProperty(
        severalEnabled,
        fc.integer({ min: 1, max: 4 }),
        flags,
        async (enabled, skillCount, picked) => {
          const thrown = await bundleInstall(
            true,
            enabled,
            skillCount,
            picked.flatMap((f) => f.split(" ")),
          );
          expect(mocks.checkboxPicker).toHaveBeenCalledTimes(1);
          expectCleanAbort(thrown, "No tools selected. Aborting.");
        },
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("a tool name that cannot be used exits 1 with its message too", async () => {
    await fc.assert(
      fc.asyncProperty(
        severalEnabled,
        fc.boolean(),
        fc.stringMatching(/^zz[a-z]{1,8}$/),
        flags,
        async (enabled, isTTY, unknown, picked) => {
          const thrown = await bundleInstall(isTTY, enabled, 2, [
            "--tool",
            unknown,
            ...picked.flatMap((f) => f.split(" ")),
          ]);
          expect(mocks.checkboxPicker).not.toHaveBeenCalled();
          expectCleanAbort(thrown, `Unknown provider: "${unknown}"`);
        },
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("aborts the reported run cleanly: a terminal, every default tool enabled, Esc on the tool picker", async () => {
    const everyTool = Array.from({ length: TOOL_COUNT }, () => true);
    const thrown = await bundleInstall(true, everyTool, 2, []);
    expectCleanAbort(thrown, "No tools selected. Aborting.");
    expect(err.join("\n")).not.toContain("Fatal error");
  });
});
