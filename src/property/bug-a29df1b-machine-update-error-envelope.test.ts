// Property test for a29df1b (#109): when `asm update --machine` or
// `asm outdated --machine` threw, only a human "Error:" line was printed and
// stdout held no JSON. The commit message documents the property: "Wrap
// errors in machine envelope for outdated and update commands", and --machine
// implies --yes so no prompt is shown.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCliInProcess } from "../cli-test-harness";

const SEED = 2907;

interface Sandbox {
  root: string;
  home: string;
  cfg: string;
  project: string;
  env: NodeJS.ProcessEnv;
}

// A throwaway HOME, config dir and working directory under one temp root.
async function makeSandbox(): Promise<Sandbox> {
  const root = await mkdtemp(join(tmpdir(), "asm-prop-a29df1b-"));
  const home = join(root, "home");
  const cfg = join(root, "cfg");
  const project = join(root, "project");
  for (const dir of [home, cfg, project]) await mkdir(dir, { recursive: true });
  return { root, home, cfg, project, env: { HOME: home, ASM_CONFIG_DIR: cfg } };
}

interface Envelope {
  version: number;
  command: string;
  status: string;
  data?: unknown;
  error?: { code: string; message: string };
  meta: Record<string, unknown>;
}

// The lock file is a folder here, so reading it throws before any skill or
// remote is looked at.
async function runWithUnreadableLock(args: string[]) {
  const box = await makeSandbox();
  try {
    await mkdir(join(box.cfg, ".skill-lock.json"), { recursive: true });
    return await runCliInProcess(args, { env: box.env, cwd: box.project });
  } finally {
    await rm(box.root, { recursive: true, force: true });
  }
}

function expectErrorEnvelope(
  res: { stdout: string; stderr: string; exitCode: number },
  command: string,
): void {
  expect(res.exitCode).toBe(1);
  // The whole of stdout is the envelope.
  const out = JSON.parse(res.stdout) as Envelope;
  expect(out.version).toBe(1);
  expect(out.command).toBe(command);
  expect(out.status).toBe("error");
  expect(out.data).toBeUndefined();
  expect(typeof out.error?.code).toBe("string");
  expect(typeof out.error?.message).toBe("string");
  expect(out.error?.message.length).toBeGreaterThan(0);
  expect(typeof out.meta.duration_ms).toBe("number");
  // No confirmation prompt on either stream.
  expect(res.stdout + res.stderr).not.toContain("[y/N]");
  expect(res.stdout + res.stderr).not.toContain("[Y/n]");
}

const invocation = fc
  .tuple(
    fc.constantFrom("update", "outdated"),
    fc.uniqueArray(fc.stringMatching(/^pt-[a-z]{3,8}$/), { maxLength: 3 }),
    fc.subarray(["--yes", "--no-color"]),
    fc.boolean(),
  )
  .map(([command, names, extras, machineFirst]) => {
    // Only `update` takes skill names.
    const rest = [...(command === "update" ? names : []), ...extras];
    return {
      command,
      args: machineFirst
        ? [command, "--machine", ...rest]
        : [command, ...rest, "--machine"],
    };
  });

describe("update/outdated --machine wrap a thrown error (a29df1b, #109)", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 404 })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("prints one error envelope and exits 1 for any update or outdated call", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(invocation, async ({ command, args }) => {
        expectErrorEnvelope(await runWithUnreadableLock(args), command);
      }),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("covers the two reported commands", async () => {
    if (process.platform === "win32") return;
    expectErrorEnvelope(
      await runWithUnreadableLock(["update", "--machine"]),
      "update",
    );
    expectErrorEnvelope(
      await runWithUnreadableLock(["outdated", "--machine"]),
      "outdated",
    );
  });
});
