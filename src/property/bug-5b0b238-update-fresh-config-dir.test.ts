// Property test for 5b0b238 (#107 review, round 2): updateSkill now creates
// the parent of its temp clone folder itself instead of relying on it being
// there on a fresh HOME. Documented by the fix ("Ensure the parent temp
// directory exists") and by "clones under getConfigDir(), so ASM_CONFIG_DIR
// covers the temp dir" in src/updater.test.ts.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { execFile } from "child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";
import { updateSkill } from "../updater-updates";
import type { AppConfig, LockEntry } from "../utils/types";

const SEED = 1072;

const exec = promisify(execFile);
async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, env: { ...process.env, GIT_DEFAULT_HASH: "sha1" } },
  );
  return stdout.trim();
}

const configFor = (skillsDir: string) => async (): Promise<AppConfig> =>
  ({
    providers: [{ name: "claude", global: skillsDir }],
  }) as unknown as AppConfig;

const ENV_KEYS = ["ASM_CONFIG_DIR", "HOME", "USERPROFILE"] as const;

/**
 * Run fn with a config dir that does not exist yet: named by ASM_CONFIG_DIR,
 * or the default one under a brand-new HOME. Returns that config dir.
 */
async function withFreshConfigDir(
  root: string,
  viaHome: boolean,
  fn: (configDir: string) => Promise<void>,
): Promise<string> {
  const saved = ENV_KEYS.map((key) => process.env[key]);
  let configDir: string;
  if (viaHome) {
    await mkdir(root, { recursive: true });
    delete process.env.ASM_CONFIG_DIR;
    process.env.HOME = root;
    process.env.USERPROFILE = root;
    configDir = join(root, ".config", "agent-skill-manager");
  } else {
    configDir = root;
    process.env.ASM_CONFIG_DIR = configDir;
  }
  try {
    await fn(configDir);
  } finally {
    ENV_KEYS.forEach((key, i) => {
      const value = saved[i];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
  }
  return configDir;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

describe("updateSkill creates its temp parent on a fresh config dir (5b0b238)", () => {
  let base: string;
  let run = 0;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-prop-5b0b238-"));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("the clone step runs (and fails for its own reason) under any fresh config dir", async () => {
    const segment = fc.stringMatching(/^[a-z][a-z0-9]{0,6}$/);
    await fc.assert(
      fc.asyncProperty(
        fc.array(segment, { minLength: 1, maxLength: 3 }),
        fc.boolean(),
        async (segments: string[], viaHome: boolean) => {
          const root = join(base, "run-" + String(run++), ...segments);
          const entry: LockEntry = {
            source: "file://" + join(base, "no-such-repo.git"),
            commitHash: "a".repeat(40),
            ref: null,
            installedAt: "2026-01-01T00:00:00.000Z",
            provider: "claude",
            sourceType: "github",
          };
          let reason = "";
          let status = "";
          const configDir = await withFreshConfigDir(
            root,
            viaHome,
            async (dir) => {
              expect(await isDirectory(dir)).toBe(false);
              const result = await updateSkill("fresh", entry, false);
              status = result.status;
              reason = result.reason ?? "";
            },
          );

          // Git got to run and reported the missing repository; nothing
          // failed earlier on a missing temp directory.
          expect(status).toBe("failed");
          expect(reason.startsWith("Clone failed")).toBe(true);
          expect(reason.includes("ENOENT")).toBe(false);
          // The temp parent now exists and holds no leftover clone folder.
          const tempParent = join(configDir, ".tmp");
          expect(await isDirectory(tempParent)).toBe(true);
          expect(await readdir(tempParent)).toEqual([]);
        },
      ),
      { seed: SEED, numRuns: 8 },
    );
  });

  it("a real update succeeds from a config dir that did not exist", async () => {
    const work = join(base, "work");
    const bare = join(base, "fresh.git");
    await mkdir(work, { recursive: true });
    await git(base, "init", "-q", "-b", "main", work);
    await writeFile(
      join(work, "SKILL.md"),
      "---\nname: fresh\ndescription: d\n---\n# new version\n",
    );
    await git(work, "add", "-A");
    await git(work, "commit", "-q", "-m", "v2");
    await git(base, "clone", "-q", "--bare", work, bare);

    const skillsDir = join(base, "skills");
    await mkdir(join(skillsDir, "fresh"), { recursive: true });
    await writeFile(join(skillsDir, "fresh", "SKILL.md"), "# old version\n");
    const entry: LockEntry = {
      source: "file://" + bare,
      commitHash: "a".repeat(40),
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };

    let status = "";
    const configDir = await withFreshConfigDir(
      join(base, "never", "created", "config"),
      false,
      async () => {
        const result = await updateSkill("fresh", entry, false, {
          auditFn: async () => ({ verdict: "safe" as const }),
          loadConfigFn: configFor(skillsDir),
          resolveProviderPathFn: (p: string) => p,
          writeLockEntryFn: async () => {},
        });
        status = result.status;
      },
    );

    expect(status).toBe("updated");
    expect(
      await readFile(join(skillsDir, "fresh", "SKILL.md"), "utf-8"),
    ).toContain("new version");
    expect(await readdir(join(configDir, ".tmp"))).toEqual([]);
  });
});
