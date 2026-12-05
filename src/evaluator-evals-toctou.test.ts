// #980: an evals.json outside the skill folder (`<name>-docs/`,
// `meta/<name>/`) is read only through real folders. A folder on the way
// swapped for a link between the checks and the read reads nothing. A
// separate file because `vi.mock` is hoisted to the whole file: `lstat`,
// `open`, `realpath` and `stat` are wrapped so the swap happens at a set
// moment,
// which makes the race deterministic. `open` also records each inode it
// opened and how many bytes were read from it, and `realpath` can be
// pointed elsewhere, to test the guards no outcome alone would show.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendFile,
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from "fs/promises";
import {
  closeSync,
  constants,
  existsSync,
  openSync,
  realpathSync,
  statSync,
} from "fs";
import { spawnSync } from "child_process";
import { join } from "path";
import { tmpdir } from "os";

type Hook = "lstat" | "open" | "realpath" | "stat";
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

/** Each inode opened, and the bytes read from it. */
const opened: { ino: number; bytes: number }[] = [];
/** Every path `lstat` was called on. */
const lstatted: string[] = [];
/** `realpath` answers for these paths. */
const fakeReal = new Map<string, string>();
/**
 * The error `readlink` on `/proc/self/fd/N` throws, if any: ENOENT acts as a
 * host without `/proc` (macOS, Windows), ENAMETOOLONG as an open file whose
 * real path is longer than a page.
 */
let readlinkError: string | null = null;

vi.mock("fs/promises", async (importOriginal) => {
  const mod = await importOriginal<typeof import("fs/promises")>();
  return {
    ...mod,
    lstat: async (...args: Parameters<typeof mod.lstat>) => {
      lstatted.push(String(args[0]));
      await fire("lstat", args[0]);
      return mod.lstat(...args);
    },
    open: async (...args: Parameters<typeof mod.open>) => {
      await fire("open", args[0]);
      const handle = await mod.open(...args);
      const entry = { ino: (await handle.stat()).ino, bytes: 0 };
      opened.push(entry);
      const read = handle.read.bind(handle) as (
        ...a: unknown[]
      ) => Promise<{ bytesRead: number }>;
      (handle as unknown as { read: unknown }).read = async (
        ...a: unknown[]
      ) => {
        const r = await read(...a);
        entry.bytes += r.bytesRead;
        return r;
      };
      return handle;
    },
    realpath: async (...args: Parameters<typeof mod.realpath>) => {
      await fire("realpath", args[0]);
      const fake = fakeReal.get(String(args[0]));
      if (fake !== undefined) return fake;
      return mod.realpath(...args);
    },
    stat: async (...args: Parameters<typeof mod.stat>) => {
      await fire("stat", args[0]);
      return mod.stat(...args);
    },
    readlink: async (...args: Parameters<typeof mod.readlink>) => {
      if (readlinkError && String(args[0]).startsWith("/proc/self/fd/")) {
        throw Object.assign(new Error(readlinkError), { code: readlinkError });
      }
      return mod.readlink(...args);
    },
  };
});

const { evalCasesReport } = await import("./evaluator-evals");
const { listSkillFiles } = await import("./evaluator-files");

