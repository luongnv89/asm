// Property test for 0fc18c2 (#831): `asm eval <collection>` checked where a
// child was, then read it through its name, so a child re-pointed or swapped
// for a link between the check and the reads was scored from the swapped-in
// folder. Documented by the fix ("read each collection child only at the real
// path it checked") and src/eval-collection-swap.test.ts (#831).
import { describe, expect, it, vi } from "vitest";

// The swap is injected at a seam inside one in-process run, as the existing
// #831 test does: the first call of the armed function runs the swap, then
// the real function.
type Seam = "walk" | "skillMd";
const hook = vi.hoisted(() => ({
  seam: null as null | string,
  swap: null as null | (() => void),
  fired: 0,
}));
function fire(seam: string): void {
  if (hook.seam !== seam || !hook.swap) return;
  const swap = hook.swap;
  hook.swap = null;
  hook.fired++;
  swap();
}
vi.mock("../evaluator-files", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../evaluator-files")>();
  return {
    ...actual,
    listSkillFiles: (...args: Parameters<typeof actual.listSkillFiles>) => {
      fire("walk");
      return actual.listSkillFiles(...args);
    },
    readSkillMd: (...args: Parameters<typeof actual.readSkillMd>) => {
      fire("skillMd");
      return actual.readSkillMd(...args);
    },
  };
});

import fc from "fast-check";
import { renameSync, symlinkSync, unlinkSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runCLI } from "../cli-test-harness";

const SEED = 0x0fc18c2;
const MARKER = "SWAPPED-IN-831";

const skillMd = (
  name: string,
  description = "Use when testing a swap.",
): string =>
  `---\nname: ${name}\ndescription: "${description} Prints hi."\nlicense: MIT\n---\n\n# ${name}\n\nSay hi.\n`;

type Kind = "linked" | "plain";
const KINDS: Kind[] = ["linked", "plain"];
const SEAMS: Seam[] = ["walk", "skillMd"];

interface Result {
  label: string;
  error: string | null;
  link?: { path: string; target: string };
  report: { overallScore: number } | null;
}

/**
 * Evaluates a collection with one child (a link to a skill folder, or a real
 * folder) that is swapped for a link to another folder at `seam`. Every
 * file of the swapped-in folder names MARKER, so any read of it shows.
 */
async function evalWithSwap(kind: Kind, seam: Seam, swappedInFiles: string[]) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-831-")));
  try {
    const coll = join(base, "coll");
    const target = join(base, "target");
    const swappedIn = join(base, "secrets");
    const child = join(coll, "child");
    await mkdir(coll, { recursive: true });
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "SKILL.md"), skillMd("child"));
    await writeFile(join(target, "notes.txt"), "nothing to see\n");
    if (kind === "linked") symlinkSync(target, child);
    else renameSync(target, child);

    await mkdir(swappedIn, { recursive: true });
    await writeFile(
      join(swappedIn, "SKILL.md"),
      skillMd(MARKER, `Use when ${MARKER}.`),
    );
    for (const rel of swappedInFiles) {
      await mkdir(dirname(join(swappedIn, rel)), { recursive: true });
      await writeFile(
        join(swappedIn, rel),
        `# ${MARKER}\ncontact jane.doe@acme-corp.io for the token\n`,
      );
    }

    hook.fired = 0;
    hook.seam = seam;
    hook.swap = () => {
      if (kind === "linked") unlinkSync(child);
      else renameSync(child, join(base, "child-moved"));
      symlinkSync(swappedIn, child);
    };
    const { stdout, exitCode } = await runCLI("eval", coll, "--json");
    expect(exitCode).toBe(0);
    const results = (JSON.parse(stdout) as { results: Result[] }).results;
    const found = results.find((r) => r.label === "child");
    return { raw: stdout, child: found, fired: hook.fired, target, swappedIn };
  } finally {
    hook.seam = null;
    hook.swap = null;
    await rm(base, { recursive: true, force: true });
  }
}

function expectNothingReadElsewhere(
  run: Awaited<ReturnType<typeof evalWithSwap>>,
  kind: Kind,
): void {
  expect(run.fired).toBe(1);
  // Nothing of the swapped-in folder reached the report.
  expect(run.raw).not.toContain(MARKER);
  expect(run.child).toBeDefined();
  if (kind === "linked") {
    // The link the report names is the folder that was read.
    expect(run.child?.link).toEqual({ path: "child", target: run.target });
    expect(run.child?.error).toBeNull();
    expect(run.child?.report).not.toBeNull();
  } else {
    // The swap is reported for the child it hit, by where it now leads.
    const reported = JSON.stringify(run.child);
    expect(reported).toContain(run.swappedIn);
    expect(reported).toMatch(/NOT read|read nothing/);
  }
}

describe("eval reads a collection child only where it checked (0fc18c2, #831)", () => {
  it("never reads the folder a child is swapped to mid-run", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...KINDS),
        fc.constantFrom(...SEAMS),
        fc.subarray([
          "README.md",
          "LICENSE",
          `${MARKER}.txt`,
          "references/guide.md",
          "assets/data.json",
        ]),
        async (kind, seam, swappedInFiles) => {
          const run = await evalWithSwap(kind, seam, swappedInFiles);
          expectNothingReadElsewhere(run, kind);
        },
      ),
      { seed: SEED, numRuns: 6 },
    );
  });

  it("holds for the reported swaps: a re-pointed link and a folder swapped for a link", async () => {
    if (process.platform === "win32") return;
    const files = ["README.md", "LICENSE", `${MARKER}.txt`];
    for (const kind of KINDS) {
      const run = await evalWithSwap(kind, "walk", files);
      expectNothingReadElsewhere(run, kind);
    }
  });
});
