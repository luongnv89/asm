import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { join } from "path";
import {
  access,
  chmod,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "fs/promises";
import {
  loadLibrarySkills,
  listLibrarySkillsForScan,
  partitionLibrarySkills,
  type LibrarySkill,
} from "./library-skills";
import {
  LibraryLockCorruptError,
  listLibrarySkills,
  writeLibraryLock,
  emptyLibraryLock,
} from "./library-core";
import {
  getLibraryDir,
  getLibraryLockPath,
  getLibrarySkillsDir,
} from "./config";

const POSIX = process.platform !== "win32";
/** Root ignores mode bits, and Windows has no chmod. */
const CAN_CHMOD = POSIX && process.getuid?.() !== 0;

/**
 * Library skills are invisible to `scanAllSkills`, so `asm tag add` and the
 * tag inventory need their own loader. These tests pin the loader contract:
 * frontmatter tags are read, the canonical path is the tag key, and missing
 * library directories are skipped.
 */

async function writeLibrarySkill(
  dirName: string,
  frontmatter: string,
): Promise<string> {
  const dir = join(getLibrarySkillsDir(), dirName);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), `---\n${frontmatter}\n---\nBody\n`);
  return dir;
}

function lockEntry(dirName: string, libraryPath: string) {
  return {
    name: dirName,
    version: "1.0.0",
    source: "local",
    sourceType: "local" as const,
    commitHash: "abc123",
    ref: null,
    skillPath: libraryPath,
    libraryPath,
    installedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("loadLibrarySkills", () => {
  beforeEach(async () => {
    await rm(getLibrarySkillsDir(), { recursive: true, force: true });
    await writeLibraryLock(emptyLibraryLock());
  });

  afterEach(async () => {
    await rm(getLibrarySkillsDir(), { recursive: true, force: true });
    await rm(getLibraryLockPath(), { force: true });
  });

  test("returns library skills with frontmatter tags and canonical realPath", async () => {
    const dir = await writeLibrarySkill(
      "tagged-lib",
      "name: tagged-lib\ndescription: Library fixture\ntags: [cli, testing]\nversion: 2.1.0",
    );
    const lock = emptyLibraryLock();
    lock.skills["tagged-lib"] = lockEntry("tagged-lib", dir);
    await writeLibraryLock(lock);

    const skills = await loadLibrarySkills();
    expect(skills).toHaveLength(1);
    expect(skills[0].name).toBe("tagged-lib");
    expect(skills[0].description).toBe("Library fixture");
    expect(skills[0].tags).toEqual(["cli", "testing"]);
    expect(skills[0].version).toBe("2.1.0");
    expect(skills[0].provider).toBe("library");
    expect(skills[0].location).toBe("library");
    expect(skills[0].dirName).toBe("tagged-lib");
    // realPath is canonicalized (on macOS the temp dir is a symlink), so an
    // activated copy of this skill shares one tag record with the library row.
    expect(skills[0].realPath).toBe(await realpath(dir));
    expect(skills[0].path).toBe(dir);
  });

  test("skips library entries whose directory is gone", async () => {
    const dir = await writeLibrarySkill(
      "present-lib",
      "name: present-lib\ndescription: Present",
    );
    const lock = emptyLibraryLock();
    lock.skills["present-lib"] = lockEntry("present-lib", dir);
    lock.skills["gone-lib"] = lockEntry(
      "gone-lib",
      join(getLibrarySkillsDir(), "gone-lib"),
    );
    await writeLibraryLock(lock);

    const skills = await loadLibrarySkills();
    expect(skills.map((s) => s.dirName)).toEqual(["present-lib"]);
  });

  test("returns an empty list when the library is empty", async () => {
    expect(await loadLibrarySkills()).toEqual([]);
  });

  test("keeps a row when SKILL.md exists but cannot be read", async () => {
    const dir = join(getLibrarySkillsDir(), "unreadable-lib");
    // A directory named SKILL.md passes the loader's existence check but makes
    // readFile throw EISDIR — the row must survive on lock metadata alone.
    await mkdir(join(dir, "SKILL.md"), { recursive: true });
    const lock = emptyLibraryLock();
    lock.skills["unreadable-lib"] = lockEntry("unreadable-lib", dir);
    await writeLibraryLock(lock);

    const skills = await loadLibrarySkills();
    expect(skills).toHaveLength(1);
    expect(skills[0].name).toBe("unreadable-lib"); // lock name fallback
    expect(skills[0].version).toBe("1.0.0"); // lock version fallback
    expect(skills[0].tags).toEqual([]);
  });

  test("keys a symlinked library copy by its canonical directory", async () => {
    // CI runs on Linux, where tmpdir() is not a symlink — use an explicit
    // symlink so the realpath() contract is exercised on every platform.
    const realDir = await writeLibrarySkill(
      "symlink-real",
      "name: symlink-real\ndescription: Symlinked library copy\ntags: [linked]",
    );
    const aliasPath = join(getLibrarySkillsDir(), "symlink-alias");
    await symlink(realDir, aliasPath, "dir");

    const lock = emptyLibraryLock();
    // The lock records the alias; the loader must resolve it.
    lock.skills["symlink-alias"] = lockEntry("symlink-alias", aliasPath);
    await writeLibraryLock(lock);

    const skills = await loadLibrarySkills();
    expect(skills).toHaveLength(1);
    // An activated copy resolves to this same canonical path, which is what
    // makes the activated skill and its library copy one tag record.
    expect(skills[0].realPath).toBe(await realpath(realDir));
    expect(skills[0].realPath).not.toBe(aliasPath);
    expect(skills[0].path).toBe(aliasPath);
  });
});

/**
 * A broken lock must be reportable, never fatal: `tag add/remove/list` and
 * `library list` read the lock without the legacy `.bak` recovery, skip what
 * it cannot use, and print at most one warning (through their caller).
 */
describe("defensive lock handling", () => {
  const backupPath = () => `${getLibraryLockPath()}.bak`;

  /** Raw bytes, not through `writeLibraryLock` (which validates the shape). */
  async function writeRawLock(content: string): Promise<void> {
    await mkdir(getLibraryDir(), { recursive: true });
    await writeFile(getLibraryLockPath(), content);
  }

  async function backupExists(): Promise<boolean> {
    try {
      await access(backupPath());
      return true;
    } catch {
      return false;
    }
  }

  /** Outside the library's skills directory, held open as a read sentinel. */
  async function writeOutsideSkill(dirName: string): Promise<string> {
    const dir = join(getLibraryDir(), "outside", dirName);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "SKILL.md"),
      "---\nname: LEAKED-OUTSIDE\ndescription: NEVER-READ-SENTINEL\ntags: [escaped]\n---\nBody\n",
    );
    return dir;
  }

  beforeEach(async () => {
    await rm(getLibrarySkillsDir(), { recursive: true, force: true });
    await rm(getLibraryLockPath(), { force: true });
    await rm(backupPath(), { force: true });
    await writeLibraryLock(emptyLibraryLock());
  });

  afterEach(async () => {
    await rm(getLibrarySkillsDir(), { recursive: true, force: true });
    await rm(join(getLibraryDir(), "outside"), {
      recursive: true,
      force: true,
    });
    await rm(getLibraryLockPath(), { force: true });
    await rm(backupPath(), { force: true });
  });

  test("a corrupt lock is a catchable error, not a crash or a backup", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await writeRawLock("{ this is not json");

      const err = await listLibrarySkillsForScan().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LibraryLockCorruptError);
      expect((err as LibraryLockCorruptError).name).toBe(
        "LibraryLockCorruptError",
      );
      expect((err as LibraryLockCorruptError).path).toBe(getLibraryLockPath());
      expect((err as LibraryLockCorruptError).reason).toBe("invalid JSON");
      expect((err as Error).message).toContain("is corrupt");
      // Read-only paths must never write the legacy `.bak`; the caller owns
      // the single stderr warning.
      await expect(backupExists()).resolves.toBe(false);
      expect(await readFile(getLibraryLockPath(), "utf-8")).toBe(
        "{ this is not json",
      );
      expect(stderr).not.toHaveBeenCalled();
    } finally {
      stderr.mockRestore();
    }
  });

  test("an unsupported lock schema is a catchable error too", async () => {
    const cases = [
      JSON.stringify({ version: 2, skills: {} }),
      JSON.stringify({ version: 1, skills: null }),
      JSON.stringify([{ version: 1 }]),
    ];
    for (const raw of cases) {
      await writeRawLock(raw);
      const err = await listLibrarySkillsForScan().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LibraryLockCorruptError);
      expect((err as LibraryLockCorruptError).reason).toContain(
        "invalid schema",
      );
      await expect(backupExists()).resolves.toBe(false);
    }
  });

  test("malformed entries are skipped and reported once, never per entry", async () => {
    const dir = await writeLibrarySkill(
      "good-lib",
      "name: good-lib\ndescription: Good",
    );
    // Every shape a hand-edited or truncated lock can produce.
    await writeRawLock(
      JSON.stringify({
        version: 1,
        skills: {
          a: null,
          b: "not an entry",
          c: [],
          d: { name: 7, libraryPath: dir },
          e: { name: "no-path" },
          f: { name: "empty-path", libraryPath: "" },
          good: lockEntry("good-lib", dir),
        },
      }),
    );

    const onMalformed = vi.fn();
    const rows = await listLibrarySkillsForScan(onMalformed);
    // `dirName` is the lock key, exactly as the legacy listing reported it.
    expect(rows.map((row) => row.dirName)).toEqual(["good"]);
    expect(rows[0].missing).toBe(false);
    expect(onMalformed).toHaveBeenCalledTimes(1);
    await expect(backupExists()).resolves.toBe(false);

    // The default loader tolerates the same lock; the valid row still loads.
    const skills = await loadLibrarySkills();
    expect(skills.map((skill) => skill.name)).toEqual(["good-lib"]);
  });

  test("the legacy listing still skips malformed entries instead of crashing", async () => {
    // `get`/`activate` keep the legacy backup-recovery reader, but a null
    // entry used to crash its sort; both readers must survive it.
    const dir = await writeLibrarySkill("legacy-lib", "name: legacy-lib");
    await writeRawLock(
      JSON.stringify({
        version: 1,
        skills: {
          a: null,
          b: { name: 1 },
          legacy: lockEntry("legacy-lib", dir),
        },
      }),
    );
    const rows = await listLibrarySkills();
    expect(rows.map((row) => row.name)).toEqual(["legacy-lib"]);
  });

  test("the legacy reader still backs up a corrupt lock", async () => {
    // Deliberate: the recovery path is unchanged for non-read-only callers.
    await writeRawLock("{ not json");
    expect(await listLibrarySkills()).toEqual([]);
    await expect(backupExists()).resolves.toBe(true);
  });

  test.skipIf(!CAN_CHMOD)(
    "an unreadable lock rejects with its filesystem error unchanged",
    async () => {
      await writeRawLock(JSON.stringify(emptyLibraryLock()));
      await chmod(getLibraryLockPath(), 0o000);
      try {
        const err = await listLibrarySkillsForScan().catch((e: unknown) => e);
        expect((err as NodeJS.ErrnoException).code).toBe("EACCES");
        expect(err).not.toBeInstanceOf(LibraryLockCorruptError);
        await expect(backupExists()).resolves.toBe(false);
      } finally {
        await chmod(getLibraryLockPath(), 0o644);
      }
    },
  );

  test("a lock row outside the library is missing and never read", async () => {
    const outside = await writeOutsideSkill("evil");
    await writeRawLock(
      JSON.stringify({
        version: 1,
        skills: { evil: lockEntry("evil", outside) },
      }),
    );

    const rows = await listLibrarySkillsForScan();
    // Legacy status is preserved (`missing`) without probing the marker, and
    // no row carries anything read from outside the library.
    expect(rows).toHaveLength(1);
    expect(rows[0].missing).toBe(true);
    expect(JSON.stringify(rows)).not.toContain("LEAKED-OUTSIDE");
    expect(JSON.stringify(rows)).not.toContain("NEVER-READ-SENTINEL");

    expect(await loadLibrarySkills(rows)).toEqual([]);
  });

  test("a lock row that escapes through a symlink is missing and never read", async () => {
    const outside = await writeOutsideSkill("evil-real");
    const alias = join(getLibrarySkillsDir(), "escape-alias");
    await mkdir(getLibrarySkillsDir(), { recursive: true });
    await symlink(outside, alias, "dir");
    await writeRawLock(
      JSON.stringify({
        version: 1,
        skills: { escape: lockEntry("escape", alias) },
      }),
    );

    const rows = await listLibrarySkillsForScan();
    expect(rows[0].missing).toBe(true);
    expect(JSON.stringify(rows)).not.toContain("LEAKED-OUTSIDE");

    // Even if the row is handed over as present, the loader re-checks.
    expect(await loadLibrarySkills([{ ...rows[0], missing: false }])).toEqual(
      [],
    );
  });

  test("loadLibrarySkills(entries) never re-reads the lock", async () => {
    const dir = await writeLibrarySkill(
      "from-rows",
      "name: from-rows\ndescription: From rows\ntags: [rows]",
    );
    const lock = emptyLibraryLock();
    lock.skills["from-rows"] = lockEntry("from-rows", dir);
    await writeLibraryLock(lock);

    const rows = await listLibrarySkillsForScan();
    // Fault the lock after the single read; a second read would throw.
    await writeRawLock("{ this is not json");

    const skills = await loadLibrarySkills(rows);
    expect(skills.map((skill) => skill.name)).toEqual(["from-rows"]);
    expect(skills[0].tags).toEqual(["rows"]);
  });

  test("missing rows are listed but not loaded", async () => {
    const dir = await writeLibrarySkill("here-lib", "name: here-lib");
    const lock = emptyLibraryLock();
    lock.skills["here-lib"] = lockEntry("here-lib", dir);
    lock.skills["gone-lib"] = lockEntry(
      "gone-lib",
      join(getLibrarySkillsDir(), "gone-lib"),
    );
    await writeLibraryLock(lock);

    const rows = await listLibrarySkillsForScan();
    expect(rows.map((row) => [row.dirName, row.missing])).toEqual([
      ["gone-lib", true],
      ["here-lib", false],
    ]);
    const skills = await loadLibrarySkills(rows);
    expect(skills.map((skill) => skill.dirName)).toEqual(["here-lib"]);
  });

  test("rows keep the lock's stable name order", async () => {
    const lock = emptyLibraryLock();
    for (const name of ["zebra", "alpha", "mike"]) {
      lock.skills[name] = lockEntry(
        name,
        await writeLibrarySkill(name, `name: ${name}`),
      );
    }
    await writeLibraryLock(lock);
    const rows = await listLibrarySkillsForScan();
    expect(rows.map((row) => row.name)).toEqual(["alpha", "mike", "zebra"]);
  });

  test("reads and caches the scanner metadata fields", async () => {
    const dir = await writeLibrarySkill(
      "fields-lib",
      [
        "name: fields-lib",
        "description: Field fixture",
        "version: 3.0.0",
        "allowed-tools: Read Bash",
        "disable-model-invocation: true",
        "user-invocable: false",
        "effort: high",
        "dependencies: [dep-one]",
        "license: MIT",
        "compatibility: claude",
        "metadata:",
        "  creator: Alice",
        "tags: [fields]",
      ].join("\n"),
    );
    const lock = emptyLibraryLock();
    lock.skills["fields-lib"] = lockEntry("fields-lib", dir);
    await writeLibraryLock(lock);

    const [skill] = await loadLibrarySkills();
    expect(skill.name).toBe("fields-lib");
    expect(skill.version).toBe("3.0.0");
    expect(skill.description).toBe("Field fixture");
    expect(skill.allowedTools).toEqual(["Read", "Bash"]);
    expect(skill.modelInvocable).toBe(false);
    expect(skill.userInvocable).toBe(false);
    expect(skill.effort).toBe("high");
    expect(skill.dependencies).toEqual(["dep-one"]);
    expect(skill.license).toBe("MIT");
    expect(skill.compatibility).toBe("claude");
    expect(skill.creator).toBe("Alice");
    expect(skill.tags).toEqual(["fields"]);

    // Cached exactly like a scanned row: health/#769 reuses it, and JSON
    // output must not leak it.
    expect(skill.tokenCount).toBeGreaterThan(0);
    expect(skill._skillMdContent).toContain("Field fixture");
    expect(Object.keys(skill)).not.toContain("_skillMdContent");
    expect(JSON.stringify(skill)).not.toContain("_skillMdContent");
  });

  test("invalid metadata keeps the row on lock metadata", async () => {
    const dir = await writeLibrarySkill(
      "bad-meta",
      // The parser rejects a nested mapping under `dependencies`; the legacy
      // loader caught it and kept the row. Same row, same blank fields.
      "name: bad-meta\ndependencies:\n  nested: nope",
    );
    const lock = emptyLibraryLock();
    lock.skills["bad-meta"] = lockEntry("bad-meta", dir);
    await writeLibraryLock(lock);

    const [skill] = await loadLibrarySkills();
    expect(skill.name).toBe("bad-meta");
    expect(skill.version).toBe("1.0.0");
    expect(skill.description).toBe("");
    expect(skill.tags).toEqual([]);
    // The file itself was read safely, so its text is still cached: health
    // reports the real `invalid-yaml` warning without reopening the marker.
    expect(skill._skillMdContent).toContain("nested: nope");
    expect(skill.tokenCount).toBeGreaterThan(0);
  });

  test("a partial lock row with a malformed version still builds a usable skill", async () => {
    // Only name and libraryPath are guaranteed: `version` can be absent, a
    // number or an object. Every consumer treats it as a string, so it must
    // become the scanner's default rather than `undefined`/`[object Object]`.
    const [absent, object, spacer] = await Promise.all([
      writeLibrarySkill("absent-version", "name: absent-version"),
      writeLibrarySkill("object-version", "name: object-version"),
      writeLibrarySkill("spacer-version", "name: spacer-version"),
    ]);
    const lock = emptyLibraryLock();
    lock.skills["absent-version"] = {
      ...lockEntry("absent-version", absent),
      version: undefined as unknown as string,
    };
    lock.skills["object-version"] = {
      ...lockEntry("object-version", object),
      version: { major: 1 } as unknown as string,
    };
    lock.skills["spacer-version"] = {
      ...lockEntry("spacer-version", spacer),
      version: "   ",
    };
    await writeLibraryLock(lock);

    const skills = await loadLibrarySkills();
    expect(skills.map((skill) => skill.name)).toEqual([
      "absent-version",
      "object-version",
      "spacer-version",
    ]);
    for (const skill of skills) {
      expect(typeof skill.version).toBe("string");
      expect(skill.version).toBe("0.0.0");
      // The marker itself is readable, so it is cached as usual.
      expect(skill._skillMdContent).toContain("Body");
    }
  });

  test.skipIf(!POSIX)(
    "a SKILL.md link out of the folder is a warning row, never content",
    async () => {
      const dir = join(getLibrarySkillsDir(), "linked-lib");
      await mkdir(dir, { recursive: true });
      const outsideFile = join(getLibraryDir(), "outside", "secret.md");
      await mkdir(join(getLibraryDir(), "outside"), { recursive: true });
      await writeFile(
        outsideFile,
        "---\nname: LEAKED-LINK\ndescription: NEVER-READ-SENTINEL\n---\nBody\n",
      );
      await symlink(outsideFile, join(dir, "SKILL.md"));

      const lock = emptyLibraryLock();
      lock.skills["linked-lib"] = lockEntry("linked-lib", dir);
      await writeLibraryLock(lock);

      const [skill] = await loadLibrarySkills();
      expect(skill.name).toBe("linked-lib"); // lock name, not the target's
      expect(skill.version).toBe("1.0.0");
      expect(skill.tags).toEqual([]);
      expect(skill.warnings?.map((warning) => warning.category)).toEqual([
        "skill-md-outside-folder",
      ]);
      expect(skill.warnings?.[0].message).toContain("NOT read");
      expect(JSON.stringify(skill)).not.toContain("LEAKED-LINK");
      expect(JSON.stringify(skill)).not.toContain("NEVER-READ-SENTINEL");
      expect(skill._skillMdContent).toBeUndefined();
    },
  );

  test.skipIf(!POSIX)("an in-folder SKILL.md link is still read", async () => {
    const dir = join(getLibrarySkillsDir(), "inner-link-lib");
    await mkdir(join(dir, "docs"), { recursive: true });
    await writeFile(
      join(dir, "docs", "real.md"),
      "---\nname: inner-link-lib\ndescription: Inner link\ntags: [inner]\n---\nBody\n",
    );
    await symlink(join("docs", "real.md"), join(dir, "SKILL.md"));

    const lock = emptyLibraryLock();
    lock.skills["inner-link-lib"] = lockEntry("inner-link-lib", dir);
    await writeLibraryLock(lock);

    const [skill] = await loadLibrarySkills();
    expect(skill.name).toBe("inner-link-lib");
    expect(skill.description).toBe("Inner link");
    expect(skill.tags).toEqual(["inner"]);
    expect(skill._skillMdContent).toContain("Inner link");
    expect(skill.warnings).toBeUndefined();
  });
});

