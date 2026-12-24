// Property test for d6b38e7 (#372, #413): runWithConcurrency rejected as soon
// as one mapper call failed, while the other workers went on claiming inputs
// and their calls were still running. Documented by the docstring the fix
// added (src/evaluator-batch.ts): "Workers stop claiming new indexes once
// failure is observed. All already-started mapper calls are awaited ... After
// Promise.all the first error is re-thrown; otherwise the ordered results are
// returned", and by "runWithConcurrency — failure window" in
// src/evaluator-batch.test.ts.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { runWithConcurrency } from "../evaluator-batch";

const SEED = 372;

interface Scenario {
  limit: number;
  /** Per input: how many microtask turns the mapper takes, and its fate. */
  calls: Array<{ ticks: number; fails: boolean }>;
}

const scenario: fc.Arbitrary<Scenario> = fc.record({
  limit: fc.integer({ min: 1, max: 6 }),
  calls: fc.array(
    fc.record({ ticks: fc.nat({ max: 6 }), fails: fc.boolean() }),
    { maxLength: 12 },
  ),
});

async function turns(n: number): Promise<void> {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

async function check(s: Scenario): Promise<void> {
  const started: number[] = [];
  const thrown: Error[] = [];
  let inFlight = 0;
  let maxInFlight = 0;

  const mapper = async (input: number, index: number): Promise<number> => {
    started.push(index);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await turns(s.calls[index].ticks);
      if (s.calls[index].fails) {
        const err = new Error("boom-" + String(index));
        thrown.push(err);
        throw err;
      }
      return input * 2;
    } finally {
      inFlight--;
    }
  };

  const inputs = s.calls.map((_, i) => i);
  let results: number[] | undefined;
  let caught: unknown;
  let rejected = false;
  try {
    results = await runWithConcurrency(inputs, s.limit, mapper);
  } catch (err) {
    rejected = true;
    caught = err;
  }

  // Once the promise settles, every started call has finished.
  expect(inFlight).toBe(0);
  const startedAtSettle = started.length;
  expect(maxInFlight).toBeLessThanOrEqual(Math.max(1, s.limit));

  if (!s.calls.some((c) => c.fails)) {
    expect(rejected).toBe(false);
    expect(results).toEqual(inputs.map((i) => i * 2));
    expect([...started].sort((a, b) => a - b)).toEqual(inputs);
  } else {
    // It rejects with the first error raised, not a later one.
    expect(rejected).toBe(true);
    expect(thrown.length).toBeGreaterThan(0);
    expect(caught).toBe(thrown[0]);
    // Each input is claimed at most once.
    expect(new Set(started).size).toBe(started.length);
  }

  // Nothing is claimed or still running after it settled.
  await turns(40);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(started.length).toBe(startedAtSettle);
  expect(inFlight).toBe(0);
}

describe("runWithConcurrency settles only after started work (d6b38e7, #372)", () => {
  it("awaits every started call and claims nothing after it settles", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (s: Scenario) => {
        await check(s);
      }),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("stops after a fast failure while a slow call is still running", async () => {
    // Two workers: input 0 fails at once, input 1 is slow, inputs 2..5 would
    // be claimed by the surviving worker.
    await check({
      limit: 2,
      calls: [
        { ticks: 0, fails: true },
        { ticks: 6, fails: false },
        { ticks: 1, fails: false },
        { ticks: 1, fails: false },
        { ticks: 1, fails: false },
        { ticks: 1, fails: false },
      ],
    });
  });

  it("returns an empty array for no inputs", async () => {
    await check({ limit: 3, calls: [] });
  });
});
