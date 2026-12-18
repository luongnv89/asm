import { createDirSymlink } from "./utils/fs";
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import {
  validateLinkSource,
  createLink,
  createLinkSafely,
  discoverLinkableSkills,
} from "./linker";
import {
  mkdtemp,
  writeFile,
  mkdir,
  rm,
  lstat,
  readlink,
  realpath,
  readFile,
  symlink,
} from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";

let tempDir: string;

describe("validateLinkSource", () => {
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "linker-test-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("returns name and version for valid skill directory", async () => {
    const skillDir = join(tempDir, "my-skill");
    await mkdir(skillDir);
    await writeFile(
      join(skillDir, "SKILL.md"),
      `---
name: my-skill
version: 1.2.0
---
Body content.
`,
    );
    const result = await validateLinkSource(skillDir);
    expect(result.name).toBe("my-skill");
    expect(result.version).toBe("1.2.0");
  });

  it("throws for non-existent path", async () => {
    const nonExistent = join(tempDir, "nope");
    await expect(validateLinkSource(nonExistent)).rejects.toThrow(
      "Path does not exist",
    );
  });

  it("throws for path that is not a directory", async () => {
    const filePath = join(tempDir, "file.txt");
    await writeFile(filePath, "hello");
    await expect(validateLinkSource(filePath)).rejects.toThrow(
      "Path is not a directory",
    );
  });

  it("throws when no SKILL.md found", async () => {
    const emptyDir = join(tempDir, "empty");
    await mkdir(emptyDir);
    await expect(validateLinkSource(emptyDir)).rejects.toThrow(
      "No SKILL.md found",
    );
  });

  it("throws when SKILL.md has no name in frontmatter", async () => {
    const skillDir = join(tempDir, "bad-skill");
    await mkdir(skillDir);
    await writeFile(
      join(skillDir, "SKILL.md"),
      `---
version: 1.0.0
---
Body content.
`,
    );
    await expect(validateLinkSource(skillDir)).rejects.toThrow("missing");
  });

  it("defaults version to 0.0.0 when missing", async () => {
    const skillDir = join(tempDir, "no-version");
    await mkdir(skillDir);
    await writeFile(
      join(skillDir, "SKILL.md"),
      `---
name: no-version
---
Body content.
`,
    );
    const result = await validateLinkSource(skillDir);
    expect(result.version).toBe("0.0.0");
  });

  it("follows symlinks to a directory (issue #261)", async () => {
    // Real skill dir + symlink that points at it. Earlier `lstat` would see
    // the symlink as not-a-directory and throw, breaking re-linking.
    const realDir = join(tempDir, "real-skill");
    await mkdir(realDir);
    await writeFile(
      join(realDir, "SKILL.md"),
      `---
name: real-skill
version: 1.0.0
---
Body.
`,
    );
    const linkPath = join(tempDir, "linked-skill");
    await createDirSymlink(realDir, linkPath);
    const result = await validateLinkSource(linkPath);
    expect(result.name).toBe("real-skill");
  });
});

describe("createLink", () => {
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "linker-test-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("creates a symlink at target", async () => {
    const source = join(tempDir, "source");
    const targetDir = join(tempDir, "target");
    await mkdir(source);
    await mkdir(targetDir);

    await createLink(source, targetDir, "my-skill", false);

    const linkPath = join(targetDir, "my-skill");
    const stats = await lstat(linkPath);
    expect(stats.isSymbolicLink()).toBe(true);
    const target = await readlink(linkPath);
    expect(target).toBe(source);
  });

  it("throws when target exists and force is false", async () => {
    const source = join(tempDir, "source");
    const targetDir = join(tempDir, "target");
    const existing = join(targetDir, "my-skill");
    await mkdir(source);
    await mkdir(targetDir);
    await mkdir(existing);

    await expect(
      createLink(source, targetDir, "my-skill", false),
    ).rejects.toThrow("Target already exists");
  });

  it("overwrites when force is true", async () => {
    const source = join(tempDir, "source");
    const targetDir = join(tempDir, "target");
    const existing = join(targetDir, "my-skill");
    await mkdir(source);
    await mkdir(targetDir);
    await mkdir(existing);

    await createLink(source, targetDir, "my-skill", true);

    const stats = await lstat(join(targetDir, "my-skill"));
    expect(stats.isSymbolicLink()).toBe(true);
  });
});

