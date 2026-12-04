// Property test for 77b7390 (#937, PR #945): after #908, -p all threw "No
// enabled provider's agent home exists" for init, link and activate when no
// agent folder was present. Documented by resolveProvider's detectAgents doc
// ("pass false and keep agents as all's primary even when no agent is
// detected (#937)") and the installer test for it.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, realpath, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { resolveProvider } from "../installer";
import type { AppConfig, ProviderConfig } from "../utils/types";

const SEED = 937;

let base: string;
let run = 0;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-77b7390-")));
  run = 0;
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

interface Spec {
  name: string;
  enabled: boolean;
  hasAgentHome: boolean;
}

/** Providers whose agent home is <root>/<name>; only some homes exist. */
async function build(specs: Spec[]): Promise<AppConfig> {
  const root = join(base, "r" + run++);
  await mkdir(root, { recursive: true });
  const providers: ProviderConfig[] = [];
  for (const spec of specs) {
    if (spec.hasAgentHome) await mkdir(join(root, spec.name));
    providers.push({
      name: spec.name,
      label: spec.name,
      global: join(root, spec.name, "skills"),
      project: join(".", spec.name, "skills"),
      enabled: spec.enabled,
    });
  }
  return {
    version: 1,
    providers,
    customPaths: [],
    preferences: { defaultScope: "global", defaultSort: "name" },
  } as unknown as AppConfig;
}

const specsArb = fc.uniqueArray(
  fc.record({
    name: fc.constantFrom(
      "agents",
      "claude",
      "codex",
      "gemini",
      "openclaw",
      "extra",
    ),
    enabled: fc.boolean(),
    hasAgentHome: fc.boolean(),
  }),
  { selector: (spec) => spec.name, minLength: 1, maxLength: 6 },
);

describe("resolveProvider all with detectAgents false (77b7390, #937)", () => {
  it("resolves to the enabled providers whether or not any agent home exists", async () => {
    await fc.assert(
      fc.asyncProperty(specsArb, fc.boolean(), async (specs, isTTY) => {
        const config = await build(specs);
        const enabled = specs.filter((s) => s.enabled).map((s) => s.name);
        const call = resolveProvider(config, "all", isTTY, {
          detectAgents: false,
        });
        if (enabled.length === 0) {
          await expect(call).rejects.toThrow("No providers are enabled");
          return;
        }
        const result = await call;
        expect(result.provider.name).toBe(
          enabled.includes("agents") ? "agents" : enabled[0],
        );
        expect((result.allProviders ?? []).map((p) => p.name)).toEqual(enabled);
        expect(result.skippedProviders).toEqual([]);
      }),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("keeps agents as primary for the reported case: no agent home at all", async () => {
    const specs: Spec[] = [
      { name: "gone", enabled: true, hasAgentHome: false },
      { name: "agents", enabled: true, hasAgentHome: false },
    ];
    const result = await resolveProvider(await build(specs), "all", false, {
      detectAgents: false,
    });
    expect(result.provider.name).toBe("agents");
    expect((result.allProviders ?? []).map((p) => p.name)).toEqual([
      "gone",
      "agents",
    ]);
    expect(result.skippedProviders).toEqual([]);
    // install keeps the #908 detection: the same config has nothing to install to.
    await expect(
      resolveProvider(await build(specs), "all", false),
    ).rejects.toThrow("agent home");
  });
});
