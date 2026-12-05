// Property test for 5c51ebf (#807): asm outdated compared only commits, so any
// commit anywhere in a multi-skill repo marked every skill from it outdated.
// Documented by the inspectSkillFolders doc comment in src/updater-core.ts and
// the PR text: a skill is unchanged when no changed path is under skillPath/;
// for a repo-root skill any change counts; a prefix sibling is not the skill.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { execFile } from "child_process";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { promisify } from "util";
import { checkOutdated, inspectSkillFolders } from "../updater-core";
import type { SkillFolderProbe, SkillFolderReport } from "../updater-core";
import type { LockEntry, LockFile } from "../utils/types";

const SEED = 807;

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

// Skill folders in the fixture repo, and the paths each later commit touches.
const SKILL_DIRS = [
  "skills/alpha",
  "skills/beta",
  "skills/beta-extra",
  "skills/gamma/deep",
  "tools/beta",
];
const TOUCHED: string[][] = [
  [], // commit 0 creates every SKILL.md
  ["skills/alpha/notes.md"],
  ["skills/beta-extra/more.md", "README.md"],
  ["skills/gamma/deep/ref/x.md", "tools/beta/extra.md"],
  ["docs/skills/beta/readme.md"],
];
const LATEST = TOUCHED.length - 1;

/** Independent oracle: is path inside folder, compared segment by segment? */
function isInside(path: string, folder: string): boolean {
  if (folder === "") return true;
  const want = folder.split("/");
  const have = path.split("/");
  return want.every((segment, i) => have[i] === segment);
}
function changedSince(skillPath: string, installed: number): boolean {
  for (let commit = installed + 1; commit <= LATEST; commit++) {
    if (TOUCHED[commit].some((path) => isInside(path, skillPath))) return true;
  }
  return false;
}

const skillMd = (name: string): string =>
  "---\nname: " + name + "\ndescription: d\n---\n# " + name + "\n";

describe("a skill is outdated only when its own folder changed (5c51ebf, #807)", () => {
  let base: string;
  let url: string;
  let commits: string[];

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-prop-5c51ebf-"));
    const work = join(base, "work");
    const bare = join(base, "skills.git");
    await mkdir(work, { recursive: true });
    await git(base, "init", "-q", "-b", "main", work);
    await git(base, "init", "-q", "--bare", "-b", "main", bare);
    // Serve partial (blobless) fetches, as GitHub does.
    await git(bare, "config", "uploadpack.allowFilter", "true");

    const put = async (rel: string, content: string): Promise<void> => {
      const full = join(work, ...rel.split("/"));
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, content);
    };
    for (const dir of SKILL_DIRS) {
      await put(dir + "/SKILL.md", skillMd(dir.replace(/\//g, "-")));
    }
    await git(work, "add", "-A");
    await git(work, "commit", "-q", "-m", "commit 0");
    for (let i = 1; i <= LATEST; i++) {
      for (const rel of TOUCHED[i])
        await put(rel, "commit " + String(i) + "\n");
      await git(work, "add", "-A");
      await git(work, "commit", "-q", "-m", "commit " + String(i));
    }
    commits = (await git(work, "rev-list", "--reverse", "HEAD")).split("\n");
    await git(work, "push", "-q", bare, "HEAD:refs/heads/main");
    url = "file://" + bare;
  });
  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("changed is true exactly when a later commit touched a path under skillPath", async () => {
    expect(commits).toHaveLength(TOUCHED.length);
    const probe = fc.record({
      skillPath: fc.constantFrom("", ...SKILL_DIRS),
      installed: fc.nat({ max: LATEST }),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(probe, { minLength: 1, maxLength: 8 }),
        async (probes: { skillPath: string; installed: number }[]) => {
          const reports = await inspectSkillFolders(
            url,
            commits[LATEST],
            probes.map((p) => ({
              skillPath: p.skillPath,
              installedCommit: commits[p.installed],
            })),
          );
          expect(reports.map((r) => r.changed)).toEqual(
            probes.map((p) => changedSince(p.skillPath, p.installed)),
          );
        },
      ),
      { seed: SEED, numRuns: 2 },
    );
  });

  it("a sibling-only commit leaves beta current while alpha is outdated", async () => {
    const reports = await inspectSkillFolders(url, commits[LATEST], [
      { skillPath: "skills/beta", installedCommit: commits[0] },
      { skillPath: "skills/alpha", installedCommit: commits[0] },
      { skillPath: "skills/beta-extra", installedCommit: commits[0] },
    ]);
    expect(reports.map((r) => r.changed)).toEqual([false, true, true]);
  });

  it("checkOutdated reports outdated only for a moved commit whose folder is not known unchanged", async () => {
    const oid = (digit: number): string => String(digit).repeat(40);
    const entryArb = fc.record({
      name: fc.stringMatching(/^[a-z][a-z0-9]{1,8}$/),
      installed: fc.integer({ min: 1, max: 4 }),
      // What the folder check says: changed, unchanged, or unknown.
      changed: fc.constantFrom<boolean | null>(true, false, null),
    });
    type Row = { name: string; installed: number; changed: boolean | null };
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(entryArb, {
          minLength: 1,
          maxLength: 6,
          selector: (r: Row) => r.name,
        }),
        fc.integer({ min: 1, max: 4 }),
        async (rows: Row[], latest: number) => {
          const skills: Record<string, LockEntry> = {};
          for (const row of rows) {
            skills[row.name] = {
              source: "github:acme/skills",
              commitHash: oid(row.installed),
              ref: "main",
              installedAt: "2026-01-01T00:00:00.000Z",
              provider: "claude",
              sourceType: "github",
              skillPath: "skills/" + row.name,
            };
          }
          const lock: LockFile = { version: 1, skills };
          const byPath = new Map<string, Row>(
            rows.map((row) => ["skills/" + row.name, row]),
          );
          const summary = await checkOutdated({
            lock,
            fetchRegistryIndexFn: async () => null,
            getLatestRemoteCommitFn: async () => oid(latest),
            inspectSkillFoldersFn: async (
              _url: string,
              _latest: string,
              probes: SkillFolderProbe[],
            ): Promise<SkillFolderReport[]> =>
              probes.map((p) => ({
                changed: byPath.get(p.skillPath)?.changed ?? null,
                installedVersion: null,
                latestVersion: null,
              })),
          });

          const status = new Map(
            summary.entries.map((e) => [e.name, e.status]),
          );
          for (const row of rows) {
            const moved = row.installed !== latest;
            expect(status.get(row.name)).toBe(
              moved && row.changed !== false ? "outdated" : "up-to-date",
            );
          }
          expect(summary.outdatedCount + summary.upToDateCount).toBe(
            rows.length,
          );
        },
      ),
      { seed: SEED, numRuns: 100 },
    );
  });
});