describe.skipIf(process.platform === "win32")(
  "createLink never removes the source (#1021)",
  () => {
    let base: string;
    beforeEach(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "linker-1021-")));
      await mkdir(join(base, "R", "skills", "w4"), { recursive: true });
      await writeFile(join(base, "R", "skills", "w4", "notes.md"), "notes\n");
    });
    afterEach(async () => {
      await rm(base, { recursive: true, force: true });
    });

    it("refuses a target whose provider folder links to the source, with or without force", async () => {
      const source = join(base, "R", "skills", "w4");
      await symlink(join(base, "R", "skills"), join(base, "provider"));
      for (const force of [true, false]) {
        await expect(
          createLink(source, join(base, "provider"), "w4", force),
        ).rejects.toThrow(
          /is the source .* itself.*Nothing was removed or linked/s,
        );
      }
      expect((await lstat(source)).isDirectory()).toBe(true);
      expect(await readlink(join(base, "provider"))).toBe(
        join(base, "R", "skills"),
      );
    });

    it("refuses a target that holds the source", async () => {
      const source = join(base, "R", "skills", "w4");
      await symlink(base, join(base, "provider"));
      await expect(
        createLink(source, join(base, "provider"), "R", true),
      ).rejects.toThrow(/holds the source/);
      expect((await lstat(source)).isDirectory()).toBe(true);
    });

    it("refuses to replace a link the source is reached through", async () => {
      const real = join(base, "R", "skills", "w4");
      await mkdir(join(base, "provider"));
      await symlink(real, join(base, "provider", "w4"));
      await expect(
        createLink(
          join(base, "provider", "w4"),
          join(base, "provider"),
          "w4",
          true,
        ),
      ).rejects.toThrow(/reached through/);
      expect(await readlink(join(base, "provider", "w4"))).toBe(real);
    });

    it("replaces an existing link to the source when force is set", async () => {
      const real = join(base, "R", "skills", "w4");
      await mkdir(join(base, "provider"));
      await symlink(join(base, "old"), join(base, "provider", "w4"));
      // A dangling link is an existing entry too: it is unlinked, not skipped.
      await createLink(real, join(base, "provider"), "w4", true);
      expect(await readlink(join(base, "provider", "w4"))).toBe(real);
      await createLink(real, join(base, "provider"), "w4", true);
      expect(await readlink(join(base, "provider", "w4"))).toBe(real);
    });
  },
);

