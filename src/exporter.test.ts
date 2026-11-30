import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import {
  addContentDigests,
  buildManifest,
  DIGEST_SCHEME,
  skillTreeDigest,
} from "./exporter";
import { skillDirsIdentical } from "./importer";
import type { SkillInfo } from "./utils/types";

function makeSkill(overrides: Partial<SkillInfo> = {}): SkillInfo {
  const path = overrides.path ?? "/home/user/.claude/skills/test-skill";
  return {
    name: "test-skill",
    version: "1.0.0",
    description: "A test skill",
    creator: "",
    license: "",
    compatibility: "",
    allowedTools: [],
    dirName: "test-skill",
    path,
    originalPath: path,
    location: "global-claude",
    scope: "global",
    provider: "claude",
    providerLabel: "Claude Code",
    isSymlink: false,
    symlinkTarget: null,
    realPath: path,
    fileCount: 3,
    effort: undefined,
    ...overrides,
  };
}

describe("buildManifest", () => {
  it("produces valid manifest schema", () => {
    const skills = [makeSkill()];
    const manifest = buildManifest(skills);
    expect(manifest.version).toBe(1);
    expect(manifest.exportedAt).toBeTruthy();
    expect(new Date(manifest.exportedAt).getTime()).not.toBeNaN();
    expect(manifest.skills).toHaveLength(1);
  });

  it("maps skill fields correctly", () => {
    const skill = makeSkill({
      name: "my-skill",
      version: "2.0.0",
      dirName: "my-skill",
      provider: "codex",
      scope: "project",
      path: "/project/.codex/skills/my-skill",
      isSymlink: false,
      symlinkTarget: null,
    });
    const manifest = buildManifest([skill]);
    const exported = manifest.skills[0];
    expect(exported.name).toBe("my-skill");
    expect(exported.version).toBe("2.0.0");
    expect(exported.dirName).toBe("my-skill");
    expect(exported.provider).toBe("codex");
    expect(exported.scope).toBe("project");
    expect(exported.path).toBe("/project/.codex/skills/my-skill");
    expect(exported.isSymlink).toBe(false);
    expect(exported.symlinkTarget).toBeNull();
  });

  it("handles empty skills array", () => {
    const manifest = buildManifest([]);
    expect(manifest.version).toBe(1);
    expect(manifest.skills).toHaveLength(0);
  });

  it("includes symlink metadata", () => {
    const skill = makeSkill({
      isSymlink: true,
      symlinkTarget: "/Users/dev/my-skill",
    });
    const manifest = buildManifest([skill]);
    expect(manifest.skills[0].isSymlink).toBe(true);
    expect(manifest.skills[0].symlinkTarget).toBe("/Users/dev/my-skill");
  });

  it("does not include description or fileCount in exported skills", () => {
    const skill = makeSkill({
      description: "should not appear",
      fileCount: 42,
    });
    const manifest = buildManifest([skill]);
    const exported = manifest.skills[0] as any;
    expect(exported.description).toBeUndefined();
    expect(exported.fileCount).toBeUndefined();
  });
});

describe("content digests (asm export --digest, #919)", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "asm-digest-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function tree(name: string, files: Record<string, string>) {
    const dir = join(root, name);
    for (const [rel, body] of Object.entries(files)) {
      await mkdir(join(dir, rel, ".."), { recursive: true });
      await writeFile(join(dir, rel), body);
    }
    return dir;
  }

  it("is equal exactly when the file trees are byte-identical", async () => {
    const a = await tree("a", { "SKILL.md": "x", "refs/r.md": "r" });
    const b = await tree("b", { "refs/r.md": "r", "SKILL.md": "x" });
    const c = await tree("c", { "SKILL.md": "x", "refs/r.md": "R" });
    const d = await tree("d", { "SKILL.md": "x", "refs/s.md": "r" });
    const e = await tree("e", { "SKILL.md": "x", "refs/r.md": "r" });
    await mkdir(join(e, ".git"));
    await writeFile(join(e, ".git", "HEAD"), "ignored like asm import");
    const [da, db, dc, dd, de] = await Promise.all(
      [a, b, c, d, e].map(skillTreeDigest),
    );
    expect(da).toMatch(/^[0-9a-f]{64}$/);
    expect(db).toBe(da);
    expect(de).toBe(da);
    expect(dc).not.toBe(da);
    expect(dd).not.toBe(da);
    for (const [x, y] of [
      [a, b],
      [a, c],
      [a, d],
    ]) {
      expect((await skillTreeDigest(x)) === (await skillTreeDigest(y))).toBe(
        await skillDirsIdentical(x, y),
      );
    }
  });

  it("is null for a folder it cannot read", async () => {
    expect(await skillTreeDigest(join(root, "missing"))).toBeNull();
  });

  it("adds digest, modified and the scheme name to a manifest", async () => {
    const dir = await tree("s", { "SKILL.md": "x" });
    const when = new Date("2024-05-06T07:08:09.000Z");
    await utimes(join(dir, "SKILL.md"), when, when);
    const out = await addContentDigests(
      buildManifest([makeSkill({ path: dir })]),
    );
    expect(out.digest).toBe(DIGEST_SCHEME);
    expect(out.skills[0].digest).toBe(await skillTreeDigest(dir));
    expect(out.skills[0].modified).toBe(when.toISOString());
  });
});
