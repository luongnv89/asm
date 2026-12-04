// Property test for 3ceaba4 (#814): asm update swapped in the upstream folder
// without checking it was still a skill, so a deleted or replaced SKILL.md
// broke a working install. Documented by the refuseInvalidSkillFolder doc
// comment in src/updater-updates.ts and the #814 block in src/updater.test.ts:
// it fails before the audit and swap; the installed copy and lock are kept.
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
  symlink,
  writeFile,
} from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";
import { updateSkill } from "../updater-updates";
import type { AppConfig, LockEntry } from "../utils/types";

const SEED = 814;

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

// How each skill's folder stops being a skill in the latest commit. A git
// symlink needs a platform that checks links out as links.
const KINDS: string[] =
  process.platform === "win32"
    ? ["deleted", "gone", "dir"]
    : ["deleted", "gone", "dir", "link"];

const skillMd = (name: string): string =>
  "---\nname: " +
  name +
  "\ndescription: " +
  name +
  " test skill\n---\n# " +
  name +
  "\n";

describe("update keeps a skill whose SKILL.md is gone upstream (3ceaba4, #814)", () => {
  let base: string;
  let bare: string;
  let installedCommit: string;
  let latest: string;
  let previousConfigDir: string | undefined;
  let run = 0;

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-prop-3ceaba4-"));
    const work = join(base, "work");
    bare = join(base, "skills.git");
    for (const name of [...KINDS, "ok"]) {
      await mkdir(join(work, "skills", name), { recursive: true });
      await writeFile(join(work, "skills", name, "SKILL.md"), skillMd(name));
      await writeFile(join(work, "skills", name, "body.md"), name + " v1\n");
    }
    await git(base, "init", "-q", "-b", "main", work);
    await git(work, "add", "-A");
    await git(work, "commit", "-q", "-m", "v1");
    installedCommit = await git(work, "rev-parse", "HEAD");

    await rm(join(work, "skills", "deleted", "SKILL.md"));
    await rm(join(work, "skills", "gone"), { recursive: true });
    await rm(join(work, "skills", "dir", "SKILL.md"));
    await mkdir(join(work, "skills", "dir", "SKILL.md"));
    await writeFile(join(work, "skills", "dir", "SKILL.md", "x.md"), "x\n");
    if (KINDS.includes("link")) {
      await rm(join(work, "skills", "link", "SKILL.md"));
      await symlink("../ok/SKILL.md", join(work, "skills", "link", "SKILL.md"));
    }
    await writeFile(join(work, "skills", "ok", "body.md"), "ok v2\n");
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

  async function update(
    name: string,
    files: ExtraFile[],
    skipConfirm: boolean,
    pinned: boolean,
  ) {
    const skillsDir = join(base, "installed-" + String(run++));
    const installedDir = join(skillsDir, name);
    await install(installedDir, files);
    const before = await snapshot(installedDir);
    const entry: LockEntry = {
      source: "file://" + bare,
      commitHash: installedCommit,
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
      skillPath: "skills/" + name,
    };
    const calls = { audit: 0, lock: 0 };
    const result = await updateSkill(
      name,
      entry,
      skipConfirm,
      {
        auditFn: async () => {
          calls.audit++;
          return { verdict: "safe" as const };
        },
        loadConfigFn: configFor(skillsDir),
        resolveProviderPathFn: (p: string) => p,
        writeLockEntryFn: async () => {
          calls.lock++;
        },
      },
      // asm update passes the commit asm outdated resolved; a direct caller
      // has none and clones the ref.
      pinned ? latest : undefined,
    );
    return {
      result,
      calls,
      before,
      after: await snapshot(installedDir),
      siblings: await readdir(skillsDir),
    };
  }

  const missing = (): string =>
    "SKILL.md missing at " +
    latest.slice(0, 7) +
    ": the skill was removed or moved upstream";

  it("fails before the audit and the swap, with the installed copy and lock untouched", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...KINDS),
        extraFiles,
        fc.boolean(),
        fc.boolean(),
        async (
          kind: string,
          files: ExtraFile[],
          skipConfirm: boolean,
          pinned: boolean,
        ) => {
          const r = await update(kind, files, skipConfirm, pinned);
          expect(r.result.status).toBe("failed");
          expect(r.result.name).toBe(kind);
          expect((r.result.reason ?? "").startsWith(missing())).toBe(true);
          expect(r.calls).toEqual({ audit: 0, lock: 0 });
          expect(r.after).toEqual(r.before);
          expect(r.siblings).toEqual([kind]);
        },
      ),
      { seed: SEED, numRuns: 6 },
    );
  });

  it("SKILL.md deleted upstream: refused with the reason and the next step", async () => {
    const r = await update("deleted", [], true, true);
    expect(r.result).toEqual({
      name: "deleted",
      status: "failed",
      reason:
        missing() +
        ". Run: asm uninstall deleted — or reinstall it from its new path",
    });
    expect(r.calls).toEqual({ audit: 0, lock: 0 });
    expect(r.after).toEqual(r.before);
  });

  it("an incoming folder that still has SKILL.md updates normally", async () => {
    const r = await update("ok", [], true, true);
    expect(r.result.status).toBe("updated");
    expect(r.calls).toEqual({ audit: 1, lock: 1 });
    expect(r.after["body.md"]).toBe("ok v2\n");
  });
});
