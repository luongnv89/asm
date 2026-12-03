import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { isSkillDocsFolder } from "./skill-docs-folder";

let root: string;

async function skill(...segments: string[]): Promise<void> {
  await mkdir(join(root, ...segments), { recursive: true });
  await writeFile(join(root, ...segments, "SKILL.md"), "---\nname: s\n---\n");
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "asm-docs-folder-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("isSkillDocsFolder (#986)", () => {
  it("skips <name>-docs when the sibling <name>/SKILL.md exists", async () => {
    await skill("skills", "x");
    await mkdir(join(root, "skills", "x-docs"), { recursive: true });
    expect(await isSkillDocsFolder(join(root, "skills"), "x-docs", root)).toBe(
      true,
    );
  });

  it("walks a <name>-docs with no sibling skill", async () => {
    await mkdir(join(root, "skills", "foo-docs"), { recursive: true });
    expect(
      await isSkillDocsFolder(join(root, "skills"), "foo-docs", root),
    ).toBe(false);
  });

  it("walks a <name>-docs whose sibling <name> has no SKILL.md", async () => {
    await mkdir(join(root, "skills", "x", "SKILL.md"), { recursive: true });
    expect(await isSkillDocsFolder(join(root, "skills"), "x-docs", root)).toBe(
      false,
    );
  });

  it("does not strip a bare -docs name to nothing or to a parent path", async () => {
    await skill("a");
    await writeFile(join(root, "SKILL.md"), "---\nname: r\n---\n");
    expect(await isSkillDocsFolder(root, "-docs", root)).toBe(false);
    expect(await isSkillDocsFolder(join(root, "a"), "..-docs", root)).toBe(
      false,
    );
    expect(await isSkillDocsFolder(join(root, "a"), ".-docs", root)).toBe(
      false,
    );
  });

  it.skipIf(process.platform === "win32")(
    "counts a linked sibling SKILL.md without following it",
    async () => {
      await mkdir(join(root, "x"), { recursive: true });
      await symlink(join(root, "missing-target"), join(root, "x", "SKILL.md"));
      expect(await isSkillDocsFolder(root, "x-docs", root)).toBe(true);
    },
  );

  it("skips meta/<name> when <meta's parent>/skills/<name>/SKILL.md exists", async () => {
    await skill("skills", "x");
    expect(await isSkillDocsFolder(join(root, "meta"), "x", root)).toBe(true);
  });

  it("skips meta/<name> when <meta's parent>/<name>/SKILL.md exists", async () => {
    await skill("x");
    expect(await isSkillDocsFolder(join(root, "meta"), "x", root)).toBe(true);
  });

  it("skips meta/<name> when another sibling folder such as extras/<name>/SKILL.md exists", async () => {
    await skill("extras", "x");
    expect(await isSkillDocsFolder(join(root, "meta"), "x", root)).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "does not follow a linked sibling folder of meta/",
    async () => {
      const elsewhere = await mkdtemp(join(tmpdir(), "asm-docs-elsewhere-"));
      try {
        await mkdir(join(elsewhere, "x"), { recursive: true });
        await writeFile(
          join(elsewhere, "x", "SKILL.md"),
          "---\nname: x\n---\n",
        );
        await mkdir(join(root, "meta"), { recursive: true });
        await symlink(elsewhere, join(root, "linked"));
        expect(await isSkillDocsFolder(join(root, "meta"), "x", root)).toBe(
          false,
        );
      } finally {
        await rm(elsewhere, { recursive: true, force: true });
      }
    },
  );

  it("walks meta/<name> with no matching skill", async () => {
    await skill("skills", "y");
    expect(await isSkillDocsFolder(join(root, "meta"), "x", root)).toBe(false);
  });

  it("applies the meta rule only to a meta/ below the walked root", async () => {
    await skill("skills", "x");
    const metaRoot = join(root, "meta");
    expect(await isSkillDocsFolder(metaRoot, "x", metaRoot)).toBe(false);
  });

  it("walks other folders", async () => {
    await skill("skills", "x");
    expect(await isSkillDocsFolder(join(root, "skills"), "x", root)).toBe(
      false,
    );
    expect(await isSkillDocsFolder(join(root, "other"), "x", root)).toBe(false);
  });
});
