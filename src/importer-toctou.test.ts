// #960: a file swapped for an outside link or a FIFO between the confined
// walk and the read is never read. A separate file because `vi.mock` is
// hoisted to the whole file: `walkSkillTree` is wrapped so the swap happens
// right after the walk, which makes the race deterministic.
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, symlink, rename } from "fs/promises";
import { spawnSync } from "child_process";
import { join } from "path";
import { tmpdir } from "os";
import type { ImportConflict } from "./utils/types";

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

const { renderConflictDiff, skillDirsIdentical } = await import("./importer");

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
