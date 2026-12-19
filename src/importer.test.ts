import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import * as exporter from "./exporter";
import {
  buildImportConflict,
  importSkills,
  renderConflictDiff,
  validateManifest,
} from "./importer";
import { snapshotTree } from "./utils/test-tree-snapshot";
import type {
  AppConfig,
  ExportManifest,
  ExportedSkill,
  SkillInfo,
} from "./utils/types";

vi.mock("./exporter", async (importOriginal) => {
  const orig = await importOriginal<typeof import("./exporter")>();
  return {
    ...orig,
    walkSkillTree: vi.fn(orig.walkSkillTree),
  };
});

function makeExportedSkill(
  overrides: Partial<ExportedSkill> = {},
): ExportedSkill {
  return {
    name: "test-skill",
    version: "1.0.0",
    dirName: "test-skill",
    provider: "claude",
    scope: "global",
    path: "/home/user/.claude/skills/test-skill",
    isSymlink: false,
    symlinkTarget: null,
    ...overrides,
  };
}

function makeManifest(overrides: Partial<ExportManifest> = {}): ExportManifest {
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    skills: [makeExportedSkill()],
    ...overrides,
  };
}

describe("validateManifest", () => {
  it("accepts a valid manifest", () => {
    const result = validateManifest(makeManifest());
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it("rejects non-object input", () => {
    const result = validateManifest("not an object");
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("must be a JSON object");
  });

  it("rejects null input", () => {
    const result = validateManifest(null);
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("must be a JSON object");
  });

  it("rejects array input", () => {
    const result = validateManifest([]);
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("must be a JSON object");
  });

  it("rejects unsupported version", () => {
    const result = validateManifest({ ...makeManifest(), version: 2 });
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("Unsupported manifest version");
  });

  it("rejects missing exportedAt", () => {
    const manifest = makeManifest();
    const data = { ...manifest, exportedAt: undefined };
    const result = validateManifest(data);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("exportedAt"))).toBe(true);
  });

  it("rejects missing skills array", () => {
    const data = { version: 1, exportedAt: "2025-01-01T00:00:00Z" };
    const result = validateManifest(data);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("skills"))).toBe(true);
  });

  it("rejects skill with missing name", () => {
    const manifest = makeManifest({
      skills: [makeExportedSkill({ name: "" })],
    });
    const result = validateManifest(manifest);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("name"))).toBe(true);
  });

  it("rejects skill with missing provider", () => {
    const manifest = makeManifest({
      skills: [makeExportedSkill({ provider: "" })],
    });
    const result = validateManifest(manifest);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("provider"))).toBe(true);
  });

  it("rejects skill with invalid scope", () => {
    const manifest = makeManifest({
      skills: [makeExportedSkill({ scope: "invalid" as any })],
    });
    const result = validateManifest(manifest);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("scope"))).toBe(true);
  });

  it("accepts manifest with empty skills array", () => {
    const result = validateManifest(makeManifest({ skills: [] }));
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it("accepts manifest with multiple valid skills", () => {
    const manifest = makeManifest({
      skills: [
        makeExportedSkill({ name: "skill-a", dirName: "skill-a" }),
        makeExportedSkill({
          name: "skill-b",
          dirName: "skill-b",
          provider: "codex",
          scope: "project",
        }),
      ],
    });
    const result = validateManifest(manifest);
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it("collects multiple errors at once", () => {
    const data = {
      version: 99,
      skills: [{ name: "", provider: "" }],
    };
    const result = validateManifest(data);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThanOrEqual(3);
  });

  it("accepts symlink metadata in skills", () => {
    const manifest = makeManifest({
      skills: [
        makeExportedSkill({
          isSymlink: true,
          symlinkTarget: "/Users/dev/my-skill",
        }),
      ],
    });
    const result = validateManifest(manifest);
    expect(result.valid).toBe(true);
  });

  it("rejects skill with missing dirName", () => {
    const manifest = makeManifest({
      skills: [makeExportedSkill({ dirName: "" })],
    });
    const result = validateManifest(manifest);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("dirName"))).toBe(true);
  });

  it("rejects skill with undefined dirName", () => {
    const data = makeManifest({
      skills: [{ ...makeExportedSkill(), dirName: undefined } as any],
    });
    const result = validateManifest(data);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("dirName"))).toBe(true);
  });
});

