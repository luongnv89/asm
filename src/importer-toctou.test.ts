// #960: a file swapped for an outside link or a FIFO between the confined
// walk and the read is never read. A separate file because `vi.mock` is
// hoisted to the whole file: `walkSkillTree` is wrapped so the swap happens
// right after the walk, which makes the race deterministic.
// #978: `fs/promises` is wrapped the same way, so a backup folder is swapped
// for a link at the moment the --force cleanup reaches it.
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  symlink,
  rename,
  chmod,
  stat,
  readdir,
} from "fs/promises";
import { spawnSync } from "child_process";
import { join } from "path";
import { tmpdir } from "os";
import type {
  AppConfig,
  ExportManifest,
  ImportConflict,
  SkillInfo,
} from "./utils/types";

const swap: { fn: (() => Promise<void>) | null; dir: string } = {
  fn: null,
  dir: "",
};

vi.mock("./exporter", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./exporter")>();
  return {
    ...mod,
    walkSkillTree: async (dir: string) => {
      const out = await mod.walkSkillTree(dir);
      if (swap.fn && dir === swap.dir) {
        const f = swap.fn;
        swap.fn = null;
        await f();
      }
      return out;
    },
  };
});

// Swap the backup folder named `name` for a link at its `at`-th lstat or open
// (1 by default): right after that lstat looks at it (the window a
// check-then-chmod leaves) or right before that open. `failOpen` makes every
// open of a backup folder fail with EACCES, as an O_RDONLY open of a folder
// without the read bit does off Linux; `failProc` makes a chmod through
// /proc/self/fd fail with ENOENT, as it does on Linux without /proc. Both
// force the chmod(path) fallback. `pathChmods` counts chmods of backup paths.
const backupSwap: {
  name: string;
  at: number;
  seen: number;
  fn: ((path: string) => Promise<void>) | null;
  failOpen: boolean;
  failProc: boolean;
  failed: number;
  pathChmods: number;
} = {
  name: "",
  at: 1,
  seen: 0,
  fn: null,
  failOpen: false,
  failProc: false,
  failed: 0,
  pathChmods: 0,
};

const inBackup = (path: unknown): path is string =>
  typeof path === "string" && path.includes(".import-backup-");

vi.mock("fs/promises", async (importOriginal) => {
  const mod = await importOriginal<typeof import("fs/promises")>();
  const fire = async (path: unknown) => {
    if (
      backupSwap.fn === null ||
      !inBackup(path) ||
      !path.endsWith(`/${backupSwap.name}`) ||
      ++backupSwap.seen < backupSwap.at
    ) {
      return;
    }
    const f = backupSwap.fn;
    backupSwap.fn = null;
    await f(path);
  };
  const fail = (code: string, call: string, path: string) => {
    backupSwap.failed++;
    return Object.assign(new Error(`${code}: ${call} '${path}'`), { code });
  };
  return {
    ...mod,
    lstat: (async (path: string, ...rest: [never]) => {
      const s = await mod.lstat(path, ...rest);
      await fire(path);
      return s;
    }) as typeof mod.lstat,
    open: (async (path: string, ...rest: [never]) => {
      await fire(path);
      if (backupSwap.failOpen && inBackup(path)) {
        throw fail("EACCES", "permission denied, open", path);
      }
      return mod.open(path, ...rest);
    }) as typeof mod.open,
    chmod: (async (path: string, ...rest: [never]) => {
      if (
        backupSwap.failProc &&
        typeof path === "string" &&
        path.startsWith("/proc/self/fd/")
      ) {
        throw fail("ENOENT", "no such file or directory, chmod", path);
      }
      if (inBackup(path)) backupSwap.pathChmods++;
      return mod.chmod(path, ...rest);
    }) as typeof mod.chmod,
  };
});

const { renderConflictDiff, skillDirsIdentical, importSkills } =
  await import("./importer");

const OUTSIDE_MARKER = "outside-content-zq971\n";
const posixOnly = process.platform === "win32" ? it.skip : it;

