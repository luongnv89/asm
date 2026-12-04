// Property test for b2a9ea3 (#873): `asm audit security <collection>` crashed
// with "Fatal error" when a child was removed after the collection was listed
// but before that child was scanned. Documented by cmdAuditSecurityLocal
// ("Gone since the collection was listed: reported unread ... and the scan
// goes on") and src/eval-collection-swap.test.ts (#873).
import { describe, expect, it, vi } from "vitest";

// The removal is injected at a seam inside one in-process run, as the
// existing #873 test does: the walk of the armed child runs it first.
const hook = vi.hoisted(() => ({
  /** Folder name whose walk triggers the action. */
  trigger: null as null | string,
  action: null as null | (() => void),
  fired: 0,
}));
vi.mock("../utils/fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils/fs")>();
  return {
    ...actual,
    readFilesRecursive: (
      ...args: Parameters<typeof actual.readFilesRecursive>
    ) => {
      const walked = String(args[0]).split(/[/\\]/).pop();
      if (hook.action && hook.trigger !== null && walked === hook.trigger) {
        const action = hook.action;
        hook.action = null;
        hook.fired++;
        action();
      }
      return actual.readFilesRecursive(...args);
    },
  };
});

import fc from "fast-check";
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCLI } from "../cli-test-harness";

const SEED = 0xb2a9ea3;

const skillMd = (name: string): string =>
  `---\nname: ${name}\ndescription: "Use when testing a removal. Prints hi."\nlicense: MIT\n---\n\n# ${name}\n\nSay hi.\n`;

interface Report {
  skillName: string;
  skillPath: string;
  totalFiles: number;
  verdict: string;
  externalSymlinks?: { path: string; target: string; kind: string }[];
}

/**
 * Audits a collection of `names` (given in the order the audit scans them)
 * while `names[victim]` is removed during the walk of `names[during]`.
 */
async function auditWithRemoval(
  names: string[],
  during: number,
  victim: number,
) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-873-")));
  try {
    const coll = join(base, "coll");
    for (const name of names) {
      await mkdir(join(coll, name), { recursive: true });
      await writeFile(join(coll, name, "SKILL.md"), skillMd(name));
      await writeFile(join(coll, name, "notes.txt"), "nothing to see\n");
    }
    hook.fired = 0;
    hook.trigger = names[during];
    hook.action = () => rmSync(join(coll, names[victim]), { recursive: true });
    const res = await runCLI("audit", "security", coll, "--json");
    return { res, coll, fired: hook.fired };
  } finally {
    hook.trigger = null;
    hook.action = null;
    await rm(base, { recursive: true, force: true });
  }
}

function expectReportedNotCrashed(
  run: Awaited<ReturnType<typeof auditWithRemoval>>,
  names: string[],
  victim: number,
): void {
  const { res, coll, fired } = run;
  expect(fired).toBe(1);
  expect(res.stderr).not.toContain("Fatal error");
  expect(res.exitCode).toBe(0);
  const reports = JSON.parse(res.stdout) as Report[];
  // Every child is still reported, in scan order.
  expect(reports.map((r) => r.skillName)).toEqual(names);
  expect(reports.map((r) => r.skillPath)).toEqual(
    names.map((name) => join(coll, name)),
  );
  reports.forEach((report, i) => {
    if (i === victim) {
      // The removed child: nothing read, reported as a folder that vanished.
      expect(report.totalFiles).toBe(0);
      expect(report.verdict).toBe("warning");
      expect(report.externalSymlinks).toEqual([
        expect.objectContaining({ path: ".", target: "", kind: "dangling" }),
      ]);
    } else {
      expect(report.externalSymlinks).toBeUndefined();
    }
  });
}

describe("audit security: a child removed mid-scan (b2a9ea3, #873)", () => {
  it("reports the removed child unread and scans every other child", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 5 }),
        fc.nat(),
        fc.nat(),
        async (count, a, b) => {
          // Children scan in name order; the victim is scanned after the
          // child whose walk removes it.
          const names = Array.from({ length: count }, (_, i) => `s${i}-skill`);
          const during = a % (count - 1);
          const victim = during + 1 + (b % (count - 1 - during));
          const run = await auditWithRemoval(names, during, victim);
          expectReportedNotCrashed(run, names, victim);
        },
      ),
      { seed: SEED, numRuns: 6 },
    );
  });

  it("reports the removed child of the reported two-skill collection", async () => {
    if (process.platform === "win32") return;
    const names = ["a", "child"];
    const run = await auditWithRemoval(names, 0, 1);
    expectReportedNotCrashed(run, names, 1);
  });
});