describe("partitionLibrarySkills", () => {
  const make = (realPath: string): LibrarySkill =>
    ({
      realPath,
      dirName: realPath,
      name: realPath,
      path: realPath,
      originalPath: realPath,
      location: "library",
      scope: "global",
      provider: "library",
      providerLabel: "Library",
      isSymlink: false,
      symlinkTarget: null,
      description: "",
      creator: "",
      license: "",
      compatibility: "",
      allowedTools: [],
      version: "1.0.0",
    }) as LibrarySkill;

  test("separates library-only skills from already-scanned ones", () => {
    const scanned = make("/skills/scanned");
    const only = make("/skills/only");
    const { libraryOnly, alreadyScanned } = partitionLibrarySkills(
      [scanned, only],
      new Set(["/skills/scanned"]),
    );
    expect(alreadyScanned.map((s) => s.realPath)).toEqual(["/skills/scanned"]);
    expect(libraryOnly.map((s) => s.realPath)).toEqual(["/skills/only"]);
  });

  test("treats every skill as library-only when nothing is scanned", () => {
    const { libraryOnly, alreadyScanned } = partitionLibrarySkills(
      [make("/skills/a"), make("/skills/b")],
      new Set(),
    );
    expect(libraryOnly).toHaveLength(2);
    expect(alreadyScanned).toHaveLength(0);
  });
});
