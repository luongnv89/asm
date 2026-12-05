// Property test for 0b4134f (#109): under --machine, input validation errors
// (missing search query, missing audit target) were reported with the code
// UNKNOWN_ERROR. The commit message documents the property: "Add
// INVALID_ARGUMENT error code and use it for input validation errors"; the
// exit code for a usage error stays 2.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCliInProcess } from "../cli-test-harness";
import { ErrorCodes } from "../utils/machine";

const SEED = 4134;

interface Sandbox {
  root: string;
  home: string;
  cfg: string;
  project: string;
  env: NodeJS.ProcessEnv;
}

// A throwaway HOME, config dir and working directory under one temp root.
async function makeSandbox(): Promise<Sandbox> {
  const root = await mkdtemp(join(tmpdir(), "asm-prop-0b4134f-"));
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

// Each group keeps a flag next to its value; none of them supplies a query.
const searchFlags = fc
  .subarray<string[]>([
    ["--installed"],
    ["--available"],
    ["--flat"],
    ["--fuzzy"],
    ["--scope", "global"],
    ["-p", "claude"],
    ["--sort", "version"],
    ["--limit", "3"],
    ["--no-color"],
    ["--model-invocable"],
    ["--yes"],
  ])
  .map((groups) => groups.flat());

const auditFlags = fc
  .subarray<string[]>([
    ["--scope", "project"],
    ["--yes"],
    ["--force"],
    ["--no-color"],
  ])
  .map((groups) => groups.flat());

const query = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/);

// Argument lists that are wrong before any skill is looked at. "MISSING" is
// replaced by a path that does not exist.
const badInput: fc.Arbitrary<string[]> = fc.oneof(
  searchFlags.map((flags) => ["search", ...flags]),
  query.map((q) => ["search", q, "--fuzzy", "--available"]),
  query.map((q) => ["search", q, "--root", "MISSING", "--available"]),
  query.map((q) => ["search", q, "--root", "MISSING"]),
  auditFlags.map((flags) => ["audit", "security", ...flags]),
  fc.constant<string[]>(["update", "--rollback"]),
  fc
    .uniqueArray(fc.stringMatching(/^pt-[a-z]{3,8}$/), {
      minLength: 2,
      maxLength: 3,
    })
    .map((names) => ["update", ...names, "--rollback"]),
);

async function runMachine(args: string[]) {
  const box = await makeSandbox();
  try {
    const missing = join(box.root, "no-such-dir");
    const res = await runCliInProcess(
      [...args.map((a) => (a === "MISSING" ? missing : a)), "--machine"],
      { env: box.env, cwd: box.project },
    );
    return { exitCode: res.exitCode, out: JSON.parse(res.stdout) as Envelope };
  } finally {
    await rm(box.root, { recursive: true, force: true });
  }
}

function expectInvalidArgument(res: { exitCode: number; out: Envelope }): void {
  expect(res.exitCode).toBe(2);
  expect(res.out.version).toBe(1);
  expect(res.out.status).toBe("error");
  expect(res.out.error?.code).toBe(ErrorCodes.INVALID_ARGUMENT);
  expect(res.out.error?.code).not.toBe(ErrorCodes.UNKNOWN_ERROR);
  expect(typeof res.out.error?.message).toBe("string");
}

describe("--machine reports bad input as INVALID_ARGUMENT (0b4134f, #109)", () => {
  it("gives exit 2 and INVALID_ARGUMENT for every bad argument list", async () => {
    await fc.assert(
      fc.asyncProperty(badInput, async (args) => {
        expectInvalidArgument(await runMachine(args));
      }),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("covers the two reported commands", async () => {
    const search = await runMachine(["search"]);
    expectInvalidArgument(search);
    expect(search.out.command).toBe("search");

    const audit = await runMachine(["audit", "security"]);
    expectInvalidArgument(audit);
    expect(audit.out.command).toBe("audit security");
  });
});
