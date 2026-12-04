// Property test for 5845932: createLink called symlink() without creating the
// provider folder, so linking into a tool whose skills folder did not exist
// yet failed with ENOENT. Documented by the commit subject ("create provider
// directory before symlinking") and the comment in createLink ("Ensure the
// parent directory exists before creating the symlink").
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { createLink } from "../linker";

const SEED = 0x5845932;

let base: string;
let run = 0;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-5845932-")));
  run = 0;
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

async function check(
  missing: string[],
  name: string,
  body: string,
): Promise<void> {
  const root = join(base, "r" + run++);
  const source = join(root, "source", "my-skill");
  await mkdir(source, { recursive: true });
  await writeFile(join(source, "SKILL.md"), body);
  // None of these folders exists yet.
  const targetDir = join(root, "provider", ...missing);

  await createLink(source, targetDir, name, false);

  const linkPath = join(targetDir, name);
  expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);
  expect(await realpath(linkPath)).toBe(await realpath(source));
  expect(await readFile(join(linkPath, "SKILL.md"), "utf-8")).toBe(body);

  // The folder now exists: a second link without force is refused, and
  // force replaces the link and leaves the source alone.
  await expect(createLink(source, targetDir, name, false)).rejects.toThrow(
    "Target already exists: " + linkPath + ". Use --force to overwrite.",
  );
  await createLink(source, targetDir, name, true);
  expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);
  expect(await readFile(join(source, "SKILL.md"), "utf-8")).toBe(body);
}

const segment = fc
  .stringMatching(/^[a-z.][a-z0-9-]{0,8}$/)
  .filter((s) => s !== ".");
const nameArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,12}$/);
const bodyArb = fc.stringMatching(/^[a-z0-9 #]{0,30}$/);

describe("createLink into a missing provider folder (5845932)", () => {
  it("creates the folder, at any depth, and a link that leads to the source", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(segment, { minLength: 0, maxLength: 3 }),
        nameArb,
        bodyArb,
        check,
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("links into the reported layout: a tool folder that does not exist yet", async () => {
    await check([".codex", "skills"], "my-skill", "# my skill");
  });
});
