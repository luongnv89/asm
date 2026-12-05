// Property test for 81c6436 (#108): doctor's checkConfigValid reported a
// config.json missing `version` or `providers` as a warning, although both
// are structurally required. Documented by the fix message ("returns fail for
// missing version/providers fields") and src/doctor.test.ts ("required fields
// enforcement": fail, not warn, naming the missing fields).
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkConfigValid } from "../doctor";

const SEED = 0x81c6436;

/** Runs the check against `raw` as config.json in a throwaway config dir. */
async function checkWith(raw: string) {
  const dir = await mkdtemp(join(tmpdir(), "asm-prop-108-"));
  const before = process.env.ASM_CONFIG_DIR;
  process.env.ASM_CONFIG_DIR = dir;
  try {
    await writeFile(join(dir, "config.json"), raw, "utf-8");
    return await checkConfigValid();
  } finally {
    if (before === undefined) delete process.env.ASM_CONFIG_DIR;
    else process.env.ASM_CONFIG_DIR = before;
    await rm(dir, { recursive: true, force: true });
  }
}

const json = fc.jsonValue({ maxDepth: 2 });

// `undefined` stands for a key that is left out of the file.
const configObject = fc.record({
  // Any JSON value counts as a version; only a missing key does not.
  version: fc.option(json, { nil: undefined }),
  // Only an array counts as providers.
  providers: fc.oneof(
    fc.constant(undefined),
    fc.array(json, { maxLength: 3 }),
    json,
  ),
  rest: fc.dictionary(
    fc.constantFrom("customPaths", "preferences", "note", "extra"),
    json,
  ),
});

describe("checkConfigValid required fields (81c6436, #108)", () => {
  it("fails, never warns, exactly when version or providers is missing", async () => {
    await fc.assert(
      fc.asyncProperty(configObject, async ({ version, providers, rest }) => {
        const config: Record<string, unknown> = { ...rest };
        if (version !== undefined) config.version = version;
        if (providers !== undefined) config.providers = providers;
        // The file is what the check sees: compare against its parsed form.
        const raw = JSON.stringify(config);
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const missing: string[] = [];
        if (parsed.version === undefined) missing.push("version");
        if (!Array.isArray(parsed.providers)) missing.push("providers");

        const result = await checkWith(raw);
        expect(result.name).toBe("Config file valid");
        expect(result.status).not.toBe("warn");
        if (missing.length > 0) {
          expect(result.status).toBe("fail");
          expect(result.message).toBe(
            `Missing required fields: ${missing.join(", ")}`,
          );
          expect(result.fix).toBeDefined();
        } else {
          expect(result.status).toBe("pass");
        }
      }),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("fails the reported shapes", async () => {
    const neither = await checkWith(JSON.stringify({ someOtherField: true }));
    expect(neither.status).toBe("fail");
    expect(neither.message).toBe("Missing required fields: version, providers");

    const noVersion = await checkWith(JSON.stringify({ providers: [] }));
    expect(noVersion.status).toBe("fail");
    expect(noVersion.message).toBe("Missing required fields: version");

    const noProviders = await checkWith(JSON.stringify({ version: 1 }));
    expect(noProviders.status).toBe("fail");
    expect(noProviders.message).toBe("Missing required fields: providers");

    const valid = await checkWith(
      JSON.stringify({ version: 1, providers: [] }),
    );
    expect(valid.status).toBe("pass");
  });
});
