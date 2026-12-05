// Property test for 9ed9a97 (#563): `asm audit -y` deleted every non-kept
// member of a duplicate group, even copies whose SKILL.md had diverged.
// Documented by the guard comment in cmdAudit ("an instance is only removed
// when its content fingerprint matches the kept copy ... unless --force is
// given") and src/cli-audit.test.ts (#562/#563).
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCliInProcess } from "../cli-test-harness";

const SEED = 0x9ed9a97;
const BODIES = [
  "# Steps\n\nDo the thing.",
  "# Steps\n\nDo the other thing.",
  "# Steps\n\nDo a third thing.",
];
const NOTES = ["test skill", "same skill with another description"];

interface Copy {
  /** Index into BODIES. */
  body: number;
  /** Index into NOTES: frontmatter only, so not part of the fingerprint. */
  note: number;
}

const skillMd = (copy: Copy): string =>
  `---\nname: code-review\nversion: 1.0.0\ndescription: ${NOTES[copy.note]}\n---\n${BODIES[copy.body]}\n`;

async function isRealDir(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Writes one copy of `code-review` per entry (global Claude, project Claude,
 * global Codex, in that order), runs `asm audit -y`, and reports which
 * copies are still real folders.
 */
async function auditYes(copies: Copy[], force: boolean) {
  const root = await mkdtemp(join(tmpdir(), "asm-prop-563-"));
  try {
    const home = join(root, "home");
    const cwd = join(root, "cwd");
    await mkdir(home, { recursive: true });
    await mkdir(cwd, { recursive: true });
    const dirs = [
      join(home, ".claude", "skills", "code-review"),
      join(cwd, ".claude", "skills", "code-review"),
      join(home, ".codex", "skills", "code-review"),
    ].slice(0, copies.length);
    for (let i = 0; i < dirs.length; i++) {
      await mkdir(dirs[i], { recursive: true });
      await writeFile(join(dirs[i], "SKILL.md"), skillMd(copies[i]));
    }

    const res = await runCliInProcess(
      ["audit", "-y", ...(force ? ["--force"] : [])],
      { cwd, env: { HOME: home } },
    );

    const survivors: number[] = [];
    for (let i = 0; i < dirs.length; i++) {
      if (!(await isRealDir(dirs[i]))) continue;
      survivors.push(i);
      // A copy that was kept is byte-for-byte what was written.
      expect(await readFile(join(dirs[i], "SKILL.md"), "utf-8")).toBe(
        skillMd(copies[i]),
      );
    }
    return { res, survivors };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const count = (bodies: number[], body: number): number =>
  bodies.filter((b) => b === body).length;

describe("audit -y guarded auto-remove (9ed9a97, #563)", () => {
  it("without --force removes only copies identical to the kept one; --force keeps one", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            body: fc.nat(BODIES.length - 1),
            note: fc.nat(NOTES.length - 1),
          }),
          { minLength: 2, maxLength: 3 },
        ),
        fc.boolean(),
        async (copies, force) => {
          const { res, survivors } = await auditYes(copies, force);
          expect(res.exitCode).toBe(0);
          expect(res.stderr).not.toContain("Fatal error");

          const all = copies.map((c) => c.body);
          const kept = survivors.map((i) => all[i]);
          if (force) {
            expect(survivors).toHaveLength(1);
            return;
          }
          // No distinct content is lost: every body still has a real copy.
          expect([...new Set(kept)].sort()).toEqual([...new Set(all)].sort());
          // Exactly the copies identical to the kept one are gone: one body
          // is down to its single kept copy, every other body is untouched.
          const collapsed = [...new Set(all)].filter(
            (body) =>
              count(kept, body) === 1 &&
              [...new Set(all)].every(
                (other) =>
                  other === body || count(kept, other) === count(all, other),
              ),
          );
          expect(collapsed.length).toBeGreaterThan(0);
          if (survivors.length > 1) {
            expect(res.stderr).toContain("contents differ from the kept copy");
            expect(res.stderr).toContain("--force");
          }
        },
      ),
      { seed: SEED, numRuns: 12 },
    );
  });

  it("keeps both copies of the reported diverged pair, and removes one with --force", async () => {
    const pair: Copy[] = [
      { body: 0, note: 0 },
      { body: 1, note: 0 },
    ];
    const guarded = await auditYes(pair, false);
    expect(guarded.res.exitCode).toBe(0);
    expect(guarded.res.stderr).toContain("Skipping");
    expect(guarded.survivors).toEqual([0, 1]);

    const forced = await auditYes(pair, true);
    expect(forced.res.stderr).not.toContain("Skipping");
    expect(forced.survivors).toEqual([0]);
  });

  it("still removes a byte-identical duplicate", async () => {
    const same = await auditYes(
      [
        { body: 0, note: 0 },
        { body: 0, note: 1 },
      ],
      false,
    );
    expect(same.res.stderr).toContain("Removed 1 duplicate copy");
    expect(same.survivors).toEqual([0]);
  });
});