describe("createLinkSafely", () => {
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "linker-test-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("creates a symlink at target", async () => {
    const source = join(tempDir, "source");
    const targetDir = join(tempDir, "target");
    await mkdir(source);
    await mkdir(targetDir);

    await createLinkSafely(source, targetDir, "my-skill", false);

    const linkPath = join(targetDir, "my-skill");
    const stats = await lstat(linkPath);
    expect(stats.isSymbolicLink()).toBe(true);
    expect(await readlink(linkPath)).toBe(source);
  });

  it("throws when the target exists and force is false", async () => {
    const source = join(tempDir, "source");
    const targetDir = join(tempDir, "target");
    await mkdir(source);
    await mkdir(targetDir);
    await createLinkSafely(source, targetDir, "my-skill", false);

    await expect(
      createLinkSafely(source, targetDir, "my-skill", false),
    ).rejects.toThrow("Target already exists");
  });

  it("replaces an existing symlink when force is true", async () => {
    const source = join(tempDir, "source");
    const other = join(tempDir, "other");
    const targetDir = join(tempDir, "target");
    await mkdir(source);
    await mkdir(other);
    await mkdir(targetDir);
    await createLinkSafely(other, targetDir, "my-skill", false);

    await createLinkSafely(source, targetDir, "my-skill", true);

    const linkPath = join(targetDir, "my-skill");
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);
    expect(await readlink(linkPath)).toBe(source);
  });

  it("refuses to overwrite a real directory and keeps its contents", async () => {
    const source = join(tempDir, "source");
    const targetDir = join(tempDir, "target");
    const existing = join(targetDir, "my-skill");
    await mkdir(source);
    await mkdir(targetDir);
    await mkdir(existing);
    await writeFile(join(existing, "keep.txt"), "precious");

    await expect(
      createLinkSafely(source, targetDir, "my-skill", true),
    ).rejects.toThrow("Refusing to overwrite non-symlink target");

    // The directory and its contents must survive untouched.
    expect((await lstat(existing)).isDirectory()).toBe(true);
    expect(await readFile(join(existing, "keep.txt"), "utf-8")).toBe(
      "precious",
    );
  });

  it("refuses to overwrite a real file and keeps its contents", async () => {
    const source = join(tempDir, "source");
    const targetDir = join(tempDir, "target");
    await mkdir(source);
    await mkdir(targetDir);
    await writeFile(join(targetDir, "my-skill"), "precious");

    await expect(
      createLinkSafely(source, targetDir, "my-skill", true),
    ).rejects.toThrow("Refusing to overwrite non-symlink target");

    expect(await readFile(join(targetDir, "my-skill"), "utf-8")).toBe(
      "precious",
    );
  });

  it.skipIf(process.platform === "win32")(
    "replaces a dangling symlink when force is true",
    async () => {
      const source = join(tempDir, "source");
      const targetDir = join(tempDir, "target");
      await mkdir(source);
      await mkdir(targetDir);
      const linkPath = join(targetDir, "my-skill");
      await symlink(join(tempDir, "gone"), linkPath);

      await createLinkSafely(source, targetDir, "my-skill", true);

      expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);
      expect(await readlink(linkPath)).toBe(source);
    },
  );

  it.skipIf(process.platform === "win32")(
    "reports a dangling symlink as an existing target without force",
    async () => {
      const source = join(tempDir, "source");
      const targetDir = join(tempDir, "target");
      await mkdir(source);
      await mkdir(targetDir);
      await symlink(join(tempDir, "gone"), join(targetDir, "my-skill"));

      await expect(
        createLinkSafely(source, targetDir, "my-skill", false),
      ).rejects.toThrow("Target already exists");
    },
  );

  it.skipIf(process.platform === "win32")(
    "refuses to replace a link the source is reached through (#1021)",
    async () => {
      const real = join(tempDir, "real-skill");
      const targetDir = join(tempDir, "provider");
      await mkdir(real);
      await mkdir(targetDir);
      await symlink(real, join(targetDir, "my-skill"));

      await expect(
        createLinkSafely(
          join(targetDir, "my-skill"),
          targetDir,
          "my-skill",
          true,
        ),
      ).rejects.toThrow(/reached through/);
      expect(await readlink(join(targetDir, "my-skill"))).toBe(real);
    },
  );

  it.skipIf(process.platform === "win32")(
    "refuses a target whose provider folder links to the source (#1021)",
    async () => {
      const skillsRoot = join(tempDir, "repo", "skills");
      const source = join(skillsRoot, "my-skill");
      await mkdir(source, { recursive: true });
      await writeFile(join(source, "notes.md"), "keep\n");
      const providerDir = join(tempDir, "provider");
      await symlink(skillsRoot, providerDir);

      await expect(
        createLinkSafely(source, providerDir, "my-skill", true),
      ).rejects.toThrow(/is the source .* itself/s);
      expect((await lstat(source)).isDirectory()).toBe(true);
    },
  );
});

