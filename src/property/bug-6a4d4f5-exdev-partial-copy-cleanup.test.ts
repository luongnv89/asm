// Property test for 6a4d4f5 (#283): when the cross-device (EXDEV) fallback's
// copy threw part-way, the partial copy stayed at toPath. Documented by the
// commit message and the comment in executeRemoval (src/uninstaller.ts): the
// partial toPath is removed, fromPath stays intact, the copy error surfaces.
// The fs/promises mock mirrors the one in src/uninstaller.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";

// rename and cp are swapped per run; everything else is the real module.
const fspMocks = vi.hoisted(() => ({
  renameOverride: null as null | (() => Promise<void>),
  cpOverride: null as null | ((src: string, dest: string) => Promise<void>),
}));
vi.mock("fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs/promises")>();
  return {
    ...actual,
    rename: (...args: Parameters<typeof actual.rename>) =>
      fspMocks.renameOverride
        ? fspMocks.renameOverride()
        : actual.rename(...args),
    cp: (...args: Parameters<typeof actual.cp>) =>
      fspMocks.cpOverride
        ? fspMocks.cpOverride(String(args[0]), String(args[1]))
        : actual.cp(...args),
  };
});

import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  writeFile,
} from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { executeRemoval } from "../uninstaller";
import { createDirSymlink } from "../utils/fs";
import type { RelocationInfo, RemovalPlan } from "../utils/types";

const SEED = 283;

/** Every file and link under dir: path -> content or link target. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string): Promise<void> => {
    for (const name of (await readdir(join(dir, rel))).sort()) {
      const path = rel ? rel + "/" + name : name;
      const stats = await lstat(join(dir, path));
      if (stats.isSymbolicLink()) {
        out[path] = "link:" + (await readlink(join(dir, path)));
      } else if (stats.isDirectory()) {
        await walk(path);
      } else {
        out[path] = await readFile(join(dir, path), "utf-8");
      }
    }
  };
  await walk("");
  return out;
}

const stem = fc.stringMatching(/^[a-z][a-z0-9]{0,6}$/);
const sourceFile = fc.record({
  dir: fc.constantFrom("", "references", "scripts/lib"),
  stem,
  content: fc.stringMatching(/^[a-z0-9 \n]{0,40}$/),
});
type SourceFile = { dir: string; stem: string; content: string };
const relOf = (f: SourceFile): string =>
  (f.dir ? f.dir + "/" : "") + f.stem + ".md";

interface Scenario {
  files: SourceFile[];
  /** How many of the files the copy writes before it fails. */
  copied: number;
  code: string;
  message: string;
  /** What sits in the kept provider's slot before the relocation. */
  slot: "symlink" | "absent";
}
const scenario = fc.record({
  files: fc.uniqueArray(sourceFile, {
    minLength: 1,
    maxLength: 5,
    selector: relOf,
  }),
  copied: fc.nat({ max: 5 }),
  code: fc.constantFrom("ENOSPC", "EACCES", "EIO"),
  message: fc.stringMatching(/^[a-z][a-z ]{2,20}[a-z]$/),
  slot: fc.constantFrom<"symlink" | "absent">("symlink", "absent"),
});

async function put(root: string, rel: string, content: string): Promise<void> {
  const full = join(root, ...rel.split("/"));
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, content);
}

async function check(base: string, s: Scenario): Promise<void> {
  const fromPath = join(base, "claude", "skills", "my-skill");
  const toPath = join(base, "codex", "skills", "my-skill");
  await mkdir(fromPath, { recursive: true });
  await writeFile(join(fromPath, "SKILL.md"), "source content");
  for (const f of s.files) await put(fromPath, relOf(f), f.content);
  await mkdir(dirname(toPath), { recursive: true });
  if (s.slot === "symlink") await createDirSymlink(fromPath, toPath);
  const before = await snapshot(fromPath);

  let renameCalls = 0;
  let cpCalls = 0;
  let thrown: unknown;
  fspMocks.renameOverride = async () => {
    renameCalls += 1;
    throw Object.assign(new Error("cross-device link"), { code: "EXDEV" });
  };
  fspMocks.cpOverride = async (_src: string, dest: string) => {
    cpCalls += 1;
    // A copy that wrote some files and then failed.
    await mkdir(dest, { recursive: true });
    await writeFile(join(dest, "SKILL.md"), "partial");
    for (const f of s.files.slice(0, s.copied)) {
      await put(dest, relOf(f), "partial");
    }
    throw Object.assign(new Error(s.message), { code: s.code });
  };
  const plan: RemovalPlan = {
    directories: [{ path: fromPath, isSymlink: false }],
    ruleFiles: [],
    agentsBlocks: [],
  };
  const relocation: RelocationInfo = {
    needed: true,
    fromProvider: "claude",
    fromPath,
    toProvider: "codex",
    toPath,
    repointPaths: [],
  };
  try {
    await executeRemoval(plan, undefined, relocation);
  } catch (err) {
    thrown = err;
  } finally {
    fspMocks.renameOverride = null;
    fspMocks.cpOverride = null;
  }

  // The original copy error is surfaced, with the log attached.
  expect(thrown).toBeInstanceOf(Error);
  const failure = thrown as Error & { log?: string[] };
  expect(failure.message).toContain(s.message);
  expect(
    (failure.log ?? []).some((l) =>
      l.startsWith("Failed to relocate real folder"),
    ),
  ).toBe(true);
  expect(renameCalls).toBe(1);
  expect(cpCalls).toBe(1);

  // No partial toPath, and fromPath is exactly as it was.
  let toPathCode: string | undefined;
  try {
    await lstat(toPath);
  } catch (err) {
    toPathCode = (err as NodeJS.ErrnoException).code;
  }
  expect(toPathCode).toBe("ENOENT");
  expect(await snapshot(fromPath)).toEqual(before);
}

describe("a failed cross-device relocation leaves no partial copy (6a4d4f5, #283)", () => {
  let base: string;
  let run = 0;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-prop-6a4d4f5-"));
  });
  afterEach(async () => {
    fspMocks.renameOverride = null;
    fspMocks.cpOverride = null;
    await rm(base, { recursive: true, force: true });
  });

  it("removes the partial toPath and keeps fromPath byte-identical", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (s: Scenario) => {
        await check(join(base, "run-" + String(run++)), s);
      }),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("cleans up after the reported mid-copy ENOSPC", async () => {
    await check(join(base, "reported"), {
      files: [],
      copied: 0,
      code: "ENOSPC",
      message: "no space left on device",
      slot: "symlink",
    });
  });
});
