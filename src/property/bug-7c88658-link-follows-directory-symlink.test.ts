// Property test for 7c88658 (#262, closes #261): `asm link` probed its
// source with lstat, so a symlink to a skill folder was "not a directory".
// The fix states the rule in validateLinkSource ("Use `stat` (not `lstat`) so
// a symlink that points at a directory is treated as a directory ... A broken
// symlink throws ENOENT and falls into the 'does not exist' branch"), and
// src/linker.test.ts pins it for one link.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "fs/promises";
import { dirname, join, relative } from "path";
import { tmpdir } from "os";
import { discoverLinkableSkills, validateLinkSource } from "../linker";

const SEED = 0x7c88658;

const skillName = fc.stringMatching(/^[a-z][a-z0-9-]{0,15}$/);
const version = fc
  .tuple(fc.nat(20), fc.nat(20), fc.nat(20))
  .map((v) => v.join("."));
/** One hop of the link chain: a relative or an absolute link text. */
const chain = fc.array(fc.boolean(), { minLength: 1, maxLength: 4 });

let base: string;
let run = 0;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-7c88658-")));
  run = 0;
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

/** Links `hops.length` symlinks in a row, the last one naming `target`. */
async function linkChain(
  root: string,
  target: string,
  hops: boolean[],
): Promise<string> {
  let to = target;
  for (const [i, rel] of hops.entries()) {
    const path = join(root, "links", "hop" + i);
    await mkdir(dirname(path), { recursive: true });
    await symlink(rel ? relative(dirname(path), to) : to, path, "dir");
    to = path;
  }
  return to;
}

describe("asm link follows a symlink to its source (7c88658, #262)", () => {
  it("validates a linked skill folder as the folder it names", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(skillName, version, chain, async (name, ver, hops) => {
        const root = join(base, "r" + run++);
        const real = join(root, "real", name);
        await mkdir(real, { recursive: true });
        await writeFile(
          join(real, "SKILL.md"),
          `---\nname: ${name}\nversion: ${ver}\n---\n# ${name}\n`,
        );
        const link = await linkChain(root, real, hops);

        const direct = await validateLinkSource(real);
        expect(direct).toEqual({ name, version: ver });
        expect(await validateLinkSource(link)).toEqual(direct);
      }),
      { seed: SEED, numRuns: 40, examples: [["real-skill", "1.0.0", [false]]] },
    );
  });

  it("discovers the skills of a linked collection folder as of the folder it names", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(skillName, { minLength: 1, maxLength: 4 }),
        chain,
        async (names, hops) => {
          const root = join(base, "r" + run++);
          const collection = join(root, "collection");
          for (const name of names) {
            await mkdir(join(collection, name), { recursive: true });
            await writeFile(
              join(collection, name, "SKILL.md"),
              `---\nname: ${name}\n---\n`,
            );
          }
          const link = await linkChain(root, collection, hops);

          const direct = await discoverLinkableSkills(collection);
          expect(direct.map((s) => s.name).sort()).toEqual([...names].sort());
          const linked = await discoverLinkableSkills(link);
          expect(linked.map((s) => [s.name, s.dirName, s.version])).toEqual(
            direct.map((s) => [s.name, s.dirName, s.version]),
          );
          for (const s of linked) {
            expect(s.absPath).toBe(join(link, s.dirName));
          }
        },
      ),
      { seed: SEED, numRuns: 30 },
    );
  });

  it("reports a missing path or a link to nowhere as a path that does not exist", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(
        skillName,
        chain,
        fc.boolean(),
        async (name, hops, bare) => {
          const root = join(base, "r" + run++);
          await mkdir(root, { recursive: true });
          // Its own folder: a skill named "links" must not hit linkChain's.
          const missing = join(root, "missing", name);
          const path = bare ? missing : await linkChain(root, missing, hops);
          for (const probe of [validateLinkSource, discoverLinkableSkills]) {
            const thrown: unknown = await probe(path).then(
              () => null,
              (e: unknown) => e,
            );
            expect(thrown).toBeInstanceOf(Error);
            expect((thrown as Error).message).toBe(
              `Path does not exist: ${path}`,
            );
          }
        },
      ),
      { seed: SEED, numRuns: 30, examples: [["code-review", [true], true]] },
    );
  });
});
