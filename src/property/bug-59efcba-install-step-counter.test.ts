// Property test for 59efcba: a new "Selecting scope" step was added to
// `asm install` without raising totalSteps, so a run printed "[Step 8/7]".
// The commit message documents the property: totalSteps matches the steps a
// run prints, i.e. a step header never counts past its total.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCliInProcess } from "../cli-test-harness";

const SEED = 5908;

interface Sandbox {
  root: string;
  home: string;
  cfg: string;
  project: string;
  env: NodeJS.ProcessEnv;
}

// A throwaway HOME, config dir and working directory under one temp root.
async function makeSandbox(): Promise<Sandbox> {
  const root = await mkdtemp(join(tmpdir(), "asm-prop-59efcba-"));
  const home = join(root, "home");
  const cfg = join(root, "cfg");
  const project = join(root, "project");
  for (const dir of [home, cfg, project]) await mkdir(dir, { recursive: true });
  return { root, home, cfg, project, env: { HOME: home, ASM_CONFIG_DIR: cfg } };
}

const skillMd = (name: string): string =>
  `---\nname: ${name}\ndescription: A test skill\nversion: 1.0.0\n---\n# ${name}\n`;

type Layout = "root" | "collection" | "subpath" | "missing";

interface Step {
  index: number;
  total: number;
}

function stepHeaders(text: string): Step[] {
  return [...text.matchAll(/\[Step (\d+)\/(\d+)\]/g)].map((m) => ({
    index: Number(m[1]),
    total: Number(m[2]),
  }));
}

async function installSteps(
  layout: Layout,
  names: string[],
  flags: string[],
): Promise<Step[]> {
  const box = await makeSandbox();
  try {
    const src = join(box.root, "src");
    let target = src;
    const extra: string[] = [];
    if (layout === "root") {
      target = join(src, names[0]);
      await mkdir(target, { recursive: true });
      await writeFile(join(target, "SKILL.md"), skillMd(names[0]));
    } else if (layout === "missing") {
      target = join(src, "does-not-exist");
    } else {
      for (const name of names) {
        await mkdir(join(src, name), { recursive: true });
        await writeFile(join(src, name, "SKILL.md"), skillMd(name));
      }
      if (layout === "collection") extra.push("--all");
      else extra.push("--path", names[0]);
    }
    const res = await runCliInProcess(
      ["install", target, ...extra, "--yes", ...flags],
      { env: box.env, cwd: box.project },
    );
    // Headers go to stdout, or to stderr under --json.
    return stepHeaders(res.stdout + res.stderr);
  } finally {
    await rm(box.root, { recursive: true, force: true });
  }
}

function expectWithinTotal(steps: Step[]): void {
  expect(steps.length).toBeGreaterThan(0);
  const total = steps[0].total;
  let previous = 0;
  for (const step of steps) {
    expect(step.total).toBe(total);
    expect(step.index).toBeGreaterThan(previous);
    expect(step.index).toBeLessThanOrEqual(total);
    previous = step.index;
  }
}

const flags = fc
  .tuple(
    fc.constantFrom<string[]>(["-p", "claude"], ["--tool", "codex"]),
    fc.constantFrom<string[]>(
      [],
      ["--scope", "global"],
      ["--scope", "project"],
    ),
    fc.subarray<string[]>([["--json"], ["--force"], ["--no-color"]]),
  )
  .map(([tool, scope, rest]) => [...tool, ...scope, ...rest.flat()]);

describe("install step headers stay within the total (59efcba)", () => {
  it("counts up from 1 and never past the total, for every local source shape", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Layout>("root", "collection", "subpath", "missing"),
        fc.uniqueArray(fc.stringMatching(/^pt-[a-z]{3,8}$/), {
          minLength: 2,
          maxLength: 3,
        }),
        flags,
        async (layout, names, extraFlags) => {
          expectWithinTotal(await installSteps(layout, names, extraFlags));
        },
      ),
      { seed: SEED, numRuns: 8 },
    );
  });

  it("ends on the total when every step runs: a multi-skill folder with --all", async () => {
    const steps = await installSteps(
      "collection",
      ["pt-alpha", "pt-beta"],
      ["-p", "claude"],
    );
    expectWithinTotal(steps);
    const last = steps[steps.length - 1];
    expect(last.index).toBe(last.total);
  });
});
