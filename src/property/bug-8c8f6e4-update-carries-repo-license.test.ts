// Property test for 8c8f6e4 (#1014): an installed or updated skill lost its
// licence when the licence file sat at the source repository's root, not in
// the skill folder. Documented by the commit message and the comment in
// updateSkill (src/updater-updates.ts): a skill without its own licence file
// gets the source repository's licence file, byte for byte and under its own
// name; a skill's own licence wins; nothing is created when the repository
// has none; the result names the carried file (licenseCarried).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { execFile } from "child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";
import { updateSkill } from "../updater-updates";
import type { AppConfig, LockEntry } from "../utils/types";
const SEED = 1014;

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

const LICENSE_NAMES = ["LICENSE", "LICENSE.md", "LICENSE.txt"];
// Licence texts as a repository may hold them: CRLF, no final newline, BOM,
// non-ASCII. Sampled once with a fixed seed, one text per repository.
const licenseText = fc
  .array(
    fc.constantFrom(
      "MIT License",
      "Copyright (c) 2026 Zo\xeb \xc5ngstr\xf6m",
      "Permission is hereby granted, free of charge,",
      "\r\n",
      "\n",
      "\u{feff}",
      "  ",
      "\t",
    ),
    { minLength: 1, maxLength: 12 },
  )
  .map((parts) => parts.join(""));
const OWN_LICENSE = "the skill's own licence\n";

interface Repo {
  url: string;
  installedCommit: string;
  latest: string;
  /** The root licence file, or null for the repository without one. */
  license: { name: string; bytes: Buffer } | null;
}

describe("update carries the source repository's licence into the skill (8c8f6e4, #1014)", () => {
  let base: string;
  const repos: Repo[] = [];
  let previousConfigDir: string | undefined;
  let run = 0;

  beforeAll(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-8c8f6e4-")));
    const texts = fc.sample(licenseText, {
      seed: SEED,
      numRuns: LICENSE_NAMES.length,
    });
    const roots: Array<{ name: string; text: string } | null> = [
      ...LICENSE_NAMES.map((name, i) => ({ name, text: texts[i] })),
      null,
    ];
    for (const [i, root] of roots.entries()) {
      const work = join(base, "work-" + String(i));
      for (const name of ["bare", "own"]) {
        await mkdir(join(work, "skills", name), { recursive: true });
        await writeFile(join(work, "skills", name, "SKILL.md"), skillMd(name));
        await writeFile(join(work, "skills", name, "body.md"), "v1\n");
      }
      await writeFile(join(work, "skills", "own", "LICENSE"), OWN_LICENSE);
      await writeFile(join(work, ".gitattributes"), "* -text\n");
      if (root) await writeFile(join(work, root.name), root.text);
      await git(base, "init", "-q", "-b", "main", work);
      await git(work, "add", "-A");
      await git(work, "commit", "-q", "-m", "v1");
      const installedCommit = await git(work, "rev-parse", "HEAD");
      for (const name of ["bare", "own"])
        await writeFile(join(work, "skills", name, "body.md"), "v2\n");
      await git(work, "add", "-A");
      await git(work, "commit", "-q", "-m", "v2");
      repos.push({
        url: "file://" + work,
        installedCommit,
        latest: await git(work, "rev-parse", "HEAD"),
        license: root && {
          name: root.name,
          bytes: await readFile(join(work, root.name)),
        },
      });
    }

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
    repo: Repo,
    name: "bare" | "own",
    installed: boolean,
    files: ExtraFile[],
    pinned: boolean,
  ) {
    const skillsDir = join(base, "installed-" + String(run++));
    const installedDir = join(skillsDir, name);
    await mkdir(skillsDir, { recursive: true });
    if (installed) await install(installedDir, files);
    const entry: LockEntry = {
      source: repo.url,
      commitHash: repo.installedCommit,
      ref: "main",
      installedAt: "2026-01-01T00:00:00.000Z",
      provider: "claude",
      sourceType: "github",
      skillPath: "skills/" + name,
    };
    const result = await updateSkill(
      name,
      entry,
      true,
      {
        auditFn: async () => ({ verdict: "safe" as const }),
        loadConfigFn: configFor(skillsDir),
        resolveProviderPathFn: (p: string) => p,
        writeLockEntryFn: async () => {},
      },
      pinned ? repo.latest : undefined,
    );
    return { result, installedDir, entries: await readdir(installedDir) };
  }

  const isLicence = (name: string): boolean =>
    /^(licen[sc]e|copying|unlicense|notice)/i.test(name);

  it("the updated skill holds its own licence, else the repository's, byte for byte", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.nat({ max: LICENSE_NAMES.length }),
        fc.constantFrom<"bare" | "own">("bare", "own"),
        fc.boolean(),
        extraFiles,
        fc.boolean(),
        async (repoIndex, name, installed, files, pinned) => {
          const repo = repos[repoIndex];
          const r = await update(repo, name, installed, files, pinned);
          expect(r.result.status).toBe("updated");
          const licences = r.entries.filter(isLicence);
          if (name === "own") {
            // Its own licence wins: nothing is carried beside it.
            expect(licences).toEqual(["LICENSE"]);
            expect(
              await readFile(join(r.installedDir, "LICENSE"), "utf-8"),
            ).toBe(OWN_LICENSE);
            expect(r.result.licenseCarried).toBeUndefined();
          } else if (repo.license) {
            expect(licences).toEqual([repo.license.name]);
            const carried = await readFile(
              join(r.installedDir, repo.license.name),
            );
            expect(carried.equals(repo.license.bytes)).toBe(true);
            expect(r.result.licenseCarried?.file).toBe(repo.license.name);
          } else {
            // The repository has no licence: asm writes none.
            expect(licences).toEqual([]);
            expect(r.result.licenseCarried).toBeUndefined();
          }
          expect(r.result.licenseNotCarried).toBeUndefined();
        },
      ),
      { seed: SEED, numRuns: 16 },
    );
  });

  it("a skill with no licence gets the LICENSE at its repository's root", async () => {
    const repo = repos[0];
    const r = await update(repo, "bare", true, [], true);
    expect(r.result.status).toBe("updated");
    expect(r.entries.sort()).toEqual(["LICENSE", "SKILL.md", "body.md"]);
    expect(
      (await readFile(join(r.installedDir, "LICENSE"))).equals(
        repo.license!.bytes,
      ),
    ).toBe(true);
    expect(r.result.licenseCarried?.file).toBe("LICENSE");
  });
});
