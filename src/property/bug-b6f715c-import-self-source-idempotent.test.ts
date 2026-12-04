// Property test for b6f715c (#355): asm import --force on a same-machine
// export resolved the copy source to the install it was about to overwrite,
// removed it first and lost the only copy. Documented by importSkills ("the
// manifest resolves to this very install (self-import) ... skip") and the
// isSameDir doc comment ("removing the target first would destroy the only copy").
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { importSkills } from "../importer";
import type { AppConfig, ExportManifest, SkillInfo } from "../utils/types";

const SEED = 0xb6f715c;

let base: string;
let run = 0;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-b6f715c-")));
  run = 0;
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

function manifestFor(dirName: string): ExportManifest {
  return {
    version: 1,
    exportedAt: "2026-01-01T00:00:00.000Z",
    skills: [
      {
        name: dirName,
        version: "1.0.0",
        dirName,
        provider: "claude",
        scope: "global",
        path: "/home/user/.claude/skills/" + dirName,
        isSymlink: false,
        symlinkTarget: null,
      },
    ],
  };
}

function depsFor(
  globalDir: string,
  projectDir: string,
  dirName: string,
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
    name: dirName,
    version: "1.0.0",
    description: "",
    creator: "",
    license: "",
    compatibility: "",
    allowedTools: [],
    dirName,
    path: realPath,
    originalPath: realPath,
    location: globalDir,
    scope: "global",
    provider: "claude",
    providerLabel: "Claude",
    isSymlink: false,
    symlinkTarget: null,
    realPath,
  } as unknown as SkillInfo;
  return { config, installedSkills: [skill] };
}

/** Every regular file under dir, by relative path, with its content. */
async function snapshot(
  dir: string,
  rel = "",
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(join(dir, rel), { withFileTypes: true })) {
    const childRel = rel === "" ? entry.name : rel + "/" + entry.name;
    if (entry.isDirectory()) {
      Object.assign(out, await snapshot(dir, childRel));
    } else {
      out[childRel] = await readFile(join(dir, childRel), "utf-8");
    }
  }
  return out;
}

const dirNameArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/);
const fileArb = fc.tuple(
  fc.constantFrom("", "docs", "scripts/lib"),
  fc.stringMatching(/^[a-z][a-z0-9]{0,6}\.(md|txt|sh)$/),
  fc.string({ maxLength: 40 }),
);

async function selfImport(
  dirName: string,
  body: string,
  files: [string, string, string][],
  force: boolean,
  viaLink: boolean,
): Promise<void> {
  const root = join(base, "r" + run++);
  const globalDir = join(root, "global-skills");
  const projectDir = join(root, "project-skills");
  const targetDir = join(globalDir, dirName);
  await mkdir(targetDir, { recursive: true });
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(targetDir, "SKILL.md"), body);
  for (const [sub, name, content] of files) {
    await mkdir(join(targetDir, sub), { recursive: true });
    await writeFile(join(targetDir, sub, name), content);
  }
  // The scanner may report the install through a link to it: same folder.
  let sourcePath = targetDir;
  if (viaLink) {
    sourcePath = join(root, "alias");
    await symlink(targetDir, sourcePath, "dir");
  }
  const before = await snapshot(targetDir);

  const summary = await importSkills(
    manifestFor(dirName),
    { force, dryRun: false, scopeFilter: "both" },
    depsFor(globalDir, projectDir, dirName, sourcePath),
  );

  expect(summary.failed).toBe(0);
  expect(summary.installed).toBe(0);
  expect(summary.results.map((r) => r.status)).toEqual(["skipped"]);
  expect(await snapshot(targetDir)).toEqual(before);
  // No backup folder is left beside the install either.
  expect(await readdir(globalDir)).toEqual([dirName]);
}

describe("import of a same-machine export (b6f715c, #355)", () => {
  it("leaves the skill untouched when the source is the target itself", async () => {
    await fc.assert(
      fc.asyncProperty(
        dirNameArb,
        fc.string({ maxLength: 60 }),
        fc.array(fileArb, { maxLength: 4 }),
        fc.boolean(),
        fc.boolean(),
        async (dirName, body, files, force, viaLink) => {
          await selfImport(
            dirName,
            body,
            files,
            force,
            viaLink && process.platform !== "win32",
          );
        },
      ),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("keeps the reported skill: export, then import --force, same machine", async () => {
    await selfImport("test-skill", "# Precious content", [], true, false);
  });
});
