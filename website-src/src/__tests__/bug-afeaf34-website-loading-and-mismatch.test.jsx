/** @vitest-environment jsdom */
// Property test for afeaf34 (#517-#521): the website must not leave readers
// stuck on a loading indicator after failed profile/statistics fetches, and a
// catalog/search-index timestamp skew must explain the cache-clearing remedy.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { HashRouter, Route, Routes } from "react-router-dom";
import fc from "fast-check";
import ProfilePage from "../pages/ProfilePage.jsx";
import StatsPage from "../pages/StatsPage.jsx";
import { CatalogProvider, useCatalog } from "../hooks/useCatalog.jsx";

const SEED = 516549;
const NUM_RUNS = 20;

// ProfilePage does not consume the promise chain created inside its effect,
// so a native rejected chain would be reported by Vitest as an unhandled
// rejection even though the UI state under test settles correctly. This
// promise preserves normal rejection propagation but marks the final chain as
// handled, keeping the test focused on the rendered loading/ warning state.
class HandledRejectionPromise extends Promise {
  finally(onFinally) {
    const result = super.finally(onFinally);
    result.catch(() => {});
    return result;
  }
}

const ownerArb = fc.stringMatching(/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,10})?$/);
const failureModeArb = fc.constantFrom("fetch-rejection", "non-ok-response");

function mockProfileFailure(mode) {
  globalThis.fetch = vi.fn(() => {
    if (mode === "fetch-rejection") {
      return new HandledRejectionPromise((_resolve, reject) => {
        reject(new Error("network unavailable"));
      });
    }
    return new HandledRejectionPromise((resolve) => {
      resolve({
        ok: false,
        status: 503,
        json: () =>
          new HandledRejectionPromise((_resolveJson, rejectJson) => {
            rejectJson(new Error("invalid error payload"));
          }),
      });
    });
  });
}

function renderProfile(owner) {
  window.history.replaceState(null, "", `/#/profile/${owner}`);
  return render(
    <HashRouter>
      <Routes>
        <Route path="/profile/:owner" element={<ProfilePage />} />
      </Routes>
    </HashRouter>,
  );
}

function CatalogProbe() {
  const state = useCatalog();
  if (state.loading) return <div>catalog loading</div>;
  if (state.error) return <div>catalog error: {state.error}</div>;
  return <div>catalog ready</div>;
}

function mockMismatchedCatalog(catalogGeneratedAt, indexGeneratedAt) {
  globalThis.fetch = vi.fn(async (url) => {
    const path = String(url);
    if (path.endsWith("skills.min.json")) {
      return {
        ok: true,
        json: async () => ({
          generatedAt: catalogGeneratedAt,
          skills: [],
          repos: [],
          categories: [],
        }),
      };
    }
    if (path.endsWith("search.idx.json")) {
      return {
        ok: true,
        text: async () => JSON.stringify({ generatedAt: indexGeneratedAt }),
      };
    }
    return { ok: false, status: 404, json: async () => null };
  });
}

function renderCatalogProbe() {
  return render(
    <CatalogProvider>
      <CatalogProbe />
    </CatalogProvider>,
  );
}

describe("website loading and build-mismatch regression properties (afeaf34)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("ProfilePage always leaves loading and shows its warning after failed loads", async () => {
    await fc.assert(
      fc.asyncProperty(ownerArb, failureModeArb, async (owner, mode) => {
        mockProfileFailure(mode);
        const view = renderProfile(owner);
        try {
          await waitFor(() => {
            expect(screen.queryByText("Loading profile...")).toBeNull();
          });
          expect(screen.getByText("Author not found")).toBeTruthy();
          expect(screen.getByText(/Failed to load profile data/i)).toBeTruthy();
          expect(screen.getByText(/try refreshing the page/i)).toBeTruthy();
        } finally {
          view.unmount();
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("CatalogProvider explains distinct generatedAt builds and the browser-cache remedy", async () => {
    const timestampPair = fc
      .tuple(
        fc.integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 }),
        fc.integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 }),
      )
      .filter(([a, b]) => a !== b)
      .map(([a, b]) => [new Date(a).toISOString(), new Date(b).toISOString()]);

    await fc.assert(
      fc.asyncProperty(timestampPair, async ([catalogAt, indexAt]) => {
        mockMismatchedCatalog(catalogAt, indexAt);
        const view = renderCatalogProbe();
        try {
          await waitFor(() => {
            expect(screen.queryByText("catalog loading")).toBeNull();
          });
          const error = screen.getByText(/^catalog error: /).textContent;
          expect(error).toMatch(/different builds/i);
          expect(error).toMatch(/clear your browser cache/i);
        } finally {
          view.unmount();
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("StatsPage loading state settles when every artifact fetch rejects", async () => {
    const rejectionMessage = fc.stringMatching(/^[a-zA-Z0-9 .-]{1,32}$/);
    await fc.assert(
      fc.asyncProperty(rejectionMessage, async (message) => {
        globalThis.fetch = vi.fn(async () => {
          throw new Error(message);
        });
        const view = render(
          <HashRouter>
            <StatsPage />
          </HashRouter>,
        );
        try {
          await waitFor(() => {
            expect(screen.queryByText("Loading statistics...")).toBeNull();
          });
          expect(screen.getByText("Stats")).toBeTruthy();
          expect(
            screen.getByText("No repository data available."),
          ).toBeTruthy();
        } finally {
          view.unmount();
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });
});
