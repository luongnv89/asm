// Property test for f5dc6fa (#107 review): when the security audit threw,
// updateSkill carried on with the default "safe" verdict and swapped the new
// version in. Documented by the commit message ("Security audit exceptions now
// block updates (return failed status) instead of silently proceeding") and
// the audit catch in updateSkill (src/updater-updates.ts).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { execFile } from "child_process";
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
import { join } from "path";
import { promisify } from "util";
import { updateSkill } from "../updater-updates";
import type { AppConfig, LockEntry } from "../utils/types";

const SEED = 107;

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

const extraFile = fc.record({
  name: fc.stringMatching(/^[a-z][a-z0-9]{0,6}\.(md|txt|sh)$/),
  content: fc.stringMatching(/^[a-z0-9 \n]{0,40}$/),
});
type ExtraFile = { name: string; content: string };
const extraFiles = fc.uniqueArray(extraFile, {
  maxLength: 4,
  selector: (f: ExtraFile) => f.name,
});

/** Write an installed copy of the skill: a SKILL.md plus the given files. */
async function install(dir: string, files: ExtraFile[]): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), "---\nname: s\n---\n# installed\n");
  for (const f of files) {
    if (f.name.toLowerCase() === "skill.md") continue;
    await writeFile(join(dir, f.name), f.content);
  }
}

const configFor = (skillsDir: string) => async (): Promise<AppConfig> =>
  ({
    providers: [{ name: "claude", global: skillsDir }],
  }) as unknown as AppConfig;

const thrown = fc
  .tuple(
    fc.constantFrom("error", "type-error", "string"),
    fc.stringMatching(/^[a-z][a-z0-9 ]{0,20}$/),
  )
  .map(([kind, message]) => ({
    message,
    value:
      kind === "error"
        ? new Error(message)
        : kind === "type-error"
          ? new TypeError(message)
          : message,
  }));

describe("an audit that throws fails the update (f5dc6fa)", () => {
  let base: string;
  let bare: string;
  let previousConfigDir: string | undefined;
  let run = 0;

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-prop-f5dc6fa-"));
    const work = join(base, "work");
    bare = join(base, "up.git");
    await mkdir(work, { recursive: true });
    await git(base, "init", "-q", "-b", "main", work);
    await writeFile(
      join(work, "SKILL.md"),
      "---\nname: up\ndescription: d\n---\n# new version\n",
    );
    await git(work, "add", "-A");
    await git(work, "commit", "-q", "-m", "v2");
    await git(base, "clone", "-q", "--bare", work, bare);
    // updateSkill clones under getConfigDir(): keep that inside base.
    previousConfigDir = process.env.ASM_CONFIG_DIR;
    process.env.ASM_CONFIG_DIR = join(base, "config");
  });
  afterAll(async () => {
    if (previousConfigDir === undefined) delete process.env.ASM_CONFIG_DIR;
    else process.env.ASM_CONFIG_DIR = previousConfigDir;
    await rm(base, { recursive: true, force: true });
  });

  async function check(
    failure: { message: string; value: unknown },
    files: ExtraFile[],
    skipConfirm: boolean,
  ): Promise<void> {
    const skillsDir = join(base, "skills-" + String(run++));
    const installedDir = join(skillsDir, "up");
    await install(installedDir, files);
    const before = await snapshot(installedDir);
    const entry: LockEntry = {
      source: "file://" + bare,
      commitHash: "a".repeat(40),
      ref: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
    };
    let auditCalls = 0;
    let lockWrites = 0;

    const result = await updateSkill("up", entry, skipConfirm, {
      auditFn: async (): Promise<never> => {
        auditCalls++;
        throw failure.value;
      },
      loadConfigFn: configFor(skillsDir),
      resolveProviderPathFn: (p: string) => p,
      writeLockEntryFn: async () => {
        lockWrites++;
      },
    });

    expect(result).toEqual({
      name: "up",
      status: "failed",
      reason: "Security audit failed — skipping update: " + failure.message,
    });
    expect(auditCalls).toBe(1);
    expect(lockWrites).toBe(0);
    expect(await snapshot(installedDir)).toEqual(before);
    expect(await readdir(skillsDir)).toEqual(["up"]);
  }

  it("returns failed and leaves the installed skill and the lock unchanged", async () => {
    await fc.assert(fc.asyncProperty(thrown, extraFiles, fc.boolean(), check), {
      seed: SEED,
      numRuns: 6,
    });
  });

  it("an Error thrown by the audit blocks the update even with --yes", async () => {
    await check(
      { message: "audit exploded", value: new Error("audit exploded") },
      [],
      true,
    );
  });
});
