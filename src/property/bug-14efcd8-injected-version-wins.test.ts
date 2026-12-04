// Property test for 14efcd8 (#883, PR #916): version.ts always read
// "../../package.json", so a bundled CLI could report another package's
// version instead of the one its build injected. Documented in version.ts
// ("A build injects its own version ... Only source runs read package.json")
// and by src/utils/version.test.ts: "an injected (bundled) version wins".
import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";

const SEED = 883;
const version = fc
  .tuple(
    fc.nat({ max: 99 }),
    fc.nat({ max: 99 }),
    fc.nat({ max: 99 }),
    fc.option(fc.nat({ max: 9 }), { nil: undefined }),
  )
  .map(
    ([major, minor, patch, rc]: [number, number, number, number | undefined]) =>
      `${major}.${minor}.${patch}` + (rc === undefined ? "" : `-rc.${rc}`),
  );
const commit = fc.stringMatching(/^[0-9a-f]{7}$/);

/** Load a fresh copy of the module with the build-time values injected. */
async function loadInjected(
  injectedVersion: string,
  injectedCommit: string,
): Promise<{ VERSION: string; versionString: string }> {
  const savedVersion = process.env.__ASM_VERSION__;
  const savedCommit = process.env.__ASM_COMMIT__;
  process.env.__ASM_VERSION__ = injectedVersion;
  // An injected commit also keeps getCommitHash from starting git.
  process.env.__ASM_COMMIT__ = injectedCommit;
  try {
    vi.resetModules();
    const mod = await import("../utils/version");
    return { VERSION: mod.VERSION, versionString: mod.getVersionString() };
  } finally {
    if (savedVersion === undefined) delete process.env.__ASM_VERSION__;
    else process.env.__ASM_VERSION__ = savedVersion;
    if (savedCommit === undefined) delete process.env.__ASM_COMMIT__;
    else process.env.__ASM_COMMIT__ = savedCommit;
    vi.resetModules();
  }
}

describe("build-injected version (14efcd8, #883)", () => {
  it("reports exactly the injected version, whatever package.json says", async () => {
    await fc.assert(
      fc.asyncProperty(version, commit, async (v: string, c: string) => {
        const loaded = await loadInjected(v, c);
        expect(loaded.VERSION).toBe(v);
        expect(loaded.versionString).toBe(`v${v} (${c})`);
      }),
      { seed: SEED, numRuns: 15 },
    );
  });

  it("reports the injected version of the documented example", async () => {
    const loaded = await loadInjected("9.8.7", "bundled123");
    expect(loaded.VERSION).toBe("9.8.7");
    expect(loaded.versionString).toBe("v9.8.7 (bundled123)");
  });
});
