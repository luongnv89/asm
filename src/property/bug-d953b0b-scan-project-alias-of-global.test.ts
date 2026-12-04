// Property test for d953b0b (#806): when a provider's project dir was the
// same directory as its global dir (cwd is HOME, or a symlink), every global
// skill was listed twice. Documented by isProjectAliasOfGlobal ("that
// directory is a global install, not a project one") and src/scanner.test.ts
// ("lists a global skill once, as global").
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { getDefaultConfig } from "../config";
import { scanAllSkills } from "../scanner";
import { createDirSymlink } from "../utils/fs";
import type { AppConfig, Scope } from "../utils/types";

const SEED = 806;
const names = fc.uniqueArray(fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/), {
  minLength: 1,
  maxLength: 4,
});
// How the project dir names the global dir: the same path, or 1-2 links.
const alias = fc.constantFrom("same", "link", "link-to-link");

let tempDir: string;
let run = 0;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "prop-d953b0b-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

function config(globalDir: string, projectDir: string): AppConfig {
  return {
    ...getDefaultConfig(),
    providers: [
      {
        name: "claude",
        label: "Claude Code",
        global: globalDir,
        project: projectDir,
        enabled: true,
      },
    ],
    customPaths: [],
  };
}

async function writeSkill(dir: string, name: string): Promise<void> {
  await mkdir(join(dir, name), { recursive: true });
  await writeFile(
    join(dir, name, "SKILL.md"),
    `---\nname: ${name}\ndescription: test\n---\n# ${name}\n`,
  );
}

async function scan(cfg: AppConfig, scope: Scope, base: string) {
  // Folders that do not exist keep marketplace and codex rows out.
  const noPlugins = join(base, "no-plugins");
  return scanAllSkills(cfg, scope, noPlugins, noPlugins);
}

const rows = (skills: Awaited<ReturnType<typeof scan>>): string[] =>
  skills.map((s) => `${s.name}:${s.scope}`).sort();

describe("project dir that is the global dir (d953b0b, #806)", () => {
  it("lists each global skill once, as global, in every scope", async () => {
    await fc.assert(
      fc.asyncProperty(names, alias, async (skillNames, how) => {
        const base = join(tempDir, `r${run++}`);
        const globalDir = join(base, "home", ".claude", "skills");
        for (const name of skillNames) await writeSkill(globalDir, name);

        let projectDir = globalDir;
        if (how !== "same") {
          await mkdir(join(base, "proj", ".claude"), { recursive: true });
          projectDir = join(base, "proj", ".claude", "skills");
          if (how === "link") {
            await createDirSymlink(globalDir, projectDir);
          } else {
            const hop = join(base, "hop");
            await createDirSymlink(globalDir, hop);
            await createDirSymlink(hop, projectDir);
          }
        }
        const cfg = config(globalDir, projectDir);
        const asGlobal = skillNames.map((n) => `${n}:global`).sort();

        const both = await scan(cfg, "both", base);
        expect(rows(both)).toEqual(asGlobal);
        expect(new Set(both.map((s) => s.realPath)).size).toBe(both.length);
        expect(rows(await scan(cfg, "global", base))).toEqual(asGlobal);
        expect(rows(await scan(cfg, "project", base))).toEqual([]);
      }),
      { seed: SEED, numRuns: 15 },
    );
  });

  it("keeps a real project install as project", async () => {
    const globalDir = join(tempDir, "home", ".claude", "skills");
    const projectDir = join(tempDir, "proj", ".claude", "skills");
    await writeSkill(globalDir, "s1");
    await writeSkill(projectDir, "s2");
    const cfg = config(globalDir, projectDir);

    expect(rows(await scan(cfg, "both", tempDir))).toEqual([
      "s1:global",
      "s2:project",
    ]);
    expect(rows(await scan(cfg, "project", tempDir))).toEqual(["s2:project"]);
  });

  it("lists s1 once when the project dir is the global dir itself", async () => {
    const globalDir = join(tempDir, "home", ".claude", "skills");
    await writeSkill(globalDir, "s1");
    const cfg = config(globalDir, globalDir);
    expect(rows(await scan(cfg, "both", tempDir))).toEqual(["s1:global"]);
  });
});
