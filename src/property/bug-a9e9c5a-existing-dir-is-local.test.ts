// Property test for a9e9c5a (#249, PR #250): "asm install skills/x-skill" was
// sent to the registry although ./skills/x-skill existed. Documented by the
// isExistingLocalDir doc comment ("if <cwd>/<input> exists and is a
// directory, treat it as a local path ... a bare name like code-review is
// never local even if a code-review/ directory exists") and its tests.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { isExistingLocalDir, isLocalPath } from "../installer";

const SEED = 249;

let base: string;
let originalCwd: string;
let run = 0;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-a9e9c5a-")));
  originalCwd = process.cwd();
  process.chdir(base);
  run = 0;
});

afterEach(async () => {
  process.chdir(originalCwd);
  await rm(base, { recursive: true, force: true });
});

type State = "dir" | "file" | "missing";

const name = fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/);

describe("isExistingLocalDir (a9e9c5a, #249)", () => {
  it("a path-shaped input is local exactly when it names a folder under the cwd", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(name, { minLength: 1, maxLength: 3 }),
        fc.constantFrom<State>("dir", "dir", "file", "missing"),
        async (rest, state) => {
          // A fresh first segment per run; the input always has a separator.
          const segments = ["r" + run++, ...rest];
          const input = segments.join("/");
          const parent = join(base, ...segments.slice(0, -1));
          await mkdir(parent, { recursive: true });
          const full = join(base, ...segments);
          if (state === "dir") await mkdir(full);
          if (state === "file") await writeFile(full, "");

          // Syntax alone cannot tell it from a registry author/skill name.
          expect(isLocalPath(input)).toBe(false);
          expect(isLocalPath("./" + input)).toBe(true);
          expect(await isExistingLocalDir(input)).toBe(state === "dir");
          // Same answer as the ./-prefixed form of the same folder.
          expect(await isExistingLocalDir("./" + input)).toBe(state === "dir");
        },
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("a bare name is never local, even when a folder of that name exists", async () => {
    await fc.assert(
      fc.asyncProperty(name, fc.boolean(), async (bare, exists) => {
        const dirName = "b" + run++ + "-" + bare;
        if (exists) await mkdir(join(base, dirName));
        expect(await isExistingLocalDir(dirName)).toBe(false);
      }),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("classifies the reported input skills/x-skill as local once it exists", async () => {
    expect(await isExistingLocalDir("skills/x-skill")).toBe(false);
    await mkdir(join(base, "skills", "x-skill"), { recursive: true });
    expect(await isExistingLocalDir("skills/x-skill")).toBe(true);
    await mkdir(join(base, "code-review"));
    expect(await isExistingLocalDir("code-review")).toBe(false);
  });
});
