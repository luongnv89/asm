// Property test for 92a96e1 (#284): `asm uninstall <name> -t <tool>` always
// dropped the .skill-lock.json entry, losing source, commitHash and ref for
// the copies other tools still had. Documented in cmdUninstall ("we MUST
// keep source-tracking metadata ... alive for the survivors") and in the
// lock-entry cleanup tests of src/cli-uninstall.test.ts.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCliInProcess } from "../cli-test-harness";

const SEED = 284;

interface Sandbox {
  root: string;
  home: string;
  cfg: string;
  project: string;
  env: NodeJS.ProcessEnv;
}

// A throwaway HOME, config dir and working directory under one temp root.
async function makeSandbox(): Promise<Sandbox> {
  const root = await mkdtemp(join(tmpdir(), "asm-prop-92a96e1-"));
  const home = join(root, "home");
  const cfg = join(root, "cfg");
  const project = join(root, "project");
  for (const dir of [home, cfg, project]) await mkdir(dir, { recursive: true });
  return { root, home, cfg, project, env: { HOME: home, ASM_CONFIG_DIR: cfg } };
}

const skillMd = (name: string): string =>
  `---\nname: ${name}\ndescription: A test skill\nversion: 1.0.0\n---\n# ${name}\n`;

interface LockRow {
  source?: string;
  commitHash?: string;
  ref?: string | null;
  installedAt?: string;
}

async function readLockRow(
  box: Sandbox,
  name: string,
): Promise<LockRow | null> {
  let raw: string;
  try {
    raw = await readFile(join(box.cfg, ".skill-lock.json"), "utf-8");
  } catch {
    return null;
  }
  const lock = JSON.parse(raw) as { skills?: Record<string, LockRow> };
  return lock.skills?.[name] ?? null;
}

// Installs `name` for each tool in order (real folders), then removes it from
// one tool with -t and checks what is left of the lock entry.
async function partialUninstall(
  name: string,
  tools: string[],
  removed: string,
): Promise<void> {
  const box = await makeSandbox();
  try {
    const opts = { env: box.env, cwd: box.project };
    const src = join(box.root, "src", name);
    await mkdir(src, { recursive: true });
    await writeFile(join(src, "SKILL.md"), skillMd(name));

    for (const tool of tools) {
      const res = await runCliInProcess(
        ["install", src, "--yes", "--force", "--tool", tool],
        opts,
      );
      expect(res.exitCode).toBe(0);
    }
    const before = await readLockRow(box, name);
    expect(before).not.toBeNull();

    const res = await runCliInProcess(
      ["uninstall", name, "--yes", "--tool", removed],
      opts,
    );
    expect(res.exitCode).toBe(0);

    const after = await readLockRow(box, name);
    if (tools.length > 1) {
      // Another tool still has the skill: the entry and its metadata stay.
      expect(after).not.toBeNull();
      expect(after?.source).toBe(before?.source);
      expect(after?.commitHash).toBe(before?.commitHash);
      expect(after?.ref).toBe(before?.ref);
      expect(after?.installedAt).toBe(before?.installedAt);
    } else {
      // Nothing survives: the entry is dropped, as on a full uninstall.
      expect(after).toBeNull();
    }
  } finally {
    await rm(box.root, { recursive: true, force: true });
  }
}

const scenario = fc
  .shuffledSubarray(["claude", "codex"], { minLength: 1 })
  .chain((tools) =>
    fc.record({
      name: fc.stringMatching(/^pt-[a-z]{3,8}$/),
      tools: fc.constant(tools),
      removed: fc.constantFrom(...tools),
    }),
  );

describe("uninstall -t keeps the lock entry while a copy survives (92a96e1, #284)", () => {
  it("keeps source, commitHash and ref exactly when another tool still has the skill", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (s) => {
        await partialUninstall(s.name, s.tools, s.removed);
      }),
      { seed: SEED, numRuns: 4 },
    );
  });

  it("handles the reported case: claude and codex installed, claude removed", async () => {
    await partialUninstall(
      "lock-preserve-skill",
      ["claude", "codex"],
      "claude",
    );
  });
});
