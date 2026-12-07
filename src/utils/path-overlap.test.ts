import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdir, mkdtemp, realpath, rm, symlink } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";

// A bind mount or a case-folded folder is an alias `realpath` cannot see
// through. User namespaces are not available to the suite, so the alias is a
// link whose path `realpath` is made to return unchanged.
const alias = vi.hoisted(() => ({ prefix: null as string | null }));
vi.mock("fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs/promises")>();
  return {
    ...actual,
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

const { findPathOverlap, realEntryPath } = await import("./path-overlap");

describe.skipIf(process.platform === "win32")("findPathOverlap (#1019)", () => {
  let base: string;

  beforeEach(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "asm-overlap-")));
    await mkdir(join(base, "R", "skills", "w4"), { recursive: true });
    await mkdir(join(base, "elsewhere"));
  });

  afterEach(async () => {
    alias.prefix = null;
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
});
