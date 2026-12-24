// Property test for 5e3edcc (#369, PR #410, "make lock writes atomic and
// serialized"): every lock mutation was an unguarded read-change-write, so
// two that overlapped each read the old file and the later write dropped the
// earlier one's entry. The commit title states the rule, and
// src/utils/lock.test.ts pins "serializes overlapping mutations".
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { mkdtemp, readdir, readFile, rm, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import {
  readLock,
  removeLockEntry,
  setLockEntryProvider,
  writeLockEntry,
} from "../utils/lock";
import type { LockEntry, LockFile } from "../utils/types";

const SEED = 369;

const name = fc.constantFrom("alpha", "beta", "gamma", "delta", "epsilon");
const entry: fc.Arbitrary<LockEntry> = fc.record({
  source: fc.stringMatching(/^github:[a-z]{1,8}\/[a-z]{1,8}$/),
  commitHash: fc.stringMatching(/^[0-9a-f]{7}$/),
  ref: fc.constantFrom("main", "dev"),
  installedAt: fc.constant("2026-03-20T12:00:00Z"),
  provider: fc.constantFrom("claude", "codex"),
});

type Op =
  | { kind: "write"; name: string; entry: LockEntry }
  | { kind: "remove"; name: string }
  | { kind: "provider"; name: string; provider: string };

const op: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant("write" as const), name, entry }),
  fc.record({ kind: fc.constant("write" as const), name, entry }),
  fc.record({ kind: fc.constant("remove" as const), name }),
  fc.record({
    kind: fc.constant("provider" as const),
    name,
    provider: fc.constantFrom("claude", "codex", "agents"),
  }),
);

/** The lock after `ops`, one after the other. */
function model(start: LockFile, ops: Op[]): LockFile {
  const skills = { ...start.skills };
  for (const o of ops) {
    if (o.kind === "write") skills[o.name] = o.entry;
    else if (o.kind === "remove") delete skills[o.name];
    else if (skills[o.name])
      skills[o.name] = { ...skills[o.name], provider: o.provider };
  }
  return { version: 1, skills };
}

const start = (o: Op): Promise<void> =>
  o.kind === "write"
    ? writeLockEntry(o.name, o.entry)
    : o.kind === "remove"
      ? removeLockEntry(o.name)
      : setLockEntryProvider(o.name, o.provider);

describe("lock mutations are serialized (5e3edcc, #369)", () => {
  let dir = "";
  let savedConfigDir: string | undefined;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "asm-prop-5e3edcc-"));
    savedConfigDir = process.env.ASM_CONFIG_DIR;
    process.env.ASM_CONFIG_DIR = dir;
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (savedConfigDir === undefined) delete process.env.ASM_CONFIG_DIR;
    else process.env.ASM_CONFIG_DIR = savedConfigDir;
    await rm(dir, { recursive: true, force: true });
  });

  async function check(initial: LockFile, ops: Op[]): Promise<void> {
    const lockPath = join(dir, ".skill-lock.json");
    await writeFile(lockPath, JSON.stringify(initial), "utf-8");

    // All started at once: none waits for the one before it.
    await Promise.all(ops.map(start));

    // No mutation is lost: the file is what running them in turn leaves.
    const expected = model(initial, ops);
    expect(await readLock()).toEqual(expected);
    expect(JSON.parse(await readFile(lockPath, "utf-8"))).toEqual(expected);
    // And no half-written file is left beside it.
    expect((await readdir(dir)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  }

  it("overlapping mutations leave the lock that running them in turn leaves", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.dictionary(name, entry, { maxKeys: 3 }),
        fc.array(op, { minLength: 2, maxLength: 8 }),
        (skills, ops) => check({ version: 1, skills }, ops),
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("keeps both entries of two overlapping installs", async () => {
    const at = "2026-03-20T12:00:00Z";
    await check({ version: 1, skills: {} }, [
      {
        kind: "write",
        name: "skill-a",
        entry: {
          source: "github:owner/a",
          commitHash: "aaa",
          ref: "main",
          installedAt: at,
          provider: "claude",
        },
      },
      {
        kind: "write",
        name: "skill-b",
        entry: {
          source: "github:owner/b",
          commitHash: "bbb",
          ref: "main",
          installedAt: at,
          provider: "codex",
        },
      },
    ]);
  });
});
