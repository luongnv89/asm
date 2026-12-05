// Property test for ec19d80 (#106): readCache treated cached data of 0, false
// or "" as a miss ("!entry.data"), so a fresh cache was refetched. Documented
// by the commit message ("explicit null/undefined checks ... avoiding false
// cache misses for values like 0, false, or empty string") and by
// fetchWithCache's doc: "Returns cached data if fresh (within TTL)".
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { fetchWithCache } from "../utils/http";

const SEED = 106;
const CACHE_URL = "http://127.0.0.1:9/never-fetched.json";

describe("fetchWithCache with falsy cached data (ec19d80)", () => {
  let dir: string;
  let cachePath: string;
  const fetchMock = vi.fn(async (): Promise<Response> => {
    throw new Error("network is disabled in this test");
  });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "asm-prop-cache-"));
    cachePath = join(dir, "cache.json");
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  });

  async function writeFresh(data: unknown): Promise<void> {
    await writeFile(
      cachePath,
      JSON.stringify({
        fetched_at: new Date().toISOString(),
        ttl_seconds: 86400,
        data,
      }),
      "utf-8",
    );
  }

  it("returns any fresh non-null cached value without fetching", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof<fc.Arbitrary<unknown>[]>(
          fc.constantFrom<unknown>(0, false, "", [], {}),
          fc.integer(),
          fc.boolean(),
          fc.string({ maxLength: 8 }),
          fc.array(fc.integer(), { maxLength: 4 }),
          fc.dictionary(fc.stringMatching(/^[a-z]{1,5}$/), fc.boolean(), {
            maxKeys: 3,
          }),
        ),
        async (value) => {
          // What the cache file can hold: JSON has no -0 and no undefined.
          const stored: unknown = JSON.parse(JSON.stringify(value));
          fc.pre(stored !== null);
          await writeFresh(stored);

          const result = await fetchWithCache<unknown>(CACHE_URL, cachePath);

          expect(result).toEqual(stored);
          expect(fetchMock).not.toHaveBeenCalled();
        },
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("returns the reported falsy values from a fresh cache", async () => {
    for (const value of [0, false, ""]) {
      await writeFresh(value);
      expect(await fetchWithCache<unknown>(CACHE_URL, cachePath)).toBe(value);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still treats a null payload as a miss", async () => {
    await writeFresh(null);
    expect(await fetchWithCache<unknown>(CACHE_URL, cachePath)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
