import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "fs/promises";
import { execFileSync } from "child_process";
import { join } from "path";
import { tmpdir } from "os";
import { removeFolder, replaceFolder } from "./replace-folder";
import { snapshotTree } from "./test-tree-snapshot";

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "replaceFolder and removeFolder (#1082)",
  () => {
    let base: string;
    let target: string;

    // A folder holding a read-only folder, which a plain recursive delete
    // cannot empty.
    const writeSkill = async (dir: string, text: string) => {
      await mkdir(join(dir, "ro"), { recursive: true });
      await writeFile(join(dir, "SKILL.md"), text);
      await writeFile(join(dir, "ro", "f"), text);
      await chmod(join(dir, "ro"), 0o555);
    };

    beforeEach(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "asm-replace-")));
      target = join(base, "skill");
      await writeSkill(target, "old");
    });

    afterEach(async () => {
      execFileSync("chmod", ["-R", "u+rwX", base]);
      await rm(base, { recursive: true, force: true });
    });

    test("puts the new copy in place and leaves nothing beside it", async () => {
      const warning = await replaceFolder(target, "t", () =>
        writeSkill(target, "new"),
      );
      expect(warning).toBeUndefined();
      expect(await readdir(base)).toEqual(["skill"]);
      expect(await readFile(join(target, "ro", "f"), "utf-8")).toBe("new");
    });

    test("removes a half-written copy with a read-only folder and restores the old one", async () => {
      const before = await snapshotTree(base);
      const failure = new Error("copy failed");
      await expect(
        replaceFolder(target, "t", async () => {
          await writeSkill(target, "new");
          throw failure;
        }),
      ).rejects.toBe(failure);
      expect(await snapshotTree(base)).toEqual(before);
    });

    test("names the old copy, still whole, when it cannot be put back", async () => {
      const before = await snapshotTree(target);
      const error = await replaceFolder(target, "t", async () => {
        await chmod(base, 0o555);
        throw new Error("copy failed");
      }).then(
        () => null,
        (err: Error) => err,
      );
      await chmod(base, 0o755);
      const [left] = await readdir(base);
      expect(left).toMatch(/^skill\.t-\d+$/);
      expect(error?.message).toContain(
        `copy failed. Restore also failed; backup preserved at ${join(base, left)}: EACCES`,
      );
      expect(await snapshotTree(join(base, left))).toEqual(before);
    });

    test("replaces a link without touching what it leads to", async () => {
      const link = join(base, "link");
      await symlink("skill", link);
      const before = await snapshotTree(target);
      await replaceFolder(link, "t", () => writeSkill(link, "new"));
      expect((await readdir(base)).sort()).toEqual(["link", "skill"]);
      expect(await snapshotTree(target)).toEqual(before);
    });

    test("removing what is not there is fine", async () => {
      await expect(removeFolder(join(base, "gone"))).resolves.toBeUndefined();
    });
  },
);
