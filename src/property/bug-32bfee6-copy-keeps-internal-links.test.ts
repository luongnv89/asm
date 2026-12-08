// Property test for 32bfee6 (#819, PR #866): install and update copied a skill
// with fs.cp, which rewrote each internal relative symlink into an absolute
// path into the deleted temp clone. Documented by copySkillTree's doc comment
// ("keep its internal relative symlinks relative") and the "copySkillTree
// (#819)" tests in src/utils/fs.test.ts.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  lstat,
  mkdir,
  mkdtemp,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from "fs/promises";
import { join, relative } from "path";
import { tmpdir } from "os";
import { copySkillTree } from "../utils/fs";

const SEED = 819;
const DIRS = ["a", "a/b", "c"];
const FILES = ["top.md", "a/file.md", "a/b/deep.md", "c/other.md"];
const PARENTS = ["", "a", "a/b", "c"];

interface InternalLink {
  parent: string;
  target: string;
  dotted: boolean;
}
interface OutsideLink {
  parent: string;
  kind: "relative" | "absolute" | "dangling";
}

const internalLink: fc.Arbitrary<InternalLink> = fc.record({
  parent: fc.constantFrom(...PARENTS),
  target: fc.constantFrom(...DIRS, ...FILES),
  dotted: fc.boolean(),
});
const outsideLink: fc.Arbitrary<OutsideLink> = fc.record({
  parent: fc.constantFrom(...PARENTS),
  kind: fc.constantFrom<OutsideLink["kind"]>(
    "relative",
    "absolute",
    "dangling",
  ),
});

async function makeTree(): Promise<{
  base: string;
  src: string;
  dest: string;
}> {
  const base = await mkdtemp(join(tmpdir(), "asm-prop-819-"));
  const src = join(base, "src");
  for (const d of DIRS) await mkdir(join(src, d), { recursive: true });
  for (const f of FILES) await writeFile(join(src, f), `${f}\n`);
  await writeFile(join(base, "outside.md"), "outside\n");
  return { base, src, dest: join(base, "dest") };
}

describe("copySkillTree keeps internal relative links (32bfee6, #819)", () => {
  it("copies each internal relative link with its text unchanged, resolving inside the copy", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(
        fc.array(internalLink, { minLength: 1, maxLength: 6 }),
        fc.array(outsideLink, { maxLength: 3 }),
        async (internal: InternalLink[], outside: OutsideLink[]) => {
          const { base, src, dest } = await makeTree();
          try {
            const made: Array<{ rel: string; text: string; target: string }> =
              [];
            for (const [i, l] of internal.entries()) {
              const plain =
                relative(join(src, l.parent), join(src, l.target)) || ".";
              const text = l.dotted ? `./${plain}` : plain;
              const rel = join(l.parent, `in-${i}`);
              await symlink(text, join(src, rel));
              made.push({ rel, text, target: l.target });
            }
            const escaping: Array<{ rel: string; text: string; kind: string }> =
              [];
            for (const [i, l] of outside.entries()) {
              const goal = join(
                base,
                l.kind === "dangling" ? "missing.md" : "outside.md",
              );
              const text =
                l.kind === "absolute"
                  ? goal
                  : relative(join(src, l.parent), goal);
              const rel = join(l.parent, `out-${i}`);
              await symlink(text, join(src, rel));
              escaping.push({ rel, text, kind: l.kind });
            }

            const dropped = await copySkillTree(src, dest);

            const destReal = await realpath(dest);
            for (const l of made) {
              expect(await readlink(join(dest, l.rel))).toBe(l.text);
              expect(await realpath(join(dest, l.rel))).toBe(
                join(destReal, l.target),
              );
            }
            // Every other link is dropped from the copy and named (#1019).
            for (const l of escaping)
              await expect(lstat(join(dest, l.rel))).rejects.toMatchObject({
                code: "ENOENT",
              });
            expect(dropped).toEqual(
              escaping
                .map((l) => ({ path: l.rel, target: l.text }))
                .sort((x, y) => (x.path < y.path ? -1 : 1)),
            );
          } finally {
            await rm(base, { recursive: true, force: true });
          }
        },
      ),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("keeps the links of the reported case", async () => {
    if (process.platform === "win32") return;
    const { base, src, dest } = await makeTree();
    try {
      await symlink("../file.md", join(src, "a", "b", "up.md"));
      await symlink("a/b", join(src, "dir-link"));
      await symlink("../outside.md", join(src, "escape"));
      expect(await copySkillTree(src, dest)).toEqual([
        { path: "escape", target: "../outside.md" },
      ]);
      expect(await readlink(join(dest, "a", "b", "up.md"))).toBe("../file.md");
      expect(await readlink(join(dest, "dir-link"))).toBe("a/b");
      expect(await realpath(join(dest, "a", "b", "up.md"))).toBe(
        await realpath(join(dest, "a", "file.md")),
      );
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
