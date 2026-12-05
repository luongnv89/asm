// Property test for 9e39264 (#109): with --machine, a missing search query
// or audit target printed a plain "Error:" line and nothing on stdout, and
// `install --machine` used the key resolutionSource. The tests added by the
// commit document the property: success or error, stdout is one v1 envelope
// (version, command, status, data or error, meta), with resolution_source.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCliInProcess } from "../cli-test-harness";

const SEED = 9264;

interface Sandbox {
  root: string;
  home: string;
  cfg: string;
  project: string;
  env: NodeJS.ProcessEnv;
}

// A throwaway HOME, config dir and working directory under one temp root.
async function makeSandbox(): Promise<Sandbox> {
  const root = await mkdtemp(join(tmpdir(), "asm-prop-9e39264-"));
  const home = join(root, "home");
  const cfg = join(root, "cfg");
  const project = join(root, "project");
  for (const dir of [home, cfg, project]) await mkdir(dir, { recursive: true });
  return { root, home, cfg, project, env: { HOME: home, ASM_CONFIG_DIR: cfg } };
}

const skillMd = (name: string): string =>
  `---\nname: ${name}\ndescription: A test skill\nversion: 1.0.0\n---\n# ${name}\n`;

interface Envelope {
  version: number;
  command: string;
  status: string;
  data?: unknown;
  error?: { code: string; message: string };
  meta: Record<string, unknown>;
}

interface Case {
  args: string[];
  command: string;
}

const query = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/);
const scope = fc.constantFrom<string[]>(
  [],
  ["--scope", "global"],
  ["-s", "project"],
);

// Commands that read only the sandbox: no index lookup, no remote.
const machineCase: fc.Arbitrary<Case> = fc.oneof(
  fc.tuple(query, scope).map(([q, s]) => ({
    args: ["search", q, "--installed", ...s],
    command: "search",
  })),
  scope.map((s) => ({ args: ["search", ...s], command: "search" })),
  scope.map((s) => ({
    args: ["audit", "security", ...s],
    command: "audit security",
  })),
  scope.map((s) => ({
    args: ["audit", "security", "--all", ...s],
    command: "audit security",
  })),
  query.map((q) => ({
    args: ["audit", "security", `zz-missing-${q}`],
    command: "audit security",
  })),
  fc.constantFrom<Case>(
    { args: ["audit"], command: "audit duplicates" },
    { args: ["audit", "duplicates"], command: "audit duplicates" },
    { args: ["outdated"], command: "outdated" },
    { args: ["update"], command: "update" },
  ),
);

function expectEnvelope(
  stdout: string,
  exitCode: number,
  command: string,
): Envelope {
  const out = JSON.parse(stdout) as Envelope;
  expect(out.version).toBe(1);
  expect(out.command).toBe(command);
  expect(["ok", "error"]).toContain(out.status);
  expect(Object.keys(out.meta).sort()).toEqual([
    "asm_version",
    "duration_ms",
    "timestamp",
  ]);
  expect(typeof out.meta.asm_version).toBe("string");
  expect(typeof out.meta.duration_ms).toBe("number");
  expect(Number.isNaN(Date.parse(String(out.meta.timestamp)))).toBe(false);
  if (out.status === "error") {
    expect(Object.keys(out).sort()).toEqual([
      "command",
      "error",
      "meta",
      "status",
      "version",
    ]);
    expect(typeof out.error?.code).toBe("string");
    expect(typeof out.error?.message).toBe("string");
    expect(exitCode).not.toBe(0);
  } else {
    expect(Object.keys(out).sort()).toEqual([
      "command",
      "data",
      "meta",
      "status",
      "version",
    ]);
    expect(exitCode).toBe(0);
  }
  return out;
}

describe("--machine prints one v1 envelope on every path (9e39264, #109)", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 404 })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("wraps success and error alike, with or without installed skills", async () => {
    await fc.assert(
      fc.asyncProperty(
        machineCase,
        fc.integer({ min: 0, max: 2 }),
        async (c, installed) => {
          const box = await makeSandbox();
          try {
            for (let i = 0; i < installed; i++) {
              const dir = join(box.home, ".claude", "skills", `pt-env-${i}`);
              await mkdir(dir, { recursive: true });
              await writeFile(join(dir, "SKILL.md"), skillMd(`pt-env-${i}`));
            }
            const res = await runCliInProcess([...c.args, "--machine"], {
              env: box.env,
              cwd: box.project,
            });
            expectEnvelope(res.stdout, res.exitCode, c.command);
          } finally {
            await rm(box.root, { recursive: true, force: true });
          }
        },
      ),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("covers the reported commands: no query, no target, and a local install", async () => {
    const box = await makeSandbox();
    try {
      const opts = { env: box.env, cwd: box.project };

      const search = await runCliInProcess(["search", "--machine"], opts);
      expect(search.exitCode).toBe(2);
      expect(expectEnvelope(search.stdout, 2, "search").status).toBe("error");

      const audit = await runCliInProcess(
        ["audit", "security", "--machine"],
        opts,
      );
      expect(audit.exitCode).toBe(2);
      expect(expectEnvelope(audit.stdout, 2, "audit security").status).toBe(
        "error",
      );

      const src = join(box.root, "src", "pt-machine-install");
      await mkdir(src, { recursive: true });
      await writeFile(join(src, "SKILL.md"), skillMd("pt-machine-install"));
      const install = await runCliInProcess(
        ["install", src, "-p", "claude", "--machine"],
        opts,
      );
      const out = expectEnvelope(install.stdout, install.exitCode, "install");
      expect(out.status).toBe("ok");
      expect(out.data).toHaveProperty("resolution_source");
      expect(out.data).not.toHaveProperty("resolutionSource");
    } finally {
      await rm(box.root, { recursive: true, force: true });
    }
  });
});
