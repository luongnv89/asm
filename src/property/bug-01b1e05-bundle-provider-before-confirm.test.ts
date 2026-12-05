// Property test for 01b1e05 (#602): `asm bundle install` confirmed first and
// then resolved the tool with isTTY hardcoded to false, so on a terminal with
// several enabled tools and no --tool it threw "--tool (or --provider) is
// required in non-interactive mode". Documented by the fix ("resolve provider
// before bundle install confirm") and its tests in src/cli-bundle.test.ts.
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

const SEED = 0x01b1e05;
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
 * Runs `asm bundle install demo` (no --tool) against a saved config with the
 * given tools enabled, in a throwaway config dir. The tool picker answers
 * with `picked`, the confirm prompt with `answer`.
 */
async function bundleInstall(
  isTTY: boolean,
  enabled: boolean[],
  picked: number,
  answer: string,
) {
  const dir = await mkdtemp(join(tmpdir(), "asm-prop-602-"));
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
      skills: [
        { name: "skill-a", installUrl: "/nonexistent-asm-property/skill-a" },
      ],
    });
    mocks.checkboxPicker.mockResolvedValue([picked]);
    mocks.promptInstallScope.mockResolvedValue("global");
    mocks.selectBundleSkills.mockImplementation(
      async (skills: unknown) => skills,
    );
    mocks.readLine.mockResolvedValue(answer);
    setTTY(isTTY);

    const thrown: unknown = await cmdBundle(
      parseArgs(["node", "asm", "bundle", "install", "demo"]),
    ).then(
      () => null,
      (e: unknown) => e,
    );
    return { thrown, names: config.providers.map((p) => p.name) };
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

describe("bundle install resolves the tool before confirming (01b1e05, #602)", () => {
  it("on a terminal with several enabled tools it shows the tool picker, then confirms", async () => {
    await fc.assert(
      fc.asyncProperty(
        severalEnabled,
        fc.nat(TOOL_COUNT - 1),
        fc.constantFrom("n", "N", "", "no", "q"),
        async (enabled, picked, answer) => {
          const { thrown, names } = await bundleInstall(
            true,
            enabled,
            picked,
            answer,
          );
          expect(err.join("\n")).not.toContain("non-interactive");
          // The picker was offered every tool, once, before the confirm.
          expect(mocks.checkboxPicker).toHaveBeenCalledTimes(1);
          const [{ items }] = mocks.checkboxPicker.mock.calls[0] as [
            { items: unknown[] },
          ];
          expect(items).toHaveLength(names.length);
          expect(mocks.readLine).toHaveBeenCalledTimes(1);
          expect(mocks.checkboxPicker.mock.invocationCallOrder[0]).toBeLessThan(
            mocks.readLine.mock.invocationCallOrder[0],
          );
          // The picked tool is the one the install goes on with.
          expect(mocks.promptInstallScope).toHaveBeenCalledWith(
            expect.objectContaining({
              provider: expect.objectContaining({ name: names[picked] }),
            }),
          );
          // Declining the confirm is a clean abort.
          expect(thrown).toBeInstanceOf(ExitError);
          expect((thrown as ExitError).code).toBe(0);
          expect(err.join("\n")).toContain("Aborted.");
        },
      ),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("outside a terminal it asks for --tool before any confirm", async () => {
    await fc.assert(
      fc.asyncProperty(severalEnabled, async (enabled) => {
        const { thrown } = await bundleInstall(false, enabled, 0, "y");
        expect(thrown).toBeInstanceOf(ExitError);
        expect((thrown as ExitError).code).toBe(1);
        expect(err.join("\n")).toContain(
          "--tool (or --provider) is required in non-interactive mode",
        );
        expect(mocks.checkboxPicker).not.toHaveBeenCalled();
        expect(mocks.readLine).not.toHaveBeenCalled();
      }),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("does not abort the reported run: a terminal, every default tool enabled, no --tool", async () => {
    const everyTool = Array.from({ length: TOOL_COUNT }, () => true);
    const { thrown } = await bundleInstall(true, everyTool, 0, "n");
    expect(err.join("\n")).not.toContain("non-interactive");
    expect(mocks.checkboxPicker).toHaveBeenCalledTimes(1);
    expect(thrown).toBeInstanceOf(ExitError);
    expect((thrown as ExitError).code).toBe(0);
  });
});
