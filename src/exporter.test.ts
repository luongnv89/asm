import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chmod,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  utimes,
  writeFile,
} from "fs/promises";
import { spawnSync } from "child_process";
import { join } from "path";
import { tmpdir } from "os";
import {
  addContentDigests,
  buildManifest,
  DIGEST_SCHEME,
  skillTreeDigest,
  walkSkillTree,
} from "./exporter";
import { buildSkillArchive, copyRefusal } from "./sync";
import * as fsUtils from "./utils/fs";
import type { SkillInfo } from "./utils/types";

// Pass-through spies: the digest tests below check which reader it uses.
vi.mock("./utils/fs", async (importOriginal) => {
  const orig = await importOriginal<typeof import("./utils/fs")>();
  return {
    ...orig,
    readBoundedFile: vi.fn(orig.readBoundedFile),
    hashBoundedFile: vi.fn(orig.hashBoundedFile),
  };
});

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

  it("is equal for byte-identical trees and differs on content or paths", async () => {
    const a = await tree("a", { "SKILL.md": "x", "refs/r.md": "r" });
    const b = await tree("b", { "refs/r.md": "r", "SKILL.md": "x" });
    const c = await tree("c", { "SKILL.md": "x", "refs/r.md": "R" });
    const d = await tree("d", { "SKILL.md": "x", "refs/s.md": "r" });
    const e = await tree("e", { "SKILL.md": "x", "refs/r.md": "r" });
    await mkdir(join(e, ".git"));
    await writeFile(join(e, ".git", "HEAD"), "ignored");
    const [da, db, dc, dd, de] = await Promise.all(
      [a, b, c, d, e].map(skillTreeDigest),
    );
    expect(da).toMatch(/^[0-9a-f]{64}$/);
    expect(db).toBe(da);
    expect(de).toBe(da);
    expect(dc).not.toBe(da);
    expect(dd).not.toBe(da);
  });

  it("names a link leaving the folder without reading its target (S1)", async () => {
    const outside = join(root, "outside.md");
    await writeFile(outside, "first");
    const plain = await tree("plain", { "SKILL.md": "x" });
    const linked = await tree("linked", { "SKILL.md": "x" });
    await symlink(outside, join(linked, "notes.md"));
    const before = await skillTreeDigest(linked);
    await writeFile(outside, "changed outside the folder");
    expect(await skillTreeDigest(linked)).toBe(before);
    expect(before).not.toBe(await skillTreeDigest(plain));
  });

  it.skipIf(process.platform === "win32")(
    "never blocks on a FIFO in the folder (S1)",
    async () => {
      const dir = await tree("fifo", { "SKILL.md": "x" });
      spawnSync("mkfifo", [join(dir, "pipe")]);
      const started = Date.now();
      const digest = await skillTreeDigest(dir);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(digest).toMatch(/^[0-9a-f]{64}$/);
      expect(digest).not.toBe(
        await skillTreeDigest(await tree("nofifo", { "SKILL.md": "x" })),
      );
    },
    10_000,
  );

  it.skipIf(process.platform === "win32")(
    "hashes the owner-execute bit, not the rest of the mode (N7)",
    async () => {
      const a = await tree("ma", { "run.sh": "echo" });
      const base = await skillTreeDigest(a);
      await chmod(join(a, "run.sh"), 0o600);
      expect(await skillTreeDigest(a)).toBe(base); // 644 -> 600: same
      await chmod(join(a, "run.sh"), 0o700);
      expect(await skillTreeDigest(a)).not.toBe(base); // +x: differs
    },
  );

  it("normalises paths to NFC, so NFD and NFC names match (N7)", async () => {
    const nfc = "caf\u00e9.md";
    const nfd = "cafe\u0301.md";
    const a = await tree("nfc", { [nfc]: "x" });
    const b = await tree("nfd", { [nfd]: "x" });
    expect(await skillTreeDigest(a)).toBe(await skillTreeDigest(b));
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a subfolder it cannot read: no digest, and the copy is refused (#954 review)",
    async () => {
      const dir = await tree("locked", {
        "SKILL.md": "x",
        "refs/r.md": "r",
      });
      await chmod(join(dir, "refs"), 0o000);
      try {
        expect(await skillTreeDigest(dir)).toBeNull();
        expect((await walkSkillTree(dir)).unread).toEqual([
          { path: "refs", kind: "unreadable" },
        ]);
        expect(await copyRefusal(dir)).toMatch(/refs \(could not be read\)/);
        await expect(buildSkillArchive(dir)).rejects.toThrow(
          /could not be read/,
        );
      } finally {
        await chmod(join(dir, "refs"), 0o755);
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "passes over a .git link leaving the folder, as it does a .git folder (#954 review)",
    async () => {
      const plain = await tree("plain-git", { "SKILL.md": "x" });
      const linked = await tree("linked-git", { "SKILL.md": "x" });
      const outside = await tree("outside-git", { HEAD: "ref" });
      await symlink(outside, join(linked, ".git"));
      expect((await walkSkillTree(linked)).unread).toEqual([]);
      expect(await skillTreeDigest(linked)).toBe(await skillTreeDigest(plain));
      expect(await copyRefusal(linked)).toBeNull();
    },
  );

  it.skipIf(process.platform === "win32")(
    "a folder past the visit bound: no digest, and the copy is refused (#954 review)",
    async () => {
      const dir = await tree("many-links", {
        "SKILL.md": "x",
        "real/f.md": "f",
      });
      for (let i = 0; i < 9; i++) {
        await symlink(join(dir, "real"), join(dir, `l${i}`));
      }
      const { unread } = await walkSkillTree(dir);
      expect(unread.some((u) => u.kind === "limit")).toBe(true);
      expect(await skillTreeDigest(dir)).toBeNull();
      expect(await copyRefusal(dir)).toMatch(/too many in-folder links/);
      // Within the bound the tree is whole, as before.
      const few = await tree("few-links", {
        "SKILL.md": "x",
        "real/f.md": "f",
      });
      await symlink(join(few, "real"), join(few, "l0"));
      expect((await walkSkillTree(few)).unread).toEqual([]);
      expect(await skillTreeDigest(few)).toMatch(/^[0-9a-f]{64}$/);
    },
  );

  it.skipIf(process.platform === "win32")(
    "a folder nested past the walk depth bound: no digest, and the copy is refused (#961)",
    async () => {
      const deepRel = `${Array.from({ length: fsUtils.DEFAULT_MAX_DEPTH + 2 }, () => "a").join("/")}/f.md`;
      const dir = await tree("too-deep", {
        "SKILL.md": "x",
        [deepRel]: "f",
      });
      const { unread } = await walkSkillTree(dir);
      expect(unread.some((u) => u.kind === "depth")).toBe(true);
      expect(await skillTreeDigest(dir)).toBeNull();
      expect(await copyRefusal(dir)).toMatch(/maximum depth/);
      const manifest = await addContentDigests(
        buildManifest([makeSkill({ path: dir })]),
      );
      expect(manifest.skills[0].digest).toBeNull();
      expect(manifest.skills[0].modified).toBeNull();
    },
  );

  it("names the scheme v2", () => {
    expect(DIGEST_SCHEME).toBe("sha256-tree-v2");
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

  it("hashes files in chunks, never reading one whole (#962 item 2)", async () => {
    const dir = await tree("chunks", { "SKILL.md": "x", "big.bin": "y" });
    vi.mocked(fsUtils.readBoundedFile).mockClear();
    vi.mocked(fsUtils.hashBoundedFile).mockClear();
    expect(await skillTreeDigest(dir)).toMatch(/^[0-9a-f]{64}$/);
    expect(fsUtils.readBoundedFile).not.toHaveBeenCalled();
    expect(fsUtils.hashBoundedFile).toHaveBeenCalledTimes(2);
  });

  it("hashes at most 4 skills at once (#962 item 2)", async () => {
    const skills = [];
    for (let i = 0; i < 10; i++) {
      const dir = await tree(`p${i}`, { "SKILL.md": String(i) });
      skills.push(makeSkill({ path: dir, dirName: `p${i}`, name: `p${i}` }));
    }
    const hash = vi.mocked(fsUtils.hashBoundedFile);
    const real = hash.getMockImplementation()!;
    let active = 0;
    let peak = 0;
    hash.mockImplementation(async (...args) => {
      active++;
      peak = Math.max(peak, active);
      try {
        // Long enough that unbounded calls would overlap on a loaded host.
        await new Promise((r) => setTimeout(r, 300));
        return await real(...args);
      } finally {
        active--;
      }
    });
    try {
      const out = await addContentDigests(buildManifest(skills));
      expect(out.skills.every((s) => typeof s.digest === "string")).toBe(true);
      expect(peak).toBeLessThanOrEqual(4);
      expect(peak).toBeGreaterThan(1);
    } finally {
      hash.mockImplementation(real);
    }
  });
});
