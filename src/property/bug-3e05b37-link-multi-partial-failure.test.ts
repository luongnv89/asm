// Property test for 3e05b37 (#122): linking several skills called
// process.exit(2) at the first failure, leaving the rest unlinked. The commit
// message documents the property: the loop catches failures and continues,
// "failures are reported in JSON output and the process exits with code 1";
// see "link multi-skill partial failure" in src/cli-init-link.test.ts.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { lstat, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCliInProcess } from "../cli-test-harness";

const SEED = 122;

interface Sandbox {
  root: string;
  home: string;
  cfg: string;
  project: string;
  env: NodeJS.ProcessEnv;
}

// A throwaway HOME, config dir and working directory under one temp root.
async function makeSandbox(): Promise<Sandbox> {
  const root = await mkdtemp(join(tmpdir(), "asm-prop-3e05b37-"));
  const home = join(root, "home");
  const cfg = join(root, "cfg");
  const project = join(root, "project");
  for (const dir of [home, cfg, project]) await mkdir(dir, { recursive: true });
  return { root, home, cfg, project, env: { HOME: home, ASM_CONFIG_DIR: cfg } };
}

const skillMd = (name: string): string =>
  `---\nname: ${name}\ndescription: A test skill\nversion: 1.0.0\n---\n# ${name}\n`;

interface LinkJson {
  success: boolean;
  linked: Array<{ name: string; path: string; target: string }>;
  failures: Array<{ name: string; error: string }>;
}

// Links `names` in one invocation. A name in `blocked` already has a real
// folder at its target: without --force it fails as existing, and with --force
// `asm link` refuses to overwrite non-symlink targets (#800).
async function linkMany(
  names: string[],
  blocked: string[],
  explicitPaths: boolean,
  force: boolean,
): Promise<void> {
  const box = await makeSandbox();
  try {
    const src = join(box.root, "src");
    const providerDir = join(box.home, ".claude", "skills");
    for (const name of names) {
      await mkdir(join(src, name), { recursive: true });
      await writeFile(join(src, name, "SKILL.md"), skillMd(name));
    }
    for (const name of blocked) {
      await mkdir(join(providerDir, name), { recursive: true });
    }
    const sources = explicitPaths ? names.map((n) => join(src, n)) : [src];
    const res = await runCliInProcess(
      [
        "link",
        ...sources,
        "-p",
        "claude",
        "--json",
        ...(force ? ["--force"] : []),
      ],
      { env: box.env, cwd: box.project },
    );
    const out = JSON.parse(res.stdout) as LinkJson;
    const expectedFailures = [...blocked].sort();
    const expectedLinked = names
      .filter((n) => !expectedFailures.includes(n))
      .sort();

    // Every skill is tried: each one is either linked or reported as failed.
    expect(out.linked.map((l) => l.name).sort()).toEqual(expectedLinked);
    expect(out.failures.map((f) => f.name).sort()).toEqual(expectedFailures);
    for (const failure of out.failures) {
      expect(failure.error).toContain(
        force ? "Refusing to overwrite" : "already exists",
      );
    }
    expect(out.success).toBe(expectedFailures.length === 0);
    expect(res.exitCode).toBe(expectedFailures.length === 0 ? 0 : 1);

    for (const name of names) {
      const stats = await lstat(join(providerDir, name));
      expect(stats.isSymbolicLink()).toBe(expectedLinked.includes(name));
    }
  } finally {
    await rm(box.root, { recursive: true, force: true });
  }
}

const scenario = fc
  .uniqueArray(fc.stringMatching(/^pt-[a-z]{3,8}$/), {
    minLength: 2,
    maxLength: 4,
  })
  .chain((names) =>
    fc.record({
      names: fc.constant(names),
      blocked: fc.subarray(names),
      explicitPaths: fc.boolean(),
      force: fc.boolean(),
    }),
  );

describe("multi-skill link tries every skill (3e05b37, #122)", () => {
  it("links all skills that can be linked and exits 1 only when one failed", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (s) => {
        await linkMany(s.names, s.blocked, s.explicitPaths, s.force);
      }),
      { seed: SEED, numRuns: 15 },
    );
  });

  it("handles the reported case: one of two skills is blocked", async () => {
    await linkMany(
      ["partial-skill-fail", "partial-skill-ok"],
      ["partial-skill-fail"],
      false,
      false,
    );
  });
});
