import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdir, mkdtemp, realpath, rm, symlink } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";

// A bind mount or a case-folded folder is an alias `realpath` cannot see
// through. User namespaces are not available to the suite, so the alias is a
// link whose path `realpath` is made to return unchanged.
const alias = vi.hoisted(() => ({ prefix: null as string | null }));
// NTFS file IDs above 2^53, or a filesystem that reports `ino` 0 (#1021
// item 3): `stat`/`lstat` of these paths report this inode instead.
const fakeIno = vi.hoisted(() => new Map<string, bigint>());
vi.mock("fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs/promises")>();
  const withIno =
    <F extends typeof actual.stat | typeof actual.lstat>(real: F) =>
    async (...args: Parameters<F>) => {
      const info = await (real as (...a: unknown[]) => Promise<any>)(...args);
      const ino = fakeIno.get(String(args[0]));
      if (ino !== undefined)
        info.ino = (args[1] as { bigint?: boolean } | undefined)?.bigint
          ? ino
          : Number(ino);
      return info;
    };
  return {
    ...actual,
    stat: withIno(actual.stat),
    lstat: withIno(actual.lstat),
    realpath: (async (path: Parameters<typeof actual.realpath>[0]) => {
      const p = String(path);
      if (
        alias.prefix &&
        (p === alias.prefix || p.startsWith(`${alias.prefix}/`))
      )
        return p;
      return actual.realpath(path);
    }) as typeof actual.realpath,
  };
});

const {
  findPathOverlap,
  realEntryPath,
  resolvesThrough,
  linkedAncestorOf,
  linkedRemovalRefusal,
} = await import("./path-overlap");

