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

// Swap the backup folder named `name` for a link right after `lstat` looks at
// it (the window a check-then-chmod leaves) or right before it is opened.
const backupSwap: {
  name: string;
  fn: ((path: string) => Promise<void>) | null;
} = { name: "", fn: null };

vi.mock("fs/promises", async (importOriginal) => {
  const mod = await importOriginal<typeof import("fs/promises")>();
  const fire = async (path: unknown) => {
    if (
      backupSwap.fn === null ||
      typeof path !== "string" ||
      !path.includes(".import-backup-") ||
      !path.endsWith(`/${backupSwap.name}`)
    ) {
      return;
    }
    const f = backupSwap.fn;
    backupSwap.fn = null;
    await f(path);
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
      return mod.open(path, ...rest);
    }) as typeof mod.open,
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

  afterEach(async () => {
    backupSwap.fn = null;
    await chmod(join(tmp, "outside", "ro"), 0o755).catch(() => {});
    await rm(tmp, { recursive: true, force: true });
  });

  posixNonRoot("never chmods the folder the link leads to", async () => {
    tmp = await mkdtemp(join(tmpdir(), "import-swap-"));
    const src = join(tmp, "src", "demo");
    const skills = join(tmp, "skills");
    const ro = join(tmp, "outside", "ro");
    await mkdir(join(src, "sub"), { recursive: true });
    await writeFile(join(src, "SKILL.md"), "# demo\n");
    await mkdir(skills);
    await mkdir(ro, { recursive: true });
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
    const run = () =>
      importSkills(
        manifest,
        { force: true, dryRun: false, scopeFilter: "both" },
        deps,
      );
    expect((await run()).results[0].status).toBe("installed");
    backupSwap.name = "sub";
    backupSwap.fn = async (path) => {
      await rename(path, `${path}-moved`);
      await symlink(ro, path);
    };
    const second = await run();
    expect(backupSwap.fn).toBeNull();
    expect(second.results[0].status).toBe("installed");
    expect((await stat(ro)).mode & 0o777).toBe(0o555);
  });
});
