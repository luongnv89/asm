import { describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import * as exporter from "./exporter";
import {
  buildImportConflict,
  renderConflictDiff,
  validateManifest,
} from "./importer";
import type { ExportManifest, ExportedSkill } from "./utils/types";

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
