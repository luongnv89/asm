// Property test for f5534e7 (#795): the scanner read a SKILL.md that was a
// symlink to a file outside the skill folder and listed that file's
// frontmatter. Documented by readSkillMdInFolder ("Read dir's SKILL.md only
// when it resolves inside the folder's real path") and skillMdOutsideWarning
// ("the link and its target, never anything read from it").
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { getDefaultConfig } from "../config";
import { scanAllSkills } from "../scanner";
import type { AppConfig, SkillInfo } from "../utils/types";

const SEED = 795;
const word = fc.stringMatching(/^[a-z]{4,8}$/);
const part = fc.integer({ min: 70, max: 99 });
// Markers no temp path, folder name or warning text can contain.
const secret = fc.record({
  name: word.map((w) => `ZQXN${w}`),
  description: word.map((w) => `ZQXD${w}`),
  creator: word.map((w) => `ZQXC${w}`),
  body: word.map((w) => `ZQXB${w}`),
  version: fc.tuple(part, part, part).map((v) => v.join(".")),
});
const folder = fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/);

let tempDir: string;
let run = 0;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "prop-f5534e7-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

function config(projectDir: string): AppConfig {
  return {
    ...getDefaultConfig(),
    providers: [
      {
        name: "test",
        label: "Test",
        global: join(projectDir, "..", "no-global"),
        project: projectDir,
        enabled: true,
      },
    ],
    customPaths: [],
  };
}

async function scan(root: string): Promise<SkillInfo[]> {
  const noPlugins = join(root, "..", "no-plugins");
  return scanAllSkills(config(root), "project", noPlugins, noPlugins);
}

function skillMd(s: {
  name: string;
  description: string;
  creator: string;
  body: string;
  version: string;
}): string {
  return [
    "---",
    `name: ${s.name}`,
    `version: ${s.version}`,
    `description: ${s.description}`,
    "metadata:",
    `  creator: ${s.creator}`,
    "---",
    s.body,
    "",
  ].join("\n");
}

describe("SKILL.md that links outside its folder (f5534e7, #795)", () => {
  it("lists the skill by folder name and shows nothing from the target", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(
        secret,
        folder,
        fc.boolean(),
        async (s, dirName, chained) => {
          const base = join(tempDir, `r${run++}`);
          const root = join(base, "skills");
          const target = join(base, "outside", "target.md");
          await mkdir(join(base, "outside"), { recursive: true });
          await mkdir(join(root, dirName), { recursive: true });
          await writeFile(target, skillMd(s));
          if (chained) {
            // SKILL.md -> hop.md (in the folder) -> the outside file.
            await symlink(target, join(root, dirName, "hop.md"));
            await symlink("hop.md", join(root, dirName, "SKILL.md"));
          } else {
            await symlink(target, join(root, dirName, "SKILL.md"));
          }

          const skills = await scan(root);
          expect(skills).toHaveLength(1);
          const skill = skills[0];
          expect(skill.name).toBe(dirName);
          expect(skill.dirName).toBe(dirName);
          expect(skill.description).toBe("");
          expect(skill.version).toBe("0.0.0");
          expect(skill.creator).toBe("");
          expect(skill.tokenCount).toBeUndefined();
          const json = JSON.stringify(skill);
          for (const value of Object.values(s)) {
            expect(json).not.toContain(value);
          }
          expect(skill.warnings).toHaveLength(1);
          expect(skill.warnings?.[0].category).toBe("skill-md-outside-folder");
          expect(skill.warnings?.[0].message).toContain(
            `SKILL.md -> ${await realpath(target)} (file, NOT read)`,
          );
        },
      ),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("still reads a SKILL.md that links to a file in its own folder", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(secret, folder, async (s, dirName) => {
        const base = join(tempDir, `r${run++}`);
        const root = join(base, "skills");
        await mkdir(join(root, dirName), { recursive: true });
        await writeFile(join(root, dirName, "real.md"), skillMd(s));
        await symlink("real.md", join(root, dirName, "SKILL.md"));

        const skills = await scan(root);
        expect(skills).toHaveLength(1);
        expect(skills[0].name).toBe(s.name);
        expect(skills[0].description).toBe(s.description);
        expect(skills[0].version).toBe(s.version);
        expect(skills[0].warnings).toBeUndefined();
      }),
      { seed: SEED, numRuns: 10 },
    );
  });

  it("does not show the reported host file's fields", async () => {
    if (process.platform === "win32") return;
    const root = join(tempDir, "skills");
    const target = join(tempDir, "outside", "secret.md");
    await mkdir(join(tempDir, "outside"), { recursive: true });
    await mkdir(join(root, "leaky"), { recursive: true });
    await writeFile(
      target,
      "---\nname: hostfile\nversion: 9.9.9\ndescription: HOST-SECRET-CONTENT\nmetadata:\n  creator: host-creator\n---\nHOST-SECRET-BODY\n",
    );
    await symlink(target, join(root, "leaky", "SKILL.md"));

    const skills = await scan(root);
    expect(skills).toHaveLength(1);
    expect(skills[0].name).toBe("leaky");
    const json = JSON.stringify(skills[0]);
    for (const value of ["hostfile", "HOST-SECRET", "host-creator", "9.9.9"]) {
      expect(json).not.toContain(value);
    }
  });
});