describe("incomplete walk conflict reporting (#961)", () => {
  it("marks newer as unknown when a side has unread entries and prints the depth label in diff", async () => {
    const base = await mkdtemp(join(tmpdir(), "asm-importer-depth-"));
    const localDir = join(base, "local");
    const importedDir = join(base, "imported");
    await mkdir(localDir, { recursive: true });
    await mkdir(importedDir, { recursive: true });
    await writeFile(join(localDir, "SKILL.md"), "# local\n");
    await writeFile(join(importedDir, "SKILL.md"), "# imported\n");

    const spy = vi.mocked(exporter.walkSkillTree);
    const orig = spy.getMockImplementation()!;
    spy.mockImplementation(async (dir) => {
      const res = await orig(dir);
      if (dir === localDir) {
        return {
          files: res.files,
          unread: [...res.unread, { path: "references/sub", kind: "depth" }],
        };
      }
      return res;
    });
    try {
      const conflict = await buildImportConflict(
        makeExportedSkill(),
        importedDir,
        localDir,
      );
      expect(conflict.newer).toBe("unknown");
      expect(conflict.localModified).toBe("unknown");
      expect(conflict.importedModified).not.toBe("unknown");

      const diff = await renderConflictDiff(conflict);
      expect(diff).toContain(
        "not read in local (folder nested past the maximum depth): references/sub",
      );
    } finally {
      spy.mockImplementation(orig);
      await rm(base, { recursive: true, force: true });
    }
  });
});

// ─── import never replaces a real folder through a link (#1024) ────────────
//
// `~/.claude/skills -> ~/R/skills`, the user's own collection in git, holds
// w4. `asm import --force`, or answering "use imported", replaced it with
// the w4 another provider holds.