const OUTSIDE_MARKER = "outside-content-zq980";
const posixOnly = process.platform === "win32" ? it.skip : it;
// The triple-swap guard reads the descriptor's own path from /proc/self/fd,
// which only Linux has. On macOS and the BSDs Node offers no equivalent
// (no F_GETPATH, no openat), so the product has two path checks there and
// this case cannot hold; "without /proc" below pins what those hosts get.
const fdPathOnly = existsSync("/proc/self/fd") ? it : it.skip;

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
    opened.length = 0;
    lstatted.length = 0;
    fakeReal.clear();
    // The lookup works on real paths, and the swap hooks match paths exactly:
    // resolve the temp folder, which macOS keeps under a linked /var.
    base = realpathSync(await mkdtemp(join(tmpdir(), "asm-evals-toctou-")));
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
    fakeReal.clear();
    readlinkError = null;
    // Release an open() blocked on a FIFO, should a guard be missing.
    try {
      closeSync(openSync(file, constants.O_WRONLY | constants.O_NONBLOCK));
    } catch {
      // no FIFO with a blocked reader
    }
    await rm(base, { recursive: true, force: true });
  });

  const outsideFile = () => join(base, "elsewhere", "evals", "evals.json");
  /** Bytes read from the inode of `path`, across every open. */
  const bytesReadFrom = (path: string) => {
    const ino = statSync(path).ino;
    return opened.filter((o) => o.ino === ino).reduce((n, o) => n + o.bytes, 0);
  };
  const MAX = 512 * 1024;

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
      // The descriptor is the outside file: not one byte of it is read, as
      // the real-path check runs before the read.
      expect(opened.map((o) => o.ino)).toContain(statSync(outsideFile()).ino);
      expect(bytesReadFrom(outsideFile())).toBe(0);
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

  /** Link at the lstat and open, real folder at the realpath, link at the stat. */
  const tripleSwap = () => {
    swap.at = "lstat";
    swap.path = file;
    swap.fn = async () => {
      await swapEvalsForLink();
      swap.at = "realpath";
      swap.path = file;
      swap.fn = async () => {
        await rm(evalsDir);
        await rename(`${evalsDir}.moved`, evalsDir);
        swap.at = "stat";
        swap.path = file;
        swap.fn = swapEvalsForLink;
      };
    };
  };

  fdPathOnly(
    "a folder swapped to a link, back, and to a link again reads nothing",
    async () => {
      // A link at the file's lstat and open, a real folder at the real-path
      // check, a link again at the stat: both path checks pass and name the
      // outside inode. Only the descriptor's own path (one kernel lookup)
      // tells them apart (#985 round 2, B2').
      tripleSwap();
      const out = await report();
      expect(swap.fn).toBeNull();
      expect(out.evalCases).toMatchObject({
        location: "docs",
        count: 0,
        unreadable: true,
        notRead: "it changed while it was read",
      });
      expect(JSON.stringify(out)).not.toContain(OUTSIDE_MARKER);
      expect(opened.map((o) => o.ino)).toContain(statSync(outsideFile()).ino);
      expect(bytesReadFrom(outsideFile())).toBe(0);
    },
  );

  // On Linux, `readlink` fails with ENAMETOOLONG when the open file's real
  // path is a page or longer, which a link to a deep folder makes possible.
  // That is not a missing /proc: it is a change, so the triple swap above
  // still reads nothing (#985 round 3, B3).
  posixOnly(
    "a triple swap whose descriptor path is too long to name reads nothing",
    async () => {
      readlinkError = "ENAMETOOLONG";
      tripleSwap();
      const out = await report();
      expect(swap.fn).toBeNull();
      expect(out.evalCases).toMatchObject({
        location: "docs",
        count: 0,
        unreadable: true,
        notRead: "it changed while it was read",
      });
      expect(JSON.stringify(out)).not.toContain(OUTSIDE_MARKER);
      expect(opened.map((o) => o.ino)).toContain(statSync(outsideFile()).ino);
      expect(bytesReadFrom(outsideFile())).toBe(0);
    },
  );

  // A missing (ENOENT), denied (EACCES, Node's permission model) or non-link
  // (EINVAL: illumos) /proc/self/fd entry is no descriptor path, not a change:
  // a file nothing moves is still read.
  it.each(["ENOENT", "EACCES", "EINVAL", "ERR_ACCESS_DENIED"])(
    "reads the docs folder's file when nothing moves and readlink fails with %s",
    async (code) => {
      readlinkError = code;
      expect((await report()).evalCases).toMatchObject({
        location: "docs",
        count: 2,
      });
    },
  );

  // Off Linux there is no descriptor path: the two path checks alone must
  // still stop a single swap, and a file nothing moves is still read.
  describe("without /proc", () => {
    beforeEach(() => {
      readlinkError = "ENOENT";
    });

    it("reads the docs folder's file when nothing moves", async () => {
      expect((await report()).evalCases).toMatchObject({
        location: "docs",
        count: 2,
      });
    });

    posixOnly(
      "a folder swapped after its check and before the file's lstat is not read",
      async () => {
        swap.at = "lstat";
        swap.path = file;
        swap.fn = swapEvalsForLink;
        const out = await report();
        expect(swap.fn).toBeNull();
        expect(out.evalCases).toMatchObject({
          count: 0,
          notRead: "it changed while it was read",
        });
        expect(bytesReadFrom(outsideFile())).toBe(0);
      },
    );

    posixOnly(
      "a folder swapped before the open and back before the check is not read",
      async () => {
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
          notRead: "it changed while it was read",
        });
        expect(bytesReadFrom(outsideFile())).toBe(0);
      },
    );
  });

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

  // The guards below each stop a case the outcome alone would not show: a
  // mutation that drops one of them turns its test red (#980, S3).

  it("does not open an outside file lstat shows is over 512 KiB", async () => {
    await writeFile(file, "x".repeat(MAX + 1));
    const out = await report();
    expect(out.evalCases).toMatchObject({ notRead: "it is over 512 KiB" });
    expect(opened.map((o) => o.ino)).not.toContain(statSync(file).ino);
  });

  posixOnly(
    "never opens the target of a file swapped for a link before the open",
    async () => {
      swap.at = "open";
      swap.path = file;
      swap.fn = async () => {
        await rm(file);
        await symlink(outsideFile(), file);
      };
      const out = await report();
      expect(swap.fn).toBeNull();
      expect(out.evalCases).toMatchObject({ unreadable: true });
      expect(opened.map((o) => o.ino)).not.toContain(
        statSync(outsideFile()).ino,
      );
    },
  );

  posixOnly(
    "returns at once when the file is swapped for a FIFO before the open",
    async () => {
      swap.at = "open";
      swap.path = file;
      swap.fn = async () => {
        await rm(file);
        expect(spawnSync("mkfifo", [file]).status).toBe(0);
      };
      // Without O_NONBLOCK the open() never returns: there is no writer.
      const out = await Promise.race([
        report(),
        new Promise<"blocked">((r) => setTimeout(() => r("blocked"), 5000)),
      ]);
      expect(out).not.toBe("blocked");
      expect(out).toMatchObject({
        evalCases: { notRead: "it changed while it was read" },
      });
    },
    20000,
  );

  posixOnly(
    "refuses a different file renamed over the path before the open",
    async () => {
      swap.at = "open";
      swap.path = file;
      swap.fn = async () => {
        // Over the cap, so a read would say "too large", not "changed".
        await writeFile(`${file}.new`, "y".repeat(MAX + 10));
        await rename(`${file}.new`, file);
      };
      const out = await report();
      expect(swap.fn).toBeNull();
      expect(out.evalCases).toMatchObject({
        notRead: "it changed while it was read",
      });
      expect(bytesReadFrom(file)).toBe(0);
    },
  );

  posixOnly(
    "a file that grows after its lstat is read bounded and refused as too large",
    async () => {
      swap.at = "open";
      swap.path = file;
      swap.fn = async () => {
        await appendFile(file, "z".repeat(16));
        await truncate(file, 3 * 1024 * 1024 * 1024); // sparse 3 GiB
      };
      const out = await report();
      expect(swap.fn).toBeNull();
      expect(out.evalCases).toMatchObject({ notRead: "it is over 512 KiB" });
      expect(bytesReadFrom(file)).toBe(MAX + 1);
    },
  );

  it("stops at the filesystem root: a skill directly under / looks at no meta", async () => {
    // The skill folder's real path is /foo: its parent is /, which has no
    // parent, so meta/foo/ above it is never looked at.
    const files = await listSkillFiles(foo);
    fakeReal.set(foo, "/foo");
    await evalCasesReport(files, { skillDir: foo });
    expect(lstatted.some((p) => p === "/meta" || p.startsWith("/meta/"))).toBe(
      false,
    );
    expect(lstatted).toContain("/foo-docs");
  });
});
