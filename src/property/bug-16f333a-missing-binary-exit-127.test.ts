// Property test for 16f333a (#221, PR #223): runCommand rejected when the
// binary was missing, so callers' "exitCode !== 0" fallbacks (checkGhCli)
// never ran. Documented in runCommand ("Missing binary should surface as a
// non-zero exit code, not a rejection") and by src/utils/spawn.test.ts:
// "surfaces missing binary (ENOENT) as exit code 127".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdtemp, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { runCommand } from "../utils/spawn";

const SEED = 221;
const missingName = fc
  .stringMatching(/^[a-z0-9]{8,16}$/)
  .map((suffix: string) => `asm-nonexistent-${suffix}`);
const args = fc.array(fc.stringMatching(/^[A-Za-z0-9=._-]{0,10}$/), {
  maxLength: 3,
});

describe("runCommand with a missing binary (16f333a, #221)", () => {
  it("resolves with exit code 127 for a program name found nowhere on PATH", async () => {
    await fc.assert(
      fc.asyncProperty(
        missingName,
        args,
        async (name: string, argv: string[]) => {
          const result = await runCommand([name, ...argv]);
          expect(result.exitCode).toBe(127);
          expect(result.stdout).toBe("");
        },
      ),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("resolves with exit code 127 for an absolute path that does not exist", async () => {
    const dir = await mkdtemp(join(tmpdir(), "asm-prop-221-"));
    try {
      await fc.assert(
        fc.asyncProperty(
          missingName,
          args,
          async (name: string, argv: string[]) => {
            const result = await runCommand([join(dir, "bin", name), ...argv]);
            expect(result.exitCode).toBe(127);
          },
        ),
        { seed: SEED, numRuns: 20 },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("resolves for the binary name used in the original regression test", async () => {
    const { exitCode } = await runCommand([
      "asm-nonexistent-binary-for-test-xyz-42",
      "--version",
    ]);
    expect(exitCode).toBe(127);
  });
});
