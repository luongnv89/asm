// Property test for dea1319 (#115): a bundle named ".." sanitized to ".." and
// was saved as "...json". Documented in sanitizeBundleName ("Strip leading and
// trailing dots to prevent names like '..' producing '...json'") and by
// src/bundler.test.ts: "throws when bundle name is '..'".
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { basename, dirname, join } from "path";
import { getBundleDir, saveBundle } from "../bundler";
import type { BundleManifest } from "../utils/types";

const SEED = 115;
const INVALID = /Invalid bundle name/;
const nameChar = fc.constantFrom(
  ".",
  ".",
  "-",
  "_",
  " ",
  "/",
  "a",
  "Z",
  "9",
  "!",
);
const bundleName = fc
  .array(nameChar, { minLength: 1, maxLength: 10 })
  .map((chars) => chars.join(""));
const dots = fc.integer({ min: 1, max: 8 }).map((n) => ".".repeat(n));

function bundle(name: string): BundleManifest {
  return {
    version: 1,
    name,
    description: "A test bundle",
    author: "tester",
    createdAt: "2026-01-01T00:00:00.000Z",
    skills: [{ name: "a", installUrl: "github:user/repo" }],
  };
}

describe("bundle file names (dea1319)", () => {
  let configDir: string;

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), "asm-prop-bundle-"));
    vi.stubEnv("ASM_CONFIG_DIR", configDir);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(configDir, { recursive: true, force: true });
  });

  async function save(name: string): Promise<string | Error> {
    return saveBundle(bundle(name)).then(
      (path) => path,
      (err: unknown) => (err instanceof Error ? err : new Error(String(err))),
    );
  }

  it("saves inside the bundle folder under a stem with no edge dots, or refuses", async () => {
    await fc.assert(
      fc.asyncProperty(bundleName, async (name) => {
        const outcome = await save(name);
        if (typeof outcome !== "string") {
          expect(outcome.message).toMatch(INVALID);
          return;
        }
        expect(dirname(outcome)).toBe(getBundleDir());
        const file = basename(outcome);
        expect(file.endsWith(".json")).toBe(true);
        const stem = file.slice(0, -".json".length);
        expect(stem).not.toBe("");
        expect(stem.startsWith(".")).toBe(false);
        expect(stem.endsWith(".")).toBe(false);
      }),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("refuses a name made only of dots", async () => {
    await fc.assert(
      fc.asyncProperty(dots, async (name) => {
        const outcome = await save(name);
        expect(outcome).toBeInstanceOf(Error);
        expect((outcome as Error).message).toMatch(INVALID);
      }),
      { seed: SEED, numRuns: 8 },
    );
  });

  it("refuses the reported name", async () => {
    await expect(saveBundle(bundle(".."))).rejects.toThrow(
      "Invalid bundle name",
    );
  });
});