describe.skipIf(process.platform === "win32")(
  "importSkills never replaces a real folder reached through a linked provider folder (#1024)",
  () => {
    let base: string;
    let mine: string;
    let linked: string;
    let projectDir: string;
    let other: string;

    const writeSkill = async (dir: string, tag: string) => {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "SKILL.md"), `---\nname: w\n---\n# ${tag}\n`);
      await writeFile(join(dir, "notes.md"), `${tag}\n`);
    };
    const git = (...args: string[]) => {
      const r = spawnSync(
        "git",
        [
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@t",
          // No background maintenance: its maintenance.lock would come and go
          // between the tree snapshots these tests compare.
          "-c",
          "maintenance.auto=false",
          "-c",
          "gc.auto=0",
          ...args,
        ],
        { cwd: mine, encoding: "utf8" },
      );
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout;
    };
    const skill = (
      dirName: string,
      scope: "global" | "project",
    ): ExportedSkill => ({
      name: dirName,
      version: "1.0.0",
      dirName,
      provider: "claude",
      scope,
      path: `/elsewhere/${dirName}`,
      isSymlink: false,
      symlinkTarget: null,
    });
    const deps = (globalDir: string, projectSkills: string) => ({
      config: {
        version: 1,
        providers: [
          {
            name: "claude",
            label: "Claude",
            global: globalDir,
            project: projectSkills,
            enabled: true,
          },
        ],
        customPaths: [],
        preferences: {},
      } as unknown as AppConfig,
      installedSkills: ["w4", "w5"].map(
        (n) =>
          ({
            name: n,
            dirName: n,
            provider: "codex",
            realPath: join(other, n),
          }) as unknown as SkillInfo,
      ),
    });
    const modes = [
      { label: "--force", force: true, onConflict: undefined },
      {
        label: "use imported",
        force: false,
        onConflict: async () => "use-imported" as const,
      },
    ];
    const run = (
      skills: ExportedSkill[],
      mode: (typeof modes)[number],
      d: ReturnType<typeof deps>,
    ) =>
      importSkills(
        { version: 1, exportedAt: "2026-12-08T00:00:00.000Z", skills },
        {
          force: mode.force,
          dryRun: false,
          scopeFilter: "both",
          onConflict: mode.onConflict,
        },
        d,
      );

    beforeEach(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "asm-1024-import-")));
      mine = join(base, "R");
      other = join(base, "O");
      linked = join(base, "h", ".claude", "skills");
      projectDir = join(base, "proj-skills");
      await writeSkill(join(mine, "skills", "w4"), "MINE");
      git("init", "-q", "-b", "main");
      git("add", "-A");
      git("commit", "-qm", "mine");
      await writeSkill(join(other, "w4"), "OTHER");
      await writeSkill(join(other, "w5"), "OTHER");
      await mkdir(join(base, "h", ".claude"), { recursive: true });
      await symlink(join(mine, "skills"), linked);
      await mkdir(projectDir);
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await rm(base, { recursive: true, force: true });
    });

    for (const mode of modes) {
      it(`${mode.label}: the linked w4 fails with the real path, nothing written for it, the next skill still imports`, async () => {
        const before = await snapshotTree(mine);
        const summary = await run(
          [skill("w4", "global"), skill("w5", "project")],
          mode,
          deps(linked, projectDir),
        );
        const [w4, w5] = summary.results;
        expect(w4.status).toBe("failed");
        expect(w4.reason).toContain(
          `${join(linked, "w4")} is reached through the linked folder ${linked} -> `,
        );
        expect(w4.reason).toContain(
          `really lives at ${join(mine, "skills", "w4")}.`,
        );
        expect(w4.reason).toContain(
          "asm does not replace folders reached through a link",
        );
        expect(w5.status).toBe("installed");
        expect(
          await readFile(join(projectDir, "w5", "notes.md"), "utf-8"),
        ).toBe("OTHER\n");
        expect(summary.failed).toBe(1);
        expect(summary.installed).toBe(1);
        expect(await snapshotTree(mine)).toEqual(before);
        expect(git("status", "--porcelain")).toBe("");
      });

      // The scope decides whether a link holding the current folder counts
      // (`linkedAncestorOf`): a project entry skips it, a global one never
      // does. getcwd() resolves links on POSIX, so the logical current
      // folder a Windows junction keeps is stubbed.
      it(`${mode.label}: a project entry under a current folder reached through a link is replaced, as before`, async () => {
        const realProj = join(base, "realproj");
        const target = join(realProj, ".claude", "skills", "w4");
        await writeSkill(target, "OLD");
        const viaLink = join(base, "L");
        await symlink(realProj, viaLink);
        vi.spyOn(process, "cwd").mockReturnValue(viaLink);
        const summary = await run(
          [skill("w4", "project")],
          mode,
          deps(join(base, "unused"), join(viaLink, ".claude", "skills")),
        );
        expect(summary.results[0].status).toBe("installed");
        expect(await readFile(join(target, "notes.md"), "utf-8")).toBe(
          "OTHER\n",
        );
      });

      it(`${mode.label}: a global entry is refused even when the current folder is the linked provider folder`, async () => {
        const before = await snapshotTree(mine);
        vi.spyOn(process, "cwd").mockReturnValue(linked);
        const summary = await run(
          [skill("w4", "global")],
          mode,
          deps(linked, projectDir),
        );
        expect(summary.results[0].status).toBe("failed");
        expect(summary.results[0].reason).toContain(
          "asm does not replace folders reached through a link",
        );
        expect(await snapshotTree(mine)).toEqual(before);
      });
    }
  },
);