describe("discoverLinkableSkills", () => {
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "linker-test-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("discovers skills in immediate subdirectories", async () => {
    const skillA = join(tempDir, "skill-a");
    const skillB = join(tempDir, "skill-b");
    await mkdir(skillA);
    await mkdir(skillB);
    await writeFile(
      join(skillA, "SKILL.md"),
      `---\nname: skill-a\nversion: 1.0.0\n---\nSkill A body.\n`,
    );
    await writeFile(
      join(skillB, "SKILL.md"),
      `---\nname: skill-b\nversion: 2.0.0\n---\nSkill B body.\n`,
    );

    const skills = await discoverLinkableSkills(tempDir);
    expect(skills.length).toBe(2);
    expect(skills.map((s) => s.name).sort()).toEqual(["skill-a", "skill-b"]);
    expect(skills.find((s) => s.name === "skill-a")?.version).toBe("1.0.0");
    expect(skills.find((s) => s.name === "skill-b")?.version).toBe("2.0.0");
  });

  it("returns empty array when no subdirectories have SKILL.md", async () => {
    const emptyDir = join(tempDir, "empty");
    await mkdir(emptyDir);

    const skills = await discoverLinkableSkills(tempDir);
    expect(skills.length).toBe(0);
  });

  it("skips hidden directories", async () => {
    const hidden = join(tempDir, ".hidden-skill");
    await mkdir(hidden);
    await writeFile(
      join(hidden, "SKILL.md"),
      `---\nname: hidden\nversion: 1.0.0\n---\nHidden.\n`,
    );

    const skills = await discoverLinkableSkills(tempDir);
    expect(skills.length).toBe(0);
  });

  it("skips node_modules", async () => {
    const nm = join(tempDir, "node_modules");
    await mkdir(nm);
    await writeFile(
      join(nm, "SKILL.md"),
      `---\nname: nm-skill\nversion: 1.0.0\n---\nBody.\n`,
    );

    const skills = await discoverLinkableSkills(tempDir);
    expect(skills.length).toBe(0);
  });

  it("skips subdirectories without valid name in frontmatter", async () => {
    const bad = join(tempDir, "bad-skill");
    await mkdir(bad);
    await writeFile(
      join(bad, "SKILL.md"),
      `---\nversion: 1.0.0\n---\nNo name.\n`,
    );

    const skills = await discoverLinkableSkills(tempDir);
    expect(skills.length).toBe(0);
  });

  it("skips files (non-directories)", async () => {
    await writeFile(join(tempDir, "not-a-dir.txt"), "hello");
    const valid = join(tempDir, "valid");
    await mkdir(valid);
    await writeFile(
      join(valid, "SKILL.md"),
      `---\nname: valid\nversion: 1.0.0\n---\nValid.\n`,
    );

    const skills = await discoverLinkableSkills(tempDir);
    expect(skills.length).toBe(1);
    expect(skills[0].name).toBe("valid");
  });

  it("throws for non-existent path", async () => {
    const nonExistent = join(tempDir, "nope");
    await expect(discoverLinkableSkills(nonExistent)).rejects.toThrow(
      "Path does not exist",
    );
  });

  it("throws for path that is not a directory", async () => {
    const filePath = join(tempDir, "file.txt");
    await writeFile(filePath, "hello");
    await expect(discoverLinkableSkills(filePath)).rejects.toThrow(
      "Path is not a directory",
    );
  });

  it("follows symlinks to a directory (issue #261)", async () => {
    const realDir = join(tempDir, "real");
    const child = join(realDir, "skill-c");
    await mkdir(child, { recursive: true });
    await writeFile(
      join(child, "SKILL.md"),
      `---\nname: skill-c\nversion: 1.0.0\n---\nBody.\n`,
    );
    const linkedDir = join(tempDir, "linked");
    await createDirSymlink(realDir, linkedDir);
    const skills = await discoverLinkableSkills(linkedDir);
    expect(skills.length).toBe(1);
    expect(skills[0].name).toBe("skill-c");
  });

  it("includes dirName in results", async () => {
    const skillDir = join(tempDir, "my-dir-name");
    await mkdir(skillDir);
    await writeFile(
      join(skillDir, "SKILL.md"),
      `---\nname: custom-name\nversion: 1.0.0\n---\nBody.\n`,
    );

    const skills = await discoverLinkableSkills(tempDir);
    expect(skills.length).toBe(1);
    expect(skills[0].dirName).toBe("my-dir-name");
    expect(skills[0].name).toBe("custom-name");
  });

  it("returns sorted results by name", async () => {
    const dirs = ["zeta", "alpha", "mid"];
    for (const d of dirs) {
      await mkdir(join(tempDir, d));
      await writeFile(
        join(tempDir, d, "SKILL.md"),
        `---\nname: ${d}\nversion: 1.0.0\n---\n${d} body.\n`,
      );
    }

    const skills = await discoverLinkableSkills(tempDir);
    expect(skills.map((s) => s.name)).toEqual(["alpha", "mid", "zeta"]);
  });
});
