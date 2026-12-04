// Property test for 454e198: removing duplicate skills deleted the duplicate
// folders outright, so the skill vanished from those provider locations.
// Documented by the commit message (a relative symlink to the kept instance
// replaces each removed location; a plain uninstall is a full removal with no
// symlink) and by "executeRemoval with symlinkTo" in src/uninstaller.test.ts.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { executeRemoval } from "../uninstaller";
import { createDirSymlink } from "../utils/fs";
import type { RemovalPlan } from "../utils/types";

const SEED = 454;

interface Duplicate {
  provider: string;
  /** Where the provider keeps its skills, relative to the provider folder. */
  nesting: "" | "skills" | "a/b";
  /** A real copy of the skill, or a symlink to some older copy. */
  kind: "directory" | "symlink";
}
const duplicate = fc.record({
  provider: fc.stringMatching(/^p[a-z0-9]{1,5}$/),
  nesting: fc.constantFrom<Duplicate["nesting"]>("", "skills", "a/b"),
  kind: fc.constantFrom<Duplicate["kind"]>("directory", "symlink"),
});
const duplicates = fc.uniqueArray(duplicate, {
  minLength: 1,
  maxLength: 4,
  selector: (d: Duplicate) => d.provider,
});

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}

/** Lay out the kept instance and its duplicates; returns their paths. */
async function build(
  base: string,
  dups: Duplicate[],
): Promise<{ kept: string; plan: RemovalPlan }> {
  const kept = join(base, "kept-provider", "skills", "my-skill");
  await mkdir(kept, { recursive: true });
  await writeFile(join(kept, "SKILL.md"), "kept");

  const plan: RemovalPlan = {
    directories: [],
    ruleFiles: [],
    agentsBlocks: [],
  };
  for (const d of dups) {
    const path = join(base, d.provider, ...d.nesting.split("/"), "my-skill");
    await mkdir(dirname(path), { recursive: true });
    if (d.kind === "directory") {
      await mkdir(path);
      await writeFile(join(path, "SKILL.md"), "duplicate");
    } else {
      const old = join(base, "old-" + d.provider);
      await mkdir(old, { recursive: true });
      await writeFile(join(old, "SKILL.md"), "old");
      await createDirSymlink(old, path);
    }
    plan.directories.push({ path, isSymlink: d.kind === "symlink" });
  }
  return { kept, plan };
}

describe("duplicate removal leaves a symlink to the kept instance (454e198)", () => {
  let base: string;
  let run = 0;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-prop-454e198-"));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("every removed location resolves to the kept instance", async () => {
    await fc.assert(
      fc.asyncProperty(duplicates, async (dups: Duplicate[]) => {
        const dir = join(base, "dedupe-" + String(run++));
        const { kept, plan } = await build(dir, dups);

        await executeRemoval(plan, kept);

        const keptReal = await realpath(kept);
        for (const { path } of plan.directories) {
          expect((await lstat(path)).isSymbolicLink()).toBe(true);
          expect(await realpath(path)).toBe(keptReal);
          expect(await readFile(join(path, "SKILL.md"), "utf-8")).toBe("kept");
        }
        expect((await lstat(kept)).isDirectory()).toBe(true);
      }),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("a plain uninstall of the same locations leaves no symlink", async () => {
    await fc.assert(
      fc.asyncProperty(duplicates, async (dups: Duplicate[]) => {
        const dir = join(base, "uninstall-" + String(run++));
        const { kept, plan } = await build(dir, dups);

        await executeRemoval(plan);

        for (const { path } of plan.directories) {
          expect(await exists(path)).toBe(false);
        }
        expect(await readFile(join(kept, "SKILL.md"), "utf-8")).toBe("kept");
      }),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("replaces one duplicate folder with a link to the kept one", async () => {
    const { kept, plan } = await build(join(base, "reported"), [
      { provider: "provider-b", nesting: "", kind: "directory" },
    ]);
    const log = await executeRemoval(plan, kept);
    const dup = plan.directories[0].path;
    expect((await lstat(dup)).isSymbolicLink()).toBe(true);
    expect(await realpath(dup)).toBe(await realpath(kept));
    expect(log).toContain("Removed directory: " + dup);
    expect(log.some((l) => l.startsWith("Created symlink:"))).toBe(true);
  });
});