describe("import compare and diff: swap between walk and read (#960)", () => {
  let tmp: string;
  let local: string;
  let imported: string;
  let outside: string;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "import-toctou-"));
    local = join(tmp, "local");
    imported = join(tmp, "imported");
    outside = join(tmp, "outside");
    for (const d of [local, imported, outside]) await mkdir(d);
    for (const d of [local, imported]) {
      await writeFile(join(d, "SKILL.md"), "# d\n");
    }
    // Same size as the marker, so a size-bounded read alone would not stop it.
    await writeFile(
      join(local, "notes.md"),
      "L".repeat(OUTSIDE_MARKER.length - 1) + "\n",
    );
    await writeFile(
      join(imported, "notes.md"),
      "I".repeat(OUTSIDE_MARKER.length - 1) + "\n",
    );
    await writeFile(join(outside, "key"), OUTSIDE_MARKER);
  });

  afterEach(async () => {
    swap.fn = null;
    await rm(tmp, { recursive: true, force: true });
  });

  const conflict = (): ImportConflict => ({
    skillName: "d",
    provider: "claude",
    scope: "global",
    targetDir: local,
    sourcePath: imported,
    localModified: "",
    importedModified: "",
    newer: "same",
  });

  const swapForOutsideLink = () => {
    swap.dir = imported;
    swap.fn = async () => {
      await rename(join(imported, "notes.md"), join(tmp, "moved"));
      await symlink(join(outside, "key"), join(imported, "notes.md"));
    };
  };

  posixOnly(
    "diff: a file swapped for an outside link after the walk is not read",
    async () => {
      swapForOutsideLink();
      const diff = await renderConflictDiff(conflict());
      expect(diff).not.toContain("outside-content");
      expect(diff).toContain("differs (unreadable): notes.md");
    },
  );

  posixOnly(
    "compare: a swapped outside link holding the same bytes is not called identical",
    async () => {
      await writeFile(join(local, "notes.md"), OUTSIDE_MARKER);
      await writeFile(
        join(imported, "notes.md"),
        "x".repeat(OUTSIDE_MARKER.length - 1) + "\n",
      );
      swapForOutsideLink();
      await expect(skillDirsIdentical(local, imported)).resolves.toBe(false);
    },
  );

  posixOnly(
    "diff: a file swapped for a FIFO after the walk never blocks",
    async () => {
      swap.dir = imported;
      swap.fn = async () => {
        await rm(join(imported, "notes.md"));
        expect(spawnSync("mkfifo", [join(imported, "notes.md")]).status).toBe(
          0,
        );
      };
      const diff = await renderConflictDiff(conflict());
      expect(diff).toContain("differs (unreadable): notes.md");
    },
    5000,
  );
});

const posixNonRoot =
  process.platform === "win32" || process.getuid?.() === 0 ? it.skip : it;

