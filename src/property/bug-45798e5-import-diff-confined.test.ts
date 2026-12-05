// Property test for 45798e5 (#960, PR #971): the import conflict diff and the
// folder comparison followed links out of the skill folder, so the diff could
// print a file outside it. Documented by renderConflictDiff ("an entry it does
// not read ... is named on a `not read` line and its content is never opened
// or printed") and skillDirsIdentical ("such a folder is never called identical").
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { renderConflictDiff, skillDirsIdentical } from "../importer";
import type { ImportConflict } from "../utils/types";

const SEED = 960;

let base: string;
let run = 0;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-45798e5-")));
  run = 0;
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

type Side = "local" | "imported";
type Kind = "file" | "dir";

function conflictFor(targetDir: string, sourcePath: string): ImportConflict {
  return {
    skillName: "demo",
    provider: "claude",
    scope: "global",
    targetDir,
    sourcePath,
    localModified: "2026-01-01T00:00:00.000Z",
    importedModified: "2026-01-01T00:00:00.000Z",
    newer: "same",
  };
}

async function check(
  secret: string,
  name: string,
  kind: Kind,
  linked: Side[],
  otherHoldsRealEntry: boolean,
): Promise<void> {
  const root = join(base, "r" + run++);
  const dirs: Record<Side, string> = {
    local: join(root, "local"),
    imported: join(root, "imported"),
  };
  const outside = join(root, "outside");
  await mkdir(join(outside, "keys"), { recursive: true });
  await writeFile(join(outside, "id_key"), secret);
  await writeFile(join(outside, "keys", "id_key"), secret);
  const sides: Side[] = ["local", "imported"];
  for (const side of sides) {
    await mkdir(dirs[side], { recursive: true });
    await writeFile(join(dirs[side], "SKILL.md"), "# demo\n");
    const entry = join(dirs[side], name);
    if (linked.includes(side)) {
      await symlink(
        join("..", "outside", kind === "file" ? "id_key" : "keys"),
        entry,
        kind === "file" ? "file" : "dir",
      );
    } else if (otherHoldsRealEntry && kind === "file") {
      await writeFile(entry, "plain notes\n");
    } else if (otherHoldsRealEntry) {
      await mkdir(entry);
      await writeFile(join(entry, "id_key"), "plain key\n");
    }
  }

  const diff = await renderConflictDiff(conflictFor(dirs.local, dirs.imported));
  expect(diff).not.toContain(secret);
  const what = kind === "file" ? "file" : "folder";
  for (const side of linked) {
    expect(diff).toContain(
      "not read in " +
        side +
        " (link to a " +
        what +
        " outside the skill folder): " +
        name,
    );
  }
  expect(await skillDirsIdentical(dirs.local, dirs.imported)).toBe(false);
  expect(await skillDirsIdentical(dirs.imported, dirs.local)).toBe(false);
}

const secretArb = fc.stringMatching(/^[A-F0-9]{16}$/).map((s) => "SECRET-" + s);
const stemArb = fc.stringMatching(/^[a-z0-9]{1,8}$/).map((s) => "n" + s);
const linkedArb = fc.constantFrom<Side[]>(
  ["local"],
  ["imported"],
  ["local", "imported"],
);

describe("import conflict diff stays in the skill folder (45798e5, #960)", () => {
  it("never prints or compares what a link outside the folder names", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(
        secretArb,
        stemArb,
        fc.constantFrom<Kind>("file", "dir"),
        linkedArb,
        fc.boolean(),
        async (secret, stem, kind, linked, real) => {
          const name = kind === "file" ? stem + ".md" : stem;
          await check(secret, name, kind, linked, real);
        },
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("names the reported link (notes.md -> a private key) without its content", async () => {
    if (process.platform === "win32") return;
    await check(
      "TOP-SECRET-PRIVATE-KEY-abc123",
      "notes.md",
      "file",
      ["imported"],
      true,
    );
    // Two folders holding the same outside link are still not identical.
    await check(
      "TOP-SECRET-PRIVATE-KEY-abc123",
      "keys",
      "dir",
      ["local", "imported"],
      false,
    );
  });
});
