// Property test for 9b14d15: `asm audit security --all --json` printed the
// human line "No skills found to audit." when nothing was installed, so the
// output did not parse. The commit message documents the property: "output
// valid JSON for audit security --all --json when no skills found".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCliInProcess } from "../cli-test-harness";

const SEED = 91415;

interface Sandbox {
  root: string;
  home: string;
  cfg: string;
  project: string;
  env: NodeJS.ProcessEnv;
}

// A throwaway HOME, config dir and working directory under one temp root.
async function makeSandbox(): Promise<Sandbox> {
  const root = await mkdtemp(join(tmpdir(), "asm-prop-9b14d15-"));
  const home = join(root, "home");
  const cfg = join(root, "cfg");
  const project = join(root, "project");
  for (const dir of [home, cfg, project]) await mkdir(dir, { recursive: true });
  return { root, home, cfg, project, env: { HOME: home, ASM_CONFIG_DIR: cfg } };
}

const skillMd = (name: string): string =>
  `---\nname: ${name}\ndescription: A test skill\nversion: 1.0.0\n---\n# ${name}\n`;

const scopeFlag = fc.constantFrom<string[]>(
  [],
  ["--scope", "global"],
  ["--scope", "project"],
  ["-s", "both"],
  ["--scope", "local"],
);

async function auditAll(box: Sandbox, flags: string[]) {
  return runCliInProcess(["audit", "security", ...flags], {
    env: box.env,
    cwd: box.project,
  });
}

describe("audit security --all --json always prints JSON (9b14d15)", () => {
  it("parses as an array with one report per installed skill, none included", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 2 }),
        scopeFlag,
        fc.boolean(),
        fc.boolean(),
        async (count, scope, jsonFirst, noColor) => {
          const box = await makeSandbox();
          try {
            for (let i = 0; i < count; i++) {
              const dir = join(box.home, ".claude", "skills", `pt-audit-${i}`);
              await mkdir(dir, { recursive: true });
              await writeFile(join(dir, "SKILL.md"), skillMd(`pt-audit-${i}`));
            }
            const flags = jsonFirst ? ["--json", "--all"] : ["--all", "--json"];
            const res = await auditAll(box, [
              ...flags,
              ...scope,
              ...(noColor ? ["--no-color"] : []),
            ]);
            const parsed = JSON.parse(res.stdout) as unknown;
            expect(Array.isArray(parsed)).toBe(true);
            // The skills are global: a project-only scan finds none of them.
            const projectOnly = scope[1] === "project" || scope[1] === "local";
            expect((parsed as unknown[]).length).toBe(projectOnly ? 0 : count);
          } finally {
            await rm(box.root, { recursive: true, force: true });
          }
        },
      ),
      { seed: SEED, numRuns: 12 },
    );
  });

  it("prints [] for the reported case: nothing installed", async () => {
    const box = await makeSandbox();
    try {
      const res = await auditAll(box, ["--all", "--json"]);
      expect(res.exitCode).toBe(0);
      expect(JSON.parse(res.stdout)).toEqual([]);
      expect(res.stdout).not.toContain("No skills found");
    } finally {
      await rm(box.root, { recursive: true, force: true });
    }
  });
});
