// Property test for 76d6655 (#291): mergeWithDefaults pushed every newly
// introduced built-in provider to the end of a saved config, ignoring the
// DEFAULT_PROVIDERS priority order. Documented by the comments in
// mergeWithDefaults ("DEFAULT_PROVIDERS ordering wins for built-ins", "keeps
// user-added providers in place") and src/config.test.ts.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDefaultConfig, loadConfig } from "../config";

const SEED = 0x76d6655;
const DEFAULT_NAMES = getDefaultConfig().providers.map((p) => p.name);
const isBuiltIn = (name: string): boolean => DEFAULT_NAMES.includes(name);

interface Saved {
  name: string;
  enabled: boolean;
}

/** Loads a saved config holding `saved` providers, in a throwaway config dir. */
async function mergedProviders(saved: Saved[]) {
  const dir = await mkdtemp(join(tmpdir(), "asm-prop-291-"));
  const before = process.env.ASM_CONFIG_DIR;
  process.env.ASM_CONFIG_DIR = dir;
  try {
    await writeFile(
      join(dir, "config.json"),
      JSON.stringify({
        version: 1,
        providers: saved.map(({ name, enabled }) => ({
          name,
          label: `saved ${name}`,
          global: `~/.${name}/skills`,
          project: `.${name}/skills`,
          enabled,
        })),
        customPaths: [],
        preferences: { defaultScope: "both", defaultSort: "name" },
      }),
      "utf-8",
    );
    return (await loadConfig()).providers;
  } finally {
    if (before === undefined) delete process.env.ASM_CONFIG_DIR;
    else process.env.ASM_CONFIG_DIR = before;
    await rm(dir, { recursive: true, force: true });
  }
}

const customNames = fc.uniqueArray(fc.stringMatching(/^my-[a-z]{2,6}$/), {
  maxLength: 4,
});
const withFlags = (names: string[]) =>
  fc
    .array(fc.boolean(), { minLength: names.length, maxLength: names.length })
    .map((flags) => names.map((name, i) => ({ name, enabled: flags[i] })));

// Any subset of the built-ins and some user-added providers, in any order.
const anyOrder = fc
  .tuple(fc.subarray(DEFAULT_NAMES), customNames)
  .chain(([builtIns, customs]) =>
    fc.shuffledSubarray([...builtIns, ...customs], {
      minLength: builtIns.length + customs.length,
    }),
  )
  .chain(withFlags);

// Built-ins in their DEFAULT_PROVIDERS order (a config written by any version
// that used this order), with user-added providers anywhere between them.
const canonicalOrder = fc
  .tuple(
    fc.subarray(DEFAULT_NAMES),
    customNames,
    fc.array(fc.nat(1000), { minLength: 4, maxLength: 4 }),
  )
  .map(([builtIns, customs, slots]) => {
    const out: string[] = [];
    for (let slot = 0; slot <= builtIns.length; slot++) {
      customs.forEach((custom, i) => {
        if (slots[i] % (builtIns.length + 1) === slot) out.push(custom);
      });
      if (slot < builtIns.length) out.push(builtIns[slot]);
    }
    return out;
  })
  .chain(withFlags);

describe("mergeWithDefaults provider order (76d6655, #291)", () => {
  it("lists every built-in once, in DEFAULT_PROVIDERS order, and drops nothing saved", async () => {
    await fc.assert(
      fc.asyncProperty(anyOrder, async (saved) => {
        const merged = await mergedProviders(saved);
        const names = merged.map((p) => p.name);
        expect(names.filter(isBuiltIn)).toEqual(DEFAULT_NAMES);
        expect(names.filter((n) => !isBuiltIn(n)).sort()).toEqual(
          saved
            .map((s) => s.name)
            .filter((n) => !isBuiltIn(n))
            .sort(),
        );
        // What the user saved wins over the default entry of the same name.
        for (const s of saved) {
          const kept = merged.find((p) => p.name === s.name);
          expect(kept?.enabled).toBe(s.enabled);
          expect(kept?.label).toBe(`saved ${s.name}`);
        }
        // User-added providers saved side by side stay side by side.
        for (let i = 0; i + 1 < saved.length; i++) {
          const a = saved[i].name;
          const b = saved[i + 1].name;
          if (isBuiltIn(a) || isBuiltIn(b)) continue;
          expect(names.indexOf(b)).toBe(names.indexOf(a) + 1);
        }
      }),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("keeps the saved providers in their saved order when new built-ins are slotted in", async () => {
    await fc.assert(
      fc.asyncProperty(canonicalOrder, async (saved) => {
        const merged = await mergedProviders(saved);
        const savedNames = saved.map((s) => s.name);
        const names = merged.map((p) => p.name);
        expect(names.filter(isBuiltIn)).toEqual(DEFAULT_NAMES);
        expect(names.filter((n) => savedNames.includes(n))).toEqual(savedNames);
      }),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("slots a built-in missing from an old config into its priority position", async () => {
    // A config saved before pi existed (the #291 report), in an older order.
    const legacy = [
      "claude",
      "codex",
      "opencode",
      "hermes",
      "openclaw",
      "agents",
      "cursor",
      "copilot",
      "windsurf",
      "antigravity",
      "gemini",
      "cline",
      "roocode",
      "continue",
      "aider",
      "zed",
      "augment",
      "amp",
    ];
    const names = (
      await mergedProviders(legacy.map((name) => ({ name, enabled: true })))
    ).map((p) => p.name);
    expect(names).toEqual(DEFAULT_NAMES);
    // pi sits in its priority slot, not at the end of the list.
    expect(names.indexOf("pi")).toBeGreaterThan(names.indexOf("claude"));
    expect(names.indexOf("pi")).toBeLessThan(names.indexOf("opencode"));
  });

  it("keeps a user-added provider between the built-ins it was saved between", async () => {
    const names = (
      await mergedProviders(
        ["claude", "my-tool", "amp"].map((name) => ({ name, enabled: true })),
      )
    ).map((p) => p.name);
    expect(names.indexOf("claude")).toBeLessThan(names.indexOf("my-tool"));
    expect(names.indexOf("my-tool")).toBeLessThan(names.indexOf("amp"));
    expect(names.filter(isBuiltIn)).toEqual(DEFAULT_NAMES);
  });
});
