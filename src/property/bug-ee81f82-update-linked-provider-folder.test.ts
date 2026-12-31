// Property test for ee81f82 (#1024): asm update (and install -f, import
// --force) replaced a real folder at the install target even when that folder
// was reached through a linked provider folder (~/.claude/skills -> ~/R/skills),
// overwriting the user's own collection. Documented by the commit message and
// the linkedTargetRefusal doc comment in src/installer-core.ts: a real folder
// reached through a linked folder is never replaced, nothing is removed or
// copied for it; a target that is itself a link is still unlinked and replaced
// by a copy, a fresh name still installs into a linked folder, and a real
// folder in a real provider folder is updated as before.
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
  symlink,
  writeFile,
} from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";
import { updateSkill } from "../updater-updates";
import type { AppConfig, LockEntry } from "../utils/types";

const SEED = 1024;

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

type Provider = "real" | "linked-absolute" | "linked-relative";
type Target = "folder" | "link" | "absent";

describe("update never replaces a real folder reached through a linked provider folder (ee81f82, #1024)", () => {
  let base: string;
  let bare: string;
  let installedCommit: string;
  let latest: string;
  let previousConfigDir: string | undefined;
  let run = 0;

  beforeAll(async () => {
    // Resolved, so the only linked ancestor is the one a case creates (on
    // macOS the temp dir itself sits below the /var link).
    base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-ee81f82-")));
    const work = join(base, "work");
    bare = join(base, "skills.git");
    await mkdir(join(work, "skills", "w4"), { recursive: true });
    await writeFile(join(work, "skills", "w4", "SKILL.md"), skillMd("w4"));
    await writeFile(join(work, "skills", "w4", "body.md"), "w4 v1\n");
    await git(base, "init", "-q", "-b", "main", work);
    await git(work, "add", "-A");
    await git(work, "commit", "-q", "-m", "v1");
    installedCommit = await git(work, "rev-parse", "HEAD");
    await writeFile(join(work, "skills", "w4", "body.md"), "w4 OTHER\n");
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
    provider: Provider,
    target: Target,
    files: ExtraFile[],
    pinned: boolean,
  ) {
    const root = join(base, "run-" + String(run++));
    // R/skills is the user's own collection; the provider folder is either
    // that folder or a link to it, as in ~/.claude/skills -> ~/R/skills.
    const collection = join(root, "R", "skills");
    await mkdir(collection, { recursive: true });
    let skillsDir = collection;
    if (provider !== "real") {
      skillsDir = join(root, "h", ".claude", "skills");
      await mkdir(join(root, "h", ".claude"), { recursive: true });
      await symlink(
        provider === "linked-absolute" ? collection : "../../R/skills",
        skillsDir,
      );
    }
    const real = join(collection, "w4");
    const elsewhere = join(root, "elsewhere", "w4");
    if (target === "folder") await install(real, files);
    if (target === "link") {
      await install(elsewhere, files);
      await symlink(elsewhere, real);
    }
    const kept = target === "link" ? elsewhere : real;
    const before = target === "absent" ? {} : await snapshot(kept);

    const entry: LockEntry = {
      source: "file://" + bare,
      commitHash: installedCommit,
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
      skillPath: "skills/w4",
    };
    let lockWrites = 0;
    const result = await updateSkill(
      "w4",
      entry,
      true,
      {
        auditFn: async () => ({ verdict: "safe" as const }),
        loadConfigFn: configFor(skillsDir),
        resolveProviderPathFn: (p: string) => p,
        writeLockEntryFn: async () => {
          lockWrites++;
        },
      },
      pinned ? latest : undefined,
    );
    return {
      result,
      lockWrites,
      before,
      after: target === "absent" ? {} : await snapshot(kept),
      shown: join(skillsDir, "w4"),
      real,
      skillsDir,
      collection,
      entries: await readdir(collection),
    };
  }

  it("refuses exactly the real folder below a linked provider folder and leaves it as it was", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Provider>("real", "linked-absolute", "linked-relative"),
        fc.constantFrom<Target>("folder", "link", "absent"),
        extraFiles,
        fc.boolean(),
        async (provider, target, files, pinned) => {
          const r = await update(provider, target, files, pinned);
          if (provider !== "real" && target === "folder") {
            expect(r.result.status).toBe("failed");
            const reason = r.result.reason ?? "";
            expect(reason).toContain(
              r.shown + " is reached through the linked folder " + r.skillsDir,
            );
            expect(reason).toContain("it really lives at " + r.real);
            expect(reason).toContain(
              "asm does not replace folders reached through a link.",
            );
            expect(reason.endsWith("Nothing was removed or copied.")).toBe(
              true,
            );
            expect(r.lockWrites).toBe(0);
            expect(r.after).toEqual(r.before);
            expect(r.entries).toEqual(["w4"]);
          } else {
            expect(r.result.status).toBe("updated");
            expect(r.lockWrites).toBe(1);
            // The installed copy is a real folder holding the new commit.
            expect((await lstat(r.shown)).isDirectory()).toBe(true);
            expect(await readFile(join(r.shown, "body.md"), "utf-8")).toBe(
              "w4 OTHER\n",
            );
            // A linked target is only unlinked: what it led to is untouched.
            if (target === "link") expect(r.after).toEqual(r.before);
          }
        },
      ),
      { seed: SEED, numRuns: 18 },
    );
  });

  it("~/.claude/skills -> R/skills holding the user's own w4: update fails and R/skills/w4 is unchanged", async () => {
    const r = await update("linked-absolute", "folder", [], true);
    expect(r.result).toEqual({
      name: "w4",
      status: "failed",
      reason:
        r.shown +
        " is reached through the linked folder " +
        r.skillsDir +
        " -> " +
        r.collection +
        ": it really lives at " +
        r.real +
        ". asm does not replace folders reached through a link. Delete it yourself first if you want it replaced. Nothing was removed or copied.",
    });
    expect(r.after).toEqual(r.before);
    expect(r.after["SKILL.md"]).toBe("---\nname: s\n---\n# installed\n");
  });
});
