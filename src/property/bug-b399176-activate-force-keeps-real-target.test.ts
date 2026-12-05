// Property test for b399176 (#327, #328, #329; PR #338): activate --force ran
// rm -r on whatever sat at the target, deleting a real skill folder, and every
// lstat error was swallowed. Documented by the messages "Refusing to overwrite
// non-symlink target" / "Use --force to overwrite", the ENOENT-only catch in
// activateLibrarySkill, and the library tests for both.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { activateLibrarySkill } from "../library";

const SEED = 0xb399176;

let base: string;
let run = 0;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-b399176-")));
  run = 0;
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

type Existing = "file" | "empty-dir" | "dir-with-files";

async function layout(): Promise<{
  root: string;
  libraryPath: string;
  targetDir: string;
}> {
  const root = join(base, "r" + run++);
  const libraryPath = join(root, "library", "skills", "lib-skill");
  const targetDir = join(root, "provider", "skills");
  await mkdir(libraryPath, { recursive: true });
  await mkdir(targetDir, { recursive: true });
  await writeFile(join(libraryPath, "SKILL.md"), "---\nname: lib-skill\n---\n");
  return { root, libraryPath, targetDir };
}

async function refusesRealTarget(
  activationName: string,
  existing: Existing,
  files: string[],
  force: boolean,
): Promise<void> {
  const { libraryPath, targetDir } = await layout();
  const target = join(targetDir, activationName);
  if (existing === "file") {
    await writeFile(target, "precious");
  } else {
    await mkdir(target);
    if (existing === "dir-with-files") {
      for (const [i, text] of files.entries()) {
        await writeFile(join(target, "keep-" + i + ".txt"), text);
      }
    }
  }
  const kept = existing === "file" ? [] : await readdir(target);

  await expect(
    activateLibrarySkill({ libraryPath, targetDir, activationName, force }),
  ).rejects.toThrow(
    force
      ? "Refusing to overwrite non-symlink target: " + target + "."
      : "Target already exists: " + target + ". Use --force to overwrite.",
  );

  const after = await lstat(target);
  expect(after.isSymbolicLink()).toBe(false);
  if (existing === "file") {
    expect(await readFile(target, "utf-8")).toBe("precious");
  } else {
    expect(after.isDirectory()).toBe(true);
    expect(await readdir(target)).toEqual(kept);
    if (existing === "dir-with-files") {
      for (const [i, text] of files.entries()) {
        expect(
          await readFile(join(target, "keep-" + i + ".txt"), "utf-8"),
        ).toBe(text);
      }
    }
  }
}

const nameArb = fc
  .stringMatching(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,15}$/)
  .filter((s) => !s.includes(".."));
const existingArb = fc.constantFrom<Existing>(
  "file",
  "empty-dir",
  "dir-with-files",
);
const filesArb = fc.array(fc.stringMatching(/^[a-z0-9 ]{0,16}$/), {
  minLength: 1,
  maxLength: 3,
});

describe("activateLibrarySkill over an existing target (b399176)", () => {
  it("never removes or replaces a target that is not a symlink, with or without force", async () => {
    await fc.assert(
      fc.asyncProperty(
        nameArb,
        existingArb,
        filesArb,
        fc.boolean(),
        refusesRealTarget,
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("force replaces a symlink, and only a symlink", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(
        nameArb,
        fc.boolean(),
        async (activationName, dangling) => {
          const { root, libraryPath, targetDir } = await layout();
          const target = join(targetDir, activationName);
          const old = join(root, "old");
          if (!dangling) {
            await mkdir(old);
            await writeFile(join(old, "sentinel.txt"), "keep");
          }
          await symlink(old, target, "dir");

          const result = await activateLibrarySkill({
            libraryPath,
            targetDir,
            activationName,
            force: true,
          });

          expect(result).toEqual({
            symlinkPath: target,
            targetPath: libraryPath,
          });
          expect(await readlink(target)).toBe(libraryPath);
          // What the old link pointed at is left alone.
          if (!dangling) {
            expect(await readFile(join(old, "sentinel.txt"), "utf-8")).toBe(
              "keep",
            );
          }
        },
      ),
      { seed: SEED, numRuns: 15 },
    );
  });

  it("keeps the reported real skill folder and rethrows an lstat error that is not ENOENT", async () => {
    await refusesRealTarget(
      "brainstorming",
      "dir-with-files",
      ["precious"],
      true,
    );
    if (process.platform === "win32") return;
    // The target folder is a regular file: lstat below it fails with ENOTDIR.
    const { root, libraryPath } = await layout();
    const notADir = join(root, "not-a-dir");
    await writeFile(notADir, "");
    await expect(
      activateLibrarySkill({
        libraryPath,
        targetDir: notADir,
        activationName: "brainstorming",
        force: true,
      }),
    ).rejects.toMatchObject({ code: "ENOTDIR" });
    expect(await readFile(notADir, "utf-8")).toBe("");
  });
});
