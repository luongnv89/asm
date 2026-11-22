import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { join } from "path";
import {
  access,
  chmod,
  mkdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "fs/promises";
import { getLibraryLockPath } from "./config";
import { runCLI } from "./cli-test-harness";
import { loadLibraryRoster } from "./commands/library";
import * as librarySkills from "./library-skills";
import type { LibrarySkillInfo } from "./library";
import type { LibraryLockFile, LibrarySkillEntry } from "./utils/types";

// `asm library list` tag coverage (PR1 of the tag-library feature):
//   - `--tag` filters by AND over the EFFECTIVE tags — frontmatter tags plus
//     the skill-tags.json overlay, keyed by the canonical library path;
//   - `--json` rows gain a `tags` array (existing fields unchanged);
//   - the human table keeps its five columns, matching `asm list`.
// ─── CLI integration: library skill tags ────────────────────────────────────

const configDir = () => process.env.ASM_CONFIG_DIR!;
const libraryDir = () => join(configDir(), "library");
const skillsDir = () => join(libraryDir(), "skills");

type LibraryRowJson = LibrarySkillInfo & { tags: string[] };

interface FixtureSkill {
  dirName: string;
  /** Frontmatter tags; omitted means the SKILL.md has no tags line. */
  tags?: string[];
  /** false plants a lock entry whose library copy is gone (`missing`). */
  onDisk?: boolean;
}

async function setupLibrary(skills: FixtureSkill[]): Promise<void> {
  const lock: LibraryLockFile = { version: 1, skills: {} };

  for (const skill of skills) {
    const libraryPath = join(skillsDir(), skill.dirName);
    lock.skills[skill.dirName] = {
      name: skill.dirName,
      version: "1.0.0",
      source: `local:${libraryPath}`,
      commitHash: "deadbeef",
      ref: null,
      skillPath: `skills/${skill.dirName}`,
      libraryPath,
      installedAt: "2026-01-01T00:00:00.000Z",
      sourceType: "local",
    } satisfies LibrarySkillEntry;

    if (skill.onDisk !== false) {
      await mkdir(libraryPath, { recursive: true });
      const tags = skill.tags ? `tags: [${skill.tags.join(", ")}]\n` : "";
      await writeFile(
        join(libraryPath, "SKILL.md"),
        `---\nname: ${skill.dirName}\ndescription: Fixture skill\n${tags}---\n# ${skill.dirName}\n`,
      );
    }
  }

  await mkdir(libraryDir(), { recursive: true });
  await writeFile(
    join(libraryDir(), "library-lock.json"),
    JSON.stringify(lock, null, 2),
  );
}

/** Write an overlay entry keyed exactly like `skillTagKey` (canonical path). */
async function writeTagOverlay(
  dirName: string,
  added: string[],
  removed: string[] = [],
): Promise<void> {
  const key = await realpath(join(skillsDir(), dirName));
  await writeFile(
    join(configDir(), "skill-tags.json"),
    JSON.stringify(
      { version: 1, skills: { [key]: { added, removed } } },
      null,
      2,
    ),
  );
}

async function listJson(...extraArgs: string[]): Promise<LibraryRowJson[]> {
  const res = await runCLI("library", "list", "--json", ...extraArgs);
  expect(res.exitCode).toBe(0);
  expect(res.stderr).toBe("");
  return JSON.parse(res.stdout) as LibraryRowJson[];
}

function names(rows: LibraryRowJson[]): string[] {
  return rows.map((row) => row.name);
}

beforeEach(async () => {
  await rm(libraryDir(), { recursive: true, force: true });
  await rm(join(configDir(), "skill-tags.json"), { force: true });
});

afterEach(async () => {
  await rm(libraryDir(), { recursive: true, force: true });
  await rm(join(configDir(), "skill-tags.json"), { force: true });
});

describe("CLI integration: asm library list tags", () => {
  test("--json rows carry effective tags and keep the existing fields", async () => {
    await setupLibrary([
      { dirName: "alpha", tags: ["docs", "cli"] },
      { dirName: "beta", tags: ["docs", "testing"] },
      { dirName: "gamma" },
    ]);

    const rows = await listJson();

    expect(names(rows)).toEqual(["alpha", "beta", "gamma"]);
    expect(rows[0]).toMatchObject({
      dirName: "alpha",
      name: "alpha",
      version: "1.0.0",
      source: `local:${join(skillsDir(), "alpha")}`,
      skillPath: "skills/alpha",
      libraryPath: join(skillsDir(), "alpha"),
      missing: false,
      tags: ["docs", "cli"],
    });
    expect(rows[1].tags).toEqual(["docs", "testing"]);
    expect(rows[2].tags).toEqual([]);
  });

  test("--tag filters by AND across repeatable and comma-separated flags", async () => {
    await setupLibrary([
      { dirName: "alpha", tags: ["docs", "cli"] },
      { dirName: "beta", tags: ["docs", "testing"] },
      { dirName: "gamma" },
    ]);

    // No filter: every lock row is still listed.
    expect(names(await listJson())).toEqual(["alpha", "beta", "gamma"]);

    // Repeatable flags require every tag.
    expect(names(await listJson("--tag", "docs", "--tag", "cli"))).toEqual([
      "alpha",
    ]);

    // Comma-separated values in one flag behave the same way.
    expect(names(await listJson("--tag", "docs,testing"))).toEqual(["beta"]);

    // A single tag matches every skill that carries it.
    expect(names(await listJson("--tag", "docs"))).toEqual(["alpha", "beta"]);

    // One missing tag excludes an otherwise matching row.
    expect(await listJson("--tag", "docs", "--tag", "missing")).toEqual([]);
  });

  test("--tag uses effective tags from the skill-tags.json overlay", async () => {
    await setupLibrary([{ dirName: "alpha", tags: ["docs", "cli"] }]);
    // Added tags join the frontmatter set; removed tags tombstone it. The
    // overlay key is realpath(libraryPath), which is what activated copies
    // of this skill also resolve to.
    await writeTagOverlay("alpha", ["overlay"], ["cli"]);

    const rows = await listJson();
    expect(rows[0].tags).toEqual(["docs", "overlay"]);

    expect(names(await listJson("--tag", "overlay"))).toEqual(["alpha"]);
    expect(await listJson("--tag", "cli")).toEqual([]);
  });

  test("--tag AND composes with an overlay tombstone", async () => {
    await setupLibrary([{ dirName: "alpha", tags: ["docs", "cli"] }]);
    // `cli` is tombstoned locally, so requiring both tags matches nothing.
    await writeTagOverlay("alpha", [], ["cli"]);

    expect(await listJson("--tag", "docs", "--tag", "cli")).toEqual([]);
    expect(names(await listJson("--tag", "docs"))).toEqual(["alpha"]);
  });

  test("an empty tag filter result does not claim the library is empty", async () => {
    await setupLibrary([{ dirName: "alpha", tags: ["docs"] }]);

    const res = await runCLI("library", "list", "--tag", "nothing-matches");
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain(
      "No library skills match --tag nothing-matches",
    );
    expect(res.stdout).not.toContain(
      "No skills installed in the local library",
    );
  });

  test("rejects invalid and missing --tag values with exit 2", async () => {
    await setupLibrary([{ dirName: "alpha", tags: ["docs"] }]);

    const invalid = await runCLI("library", "list", "--tag", "bad tag");
    expect(invalid.exitCode).toBe(2);
    expect(invalid.stderr).toContain("Invalid tag value");

    const missing = await runCLI("library", "list", "--tag");
    expect(missing.exitCode).toBe(2);
    expect(missing.stderr).toContain("Missing value");
  });

  test("missing library copies keep their row, carry no tags, and never match", async () => {
    await setupLibrary([
      { dirName: "alpha", tags: ["docs"] },
      { dirName: "gone", onDisk: false },
    ]);

    const rows = await listJson();
    expect(names(rows)).toEqual(["alpha", "gone"]);
    expect(rows[1]).toMatchObject({ name: "gone", missing: true, tags: [] });

    expect(names(await listJson("--tag", "docs"))).toEqual(["alpha"]);
  });

  test("the human table keeps five columns and does not render tags", async () => {
    await setupLibrary([
      { dirName: "zebra", tags: ["docs"] },
      { dirName: "gone", onDisk: false },
    ]);

    const res = await runCLI("library", "list");
    expect(res.exitCode).toBe(0);

    const [header] = res.stdout.split("\n");
    expect(header).toMatch(/^Name\s+Version\s+Source\s+Path\s+Status$/);
    // Five aligned columns: name, version, source, path, status.
    expect(res.stdout).toMatch(/^zebra\s+1\.0\.0\s+\S+\s+skills\/zebra\s+ok$/m);
    expect(res.stdout).toMatch(
      /^gone\s+1\.0\.0\s+\S+\s+skills\/gone\s+missing$/m,
    );
    expect(res.stdout).not.toContain("Tags");
    expect(res.stdout).not.toContain("docs");
  });
});

// ─── Broken library lock: best effort, one warning, no backup ────────────────
//
// The library lock is advisory metadata for tag coverage. A lock the loader
// cannot use must degrade to "no library rows" — never to a failed command —
// and the failure must be reported exactly once on stderr, because every
// reader (`library list`, `tag list`, `tag add`) goes through one loader.

describe("CLI integration: broken library lock", () => {
  /** Lines the command reported as a library-lock problem. */
  function warnings(stderr: string): string[] {
    return stderr.split("\n").filter((line) => line.startsWith("Warning:"));
  }

  async function writeRawLock(content: string): Promise<void> {
    await mkdir(libraryDir(), { recursive: true });
    await writeFile(getLibraryLockPath(), content);
  }

  /** Replace the lock file with a directory: opening it fails with EISDIR. */
  async function breakLockWithDirectory(): Promise<void> {
    await mkdir(libraryDir(), { recursive: true });
    await rm(getLibraryLockPath(), { force: true });
    await mkdir(getLibraryLockPath());
  }

  async function backupExists(): Promise<boolean> {
    try {
      await access(`${getLibraryLockPath()}.bak`);
      return true;
    } catch {
      return false;
    }
  }

  test("malformed lock entries are skipped with one warning", async () => {
    await setupLibrary([{ dirName: "alpha", tags: ["docs"] }]);
    const lock = JSON.parse(await readFile(getLibraryLockPath(), "utf-8"));
    // A null entry used to crash `library list` in listLibrarySkills' sort
    // ("reading 'localeCompare'"). It is malformed metadata, not a fatal
    // condition: the well-formed rows must still list.
    lock.skills.beta = null;
    await writeRawLock(JSON.stringify(lock, null, 2));

    const res = await runCLI("library", "list", "--json");
    expect(res.exitCode).toBe(0);
    expect(names(JSON.parse(res.stdout))).toEqual(["alpha"]);
    expect(warnings(res.stderr)).toHaveLength(1);
    expect(res.stderr).toContain("malformed entries");
    await expect(backupExists()).resolves.toBe(false);
  });

  test("a corrupt lock lists nothing, warns once, and writes no .bak", async () => {
    await writeRawLock("{ this is not json");

    const res = await runCLI("library", "list", "--json");
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual([]);
    expect(warnings(res.stderr)).toHaveLength(1);
    expect(res.stderr).toContain("corrupt");
    // A read-only listing used to write the backup through readLibraryLock's
    // recovery path (twice, once per lock read). It must not touch the file.
    await expect(backupExists()).resolves.toBe(false);
    expect(await readFile(getLibraryLockPath(), "utf-8")).toBe(
      "{ this is not json",
    );
  });

  test("an unreadable lock degrades to an empty listing", async () => {
    await breakLockWithDirectory();

    const human = await runCLI("library", "list");
    expect(human.exitCode).toBe(0);
    expect(human.stdout).toContain("No skills installed in the local library");
    expect(warnings(human.stderr)).toHaveLength(1);

    const json = await runCLI("library", "list", "--json");
    expect(json.exitCode).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual([]);
    expect(warnings(json.stderr)).toHaveLength(1);
  });

  test("a chmod-000 lock does not fail the command", async () => {
    // Root ignores the mode bits, and Windows has no chmod; the EISDIR test
    // above is the portable stand-in for this condition.
    if (process.getuid?.() === 0 || process.platform === "win32") return;

    await setupLibrary([{ dirName: "alpha", tags: ["docs"] }]);
    await chmod(getLibraryLockPath(), 0o000);
    try {
      const res = await runCLI("library", "list", "--json");
      expect(res.exitCode).toBe(0);
      expect(JSON.parse(res.stdout)).toEqual([]);
      expect(warnings(res.stderr)).toHaveLength(1);
      expect(res.stderr).toContain("EACCES");
    } finally {
      await chmod(getLibraryLockPath(), 0o644);
    }
  });

  test("a corrupt lock warns once, not once per lock read", async () => {
    // `library list` used to read the lock twice — one row listing and one
    // enrichment pass — so the recovery path printed the warning twice and,
    // being read-only, still wrote the .bak. One read now.
    await setupLibrary([]);
    await writeRawLock("{ this is not json");

    const res = await runCLI("library", "list", "--json");
    expect(res.exitCode).toBe(0);
    expect(warnings(res.stderr)).toHaveLength(1);
    await expect(backupExists()).resolves.toBe(false);
  });

  test("malformed entries plus a failed enrichment warn once, not twice", async () => {
    // Both stages can complain for the same command: the scan reader skips
    // malformed entries (its notice) and the enrichment can then fail (its
    // error). The roster holds the first notice until both stages settle and
    // reports the failure — the more specific cause — so stderr stays at one
    // line instead of two. Enrichment is made to fail through the loader
    // module, because a broken SKILL.md is deliberately tolerated there.
    await mkdir(libraryDir(), { recursive: true });
    await writeRawLock(
      `${JSON.stringify({ version: 1, skills: { unreadable: null } })}\n`,
    );

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const loadSpy = vi
      .spyOn(librarySkills, "loadLibrarySkills")
      .mockRejectedValue(new Error("enrichment exploded"));
    try {
      const roster = await loadLibraryRoster();
      expect(roster).toEqual({ rows: [], skills: [] });
      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(String(errSpy.mock.calls[0][0])).toContain("enrichment exploded");
      expect(String(errSpy.mock.calls[0][0])).not.toContain("malformed");

      // With enrichment healthy, the malformed notice is the single warning.
      loadSpy.mockReset();
      loadSpy.mockResolvedValue([]);
      errSpy.mockClear();
      const ok = await loadLibraryRoster();
      expect(ok).toEqual({ rows: [], skills: [] });
      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(String(errSpy.mock.calls[0][0])).toContain("malformed entries");
    } finally {
      loadSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  test("a valid lock is read without writing the file", async () => {
    await setupLibrary([{ dirName: "alpha" }]);
    const before = await readFile(getLibraryLockPath(), "utf-8");
    const mtime = (await stat(getLibraryLockPath())).mtimeMs;

    const ok = await runCLI("library", "list", "--json");
    expect(ok.exitCode).toBe(0);
    expect(ok.stderr).toBe("");
    expect(await readFile(getLibraryLockPath(), "utf-8")).toBe(before);
    expect((await stat(getLibraryLockPath())).mtimeMs).toBe(mtime);
    await expect(backupExists()).resolves.toBe(false);
  });

  test("a lock row with only name and libraryPath still renders", async () => {
    // The scan reader only requires those two strings: an entry written by an
    // older or third-party tool can lack `version`, `source` and `skillPath`.
    // The human table used to crash on them ("reading 'length'"); it now
    // renders `-` while `--json` keeps the raw lock row.
    await mkdir(libraryDir(), { recursive: true });
    const libraryPath = join(skillsDir(), "sparse");
    await mkdir(libraryPath, { recursive: true });
    await writeFile(
      join(libraryPath, "SKILL.md"),
      "---\nname: sparse\ndescription: Sparse fixture\n---\n# sparse\n",
    );
    await writeRawLock(
      `${JSON.stringify(
        {
          version: 1,
          skills: {
            // Not just absent: a hand-edited lock can also hold wrong types.
            sparse: { name: "sparse", version: 7, source: null, libraryPath },
            alpha: {
              name: "alpha",
              version: "1.0.0",
              source: `local:${join(skillsDir(), "alpha")}`,
              commitHash: "deadbeef",
              ref: null,
              skillPath: "",
              libraryPath: join(skillsDir(), "alpha"),
              installedAt: "2026-01-01T00:00:00.000Z",
              sourceType: "local",
            },
          },
        },
        null,
        2,
      )}\n`,
    );
    await mkdir(join(skillsDir(), "alpha"), { recursive: true });
    await writeFile(
      join(skillsDir(), "alpha", "SKILL.md"),
      "---\nname: alpha\ndescription: Complete fixture\n---\n# alpha\n",
    );

    const human = await runCLI("library", "list");
    expect(human.exitCode).toBe(0);
    expect(human.stderr).toBe("");
    // The header keeps all five labels; the source column is wide because
    // the complete row still carries its full source string.
    expect(human.stdout).toMatch(/^Name\s+Version\s+Source\s+Path\s+Status/m);
    // Absent and non-string fields render as a placeholder; the well-formed
    // row is unchanged.
    expect(human.stdout).toMatch(/^sparse\s+-\s+-\s+-\s+ok\s*$/m);
    expect(human.stdout).toMatch(/^alpha\s+1\.0\.0\s+\S+\s+ok\s*$/m);

    // The JSON contract is the lock's own data: partial rows pass through.
    const rows = JSON.parse((await runCLI("library", "list", "--json")).stdout);
    const sparse = rows.find((row: { name: string }) => row.name === "sparse");
    expect(sparse.version).toBe(7);
    expect(sparse.source).toBeNull();
    expect(sparse.skillPath).toBeUndefined();
  });

  test("a lock row whose library copy is gone still lists as missing", async () => {
    // Best-effort enrichment must not drop the rows the lock itself yielded:
    // a missing copy is a listing fact, not a lock failure.
    await setupLibrary([
      { dirName: "alpha", tags: ["docs"] },
      { dirName: "ghost", onDisk: false },
    ]);

    const rows = await listJson();
    expect(names(rows)).toEqual(["alpha", "ghost"]);
    const ghost = rows.find((row) => row.name === "ghost")!;
    expect(ghost.missing).toBe(true);
    expect(ghost.tags).toEqual([]);

    const human = await runCLI("library", "list");
    expect(human.stderr).toBe("");
    expect(human.stdout).toMatch(/ghost\s+1\.0\.0\s+\S+\s+\S+\s+missing/);
  });
});
