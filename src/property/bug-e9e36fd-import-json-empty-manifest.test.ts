// Property test for e9e36fd (#59): `asm import <file> --json` printed the
// human line "Manifest contains no skills. Nothing to import." for a manifest
// with zero skills, so stdout did not parse. The commit message documents the
// property: "Return valid JSON summary when --json is passed and manifest has
// zero skills".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCliInProcess } from "../cli-test-harness";

const SEED = 59;

interface Sandbox {
  root: string;
  home: string;
  cfg: string;
  project: string;
  env: NodeJS.ProcessEnv;
}

// A throwaway HOME, config dir and working directory under one temp root.
async function makeSandbox(): Promise<Sandbox> {
  const root = await mkdtemp(join(tmpdir(), "asm-prop-e9e36fd-"));
  const home = join(root, "home");
  const cfg = join(root, "cfg");
  const project = join(root, "project");
  for (const dir of [home, cfg, project]) await mkdir(dir, { recursive: true });
  return { root, home, cfg, project, env: { HOME: home, ASM_CONFIG_DIR: cfg } };
}

const EMPTY_SUMMARY = {
  total: 0,
  installed: 0,
  skipped: 0,
  failed: 0,
  results: [],
};

const exportedAt = fc
  .integer({ min: 0, max: 4_102_444_800_000 })
  .map((ms) => new Date(ms).toISOString());

const skillName = fc.stringMatching(/^pt-[a-z]{3,8}$/);

async function importJson(box: Sandbox, manifest: unknown, flags: string[]) {
  const file = join(box.root, "manifest.json");
  await writeFile(file, JSON.stringify(manifest));
  return runCliInProcess(["import", file, ...flags], {
    env: box.env,
    cwd: box.project,
  });
}

describe("import --json with nothing to import (e9e36fd, #59)", () => {
  it("prints a zero summary for any manifest with no skills", async () => {
    await fc.assert(
      fc.asyncProperty(
        exportedAt,
        fc.constantFrom<string[]>(
          [],
          ["--scope", "global"],
          ["--scope", "project"],
          ["-s", "both"],
        ),
        fc.boolean(),
        fc.boolean(),
        async (stamp, scope, yes, jsonFirst) => {
          const box = await makeSandbox();
          try {
            const flags = [
              ...(jsonFirst ? ["--json"] : []),
              ...scope,
              ...(yes ? ["--yes"] : []),
              ...(jsonFirst ? [] : ["--json"]),
            ];
            const res = await importJson(
              box,
              { version: 1, exportedAt: stamp, skills: [] },
              flags,
            );
            expect(res.exitCode).toBe(0);
            expect(JSON.parse(res.stdout) as unknown).toMatchObject(
              EMPTY_SUMMARY,
            );
          } finally {
            await rm(box.root, { recursive: true, force: true });
          }
        },
      ),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("prints a zero summary when --scope leaves no skill to import", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(skillName, { minLength: 1, maxLength: 3 }),
        fc.constantFrom<"global" | "project">("global", "project"),
        async (names, kept) => {
          const box = await makeSandbox();
          try {
            const other = kept === "global" ? "project" : "global";
            const skills = names.map((name) => ({
              name,
              version: "1.0.0",
              dirName: name,
              provider: "claude",
              scope: other,
              path: join(box.root, "nowhere", name),
              isSymlink: false,
              symlinkTarget: null,
            }));
            const res = await importJson(
              box,
              { version: 1, exportedAt: "2026-01-01T00:00:00.000Z", skills },
              ["--scope", kept, "--yes", "--json"],
            );
            expect(res.exitCode).toBe(0);
            expect(JSON.parse(res.stdout) as unknown).toMatchObject(
              EMPTY_SUMMARY,
            );
          } finally {
            await rm(box.root, { recursive: true, force: true });
          }
        },
      ),
      { seed: SEED, numRuns: 10 },
    );
  });

  it("handles the reported case: empty manifest, --json", async () => {
    const box = await makeSandbox();
    try {
      const res = await importJson(
        box,
        { version: 1, exportedAt: "2026-03-25T00:00:00.000Z", skills: [] },
        ["--json"],
      );
      expect(res.exitCode).toBe(0);
      expect(res.stdout).not.toContain("Nothing to import");
      expect(JSON.parse(res.stdout) as unknown).toMatchObject(EMPTY_SUMMARY);
    } finally {
      await rm(box.root, { recursive: true, force: true });
    }
  });
});
