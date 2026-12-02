// #980: an evals.json outside the skill folder (`<name>-docs/`,
// `meta/<name>/`) is read only through real folders. A folder on the way
// swapped for a link between the checks and the read reads nothing. A
// separate file because `vi.mock` is hoisted to the whole file: `lstat`,
// `open` and `realpath` are wrapped so the swap happens at a set moment,
// which makes the race deterministic.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";

type Hook = "lstat" | "open" | "realpath";
const swap: {
  at: Hook | null;
  path: string;
  fn: (() => Promise<void>) | null;
} = { at: null, path: "", fn: null };

async function fire(at: Hook, path: unknown) {
  if (swap.at === at && swap.fn && String(path) === swap.path) {
    const f = swap.fn;
    swap.fn = null;
    await f();
  }
}

vi.mock("fs/promises", async (importOriginal) => {
  const mod = await importOriginal<typeof import("fs/promises")>();
  return {
    ...mod,
    lstat: async (...args: Parameters<typeof mod.lstat>) => {
      await fire("lstat", args[0]);
      return mod.lstat(...args);
    },
    open: async (...args: Parameters<typeof mod.open>) => {
      await fire("open", args[0]);
      return mod.open(...args);
    },
    realpath: async (...args: Parameters<typeof mod.realpath>) => {
      await fire("realpath", args[0]);
      return mod.realpath(...args);
    },
  };
});

const { evalCasesReport } = await import("./evaluator-evals");
const { listSkillFiles } = await import("./evaluator-files");

const OUTSIDE_MARKER = "outside-content-zq980";
const posixOnly = process.platform === "win32" ? it.skip : it;

describe("outside eval lookup: a folder swapped for a link mid-read (#980)", () => {
  let base: string;
  let repo: string;
  let foo: string;
  let evalsDir: string;
  let file: string;

  const evals = (prompt: string) =>
    JSON.stringify({
      evals: [
        { id: 1, prompt },
        { id: 2, prompt },
      ],
    });

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-evals-toctou-"));
    repo = join(base, "repo");
    foo = join(repo, "skills", "foo");
    evalsDir = join(repo, "skills", "foo-docs", "evals");
    file = join(evalsDir, "evals.json");
    await mkdir(foo, { recursive: true });
    await writeFile(join(foo, "SKILL.md"), "# foo\n");
    await mkdir(evalsDir, { recursive: true });
    await writeFile(file, evals("in-docs"));
    // Same shape outside, so only the guards tell the two apart.
    await mkdir(join(base, "elsewhere", "evals"), { recursive: true });
    await writeFile(
      join(base, "elsewhere", "evals", "evals.json"),
      evals(OUTSIDE_MARKER),
    );
  });

  afterEach(async () => {
    swap.at = null;
    swap.fn = null;
    await rm(base, { recursive: true, force: true });
  });

  /** Swap `<foo>-docs/evals` for a link to the outside folder. */
  const swapEvalsForLink = async () => {
    await rename(evalsDir, `${evalsDir}.moved`);
    await symlink(join(base, "elsewhere", "evals"), evalsDir);
  };

  const report = async () =>
    evalCasesReport(await listSkillFiles(foo), { skillDir: foo });

  it("reads the docs folder's file when nothing moves", async () => {
    expect((await report()).evalCases).toMatchObject({
      location: "docs",
      count: 2,
    });
  });

  posixOnly(
    "a folder swapped after its check and before the file's lstat is not read",
    async () => {
      // The file's lstat and the open then both see the outside file, as the
      // same inode: only the after-open real-path check stops it.
      swap.at = "lstat";
      swap.path = file;
      swap.fn = swapEvalsForLink;
      const out = await report();
      expect(swap.fn).toBeNull();
      expect(out.evalCases).toMatchObject({
        location: "docs",
        count: 0,
        unreadable: true,
        notRead: "it changed while it was read",
      });
      expect(JSON.stringify(out)).not.toContain(OUTSIDE_MARKER);
    },
  );

  posixOnly(
    "a folder swapped after the file's lstat and before the open is not read",
    async () => {
      swap.at = "open";
      swap.path = file;
      swap.fn = swapEvalsForLink;
      const out = await report();
      expect(swap.fn).toBeNull();
      expect(out.evalCases).toMatchObject({
        count: 0,
        unreadable: true,
        notRead: "it changed while it was read",
      });
      expect(JSON.stringify(out)).not.toContain(OUTSIDE_MARKER);
    },
  );

  posixOnly(
    "a folder swapped before the open and back before the check is not read",
    async () => {
      // Out before the file's lstat, back in place before the real-path
      // check: the path looks right again, but the descriptor is the
      // outside file, which is not the file the path now names.
      swap.at = "lstat";
      swap.path = file;
      swap.fn = async () => {
        await swapEvalsForLink();
        swap.at = "realpath";
        swap.path = file;
        swap.fn = async () => {
          await rm(evalsDir);
          await rename(`${evalsDir}.moved`, evalsDir);
        };
      };
      const out = await report();
      expect(swap.fn).toBeNull();
      expect(out.evalCases).toMatchObject({
        count: 0,
        unreadable: true,
        notRead: "it changed while it was read",
      });
      expect(JSON.stringify(out)).not.toContain(OUTSIDE_MARKER);
    },
  );

  posixOnly(
    "a file swapped for a link after its lstat is not followed",
    async () => {
      swap.at = "open";
      swap.path = file;
      swap.fn = async () => {
        await rm(file);
        await symlink(join(base, "elsewhere", "evals", "evals.json"), file);
      };
      const out = await report();
      expect(swap.fn).toBeNull();
      expect(out.evalCases).toMatchObject({
        count: 0,
        unreadable: true,
        notRead: "it changed while it was read",
      });
      expect(JSON.stringify(out)).not.toContain(OUTSIDE_MARKER);
    },
  );
});
