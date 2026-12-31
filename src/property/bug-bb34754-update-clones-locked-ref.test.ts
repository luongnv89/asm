// Property test for bb34754 (#107): updateSkill left the ref "main" out of the
// clone arguments, so a skill locked to main was updated from whatever branch
// the remote HEAD pointed at. Documented by the commit message ("always pass
// the ref to git clone if it exists, regardless of value") and the clone step
// of updateSkill in src/updater-updates.ts: a locked ref other than HEAD is
// cloned with --branch; no ref, or HEAD, follows the remote default branch.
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

const skillMd = (name: string): string =>
  "---\nname: " +
  name +
  "\ndescription: " +
  name +
  " test skill\n---\n# " +
  name +
  "\n";

// The remote's default branch is "trunk"; every other branch has its own tip.
const BRANCHES = ["main", "master", "dev", "release/1.0", "v2"];

describe("update clones the locked ref, whatever its name (bb34754, #107)", () => {
  let base: string;
  let bare: string;
  let installedCommit: string;
  const tips: Record<string, string> = {};
  let previousConfigDir: string | undefined;
  let run = 0;

  beforeAll(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-bb34754-")));
    const work = join(base, "work");
    bare = join(base, "skills.git");
    await mkdir(join(work, "skills", "ok"), { recursive: true });
    await writeFile(join(work, "skills", "ok", "SKILL.md"), skillMd("ok"));
    await writeFile(join(work, "skills", "ok", "body.md"), "v1\n");
    await git(base, "init", "-q", "-b", "trunk", work);
    await git(work, "add", "-A");
    await git(work, "commit", "-q", "-m", "v1");
    installedCommit = await git(work, "rev-parse", "HEAD");
    for (const branch of [...BRANCHES, "trunk"]) {
      await git(work, "checkout", "-q", "-B", branch, installedCommit);
      await writeFile(join(work, "skills", "ok", "body.md"), branch + " tip\n");
      await git(work, "add", "-A");
      await git(work, "commit", "-q", "-m", branch);
      tips[branch] = await git(work, "rev-parse", "HEAD");
    }
    // work is on trunk, so the bare clone's HEAD names trunk.
    await git(base, "clone", "-q", "--bare", work, bare);
    expect(await git(bare, "symbolic-ref", "HEAD")).toBe("refs/heads/trunk");

    // updateSkill clones under getConfigDir(): keep that inside base.
    previousConfigDir = process.env.ASM_CONFIG_DIR;
    process.env.ASM_CONFIG_DIR = join(base, "config");
  });
  afterAll(async () => {
    if (previousConfigDir === undefined) delete process.env.ASM_CONFIG_DIR;
    else process.env.ASM_CONFIG_DIR = previousConfigDir;
    await rm(base, { recursive: true, force: true });
  });

  async function update(ref: string | null, files: ExtraFile[]) {
    const skillsDir = join(base, "installed-" + String(run++));
    const installedDir = join(skillsDir, "ok");
    await install(installedDir, files);
    const entry: LockEntry = {
      source: "file://" + bare,
      commitHash: installedCommit,
      ref,
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
      skillPath: "skills/ok",
    };
    const locked: LockEntry[] = [];
    // No known commit: the direct-caller path, which clones the ref.
    const result = await updateSkill("ok", entry, true, {
      auditFn: async () => ({ verdict: "safe" as const }),
      loadConfigFn: configFor(skillsDir),
      resolveProviderPathFn: (p: string) => p,
      writeLockEntryFn: async (_name: string, next: LockEntry) => {
        locked.push(next);
      },
    });
    return { result, locked, after: await snapshot(installedDir) };
  }

  it("installs and locks the tip of the locked ref, not the remote HEAD", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<string | null>(...BRANCHES, "HEAD", null),
        extraFiles,
        async (ref, files) => {
          const branch = ref === null || ref === "HEAD" ? "trunk" : ref;
          const r = await update(ref, files);
          expect(r.result.status).toBe("updated");
          expect(r.after).toEqual({
            "SKILL.md": skillMd("ok"),
            "body.md": branch + " tip\n",
          });
          expect(r.locked.map((e) => e.commitHash)).toEqual([tips[branch]]);
        },
      ),
      { seed: SEED, numRuns: 14 },
    );
  });

  it('a skill locked to "main" is updated from main when the remote HEAD is another branch', async () => {
    const r = await update("main", []);
    expect(r.result.status).toBe("updated");
    expect(r.after["body.md"]).toBe("main tip\n");
    expect(r.locked.map((e) => e.commitHash)).toEqual([tips.main]);
  });
});