describe.skipIf(process.platform === "win32")("findPathOverlap (#1019)", () => {
  let base: string;

  beforeEach(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "asm-overlap-")));
    await mkdir(join(base, "R", "skills", "w4"), { recursive: true });
    await mkdir(join(base, "elsewhere"));
  });

  afterEach(async () => {
    alias.prefix = null;
    fakeIno.clear();
    await rm(base, { recursive: true, force: true });
  });

  test("apart paths do not overlap", async () => {
    expect(
      await findPathOverlap(
        join(base, "elsewhere", "w4"),
        join(base, "R", "skills", "w4"),
      ),
    ).toBeNull();
  });

  test("a path through a linked parent is the folder it names (entry form)", async () => {
    await mkdir(join(base, "R", ".claude"));
    await symlink("../skills", join(base, "R", ".claude", "skills"));
    expect(
      await findPathOverlap(
        join(base, "R", ".claude", "skills", "w4"),
        join(base, "R", "skills", "w4"),
      ),
    ).toEqual({ relation: "same", via: "entry" });
    expect(
      await realEntryPath(join(base, "R", ".claude", "skills", "w4")),
    ).toBe(join(base, "R", "skills", "w4"));
  });

  test("a link to the folder matches only where it leads (followed form)", async () => {
    await symlink(
      join(base, "R", "skills", "w4"),
      join(base, "elsewhere", "w4"),
    );
    expect(
      await findPathOverlap(
        join(base, "elsewhere", "w4"),
        join(base, "R", "skills", "w4"),
      ),
    ).toEqual({ relation: "same", via: "followed" });
  });

  test("nesting either way, also for a path that does not exist yet", async () => {
    const source = join(base, "R", "skills", "w4");
    expect(await findPathOverlap(join(source, "new", "x"), source)).toEqual({
      relation: "a-inside-b",
      via: "entry",
    });
    expect(await findPathOverlap(join(base, "R"), source)).toEqual({
      relation: "b-inside-a",
      via: "entry",
    });
  });

  test("an alias realpath cannot see through matches by device and inode", async () => {
    // `mnt` stands for a bind mount of R: its path never resolves to R.
    await symlink(join(base, "R"), join(base, "mnt"));
    alias.prefix = join(base, "mnt");
    const source = join(base, "R", "skills", "w4");
    expect(await realpath(join(base, "mnt", "skills", "w4"))).toBe(
      join(base, "mnt", "skills", "w4"),
    );
    expect(
      await findPathOverlap(join(base, "mnt", "skills", "w4"), source),
    ).toEqual({ relation: "same", via: "entry" });
    // Inside: a target that does not exist yet, under the alias.
    expect(
      await findPathOverlap(join(base, "mnt", "skills", "w4", "x"), source),
    ).toEqual({ relation: "a-inside-b", via: "entry" });
    // Holding: the alias of the source's parent.
    expect(await findPathOverlap(join(base, "mnt", "skills"), source)).toEqual({
      relation: "b-inside-a",
      via: "entry",
    });
  });

  test("#1021 item 3: inodes above 2^53 are compared exactly, not rounded to one value", async () => {
    const a = join(base, "elsewhere");
    const b = join(base, "R", "skills", "w4");
    // As Numbers both round to 2^60, so a Number match calls them one folder.
    fakeIno.set(a, 2n ** 60n + 1n);
    fakeIno.set(b, 2n ** 60n + 2n);
    expect(Number(2n ** 60n + 1n)).toBe(Number(2n ** 60n + 2n));
    expect(await findPathOverlap(a, b)).toBeNull();
  });

  test("#1021 item 3: an inode of 0 identifies nothing", async () => {
    const a = join(base, "elsewhere");
    const b = join(base, "R", "skills", "w4");
    fakeIno.set(a, 0n);
    fakeIno.set(b, 0n);
    expect(await findPathOverlap(a, b)).toBeNull();
  });

  test("#1021: resolvesThrough says whether resolving a path follows a given link", async () => {
    const w4 = join(base, "R", "skills", "w4");
    await mkdir(join(base, "p"));
    await symlink(w4, join(base, "p", "w4"));
    await symlink("../p/w4", join(base, "elsewhere", "via"));
    const link = join(base, "p", "w4");
    expect(await resolvesThrough(link, link)).toBe(true);
    expect(
      await resolvesThrough(join(base, "elsewhere", "via", "x"), link),
    ).toBe(true);
    expect(await resolvesThrough(w4, link)).toBe(false);
    expect(await resolvesThrough(join(base, "elsewhere"), link)).toBe(false);
    // Not a link: nothing resolves through it.
    expect(await resolvesThrough(w4, w4)).toBe(false);
  });

  test("#1021: linkedAncestorOf finds a link anywhere above a path, but not one above HOME, nor above cwd for a project entry", async () => {
    await symlink(join(base, "R"), join(base, "L"));
    const path = join(base, "L", "skills", "w4");
    expect(await linkedAncestorOf(path)).toBe(join(base, "L"));
    // The entry itself is not an ancestor: a link there is not counted.
    expect(await linkedAncestorOf(join(base, "L"))).toBeNull();
    expect(await linkedAncestorOf(join(base, "R", "skills", "w4"))).toBeNull();
    const savedHome = process.env.HOME;
    try {
      // HOME under the link: that link holds HOME, so it does not count.
      process.env.HOME = join(base, "L", "home");
      expect(await linkedAncestorOf(path)).toBeNull();
    } finally {
      process.env.HOME = savedHome;
    }
    // A link holding the current folder (Windows keeps the junction path
    // after `cd`) is skipped for a project entry only.
    for (const at of [["p"], [], ["skills"], ["skills", "w4"]]) {
      const cwd = vi
        .spyOn(process, "cwd")
        .mockReturnValue(join(base, "L", ...at));
      try {
        expect(await linkedAncestorOf(path)).toBe(join(base, "L"));
        expect(await linkedAncestorOf(path, "global")).toBe(join(base, "L"));
        expect(await linkedRemovalRefusal(join(base, "L", "skills"))).toMatch(
          /is reached through the linked folder/,
        );
        expect(
          await linkedRemovalRefusal(
            join(base, "L", "skills"),
            "global",
            "replace",
          ),
        ).toMatch(
          /is reached through the linked folder .*asm does not replace folders reached through a link\. Delete it yourself first if you want it replaced\.$/,
        );
        expect(await linkedAncestorOf(path, "project")).toBeNull();
        expect(
          await linkedRemovalRefusal(join(base, "L", "skills"), "project"),
        ).toBeNull();
      } finally {
        cwd.mockRestore();
      }
    }
  });
});