describe("import --force: a backup folder swapped for a link mid-cleanup (#978)", () => {
  let tmp: string;
  let skills: string;
  let ro: string;

  afterEach(async () => {
    Object.assign(backupSwap, {
      fn: null,
      at: 1,
      seen: 0,
      failOpen: false,
      failProc: false,
      failed: 0,
      pathChmods: 0,
    });
    await chmod(ro, 0o755).catch(() => {});
    await chmod(join(ro, "inner"), 0o755).catch(() => {});
    await rm(tmp, { recursive: true, force: true });
  });

  // Installs `demo` (SKILL.md and an empty `sub/`) into `skills`, then makes
  // the installed `sub/` 0500 so the cleanup must chmod it. `outside/ro` and
  // `outside/ro/inner` are 0555. Returns a --force re-import.
  const installed = async () => {
    tmp = await mkdtemp(join(tmpdir(), "import-swap-"));
    const src = join(tmp, "src", "demo");
    skills = join(tmp, "skills");
    ro = join(tmp, "outside", "ro");
    await mkdir(join(src, "sub"), { recursive: true });
    await writeFile(join(src, "SKILL.md"), "# demo\n");
    await mkdir(skills);
    await mkdir(join(ro, "inner"), { recursive: true });
    await chmod(join(ro, "inner"), 0o555);
    await chmod(ro, 0o555);
    const manifest: ExportManifest = {
      version: 1,
      exportedAt: new Date().toISOString(),
      skills: [
        {
          name: "demo",
          version: "1.0.0",
          dirName: "demo",
          provider: "claude",
          scope: "global",
          path: "/elsewhere/demo",
          isSymlink: false,
          symlinkTarget: null,
        },
      ],
    };
    const deps = {
      config: {
        version: 1,
        providers: [
          {
            name: "claude",
            label: "Claude",
            global: skills,
            project: join(tmp, "proj"),
            enabled: true,
          },
        ],
        customPaths: [],
        preferences: { defaultScope: "global" },
      } as unknown as AppConfig,
      installedSkills: [
        {
          name: "demo",
          version: "1.0.0",
          description: "",
          creator: "",
          license: "",
          compatibility: "",
          allowedTools: [],
          dirName: "demo",
          path: src,
          originalPath: src,
          location: join(tmp, "src"),
          scope: "global",
          provider: "claude",
          providerLabel: "Claude",
          isSymlink: false,
          symlinkTarget: null,
          realPath: src,
        } as SkillInfo,
      ],
    };
    const run = async () =>
      (
        await importSkills(
          manifest,
          { force: true, dryRun: false, scopeFilter: "both" },
          deps,
        )
      ).results[0];
    expect((await run()).status).toBe("installed");
    await chmod(join(skills, "demo", "sub"), 0o500);
    return run;
  };

  const swapSubAt = (at: number) => {
    backupSwap.name = "sub";
    backupSwap.at = at;
    backupSwap.fn = async (path) => {
      await rename(path, `${path}-moved`);
      await symlink(ro, path);
    };
  };

  const backupsLeft = async () =>
    (await readdir(skills)).filter((n) => n.includes(".import-backup-"));

  posixNonRoot("never chmods the folder the link leads to", async () => {
    const run = await installed();
    swapSubAt(1);
    const second = await run();
    expect(backupSwap.fn).toBeNull();
    expect(second.status).toBe("installed");
    expect((await stat(ro)).mode & 0o777).toBe(0o555);
    // The swapped-in link is skipped, not a failure: the backup is removed.
    expect(second.warning).toBeUndefined();
    expect(await readdir(skills)).toEqual(["demo"]);
  });

  posixNonRoot(
    "falls back to chmod(path) when the folder cannot be opened (EACCES)",
    async () => {
      const run = await installed();
      const sub = join(skills, "demo", "sub");
      await chmod(sub, 0o700);
      await mkdir(join(sub, "inner"));
      await chmod(join(sub, "inner"), 0o000);
      await chmod(sub, 0o000);
      backupSwap.failOpen = true;
      const second = await run();
      expect(backupSwap.failed).toBeGreaterThan(0);
      expect(second.status).toBe("installed");
      expect(second.warning).toBeUndefined();
      expect(await readdir(skills)).toEqual(["demo"]);
    },
  );

  posixNonRoot(
    "the EACCES fallback refuses a link swapped in before it",
    async () => {
      const run = await installed();
      backupSwap.failOpen = true;
      swapSubAt(1);
      const second = await run();
      expect(backupSwap.fn).toBeNull();
      expect(second.status).toBe("installed");
      expect((await stat(ro)).mode & 0o777).toBe(0o555);
      expect(second.warning).toContain(
        "was replaced while it was being made writable",
      );
      expect(await backupsLeft()).toHaveLength(1);
    },
  );

  posixNonRoot(
    "leaves a folder that already has u+rwx alone: no handle, no /proc",
    async () => {
      const run = await installed();
      await chmod(join(skills, "demo", "sub"), 0o755);
      backupSwap.failOpen = true;
      backupSwap.failProc = true;
      const second = await run();
      expect(backupSwap.failed).toBe(0);
      expect(second.warning).toBeUndefined();
      expect(await readdir(skills)).toEqual(["demo"]);
    },
  );

  posixNonRoot(
    "the EACCES fallback refuses a different folder swapped in before it",
    async () => {
      const run = await installed();
      backupSwap.failOpen = true;
      backupSwap.name = "sub";
      backupSwap.fn = async (path) => {
        await rename(path, `${path}-moved`);
        await mkdir(path, 0o555);
      };
      const second = await run();
      expect(backupSwap.fn).toBeNull();
      expect(second.warning).toContain(
        "was replaced while it was being made writable",
      );
      expect(await backupsLeft()).toHaveLength(1);
      const [left] = await backupsLeft();
      expect((await stat(join(skills, left, "sub"))).mode & 0o777).toBe(0o555);
      await chmod(join(skills, left, "sub"), 0o755);
    },
  );

  posixNonRoot(
    "the EACCES fallback stops the cleanup when a link is swapped in at its chmod",
    async () => {
      const run = await installed();
      backupSwap.failOpen = true;
      // Calls on `sub`: lstat, open (fails), lstat, chmod, lstat. The swap
      // lands after the second lstat, inside the window the fallback
      // documents, so its chmod follows the link; the lstat after it must
      // stop the walk there instead of descending through the link.
      swapSubAt(3);
      const second = await run();
      expect(backupSwap.fn).toBeNull();
      expect(second.status).toBe("installed");
      expect((await stat(ro)).mode & 0o777).toBe(0o700);
      expect((await stat(join(ro, "inner"))).mode & 0o777).toBe(0o555);
      expect(second.warning).toContain(
        "was replaced while it was being made writable",
      );
      expect(await backupsLeft()).toHaveLength(1);
    },
  );

  (process.platform === "linux" && process.getuid?.() !== 0 ? it : it.skip)(
    "on Linux a 000 folder is changed through its handle, never by path",
    async () => {
      const run = await installed();
      const sub = join(skills, "demo", "sub");
      await chmod(sub, 0o700);
      await mkdir(join(sub, "inner"));
      await chmod(join(sub, "inner"), 0o000);
      await chmod(sub, 0o000);
      const second = await run();
      expect(second.warning).toBeUndefined();
      expect(await readdir(skills)).toEqual(["demo"]);
      expect(backupSwap.pathChmods).toBe(0);
    },
  );

  (process.platform === "linux" && process.getuid?.() !== 0 ? it : it.skip)(
    "falls back to chmod(path) when /proc/self/fd is missing",
    async () => {
      const run = await installed();
      const sub = join(skills, "demo", "sub");
      await chmod(sub, 0o700);
      await mkdir(join(sub, "inner"));
      await chmod(join(sub, "inner"), 0o000);
      await chmod(sub, 0o000);
      backupSwap.failProc = true;
      const second = await run();
      expect(backupSwap.failed).toBeGreaterThan(0);
      expect(second.status).toBe("installed");
      expect(second.warning).toBeUndefined();
      expect(await readdir(skills)).toEqual(["demo"]);
    },
  );
});
