// Property test for a50f818 (#458, #489): the CLI branch of the entry point
// awaited runCLI with no handler, so a rejection escaped as an unhandled
// rejection, while the TUI branch printed "Fatal error:" and exited 1.
// Documented by the commit message ("CLI branch now has .catch() (was
// missing, TUI branch had it)") and by bin/agent-skill-manager.ts, whose two
// branches now share the same handler.
import { afterEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";

const SEED = 458;

const message = fc.stringMatching(/^[A-Za-z0-9 .:_-]{0,40}$/);
// What runCLI may reject with: an Error of some kind, or a bare value.
const rejection = fc.oneof(
  message.map((m) => new Error(m)),
  message.map((m) => new TypeError(m)),
  message.map((m) => new RangeError(m)),
  message,
  fc.record({ code: fc.constantFrom("ENOENT", "EACCES", "EPIPE") }),
);

async function check(reason: unknown): Promise<void> {
  vi.resetModules();
  const runCLI = vi.fn(() => Promise.reject(reason));
  vi.doMock("../cli", () => ({ isCLIMode: () => true, runCLI }));
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as never);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});

  let escaped: unknown;
  let didEscape = false;
  try {
    await import("../../bin/agent-skill-manager");
  } catch (err) {
    didEscape = true;
    escaped = err;
  }
  const exitCalls = exit.mock.calls.map((c) => c[0]);
  const errorCalls = error.mock.calls.map((c) => [...c]);
  exit.mockRestore();
  error.mockRestore();
  vi.doUnmock("../cli");

  expect(runCLI).toHaveBeenCalledTimes(1);
  // The rejection is handled: reported once, then exit code 1.
  expect(didEscape ? escaped : "handled").toBe("handled");
  expect(errorCalls).toEqual([["Fatal error:", reason]]);
  expect(exitCalls).toEqual([1]);
}

describe("the CLI entry point handles a runCLI rejection (a50f818, #458)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.doUnmock("../cli");
    vi.resetModules();
  });

  it("prints 'Fatal error:' and exits 1 for any rejection", async () => {
    await fc.assert(
      fc.asyncProperty(rejection, async (reason: unknown) => {
        await check(reason);
      }),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("handles a plain Error rejection", async () => {
    await check(new Error("boom"));
  });
});
