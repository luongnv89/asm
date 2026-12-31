/** @vitest-environment jsdom */
// Property test for f862014 (#737, #738): SkillDetail fetched the detail JSON
// once, so one transient failure left the raw "Failed to fetch" on the page.
// Documented by the commit message ("Retry network errors (TypeError) and
// HTTP 5xx/408/429 responses up to 2 more times ... Never retry a 404 or a
// JSON parse error ... On final failure, show a role="alert" message ... and
// a Try again button") and by the #737 cases in skill-detail.test.jsx.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { HashRouter } from "react-router-dom";
import fc from "fast-check";
import SkillDetail from "../components/SkillDetail.jsx";

const SEED = 737;
const MAX_ATTEMPTS = 3;
const FULL = "Full description loaded from the detail file";

const baseSkill = {
  id: "test/repo::skills/test-skill::test-skill",
  name: "test-skill",
  description: "A test skill for unit testing",
  owner: "test",
  repo: "repo",
  categories: ["testing"],
  installUrl: "github:test/repo:skills/test-skill",
  license: "MIT",
  version: "1.0.0",
  verified: true,
  hasTools: false,
  tokenCount: 500,
};

// A failure worth retrying: a network error or HTTP 5xx/408/429.
const transient = fc.oneof(
  fc.constant("network"),
  fc.integer({ min: 500, max: 599 }),
  fc.constantFrom(408, 429),
);
// How the attempt after the transient failures ends.
const ending = fc.oneof(
  fc.constant("ok"),
  fc.constant("bad-json"),
  fc.constantFrom(400, 401, 403, 404, 410, 422),
);
const scenario = fc.record({
  failures: fc.array(transient, { maxLength: 4 }),
  ending,
});

let seq = 0;

function respond(step, slim) {
  if (step === "network")
    return Promise.reject(new TypeError("Failed to fetch"));
  if (step === "ok") {
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({ ...slim, description: FULL }),
    });
  }
  if (step === "bad-json") {
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected token < in JSON");
      },
    });
  }
  return Promise.resolve({ ok: false, status: step, json: async () => ({}) });
}

async function check(s) {
  // A fresh detailPath per run: loaded details are cached by path.
  const slim = {
    ...baseSkill,
    detailPath: "skills/bug-f862014-" + String(++seq) + ".json",
  };
  const steps = [...s.failures, s.ending];
  let calls = 0;
  const fetchMock = vi.fn(() =>
    respond(steps[Math.min(calls++, steps.length - 1)], slim),
  );
  vi.stubGlobal("fetch", fetchMock);

  const view = render(
    <HashRouter>
      <SkillDetail slim={slim} />
    </HashRouter>,
  );
  try {
    await act(() => vi.advanceTimersByTimeAsync(10000));

    // Transient failures are retried, up to three attempts in all; the
    // attempt that ends any other way is the last one.
    const expectedCalls = Math.min(s.failures.length + 1, MAX_ATTEMPTS);
    expect(fetchMock).toHaveBeenCalledTimes(expectedCalls);
    expect(screen.queryByText("Loading details…")).toBeNull();

    const loaded = s.failures.length < MAX_ATTEMPTS && s.ending === "ok";
    if (loaded) {
      expect(screen.getByText(FULL)).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    } else {
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toMatch(/Could not load full details/);
      expect(alert.textContent).not.toMatch(/Failed to fetch/);
      expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
      // The summary and the install command stay usable.
      expect(screen.getByText("A test skill for unit testing")).toBeTruthy();
      expect(
        screen.getByText("asm install github:test/repo:skills/test-skill"),
      ).toBeTruthy();
    }
  } finally {
    view.unmount();
    cleanup();
  }
}

describe("SkillDetail retries transient detail failures (f862014, #737)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("makes min(failures + 1, 3) attempts and ends loaded or with an alert", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (s) => {
        await check(s);
      }),
      { seed: SEED, numRuns: 30 },
    );
  });

  it("recovers from one 'Failed to fetch' (the reported failure)", async () => {
    await check({ failures: ["network"], ending: "ok" });
  });

  it("does not retry a 404", async () => {
    await check({ failures: [], ending: 404 });
  });
});
