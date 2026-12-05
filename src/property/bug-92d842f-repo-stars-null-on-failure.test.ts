// Property test for 92d842f (#598): every failure path of the catalog's
// star fetch published 0 stars, indistinguishable from "zero stars".
// Documented by src/repo-stars.ts: "failures resolve to null (unknown),
// never 0" and "a committed baseline supplies the last known value when a
// fetch fails", and by src/repo-stars.test.ts.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  collectRepoStars,
  fetchRepoStars,
  resolveRepoStars,
} from "../repo-stars";

const SEED = 598;

type Outcome =
  | { kind: "ok"; stars: number }
  | { kind: "throw" }
  | { kind: "status"; status: number }
  | { kind: "bad-json" }
  | { kind: "no-count"; body: unknown };

const failure: fc.Arbitrary<Outcome> = fc.oneof(
  fc.constant<Outcome>({ kind: "throw" }),
  fc
    .constantFrom(301, 400, 401, 403, 404, 422, 429, 500, 502, 503)
    .map((status): Outcome => ({ kind: "status", status })),
  fc.constant<Outcome>({ kind: "bad-json" }),
  fc
    .constantFrom<unknown>(
      {},
      [],
      { message: "Not Found" },
      { stargazers_count: "45900" },
      { stargazers_count: null },
    )
    .map((body): Outcome => ({ kind: "no-count", body })),
);
const success: fc.Arbitrary<Outcome> = fc
  .integer({ min: 0, max: 500_000 })
  .map((stars): Outcome => ({ kind: "ok", stars }));

function respond(outcome: Outcome): unknown {
  if (outcome.kind === "throw") throw new Error("network down");
  const status = outcome.kind === "status" ? outcome.status : 200;
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (): string | null => null },
    json: async (): Promise<unknown> => {
      if (outcome.kind === "bad-json") throw new Error("not json");
      if (outcome.kind === "no-count") return outcome.body;
      // An error status with a body that says 0 must still be a failure.
      return { stargazers_count: outcome.kind === "ok" ? outcome.stars : 0 };
    },
  };
}

function fetchFor(byKey: Map<string, Outcome>): typeof fetch {
  return (async (url: unknown) => {
    const key = String(url).replace("https://api.github.com/repos/", "");
    const outcome = byKey.get(key);
    if (!outcome) throw new Error(`unexpected url ${String(url)}`);
    return respond(outcome);
  }) as unknown as typeof fetch;
}

describe("star fetch failures are unknown, never 0 (92d842f, #598)", () => {
  it("resolves any failed fetch to null", async () => {
    await fc.assert(
      fc.asyncProperty(
        failure,
        fc.integer({ min: 1, max: 3 }),
        async (outcome, attempts) => {
          const stars = await fetchRepoStars("owner", "repo", {
            fetchImpl: fetchFor(
              new Map<string, Outcome>([["owner/repo", outcome]]),
            ),
            attempts,
            maxWaitMs: 0,
          });
          expect(stars).toBeNull();
        },
      ),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("returns the count of a successful fetch, a real 0 included", async () => {
    await fc.assert(
      fc.asyncProperty(success, async (outcome) => {
        const stars = await fetchRepoStars("owner", "repo", {
          fetchImpl: fetchFor(
            new Map<string, Outcome>([["owner/repo", outcome]]),
          ),
          attempts: 1,
          maxWaitMs: 0,
        });
        expect(stars).toBe(outcome.kind === "ok" ? outcome.stars : null);
      }),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("gives a failed repo its baseline value or null", async () => {
    const repo = fc.record({
      outcome: fc.oneof(success, failure),
      baseline: fc.option(fc.integer({ min: 0, max: 500_000 }), {
        nil: undefined,
      }),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(repo, { minLength: 1, maxLength: 12 }),
        async (repos) => {
          const keys = repos.map((_, i) => `owner${i}/repo${i}`);
          const byKey = new Map<string, Outcome>();
          const baseline: Record<string, number> = {};
          repos.forEach((r, i) => {
            byKey.set(keys[i], r.outcome);
            if (r.baseline !== undefined) baseline[keys[i]] = r.baseline;
          });

          const { stars, failures } = await collectRepoStars(keys, {
            fetchImpl: fetchFor(byKey),
            attempts: 1,
            maxWaitMs: 0,
          });
          const { values, unknown } = resolveRepoStars(keys, stars, baseline);

          const failed = keys.filter((_, i) => repos[i].outcome.kind !== "ok");
          expect([...failures].sort()).toEqual([...failed].sort());
          repos.forEach((r, i) => {
            const expected =
              r.outcome.kind === "ok" ? r.outcome.stars : (r.baseline ?? null);
            expect(values.get(keys[i])).toBe(expected);
          });
          expect(unknown).toEqual(
            keys.filter(
              (_, i) =>
                repos[i].outcome.kind !== "ok" &&
                repos[i].baseline === undefined,
            ),
          );
        },
      ),
      { seed: SEED, numRuns: 50 },
    );
  });

  it("keeps a rate-limited 45.9k-star repo at its last known value", async () => {
    const key = "sickn33/antigravity-awesome-skills";
    const limited = fetchFor(
      new Map<string, Outcome>([[key, { kind: "status", status: 403 }]]),
    );
    expect(
      await fetchRepoStars("sickn33", "antigravity-awesome-skills", {
        fetchImpl: limited,
        attempts: 2,
        maxWaitMs: 0,
      }),
    ).toBeNull();
    const { stars } = await collectRepoStars([key], {
      fetchImpl: limited,
      attempts: 1,
      maxWaitMs: 0,
    });
    expect(
      resolveRepoStars([key], stars, { [key]: 45900 }).values.get(key),
    ).toBe(45900);
    expect(resolveRepoStars([key], stars, {}).values.get(key)).toBeNull();
  });
});
