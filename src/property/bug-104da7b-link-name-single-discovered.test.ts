// Property test for 104da7b (#122): `asm link <folder> --name X` was refused
// whenever the folder was searched for skills, even when exactly one skill
// was found. Documented by the commit message ("Allow --name with single
// discovered skill in multi-skill mode") and by the error text in
// src/commands/link.ts: "--name cannot be used when linking multiple skills
// (found N skills). Link each skill individually to use --name."
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  lstat,
  mkdtemp,
  mkdir,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCliInProcess } from "../cli-test-harness";

const SEED = 104;

const skillMd = (name: string): string =>
  `---\nname: ${name}\ndescription: A test skill\nversion: 1.0.0\n---\n# ${name}\n`;

interface LinkJson {
  success: boolean;
  linked: Array<{ name: string; symlinkPath: string; targetPath: string }>;
  failures: Array<{ name: string; error: string }>;
}

async function entries(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).sort();
  } catch {
    return [];
  }
}

// Links a folder holding `names` skills (none at its root) under --name.
async function linkWithName(names: string[], linkName: string): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "asm-prop-104da7b-"));
  try {
    const home = join(root, "home");
    const cfg = join(root, "cfg");
    const project = join(root, "project");
    const src = join(root, "src");
    for (const dir of [home, cfg, project, src]) {
      await mkdir(dir, { recursive: true });
    }
    for (const name of names) {
      await mkdir(join(src, name), { recursive: true });
      await writeFile(join(src, name, "SKILL.md"), skillMd(name));
    }
    const providerDir = join(home, ".claude", "skills");
    const res = await runCliInProcess(
      ["link", src, "-p", "claude", "--json", "--name", linkName],
      { env: { HOME: home, ASM_CONFIG_DIR: cfg }, cwd: project },
    );

    if (names.length === 1) {
      // One skill found: --name is honoured.
      expect(res.stderr).not.toContain("--name cannot be used");
      expect(res.exitCode).toBe(0);
      const out = JSON.parse(res.stdout) as LinkJson;
      expect(out.success).toBe(true);
      expect(out.failures).toEqual([]);
      expect(out.linked.map((l) => l.name)).toEqual([linkName]);
      expect(await entries(providerDir)).toEqual([linkName]);
      const link = join(providerDir, linkName);
      expect((await lstat(link)).isSymbolicLink()).toBe(true);
      expect(await realpath(link)).toBe(await realpath(join(src, names[0])));
    } else {
      // Several skills found: refused with exit 2, and nothing is linked.
      expect(res.exitCode).toBe(2);
      expect(res.stderr).toContain(
        "--name cannot be used when linking multiple skills (found " +
          String(names.length) +
          " skills)",
      );
      expect(await entries(providerDir)).toEqual([]);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const scenario = fc.record({
  names: fc.uniqueArray(fc.stringMatching(/^pt-[a-z]{3,8}$/), {
    minLength: 1,
    maxLength: 3,
  }),
  linkName: fc.stringMatching(/^alias-[a-z0-9]{1,8}$/),
});

describe("link --name with a searched folder (104da7b, #122)", () => {
  it("honours --name for one found skill and refuses it for several", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (s) => {
        await linkWithName(s.names, s.linkName);
      }),
      { seed: SEED, numRuns: 15 },
    );
  });

  it("links the only skill in a folder under the given name", async () => {
    await linkWithName(["only-skill"], "custom-name");
  });
});
