// Property test for 497efec (#59): importSkills joined the manifest's dirName
// to the provider folder as is, so "../../x" left it, and a dry run reported
// "installed". Documented by the commit message ("Sanitize dirName with
// path.basename() to prevent path traversal", "distinct dry-run status") and
// the comment in resolveTargetDir.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  writeFile,
} from "fs/promises";
import { basename, dirname, join, resolve } from "path";
import { tmpdir } from "os";
import { importSkills } from "../importer";
import type { AppConfig, ExportManifest, SkillInfo } from "../utils/types";

const SEED = 0x497efec;

let base: string;
let run = 0;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-497efec-")));
  run = 0;
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

function manifestFor(dirNames: string[]): ExportManifest {
  return {
    version: 1,
    exportedAt: "2026-01-01T00:00:00.000Z",
    skills: dirNames.map((dirName, i) => ({
      name: "skill-" + i,
      version: "1.0.0",
      dirName,
      provider: "claude",
      scope: "global" as const,
      path: "/home/user/.claude/skills/skill-" + i,
      isSymlink: false,
      symlinkTarget: null,
    })),
  };
}

function configFor(globalDir: string, projectDir: string): AppConfig {
  return {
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
}

function installed(dirName: string, realPath: string): SkillInfo {
  return {
    name: "src",
    version: "1.0.0",
    description: "",
    creator: "",
    license: "",
    compatibility: "",
    allowedTools: [],
    dirName,
    path: realPath,
    originalPath: realPath,
    location: dirname(realPath),
    scope: "global",
    provider: "claude",
    providerLabel: "Claude",
    isSymlink: false,
    symlinkTarget: null,
    realPath,
  } as unknown as SkillInfo;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The provider folder sits four levels down, so "../../.." stays in the temp
 * root; the folders above it have names the name generator cannot produce.
 */
async function layout(): Promise<{
  root: string;
  globalDir: string;
  projectDir: string;
}> {
  const root = join(base, "r" + run++);
  const globalDir = join(root, "_a", "_b", "_c", "global-skills");
  const projectDir = join(root, "_a", "_b", "_c", "project-skills");
  await mkdir(globalDir, { recursive: true });
  await mkdir(projectDir, { recursive: true });
  return { root, globalDir, projectDir };
}

const segment = fc.oneof(
  fc.constantFrom("..", "..", ".", "evil", ".bashrc", "etc"),
  fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/),
);
const dirNameArb = fc
  .tuple(
    fc.boolean(),
    fc.array(segment, { minLength: 1, maxLength: 5 }),
    fc.boolean(),
  )
  .map(
    ([lead, parts, trail]) =>
      (lead ? "/" : "") + parts.join("/") + (trail ? "/" : ""),
  );
const nameArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/);

describe("import target stays in the provider folder (497efec, #59)", () => {
  it("a dry run resolves any dirName inside the provider folder and installs nothing", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(dirNameArb, { minLength: 1, maxLength: 4 }),
        fc.boolean(),
        async (dirNames, force) => {
          const { globalDir, projectDir } = await layout();
          const summary = await importSkills(
            manifestFor(dirNames),
            { force, dryRun: true, scopeFilter: "both" },
            { config: configFor(globalDir, projectDir), installedSkills: [] },
          );
          expect(summary.results).toHaveLength(dirNames.length);
          expect(summary.installed).toBe(0);
          for (const [i, result] of summary.results.entries()) {
            const leaf = basename(dirNames[i]);
            if (leaf === "" || leaf === "." || leaf === "..") {
              expect(result.status).toBe("failed");
              expect(result.path).toBeUndefined();
            } else {
              expect(result.status).toBe("dry-run");
              expect(result.path).toBe(join(globalDir, leaf));
              expect(dirname(result.path as string)).toBe(globalDir);
            }
          }
          expect(await readdir(globalDir)).toEqual([]);
        },
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("a real import of a climbing dirName lands in the provider folder", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 3 }),
        nameArb,
        async (ups, name) => {
          const { root, globalDir, projectDir } = await layout();
          const dirName = "../".repeat(ups) + name;
          const srcDir = join(root, "source-skills", "src");
          await mkdir(srcDir, { recursive: true });
          await writeFile(join(srcDir, "SKILL.md"), "# " + name + "\n");
          const summary = await importSkills(
            manifestFor([dirName]),
            { force: false, dryRun: false, scopeFilter: "both" },
            {
              config: configFor(globalDir, projectDir),
              installedSkills: [installed(dirName, srcDir)],
            },
          );
          expect(summary.results.map((r) => r.status)).toEqual(["installed"]);
          expect(summary.results[0].path).toBe(join(globalDir, name));
          expect(await readdir(globalDir)).toEqual([name]);
          expect(await exists(resolve(globalDir, dirName))).toBe(false);
        },
      ),
      { seed: SEED, numRuns: 10 },
    );
  });

  it("keeps the reported manifest entry (../../evil-skill) inside the provider folder", async () => {
    const { globalDir, projectDir } = await layout();
    const summary = await importSkills(
      manifestFor(["../../evil-skill", "../../.bashrc", "../.."]),
      { force: false, dryRun: true, scopeFilter: "both" },
      { config: configFor(globalDir, projectDir), installedSkills: [] },
    );
    expect(summary.results.map((r) => r.status)).toEqual([
      "dry-run",
      "dry-run",
      "failed",
    ]);
    expect(summary.results[0].path).toBe(join(globalDir, "evil-skill"));
    expect(summary.results[1].path).toBe(join(globalDir, ".bashrc"));
  });
});
