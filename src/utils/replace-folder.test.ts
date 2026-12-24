import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "fs/promises";
import { execFileSync } from "child_process";
import { join, resolve } from "path";
import { tmpdir } from "os";
import { plantDeepPath } from "./test-deep-path";
import { snapshotTree } from "./test-tree-snapshot";

// Renaming `exdev` fails as overlayfs refuses a folder of a lower image layer.
// `noAccess` is a folder that does not let the user write to it.
const mock = vi.hoisted(() => ({ exdev: "", noAccess: "" }));

vi.mock("fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs/promises")>();
  return {
    ...actual,
    rename: (async (from: string, to: string) => {
      if (from === mock.exdev)
        throw Object.assign(new Error("EXDEV: cross-device link"), {
          code: "EXDEV",
        });
      return actual.rename(from, to);
    }) as typeof actual.rename,
    access: (async (path: string, mode?: number) => {
      if (mock.noAccess && resolve(path) === mock.noAccess)
        throw Object.assign(new Error("EACCES: permission denied"), {
          code: "EACCES",
        });
      return actual.access(path, mode);
    }) as typeof actual.access,
  };
});

const { findRemovalBlocker, removeFolder, replaceFolder } =
  await import("./replace-folder");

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
      mock.exdev = "";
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

    test("a folder that cannot be renamed (EXDEV) is replaced through a copy", async () => {
      await symlink("ro/f", join(target, "in"));
      mock.exdev = target;
      await replaceFolder(target, "t", () => writeSkill(target, "new"));
      expect(await readdir(base)).toEqual(["skill"]);
      expect((await readdir(target)).sort()).toEqual(["SKILL.md", "ro"]);
    });

    test("EXDEV and a failed copy: the old folder is as it was", async () => {
      await symlink("ro/f", join(target, "in"));
      const before = await snapshotTree(base);
      mock.exdev = target;
      await expect(
        replaceFolder(target, "t", async () => {
          await writeSkill(target, "new");
          throw new Error("copy failed");
        }),
      ).rejects.toThrow(/^copy failed$/);
      expect(await snapshotTree(base)).toEqual(before);
    });

    test("EXDEV and an old folder that cannot be copied: untouched, nothing beside it", async () => {
      execFileSync("mkfifo", [join(target, "ro", "..", "pipe")]);
      const before = await snapshotTree(base);
      mock.exdev = target;
      await expect(replaceFolder(target, "t", async () => {})).rejects.toThrow(
        /FIFO/,
      );
      expect(await snapshotTree(base)).toEqual(before);
    });

    test("removing what is not there is fine", async () => {
      await expect(removeFolder(join(base, "gone"))).resolves.toBeUndefined();
    });

    // ─── findRemovalBlocker (#1103) ─────────────────────────────────────────

    // Each folder is one removeFolder can remove, so it must not be refused.
    test.each([
      ["a read-only folder", "ro", 0o555],
      ["a folder that cannot be opened", "ro", 0o000],
      ["a folder that can be listed but not entered", "ro", 0o600],
      ["the folder itself read-only", ".", 0o555],
      ["the folder itself closed", ".", 0o000],
    ])("one's own folders never block: %s", async (_what, rel, mode) => {
      await symlink("/", join(target, "out"));
      await chmod(join(target, rel), mode);
      const before = (await lstat(join(target, rel))).mode;
      expect(await findRemovalBlocker(target, "t")).toBeNull();
      expect((await lstat(join(target, rel))).mode).toBe(before);
      await removeFolder(target);
      expect(await readdir(base)).toEqual([]);
    });

    test("a path too long to reach blocks", async () => {
      expect(plantDeepPath(target)).toBe(0);
      const found = await findRemovalBlocker(target, "t");
      execFileSync("rm", ["-rf", join(target, "c")]);
      expect(found).toMatch(/ \(ENAMETOOLONG\)$/);
      expect(found?.startsWith(`${target}/c/`)).toBe(true);
    });

    test("a path that is too long only under the backup's name blocks", async () => {
      const max = process.platform === "linux" ? 4095 : 1023;
      let dir = target;
      while (max - dir.length > 201) dir = join(dir, "d".repeat(100));
      await mkdir(dir, { recursive: true });
      const file = join(dir, "f".repeat(max - dir.length - 1));
      await writeFile(file, "");
      expect(await findRemovalBlocker(target, "t")).toBe(
        `${file} (ENAMETOOLONG)`,
      );
      // Short enough for the backup's name: ".t-" and 13 digits.
      await rename(file, file.slice(0, -16));
      expect(await findRemovalBlocker(target, "t")).toBeNull();
      expect(
        await replaceFolder(target, "t", () => mkdir(target).then(() => {})),
      ).toBeUndefined();
    });

    describe("folders of another user", () => {
      // Every file here is then someone else's; what access() says stays real.
      beforeEach(async () => {
        await chmod(join(target, "ro"), 0o755);
        const euid = process.geteuid!();
        vi.spyOn(process, "geteuid").mockReturnValue(euid + 1);
      });
      afterEach(() => {
        mock.noAccess = "";
        vi.restoreAllMocks();
      });

      test("one the user can write to does not block", async () => {
        expect(await findRemovalBlocker(target, "t")).toBeNull();
      });

      test.each([
        ["that cannot be made writable", 0o555, "ro"],
        ["that cannot be opened", 0o000, "ro"],
        ["that is sticky", 0o1777, "ro/f"],
      ])("one %s blocks", async (_what, mode, rel) => {
        await chmod(join(target, "ro"), mode);
        expect(await findRemovalBlocker(target, "t")).toBe(
          `${join(target, rel)} (you do not own it)`,
        );
      });

      test("one the user cannot write to blocks, unless it is empty", async () => {
        mock.noAccess = join(target, "ro");
        expect(await findRemovalBlocker(target, "t")).toBe(
          `${join(target, "ro")} (EACCES)`,
        );
        await rm(join(target, "ro", "f"));
        expect(await findRemovalBlocker(target, "t")).toBeNull();
      });

      test("root is not stopped by the owner", async () => {
        vi.spyOn(process, "geteuid").mockReturnValue(0);
        await chmod(join(target, "ro"), 0o555);
        expect(await findRemovalBlocker(target, "t")).toBeNull();
      });
    });
  },
);
