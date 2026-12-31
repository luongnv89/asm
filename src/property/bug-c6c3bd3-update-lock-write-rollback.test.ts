// Property test for c6c3bd3 (#371): when the lock write failed after the
// swap, asm update left the new files on disk under a lock entry that still
// named the old commit. Documented by the fix commit ("roll back failed lock
// writes"), the comment in updateSkill (src/updater-updates.ts: "Keep the old
// installation until the corresponding lock entry is durable") and the
// rollback tests in src/updater.test.ts: a failed lock write reports
// "Lock file update failed" and the disk is as it was before the update.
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
  realpath,
  rm,
  writeFile,
} from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";
import { updateSkill } from "../updater-updates";
import type { AppConfig, LockEntry } from "../utils/types";
const SEED = 371;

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

const skillMd = (name: string): string =>
  "---\nname: " +
  name +
  "\ndescription: " +
  name +
  " test skill\n---\n# " +
  name +
  "\n";

describe("a failed lock write rolls the update back (c6c3bd3, #371)", () => {
  let base: string;
  let bare: string;
  let installedCommit: string;
  let latest: string;
  let previousConfigDir: string | undefined;
  let run = 0;

  beforeAll(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-c6c3bd3-")));
    const work = join(base, "work");
    bare = join(base, "skills.git");
    await mkdir(join(work, "skills", "ok"), { recursive: true });
    await writeFile(join(work, "skills", "ok", "SKILL.md"), skillMd("ok"));
    await writeFile(join(work, "skills", "ok", "body.md"), "ok v1\n");
    await git(base, "init", "-q", "-b", "main", work);
    await git(work, "add", "-A");
    await git(work, "commit", "-q", "-m", "v1");
    installedCommit = await git(work, "rev-parse", "HEAD");
    await writeFile(join(work, "skills", "ok", "body.md"), "ok v2\n");
    await writeFile(join(work, "skills", "ok", "new.md"), "new in v2\n");
    await git(work, "add", "-A");
    await git(work, "commit", "-q", "-m", "v2");
    latest = await git(work, "rev-parse", "HEAD");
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

  /** Update "ok" with a lock write that throws `failure` (or succeeds). */
  async function update(
    installed: boolean,
    files: ExtraFile[],
    pinned: boolean,
    failure: string | null,
  ) {
    const skillsDir = join(base, "installed-" + String(run++));
    const installedDir = join(skillsDir, "ok");
    await mkdir(skillsDir, { recursive: true });
    if (installed) await install(installedDir, files);
    const before = await snapshot(skillsDir);
    const entry: LockEntry = {
      source: "file://" + bare,
      commitHash: installedCommit,
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
      skillPath: "skills/ok",
    };
    // The lock as a model: it names a commit only once a write succeeded.
    let lockedCommit = installedCommit;
    let lockWrites = 0;
    const result = await updateSkill(
      "ok",
      entry,
      true,
      {
        auditFn: async () => ({ verdict: "safe" as const }),
        loadConfigFn: configFor(skillsDir),
        resolveProviderPathFn: (p: string) => p,
        writeLockEntryFn: async (_name: string, next: LockEntry) => {
          lockWrites++;
          if (failure !== null) throw new Error(failure);
          lockedCommit = next.commitHash;
        },
      },
      pinned ? latest : undefined,
    );
    return {
      result,
      lockWrites,
      lockedCommit,
      before,
      after: await snapshot(skillsDir),
    };
  }

  const failure = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 :_-]{0,30}$/);

  it("disk and lock agree after the update, whether or not the lock write failed", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        extraFiles,
        fc.boolean(),
        fc.option(failure, { nil: null }),
        async (installed, files, pinned, fail) => {
          const r = await update(installed, files, pinned, fail);
          expect(r.lockWrites).toBe(1);
          if (fail !== null) {
            expect(r.result).toEqual({
              name: "ok",
              status: "failed",
              reason: "Lock file update failed: " + fail,
            });
            // The lock still names the old commit, so the disk must too:
            // the same files as before, no new copy and no backup left.
            expect(r.lockedCommit).toBe(installedCommit);
            expect(r.after).toEqual(r.before);
          } else {
            expect(r.result.status).toBe("updated");
            expect(r.lockedCommit).toBe(latest);
            expect(r.after).toEqual({
              "ok/SKILL.md": skillMd("ok"),
              "ok/body.md": "ok v2\n",
              "ok/new.md": "new in v2\n",
            });
          }
        },
      ),
      { seed: SEED, numRuns: 16 },
    );
  });

  it("lock write fails over an installed skill: the installed files are restored", async () => {
    const r = await update(
      true,
      [{ name: "mine.md", content: "local edit" }],
      true,
      "lock write failed",
    );
    expect(r.result).toEqual({
      name: "ok",
      status: "failed",
      reason: "Lock file update failed: lock write failed",
    });
    expect(r.after).toEqual({
      "ok/SKILL.md": "---\nname: s\n---\n# installed\n",
      "ok/mine.md": "local edit",
    });
  });
});
