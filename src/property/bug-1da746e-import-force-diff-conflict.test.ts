// Property test for 1da746e (#359): `asm import` accepted --force together
// with --diff and silently ignored one of them. The fix rejects the pair with
// exit 2 before the manifest is read; documented by the cmdImport message
// "--force and --diff cannot be used together" and its test in
// src/cli-export-import.test.ts.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCliInProcess } from "../cli-test-harness";

const SEED = 359;

interface Sandbox {
  root: string;
  home: string;
  cfg: string;
  project: string;
  env: NodeJS.ProcessEnv;
}

// A throwaway HOME, config dir and working directory under one temp root.
async function makeSandbox(): Promise<Sandbox> {
  const root = await mkdtemp(join(tmpdir(), "asm-prop-1da746e-"));
  const home = join(root, "home");
  const cfg = join(root, "cfg");
  const project = join(root, "project");
  for (const dir of [home, cfg, project]) await mkdir(dir, { recursive: true });
  return { root, home, cfg, project, env: { HOME: home, ASM_CONFIG_DIR: cfg } };
}

type ManifestKind = "absent" | "garbage" | "empty" | "one-skill";

const manifestText: Record<Exclude<ManifestKind, "absent">, string> = {
  garbage: "{ not json",
  empty: JSON.stringify({
    version: 1,
    exportedAt: "2026-01-01T00:00:00.000Z",
    skills: [],
  }),
  "one-skill": JSON.stringify({
    version: 1,
    exportedAt: "2026-01-01T00:00:00.000Z",
    skills: [
      {
        name: "pt-import",
        version: "1.0.0",
        dirName: "pt-import",
        provider: "claude",
        scope: "global",
        path: "/nonexistent/pt-import",
        isSymlink: false,
        symlinkTarget: null,
      },
    ],
  }),
};

// Flag groups: a value stays next to its flag when the groups are shuffled.
const flagGroups = fc
  .tuple(
    fc.constantFrom("--force", "-f"),
    fc.subarray<string[]>([["--yes"], ["--json"], ["--no-color"]]),
    fc.constantFrom<string[][]>(
      [],
      [["--scope", "global"]],
      [["--scope", "project"]],
      [["-s", "both"]],
    ),
  )
  .chain(([force, extras, scope]) => {
    const groups: string[][] = [[force], ["--diff"], ...extras, ...scope];
    return fc.shuffledSubarray(groups, { minLength: groups.length });
  })
  .map((groups) => groups.flat());

describe("import rejects --force with --diff (1da746e, #359)", () => {
  it("exits 2 with the conflict message whatever the manifest and other flags are", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<ManifestKind>(
          "absent",
          "garbage",
          "empty",
          "one-skill",
        ),
        fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/),
        flagGroups,
        async (kind, fileName, flags) => {
          const box = await makeSandbox();
          try {
            const file = join(box.root, `${fileName}.json`);
            if (kind !== "absent") await writeFile(file, manifestText[kind]);
            const res = await runCliInProcess(["import", file, ...flags], {
              env: box.env,
              cwd: box.project,
            });
            expect(res.exitCode).toBe(2);
            expect(res.stderr).toContain(
              "--force and --diff cannot be used together",
            );
            // Rejected before the manifest is read or anything is installed.
            expect(res.stderr).not.toContain("Manifest");
            expect(res.stdout).toBe("");
            expect(await readdir(box.home)).toEqual([]);
          } finally {
            await rm(box.root, { recursive: true, force: true });
          }
        },
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("rejects the reported invocation", async () => {
    const box = await makeSandbox();
    try {
      const res = await runCliInProcess(
        ["import", join(box.root, "missing.json"), "--force", "--diff"],
        { env: box.env, cwd: box.project },
      );
      expect(res.exitCode).toBe(2);
      expect(res.stderr).toContain(
        "--force and --diff cannot be used together",
      );
      expect(res.stderr).not.toContain("Manifest file not found");
    } finally {
      await rm(box.root, { recursive: true, force: true });
    }
  });
});
