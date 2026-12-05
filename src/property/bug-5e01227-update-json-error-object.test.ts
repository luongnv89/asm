// Property test for 5e01227 (#933): when `asm update --json` threw, it
// printed a plain "Error:" line on stderr and nothing on stdout, so a caller
// parsing stdout got no JSON. Documented by the fix ("print a JSON error for
// update --json") and src/cli-update.test.ts: exit 1 and a JSON object whose
// only key is "error".
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCliInProcess } from "../cli-test-harness";

const SEED = 0x5e01227;

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 404 })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * Runs `asm <args>` in a throwaway HOME whose lock file cannot be read: a
 * directory sits in its place, so the read fails inside cmdUpdate (the lock
 * reader re-throws every read error but a missing file).
 */
async function updateWithUnreadableLock(args: string[]) {
  const root = await mkdtemp(join(tmpdir(), "asm-prop-933-"));
  try {
    const home = join(root, "home");
    const cwd = join(root, "cwd");
    const configDir = join(home, ".config", "agent-skill-manager");
    await mkdir(join(configDir, ".skill-lock.json"), { recursive: true });
    await mkdir(join(home, ".claude", "skills"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    const res = await runCliInProcess(args, { cwd, env: { HOME: home } });
    // The failed update installed nothing.
    expect(await readdir(join(home, ".claude", "skills"))).toEqual([]);
    return res;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const skillName = fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/);

describe("update --json failure output (5e01227, #933)", () => {
  it("a thrown update failure exits 1 with a parseable {error} object on stdout", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(
        fc.array(skillName, { maxLength: 3 }),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        async (names, wantRollback, yes, jsonFirst) => {
          // --rollback takes exactly one name; anything else is a usage error.
          const rollback = wantRollback && names.length === 1;
          const rest = [
            ...names,
            ...(rollback ? ["--rollback"] : []),
            ...(yes ? ["-y"] : []),
          ];
          const res = await updateWithUnreadableLock(
            jsonFirst
              ? ["update", "--json", ...rest]
              : ["update", ...rest, "--json"],
          );
          expect(res.exitCode).toBe(1);
          const out: unknown = JSON.parse(res.stdout);
          expect(Object.keys(out as object)).toEqual(["error"]);
          const { error } = out as { error: unknown };
          expect(typeof error).toBe("string");
          expect(error).toContain("EISDIR");
          expect(res.stderr).not.toContain("Fatal error");
        },
      ),
      { seed: SEED, numRuns: 10 },
    );
  });

  it("prints the JSON error for the reported command", async () => {
    if (process.platform === "win32") return;
    const json = await updateWithUnreadableLock([
      "update",
      "c9",
      "--rollback",
      "--json",
    ]);
    expect(json.exitCode).toBe(1);
    const out = JSON.parse(json.stdout) as { error: string };
    expect(Object.keys(out)).toEqual(["error"]);
    expect(out.error).toContain("EISDIR");

    const machine = await updateWithUnreadableLock([
      "update",
      "c9",
      "--rollback",
      "--machine",
    ]);
    expect(machine.exitCode).toBe(1);
    expect(
      (JSON.parse(machine.stdout) as { error: { code: string } }).error.code,
    ).toBe("UNKNOWN_ERROR");
  });
});
