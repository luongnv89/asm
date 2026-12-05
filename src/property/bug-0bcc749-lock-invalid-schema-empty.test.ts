// Property test for 0bcc749: readLock accepted { version: 1, skills: null }
// (typeof null === "object"), so callers got a lock whose skills was null.
// Documented by the commit message ("null-skills validation bug") and by
// src/utils/lock.test.ts: "handles invalid schema (skills is null) by
// returning empty lock".
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { readLock } from "../utils/lock";

const SEED = 20260323;
const EMPTY = { version: 1, skills: {} };

const isJson = (text: string): boolean => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

const scalar = fc.oneof(
  fc.constant(null),
  fc.integer(),
  fc.string({ maxLength: 12 }),
  fc.boolean(),
);

// Every way a lock file can miss the schema "version is 1 and skills is a
// non-null object", as the text written to disk.
const invalidLockText: fc.Arbitrary<string> = fc.oneof(
  scalar.map((skills) => JSON.stringify({ version: 1, skills })),
  fc.constant(JSON.stringify({ version: 1 })),
  fc
    .oneof(
      fc.integer().filter((n: number) => n !== 1),
      fc.constantFrom<unknown>("1", null, true, 1.5),
    )
    .map((version) => JSON.stringify({ version, skills: {} })),
  fc.constant(JSON.stringify({ skills: {} })),
  fc
    .oneof(scalar, fc.array(fc.integer(), { maxLength: 3 }))
    .map((top) => JSON.stringify(top)),
  fc.string({ maxLength: 30 }).filter((text: string) => !isJson(text)),
);

const entry = fc.record({
  source: fc.stringMatching(/^github:[a-z]{1,8}\/[a-z]{1,8}$/),
  commitHash: fc.stringMatching(/^[0-9a-f]{7}$/),
  ref: fc.constantFrom("main", "dev"),
  installedAt: fc.constant("2026-03-20T12:00:00Z"),
  provider: fc.constantFrom("claude", "codex"),
});
const validLock = fc.record({
  version: fc.constant(1),
  skills: fc.dictionary(fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/), entry, {
    maxKeys: 4,
  }),
});

describe("readLock schema validation (0bcc749)", () => {
  let dir = "";
  let savedConfigDir: string | undefined;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "asm-prop-lock-"));
    savedConfigDir = process.env.ASM_CONFIG_DIR;
    process.env.ASM_CONFIG_DIR = dir;
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (savedConfigDir === undefined) delete process.env.ASM_CONFIG_DIR;
    else process.env.ASM_CONFIG_DIR = savedConfigDir;
    await rm(dir, { recursive: true, force: true });
  });

  it("reads any lock file that fails the schema as a valid empty lock", async () => {
    await fc.assert(
      fc.asyncProperty(invalidLockText, async (text: string) => {
        await writeFile(join(dir, ".skill-lock.json"), text, "utf-8");
        const lock = await readLock();
        expect(lock).toEqual(EMPTY);
        expect(Object.keys(lock.skills)).toEqual([]);
      }),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("returns a lock file that meets the schema as written", async () => {
    await fc.assert(
      fc.asyncProperty(validLock, async (data) => {
        await writeFile(
          join(dir, ".skill-lock.json"),
          JSON.stringify(data),
          "utf-8",
        );
        expect(await readLock()).toEqual(data);
      }),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("treats the reported file, skills: null, as corrupt", async () => {
    await writeFile(
      join(dir, ".skill-lock.json"),
      JSON.stringify({ version: 1, skills: null }),
      "utf-8",
    );
    const lock = await readLock();
    expect(lock.version).toBe(1);
    expect(lock.skills).toEqual({});
  });
});
