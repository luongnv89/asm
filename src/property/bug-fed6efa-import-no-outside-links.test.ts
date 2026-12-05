// Property test for fed6efa (#973, PR #976): asm import copied a skill with a
// recursive fs.cp, which installed every link the source held, including links
// to files and folders outside it. Documented by importSkills ("The copy is
// confined (#973) ... refused as a whole ... nothing is written") and the
// import-copy.ts header. The backup-removal half (#978) is not covered here.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "fs/promises";
import { join, sep } from "path";
import { tmpdir } from "os";
import { importSkills } from "../importer";
import type { AppConfig, ExportManifest, SkillInfo } from "../utils/types";

const SEED = 973;
const MARKER = "outside-content-973";

let base: string;
let run = 0;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-fed6efa-")));
  run = 0;
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

type BadLink =
  "none" | "rel-file" | "rel-dir" | "abs-file" | "abs-inside" | "dangling";

const manifest: ExportManifest = {
  version: 1,
  exportedAt: "2026-01-01T00:00:00.000Z",
  skills: [
    {
      name: "test-skill",
      version: "1.0.0",
      dirName: "test-skill",
      provider: "claude",
      scope: "global",
      path: "/home/user/.claude/skills/test-skill",
      isSymlink: false,
      symlinkTarget: null,
    },
  ],
};

function depsFor(
  globalDir: string,
  projectDir: string,
  realPath: string,
): { config: AppConfig; installedSkills: SkillInfo[] } {
  const config = {
    version: 1,
    providers: [
      {
        name: "claude",
        label: "Claude",
        global: globalDir,
        project: projectDir,
        enabled: true,
      },
    ],
    customPaths: [],
    preferences: { defaultScope: "global", defaultSort: "name" },
  } as unknown as AppConfig;
  const skill = {
    name: "test-skill",
    version: "1.0.0",
    description: "",
    creator: "",
    license: "",
    compatibility: "",
    allowedTools: [],
    dirName: "test-skill",
    path: realPath,
    originalPath: realPath,
    location: join(realPath, ".."),
    scope: "global",
    provider: "claude",
    providerLabel: "Claude",
    isSymlink: false,
    symlinkTarget: null,
    realPath,
  } as unknown as SkillInfo;
  return { config, installedSkills: [skill] };
}

/** Links under dir that dangle or resolve outside it (no link is followed). */
async function linksLeaving(dir: string): Promise<string[]> {
  const bad: string[] = [];
  const root = await realpath(dir);
  const walk = async (d: string): Promise<void> => {
    for (const name of await readdir(d)) {
      const p = join(d, name);
      const s = await lstat(p);
      if (s.isSymbolicLink()) {
        const real = await realpath(p).catch(() => null);
        if (real === null || !(real === root || real.startsWith(root + sep))) {
          bad.push(p);
        }
      } else if (s.isDirectory()) {
        await walk(p);
      }
    }
  };
  await walk(dir);
  return bad;
}

async function check(
  body: string,
  docs: string[],
  inFolderLink: boolean,
  badLink: BadLink,
  overExisting: boolean,
): Promise<void> {
  const root = join(base, "r" + run++);
  const globalDir = join(root, "global-skills");
  const projectDir = join(root, "project-skills");
  const srcDir = join(root, "source-skills", "test-skill");
  const outside = join(root, "outside");
  const targetDir = join(globalDir, "test-skill");
  await mkdir(globalDir, { recursive: true });
  await mkdir(projectDir, { recursive: true });
  await mkdir(join(srcDir, "docs"), { recursive: true });
  await mkdir(join(outside, "keys"), { recursive: true });
  await writeFile(join(outside, "id_key"), MARKER);
  await writeFile(join(outside, "keys", "id_key"), MARKER);
  await writeFile(join(srcDir, "SKILL.md"), "# new " + body + "\n");
  for (const [i, text] of docs.entries()) {
    await writeFile(join(srcDir, "docs", "d" + i + ".md"), text);
  }
  if (inFolderLink) {
    await symlink("SKILL.md", join(srcDir, "in-link.md"), "file");
  }
  const linkPath = join(srcDir, "bad-link");
  if (badLink === "rel-file") {
    await symlink(join("..", "..", "outside", "id_key"), linkPath, "file");
  } else if (badLink === "rel-dir") {
    await symlink(join("..", "..", "outside", "keys"), linkPath, "dir");
  } else if (badLink === "abs-file") {
    await symlink(join(outside, "id_key"), linkPath, "file");
  } else if (badLink === "abs-inside") {
    await symlink(join(srcDir, "SKILL.md"), linkPath, "file");
  } else if (badLink === "dangling") {
    await symlink("no-such-entry", linkPath, "file");
  }
  if (overExisting) {
    await mkdir(targetDir, { recursive: true });
    await writeFile(join(targetDir, "SKILL.md"), "# old\n");
  }

  const summary = await importSkills(
    manifest,
    { force: overExisting, dryRun: false, scopeFilter: "both" },
    depsFor(globalDir, projectDir, srcDir),
  );

  expect(summary.results).toHaveLength(1);
  const result = summary.results[0];
  if (badLink === "none") {
    expect(result.status).toBe("installed");
    expect(await readFile(join(targetDir, "SKILL.md"), "utf-8")).toBe(
      "# new " + body + "\n",
    );
    for (const [i, text] of docs.entries()) {
      expect(
        await readFile(join(targetDir, "docs", "d" + i + ".md"), "utf-8"),
      ).toBe(text);
    }
    if (inFolderLink) {
      expect(
        (await lstat(join(targetDir, "in-link.md"))).isSymbolicLink(),
      ).toBe(true);
    }
    expect(await linksLeaving(targetDir)).toEqual([]);
    expect(await readdir(globalDir)).toEqual(["test-skill"]);
  } else {
    // The folder is refused as a whole and nothing is written.
    expect(result.status).toBe("failed");
    expect(result.reason).toContain("not copied: ");
    expect(result.reason).toContain("bad-link");
    if (overExisting) {
      expect(await readdir(globalDir)).toEqual(["test-skill"]);
      expect(await readdir(targetDir)).toEqual(["SKILL.md"]);
      expect(await readFile(join(targetDir, "SKILL.md"), "utf-8")).toBe(
        "# old\n",
      );
    } else {
      expect(await readdir(globalDir)).toEqual([]);
    }
  }
}

const textArb = fc.stringMatching(/^[a-z0-9 ]{0,20}$/);

describe("import installs no link that leaves the skill folder (fed6efa, #973)", () => {
  it("installs a confined copy, or refuses the whole folder and writes nothing", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(
        textArb,
        fc.array(textArb, { maxLength: 3 }),
        fc.boolean(),
        fc.constantFrom<BadLink>(
          "none",
          "none",
          "rel-file",
          "rel-dir",
          "abs-file",
          "abs-inside",
          "dangling",
        ),
        fc.boolean(),
        check,
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("refuses the reported skill holding a link to a file outside it", async () => {
    if (process.platform === "win32") return;
    await check("demo", ["in-folder"], false, "rel-file", false);
    await check("demo", ["in-folder"], false, "abs-file", true);
  });
});
