import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { fileURLToPath } from "url";
import { join, dirname } from "path";
import {
  mkdtemp,
  rm,
  writeFile,
  mkdir,
  readFile,
  lstat,
  readlink,
  realpath,
  chmod,
  symlink,
  readdir,
  access,
} from "fs/promises";
import { tmpdir, homedir } from "os";
import { existsSync } from "fs";
import { getAgentHome, getDefaultConfig } from "./config";
import { formatSkippedProviders } from "./installer";
import { runInlineTs } from "./utils/test-spawn";
import { spawnSync } from "child_process";
import {
  runCLI,
  runCliInProcess,
  CLI_BIN,
  type CliRunResult,
} from "./cli-test-harness";
import * as checkboxPickerMod from "./utils/checkbox-picker";
import { snapshotTree } from "./utils/test-tree-snapshot";

// `asm install` CLI tests — split from cli.test.ts (issue #678).
// ─── CLI integration: install ──────────────────────────────────────────────

describe("CLI integration: install", () => {
  test("install --help shows usage", async () => {
    const { stdout, exitCode } = await runCLI("install", "--help");
    expect(exitCode).toBe(0);
    expect(stdout).toContain("asm install");
    expect(stdout).toContain("github:owner/repo");
    expect(stdout).toContain("https://github.com/owner/repo");
    expect(stdout).toContain("--tool");
    expect(stdout).toContain("--name");
    expect(stdout).toContain("--path");
    expect(stdout).toContain("--skill");
    expect(stdout).toContain("--all");
    expect(stdout).toContain("--force");
    expect(stdout).toContain("--yes");
    expect(stdout).toContain("--transport");
    expect(stdout).toContain("--method");
    expect(stdout).toContain("Vercel");
    expect(stdout).toContain("Exit status:");
    expect(stdout).toContain("or you answered no at the prompt");
    expect(stdout).toContain("1  an error, or any skill failed to install");
  });

  test("install with missing source exits 2", async () => {
    const { stderr, exitCode } = await runCLI("install");
    expect(exitCode).toBe(2);
    expect(stderr).toContain("Missing required argument");
  });

  test("main --help includes install command", async () => {
    const { stdout } = await runCLI("--help");
    expect(stdout).toContain("install");
  });
});

// ─── CLI integration: install carries the repo LICENSE (#1014) ──────────────

describe("CLI integration: install carries the source repo LICENSE (#1014)", () => {
  const ROOT_LICENSE = "MIT License\n\nCopyright (c) 2026 Example\n";

  async function makeCheckout(name: string, withLicense: boolean) {
    const repo = await mkdtemp(join(tmpdir(), "asm-1014-cli-"));
    const skillDir = join(repo, "skills", name);
    await mkdir(join(repo, ".git"), { recursive: true });
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      `---\nname: ${name}\nversion: 1.0.0\nlicense: MIT\n---\n# Demo\n`,
    );
    if (withLicense) await writeFile(join(repo, "LICENSE"), ROOT_LICENSE);
    return { repo, skillDir };
  }

  test("--json names the carried LICENSE and the file lands in the skill", async () => {
    const name = "carry-1014-json";
    const { repo, skillDir } = await makeCheckout(name, true);
    try {
      const { stdout, exitCode } = await runCLI(
        "install",
        skillDir,
        "-p",
        "claude",
        "-s",
        "global",
        "--yes",
        "--json",
      );
      expect(exitCode).toBe(0);
      const out = JSON.parse(stdout);
      expect(out.licenseCarried).toEqual({ file: "LICENSE", from: "LICENSE" });
      expect(
        await readFile(
          join(homedir(), ".claude", "skills", name, "LICENSE"),
          "utf-8",
        ),
      ).toBe(ROOT_LICENSE);
    } finally {
      await runCLI("uninstall", name, "--yes");
      await rm(repo, { recursive: true, force: true });
    }
  });

  test("the text summary says the LICENSE was carried", async () => {
    const name = "carry-1014-text";
    const { repo, skillDir } = await makeCheckout(name, true);
    try {
      const { stdout, stderr, exitCode } = await runCLI(
        "install",
        skillDir,
        "-p",
        "claude",
        "-s",
        "global",
        "--yes",
      );
      expect(exitCode).toBe(0);
      expect(stdout + stderr).toContain(
        "LICENSE carried from the source repository (LICENSE)",
      );
    } finally {
      await runCLI("uninstall", name, "--yes");
      await rm(repo, { recursive: true, force: true });
    }
  });

  test("--all carries the root LICENSE into each skill without its own, and eval scores it as the source", async () => {
    const repo = await mkdtemp(join(tmpdir(), "asm-1014-all-"));
    const names = ["carry-1014-all-a", "carry-1014-all-b"];
    try {
      await mkdir(join(repo, ".git"), { recursive: true });
      await writeFile(join(repo, "LICENSE"), ROOT_LICENSE);
      for (const name of names) {
        await mkdir(join(repo, "skills", name), { recursive: true });
        await writeFile(
          join(repo, "skills", name, "SKILL.md"),
          `---\nname: ${name}\nversion: 1.0.0\nlicense: MIT\n---\n# Demo\n`,
        );
      }
      await writeFile(join(repo, "skills", names[1], "LICENSE.md"), "own\n");
      const { stdout, exitCode } = await runCLI(
        "install",
        repo,
        "--all",
        "-p",
        "claude",
        "-s",
        "global",
        "--yes",
        "--json",
      );
      expect(exitCode).toBe(0);
      const out = JSON.parse(stdout) as Array<Record<string, unknown>>;
      const byName = Object.fromEntries(out.map((r) => [r.name, r]));
      expect(byName[names[0]].licenseCarried).toEqual({
        file: "LICENSE",
        from: "LICENSE",
      });
      expect(byName[names[1]]).not.toHaveProperty("licenseCarried");
      const installedA = join(homedir(), ".claude", "skills", names[0]);
      expect(await readFile(join(installedA, "LICENSE"), "utf-8")).toBe(
        ROOT_LICENSE,
      );
      expect(
        await readdir(join(homedir(), ".claude", "skills", names[1])),
      ).not.toContain("LICENSE");

      // The installed copy scores the licence as the source checkout does.
      const licenseScore = async (dir: string) => {
        const res = await runCLI("eval", dir, "--json");
        const parsed = JSON.parse(res.stdout);
        return parsed.categories.find((c: { id: string }) => c.id === "license")
          .score;
      };
      const sourceScore = await licenseScore(join(repo, "skills", names[0]));
      expect(sourceScore).toBe(10);
      expect(await licenseScore(installedA)).toBe(sourceScore);
    } finally {
      for (const name of names) await runCLI("uninstall", name, "--yes");
      await rm(repo, { recursive: true, force: true });
    }
  });

  test("one skill from an export without .git carries the root LICENSE, and eval scores it as the source (#856)", async () => {
    // A ZIP or `git archive` export: no .git, the skill under skills/.
    const name = "carry-1014-export";
    const repo = await mkdtemp(join(tmpdir(), "asm-1014-export-"));
    const skillDir = join(repo, "skills", name);
    try {
      await mkdir(skillDir, { recursive: true });
      await writeFile(
        join(skillDir, "SKILL.md"),
        `---\nname: ${name}\nversion: 1.0.0\nlicense: MIT\n---\n# Demo\n`,
      );
      await writeFile(join(repo, "LICENSE"), ROOT_LICENSE);
      const { stdout, exitCode } = await runCLI(
        "install",
        skillDir,
        "-p",
        "claude",
        "-s",
        "global",
        "--yes",
        "--json",
      );
      expect(exitCode).toBe(0);
      expect(JSON.parse(stdout).licenseCarried).toEqual({
        file: "LICENSE",
        from: "LICENSE",
      });
      const installed = join(homedir(), ".claude", "skills", name);
      expect(await readFile(join(installed, "LICENSE"), "utf-8")).toBe(
        ROOT_LICENSE,
      );

      const licenseScore = async (dir: string) => {
        const res = await runCLI("eval", dir, "--json");
        return JSON.parse(res.stdout).categories.find(
          (c: { id: string }) => c.id === "license",
        ).score;
      };
      const sourceScore = await licenseScore(skillDir);
      expect(sourceScore).toBe(10);
      expect(await licenseScore(installed)).toBe(sourceScore);
    } finally {
      await runCLI("uninstall", name, "--yes");
      await rm(repo, { recursive: true, force: true });
    }
  });

  const licenseScore = async (dir: string) => {
    const res = await runCLI("eval", dir, "--json");
    return JSON.parse(res.stdout).categories.find(
      (c: { id: string }) => c.id === "license",
    ).score;
  };

  test("--all through a skills link to an outside collection carries the named repo's LICENSE, and eval scores it as the source", async () => {
    const OUTSIDE_MARKER = "outside-content-1014-cli";
    const name = "carry-1014-linked";
    const base = await mkdtemp(join(tmpdir(), "asm-1014-linked-"));
    const coll = join(base, "elsewhere", ".claude", "skills");
    const repo = join(base, "repo");
    try {
      await mkdir(join(coll, name), { recursive: true });
      await writeFile(
        join(coll, name, "SKILL.md"),
        `---\nname: ${name}\nversion: 1.0.0\nlicense: MIT\n---\n# Demo\n`,
      );
      await writeFile(
        join(base, "elsewhere", ".claude", "LICENSE"),
        OUTSIDE_MARKER,
      );
      await mkdir(join(repo, ".git"), { recursive: true });
      await writeFile(join(repo, "LICENSE"), ROOT_LICENSE);
      await symlink(coll, join(repo, "skills"));
      const { stdout, exitCode } = await runCLI(
        "install",
        repo,
        "--all",
        "-p",
        "claude",
        "-s",
        "global",
        "--yes",
        "--json",
      );
      expect(exitCode).toBe(0);
      const out = JSON.parse(stdout);
      const result = Array.isArray(out) ? out[0] : out;
      expect(result.licenseCarried).toEqual({
        file: "LICENSE",
        from: "LICENSE",
      });
      const installed = join(homedir(), ".claude", "skills", name);
      expect(await readFile(join(installed, "LICENSE"), "utf-8")).toBe(
        ROOT_LICENSE,
      );
      const sourceScore = await licenseScore(join(repo, "skills", name));
      expect(sourceScore).toBe(10);
      expect(await licenseScore(installed)).toBe(sourceScore);
    } finally {
      await runCLI("uninstall", name, "--yes");
      await rm(base, { recursive: true, force: true });
    }
  });

  test("--all from a plain folder (no .git, no skills folder) carries nothing, as its direct path does, and eval scores it as the source", async () => {
    const name = "carry-1014-plain";
    const root = await mkdtemp(join(tmpdir(), "asm-1014-plain-"));
    try {
      await mkdir(join(root, name), { recursive: true });
      await writeFile(
        join(root, name, "SKILL.md"),
        `---\nname: ${name}\nversion: 1.0.0\nlicense: MIT\n---\n# Demo\n`,
      );
      await writeFile(join(root, "LICENSE"), ROOT_LICENSE);
      for (const given of [root, join(root, name)]) {
        const args = given === root ? ["--all"] : [];
        const { stdout, exitCode } = await runCLI(
          "install",
          given,
          ...args,
          "-p",
          "claude",
          "-s",
          "global",
          "--yes",
          "--json",
        );
        expect(exitCode).toBe(0);
        const out = JSON.parse(stdout);
        const result = Array.isArray(out) ? out[0] : out;
        expect(result).not.toHaveProperty("licenseCarried");
        const installed = join(homedir(), ".claude", "skills", name);
        expect(existsSync(join(installed, "LICENSE"))).toBe(false);
        expect(await licenseScore(installed)).toBe(
          await licenseScore(join(root, name)),
        );
        await runCLI("uninstall", name, "--yes");
      }
    } finally {
      await runCLI("uninstall", name, "--yes");
      await rm(root, { recursive: true, force: true });
    }
  });

  test("--json and --machine name a licence asm eval credits that was not carried, and why", async () => {
    const name = "carry-1014-refused";
    const { repo, skillDir } = await makeCheckout(name, false);
    try {
      await writeFile(join(repo, "LICENSE"), Buffer.alloc(600 * 1024, "a"));
      const refused = {
        file: "LICENSE",
        from: "LICENSE",
        reason: "over-size-limit",
      };
      const json = await runCLI(
        "install",
        skillDir,
        "-p",
        "claude",
        "-s",
        "global",
        "--yes",
        "--json",
      );
      expect(json.exitCode).toBe(0);
      const out = JSON.parse(json.stdout);
      expect(out).not.toHaveProperty("licenseCarried");
      expect(out.licenseNotCarried).toEqual(refused);
      expect(
        existsSync(join(homedir(), ".claude", "skills", name, "LICENSE")),
      ).toBe(false);

      await runCLI("uninstall", name, "--yes");
      const machine = await runCLI(
        "install",
        skillDir,
        "-p",
        "claude",
        "-s",
        "global",
        "--yes",
        "--machine",
      );
      expect(machine.exitCode).toBe(0);
      const data = JSON.parse(machine.stdout).data;
      expect(data.license_carried).toBeNull();
      expect(data.license_not_carried).toEqual(refused);
    } finally {
      await runCLI("uninstall", name, "--yes");
      await rm(repo, { recursive: true, force: true });
    }
  });

  test("a skill folder named by a link: the preview promises nothing, --json and --machine name the refusal, the source is untouched", async () => {
    const name = "carry-1014-linked-folder";
    const base = await mkdtemp(join(tmpdir(), "asm-1014-linked-folder-"));
    const real = join(base, "elsewhere", name);
    const repo = join(base, "repo");
    const link = join(repo, "skills", name);
    try {
      await mkdir(real, { recursive: true });
      await writeFile(
        join(real, "SKILL.md"),
        `---\nname: ${name}\nversion: 1.0.0\nlicense: MIT\n---\n# Demo\n`,
      );
      await mkdir(join(repo, ".git"), { recursive: true });
      await mkdir(join(repo, "skills"), { recursive: true });
      await writeFile(join(repo, "LICENSE"), ROOT_LICENSE);
      await symlink(real, link);
      const refused = {
        file: "LICENSE",
        from: "LICENSE",
        reason: "linked-skill-folder",
      };
      const flags = ["-p", "claude", "-s", "global", "--yes"];

      const text = await runCLI("install", link, ...flags);
      expect(text.exitCode).toBe(0);
      expect(text.stdout + text.stderr).not.toContain("will be carried");
      expect(text.stdout + text.stderr).not.toContain("carried from");
      await runCLI("uninstall", name, "--yes");

      const json = await runCLI("install", link, ...flags, "--json");
      expect(json.exitCode).toBe(0);
      const out = JSON.parse(json.stdout);
      expect(out).not.toHaveProperty("licenseCarried");
      expect(out.licenseNotCarried).toEqual(refused);
      await runCLI("uninstall", name, "--yes");

      const machine = await runCLI("install", link, ...flags, "--machine");
      expect(machine.exitCode).toBe(0);
      const data = JSON.parse(machine.stdout).data;
      expect(data.license_carried).toBeNull();
      expect(data.license_not_carried).toEqual(refused);

      expect(await readdir(real)).toEqual(["SKILL.md"]);
    } finally {
      await runCLI("uninstall", name, "--yes");
      await rm(base, { recursive: true, force: true });
    }
  });

  test("--json has no licenseCarried when the repo has no LICENSE", async () => {
    const name = "carry-1014-none";
    const { repo, skillDir } = await makeCheckout(name, false);
    try {
      const { stdout, exitCode } = await runCLI(
        "install",
        skillDir,
        "-p",
        "claude",
        "-s",
        "global",
        "--yes",
        "--json",
      );
      expect(exitCode).toBe(0);
      expect(JSON.parse(stdout)).not.toHaveProperty("licenseCarried");
      expect(
        existsSync(join(homedir(), ".claude", "skills", name, "LICENSE")),
      ).toBe(false);
    } finally {
      await runCLI("uninstall", name, "--yes");
      await rm(repo, { recursive: true, force: true });
    }
  });
});

// ─── CLI integration: never delete the source through a link (#1019) ───────

describe.skipIf(process.platform === "win32")(
  "CLI integration: install never deletes or writes into the source through a link (#1019)",
  () => {
    let base: string;
    let home: string;
    let repo: string;

    const writeSkill = async (dir: string, name: string) => {
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "SKILL.md"),
        `---\nname: ${name}\ndescription: "Use when testing. Does a thing."\nlicense: MIT\nmetadata:\n  version: 1.0.0\n---\n\n# ${name}\n\nBody.\n`,
      );
    };

    beforeEach(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "asm-1019-cli-")));
      home = join(base, "home");
      repo = join(base, "R");
      await mkdir(home);
      await mkdir(join(repo, ".git", "objects"), { recursive: true });
      await writeFile(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
      await writeSkill(join(repo, "skills", "w4"), "w4");
      await writeFile(join(repo, "skills", "w4", "notes.md"), "notes\n");
      await writeSkill(join(repo, "skills", "w5"), "w5");
      await mkdir(join(repo, ".claude"));
      await symlink("../skills", join(repo, ".claude", "skills"));
    });

    afterEach(async () => {
      await rm(base, { recursive: true, force: true });
    });

    const asm = (...args: string[]) =>
      runCliInProcess(args, { cwd: repo, env: { HOME: home } });
    const project = ["-p", "claude", "-s", "project", "-y"];

    for (const flags of [[], ["-f"]]) {
      test(`W4 ${flags.join(" ") || "(no -f)"}: a provider folder linked to the source exits 1, names why, and leaves the source byte-identical`, async () => {
        const before = await snapshotTree(repo);
        const res = await asm("install", "./skills/w4", ...project, ...flags);
        expect(res.exitCode).toBe(1);
        expect(res.stderr).toContain("w4");
        expect(res.stderr).toContain("already installed here");
        expect(res.stderr).toContain("Nothing was removed or copied");
        expect(res.stdout + res.stderr).not.toContain("installed to");
        expect(await snapshotTree(repo)).toEqual(before);
      });
    }

    test("W4 --all: every skill is named and nothing is removed", async () => {
      const before = await snapshotTree(repo);
      const res = await asm("install", "./skills", "--all", ...project, "-f");
      expect(res.exitCode).toBe(1);
      expect(res.stderr).toContain("w4");
      expect(res.stderr).toContain("w5");
      expect(res.stderr).toContain("already installed here");
      expect(await snapshotTree(repo)).toEqual(before);
    });

    test("W4 --json: one JSON error document, exit 1", async () => {
      const before = await snapshotTree(repo);
      const res = await asm("install", "./skills/w4", ...project, "--json");
      expect(res.exitCode).toBe(1);
      const out = JSON.parse(res.stdout);
      expect(out.success).toBe(false);
      expect(out.error).toContain("already installed here");
      expect(await snapshotTree(repo)).toEqual(before);
    });

    test("W4 bundle install --force: the skill fails, exit 1, the source is untouched", async () => {
      const bundlePath = join(base, "w4-bundle.json");
      await writeFile(
        bundlePath,
        JSON.stringify({
          version: 1,
          name: "w4-bundle",
          description: "d",
          author: "tester",
          createdAt: new Date().toISOString(),
          skills: [
            {
              name: "w4",
              installUrl: join(repo, "skills", "w4"),
              description: "d",
              version: "1.0.0",
            },
          ],
        }),
      );
      const before = await snapshotTree(repo);
      const res = await asm(
        "bundle",
        "install",
        bundlePath,
        "--json",
        "--force",
        "--tool",
        "claude",
        "--scope",
        "project",
        "--yes",
      );
      expect(res.exitCode).toBe(1);
      const out = JSON.parse(res.stdout);
      expect(out.results[0].status).toBe("failed");
      expect(out.results[0].reason).toContain("already installed here");
      expect(await snapshotTree(repo)).toEqual(before);
    });

    test("A37: the preview, --json and --machine name a link out of the skill, and the install holds no such link", async () => {
      const skill = join(base, "a37");
      await writeSkill(skill, "a37");
      await symlink("/etc/passwd", join(skill, "LICENSE"));
      const flags = ["-p", "claude", "-s", "global", "-y"];
      const dropped = [{ path: "LICENSE", target: "/etc/passwd" }];
      const installed = join(home, ".claude", "skills", "a37");

      const text = await asm("install", skill, ...flags);
      expect(text.exitCode).toBe(0);
      expect(text.stdout).toMatch(/Links dropped:.*LICENSE -> \/etc\/passwd/);
      await expect(lstat(join(installed, "LICENSE"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      await asm("uninstall", "a37", "--yes");

      const json = await asm("install", skill, ...flags, "--json");
      expect(json.exitCode).toBe(0);
      expect(JSON.parse(json.stdout).linksDropped).toEqual(dropped);
      await asm("uninstall", "a37", "--yes");

      const machine = await asm("install", skill, ...flags, "--machine");
      expect(machine.exitCode).toBe(0);
      expect(JSON.parse(machine.stdout).data.links_dropped).toEqual(dropped);
      await expect(lstat(join(installed, "LICENSE"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(await readlink(join(skill, "LICENSE"))).toBe("/etc/passwd");
    });

    test("W4 -p all: the primary installs, the provider folder that links to the source is skipped and named, the source is byte-identical (review SHOULD-FIX 1)", async () => {
      // A project install adds each tool's folder to the repo; the source is
      // skills/ (with the provider link into it).
      const source = join(repo, "skills");
      const before = await snapshotTree(source);
      const text = await asm(
        "install",
        "./skills/w4",
        "-p",
        "all",
        "--all-enabled",
        "-s",
        "project",
        "-y",
        "-f",
      );
      expect(text.exitCode).toBe(0);
      expect(text.stdout + text.stderr).toMatch(
        /Skipped Claude Code: .*\.claude\/skills\/w4 is the source itself \(its folder links to the source\); nothing was linked there\./,
      );
      expect(await snapshotTree(source)).toEqual(before);
      expect(await readlink(join(repo, ".claude", "skills"))).toBe("../skills");
      expect(
        (await lstat(join(repo, ".agents", "skills", "w4"))).isDirectory(),
      ).toBe(true);

      const json = await asm(
        "install",
        "./skills/w4",
        "-p",
        "all",
        "--all-enabled",
        "-s",
        "project",
        "-y",
        "-f",
        "--json",
      );
      expect(json.exitCode).toBe(0);
      expect(JSON.parse(json.stdout).providersSkipped).toContainEqual({
        provider: "claude",
        label: "Claude Code",
        path: join(repo, ".claude", "skills", "w4"),
        relation: "same",
      });
      expect(await snapshotTree(source)).toEqual(before);
      expect(await readlink(join(repo, ".claude", "skills"))).toBe("../skills");
    });

    test("A37 --library: the library copy holds no link out of the skill, and --json names it (review SHOULD-FIX 2)", async () => {
      const skill = join(base, "a37lib");
      await writeSkill(skill, "a37lib");
      await symlink("/etc/passwd", join(skill, "LICENSE"));
      const res = await asm("install", skill, "--library", "-y", "--json");
      expect(res.exitCode).toBe(0);
      const out = JSON.parse(res.stdout);
      expect(out.linksDropped).toEqual([
        { path: "LICENSE", target: "/etc/passwd" },
      ]);
      await expect(lstat(join(out.path, "LICENSE"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(await readlink(join(skill, "LICENSE"))).toBe("/etc/passwd");
    });
  },
);

// ─── CLI integration: never replace a real folder through a link (#1024) ───
//
// `~/.claude/skills -> ~/R/skills`, the user's own collection in git, holds
// w4. Installing another skill named w4 replaced the user's w4 and printed
// `[REINSTALL]` and `Done!`: the source is a different folder, so #1019's
// overlap check passed.

describe.skipIf(process.platform === "win32")(
  "CLI integration: install never replaces a real folder reached through a linked provider folder (#1024)",
  () => {
    let base: string;
    let home: string;
    let mine: string;
    let other: string;

    const writeSkill = async (dir: string, name: string, tag: string) => {
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "SKILL.md"),
        `---\nname: ${name}\ndescription: "Use when testing. Does a thing."\nlicense: MIT\nmetadata:\n  version: 1.0.0\n---\n\n# ${name} ${tag}\n\nBody.\n`,
      );
      await writeFile(join(dir, "notes.md"), `${tag}\n`);
    };
    const git = (...args: string[]) => {
      const r = spawnSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
        { cwd: mine, encoding: "utf8" },
      );
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout;
    };

    beforeEach(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "asm-1024-cli-")));
      home = join(base, "h");
      mine = join(base, "R");
      other = join(base, "O");
      await mkdir(join(home, ".claude"), { recursive: true });
      await writeSkill(join(mine, "skills", "w4"), "w4", "MINE");
      git("init", "-q", "-b", "main");
      git("add", "-A");
      git("commit", "-qm", "mine");
      await writeSkill(join(other, "skills", "w4"), "w4", "OTHER");
      await writeSkill(join(other, "skills", "w6"), "w6", "OTHER");
    });

    afterEach(async () => {
      await rm(base, { recursive: true, force: true });
    });

    const linkProvider = () =>
      symlink(join(mine, "skills"), join(home, ".claude", "skills"));
    const asm = (...args: string[]) =>
      runCliInProcess(args, { cwd: base, env: { HOME: home } });
    const global = ["-p", "claude", "-s", "global", "-y"];
    const realW4 = () => join(mine, "skills", "w4");

    const expectRefused = (res: CliRunResult, real = realW4()) => {
      expect(res.exitCode).toBe(1);
      const out = res.stdout + res.stderr;
      expect(out).toMatch(/is reached through the linked folder .* -> /);
      expect(out).toContain(`really lives at ${real}.`);
      expect(out).toContain(
        "asm does not replace folders reached through a link",
      );
      expect(out).toContain("Nothing was removed or copied");
      expect(out).not.toContain("installed to");
      expect(out).not.toContain("Done!");
    };
    const expectMineIntact = async (before: Record<string, string>) => {
      expect(await snapshotTree(mine)).toEqual(before);
      expect(git("status", "--porcelain")).toBe("");
    };

    for (const flags of [["-f"], []]) {
      test(`${flags.join(" ") || "plain"} reinstall over the user's same-name skill: refused, exit 1, the real path named, the user's skill byte-identical`, async () => {
        await linkProvider();
        const before = await snapshotTree(mine);
        const res = await asm(
          "install",
          join(other, "skills", "w4"),
          ...global,
          ...flags,
        );
        expectRefused(res);
        await expectMineIntact(before);
      });
    }

    test("project scope (.claude/skills -> ../skills) with -f: refused the same way", async () => {
      await mkdir(join(mine, ".claude"));
      await symlink("../skills", join(mine, ".claude", "skills"));
      git("add", "-A");
      git("commit", "-qm", "link");
      const before = await snapshotTree(mine);
      const res = await runCliInProcess(
        [
          "install",
          join(other, "skills", "w4"),
          "-p",
          "claude",
          "-s",
          "project",
          "-y",
          "-f",
        ],
        { cwd: mine, env: { HOME: home } },
      );
      expectRefused(res);
      await expectMineIntact(before);
    });

    test("--all: one refused skill stops the batch before anything is copied, a fresh name included", async () => {
      await linkProvider();
      const before = await snapshotTree(mine);
      const res = await asm(
        "install",
        join(other, "skills"),
        "--all",
        ...global,
        "-f",
      );
      expectRefused(res);
      await expect(lstat(join(mine, "skills", "w6"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expectMineIntact(before);
    });

    test("--json: one JSON error document naming the real path, exit 1", async () => {
      await linkProvider();
      const before = await snapshotTree(mine);
      const res = await asm(
        "install",
        join(other, "skills", "w4"),
        ...global,
        "-f",
        "--json",
      );
      expect(res.exitCode).toBe(1);
      const out = JSON.parse(res.stdout);
      expect(out.success).toBe(false);
      expect(out.error).toContain(`really lives at ${realW4()}.`);
      await expectMineIntact(before);
    });

    test("bundle install --force: the skill fails with the real path, exit 1, the user's skill byte-identical", async () => {
      await linkProvider();
      const bundlePath = join(base, "w4-bundle.json");
      await writeFile(
        bundlePath,
        JSON.stringify({
          version: 1,
          name: "w4-bundle",
          description: "d",
          author: "tester",
          createdAt: new Date().toISOString(),
          skills: [
            {
              name: "w4",
              installUrl: join(other, "skills", "w4"),
              description: "d",
              version: "1.0.0",
            },
          ],
        }),
      );
      const before = await snapshotTree(mine);
      const res = await asm(
        "bundle",
        "install",
        bundlePath,
        "--json",
        "--force",
        "--tool",
        "claude",
        "--scope",
        "global",
        "--yes",
      );
      expect(res.exitCode).toBe(1);
      const out = JSON.parse(res.stdout);
      expect(out.results[0].status).toBe("failed");
      expect(out.results[0].reason).toContain(`really lives at ${realW4()}.`);
      expect(out.results[0].reason).toContain(
        "asm does not replace folders reached through a link",
      );
      await expectMineIntact(before);
    });

    test("a fresh name through the linked folder installs as on main", async () => {
      await linkProvider();
      const res = await asm("install", join(other, "skills", "w6"), ...global);
      expect(res.exitCode).toBe(0);
      expect(
        await readFile(join(mine, "skills", "w6", "notes.md"), "utf-8"),
      ).toBe("OTHER\n");
      expect(
        await readFile(join(mine, "skills", "w4", "notes.md"), "utf-8"),
      ).toBe("MINE\n");
    });

    test("a target that is itself a link is unlinked and replaced by a copy, as on main; what it led to is untouched", async () => {
      await mkdir(join(home, ".claude", "skills"));
      await symlink(realW4(), join(home, ".claude", "skills", "w4"));
      const before = await snapshotTree(mine);
      for (const flags of [["-f"], []]) {
        const res = await asm(
          "install",
          join(other, "skills", "w4"),
          ...global,
          ...flags,
        );
        expect(res.exitCode).toBe(0);
        const target = join(home, ".claude", "skills", "w4");
        expect((await lstat(target)).isDirectory()).toBe(true);
        expect(await readFile(join(target, "notes.md"), "utf-8")).toBe(
          "OTHER\n",
        );
        await expectMineIntact(before);
        await rm(target, { recursive: true });
        await symlink(realW4(), target);
      }
    });

    test("a real folder in a real provider folder is reinstalled as on main, with and without -f", async () => {
      const target = join(home, ".claude", "skills", "w4");
      await writeSkill(target, "w4", "OLD");
      for (const flags of [["-f"], []]) {
        const res = await asm(
          "install",
          join(other, "skills", "w4"),
          ...global,
          ...flags,
        );
        expect(res.exitCode).toBe(0);
        expect(await readFile(join(target, "notes.md"), "utf-8")).toBe(
          "OTHER\n",
        );
        await writeFile(join(target, "notes.md"), "OLD\n");
      }
    });

    // The scope decides whether a link holding the current folder counts
    // (`linkedAncestorOf`): a project install skips it, a global one never
    // does. getcwd() resolves links on POSIX, so the logical current folder
    // a Windows junction keeps is stubbed over the real one.
    const asmAt = async (real: string, logical: string, ...args: string[]) => {
      const saved = process.cwd();
      process.chdir(real);
      const spy = vi.spyOn(process, "cwd").mockReturnValue(logical);
      try {
        return await runCliInProcess(args, { env: { HOME: home } });
      } finally {
        spy.mockRestore();
        process.chdir(saved);
      }
    };

    test("scope: a project reinstall -f under a current folder reached through a link replaces the project's copy, as before", async () => {
      const realProj = join(base, "P");
      const target = join(realProj, ".claude", "skills", "w4");
      await writeSkill(target, "w4", "OLD");
      const viaLink = join(base, "L");
      await symlink(realProj, viaLink);
      const res = await asmAt(
        realProj,
        viaLink,
        "install",
        join(other, "skills", "w4"),
        "-p",
        "claude",
        "-s",
        "project",
        "-y",
        "-f",
      );
      expect(res.exitCode).toBe(0);
      expect(await readFile(join(target, "notes.md"), "utf-8")).toBe("OTHER\n");
    });

    test("scope: a global reinstall -f is refused even when the current folder is the linked provider folder", async () => {
      await linkProvider();
      const before = await snapshotTree(mine);
      const res = await asmAt(
        join(mine, "skills"),
        join(home, ".claude", "skills"),
        "install",
        join(other, "skills", "w4"),
        ...global,
        "-f",
      );
      expectRefused(res);
      await expectMineIntact(before);
    });

    test("--method vercel: the refusal says `npx skills add` ran first, not that nothing was copied", async () => {
      await linkProvider();
      // A stand-in npx: `npx skills add` "succeeds" without writing anything.
      const bin = join(base, "bin");
      await mkdir(bin);
      await writeFile(join(bin, "npx"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      const before = await snapshotTree(mine);
      const res = await runCliInProcess(
        [
          "install",
          join(other, "skills", "w4"),
          "--method",
          "vercel",
          ...global,
          "-f",
        ],
        {
          cwd: base,
          env: { HOME: home, PATH: `${bin}:${process.env.PATH}` },
        },
      );
      expect(res.exitCode).toBe(1);
      const out = res.stdout + res.stderr;
      expect(out).toContain("Vercel skills CLI install completed");
      expect(out).toContain(`really lives at ${realW4()}.`);
      expect(out).toContain(
        "asm removed and copied nothing, but `npx skills add` ran first and may already have written into the current folder.",
      );
      expect(out).not.toContain("Nothing was removed or copied");
      await expectMineIntact(before);
    });

    test("scope: a global bundle install --force is refused even when the current folder is the linked provider folder", async () => {
      await linkProvider();
      const bundlePath = join(base, "w4-bundle.json");
      await writeFile(
        bundlePath,
        JSON.stringify({
          version: 1,
          name: "w4-bundle",
          description: "d",
          author: "tester",
          createdAt: new Date().toISOString(),
          skills: [
            {
              name: "w4",
              installUrl: join(other, "skills", "w4"),
              description: "d",
              version: "1.0.0",
            },
          ],
        }),
      );
      const before = await snapshotTree(mine);
      const res = await asmAt(
        join(mine, "skills"),
        join(home, ".claude", "skills"),
        "bundle",
        "install",
        bundlePath,
        "--json",
        "--force",
        "--tool",
        "claude",
        "--scope",
        "global",
        "--yes",
      );
      expect(res.exitCode).toBe(1);
      const out = JSON.parse(res.stdout);
      expect(out.results[0].status).toBe("failed");
      expect(out.results[0].reason).toContain(`really lives at ${realW4()}.`);
      await expectMineIntact(before);
    });
  },
);

// ─── CLI integration: an execute-time failure exits non-zero (#1027) ───────
//
// A skill that failed while being copied was listed as failed, but the
// command exited 0 outside --library, so scripts and CI read it as a success;
// --json printed `[]` and --machine `status: "ok"`. w-bad's installed copy
// holds a read-only folder, so its reinstall cannot replace locked/x.md
// (EACCES) on every run; root ignores the mode, hence the skip.

describe.skipIf(
  process.platform === "win32" ||
    (typeof process.getuid === "function" && process.getuid() === 0),
)(
  "CLI integration: install exits non-zero when a skill fails at execute time (#1027)",
  () => {
    let base: string;
    let home: string;
    let batch: string;
    let skills: string;

    const writeSkill = async (dir: string, name: string) => {
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "SKILL.md"),
        `---\nname: ${name}\ndescription: "Use when testing. Does a thing."\nlicense: MIT\nmetadata:\n  version: 1.0.0\n---\n\n# ${name}\n`,
      );
    };

    beforeEach(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "asm-1027-cli-")));
      home = join(base, "h");
      batch = join(base, "batch");
      skills = join(home, ".claude", "skills");
      await writeSkill(join(batch, "w-ok"), "w-ok");
      await writeSkill(join(batch, "w-bad"), "w-bad");
      await mkdir(join(batch, "w-bad", "locked"));
      await writeFile(join(batch, "w-bad", "locked", "x.md"), "new\n");
      await writeSkill(join(skills, "w-bad"), "w-bad");
      await mkdir(join(skills, "w-bad", "locked"));
      await writeFile(join(skills, "w-bad", "locked", "x.md"), "old\n");
      await chmod(join(skills, "w-bad", "locked"), 0o555);
    });

    afterEach(async () => {
      await chmod(join(skills, "w-bad", "locked"), 0o755).catch(() => {});
      await rm(base, { recursive: true, force: true });
    });

    const asm = (...args: string[]) =>
      runCliInProcess(args, { cwd: base, env: { HOME: home } });
    const global = ["-p", "claude", "-s", "global", "-y"];
    const okInstalled = () =>
      readFile(join(skills, "w-ok", "SKILL.md"), "utf-8");
    const writeBundle = async () => {
      const path = join(base, "mixed-bundle.json");
      const entry = (name: string) => ({
        name,
        installUrl: join(batch, name),
        description: "d",
        version: "1.0.0",
      });
      await writeFile(
        path,
        JSON.stringify({
          version: 1,
          name: "mixed",
          description: "d",
          author: "tester",
          createdAt: new Date().toISOString(),
          skills: [entry("w-bad"), entry("w-ok")],
        }),
      );
      return path;
    };

    test("one skill: exit 1, the summary names it, no Done!", async () => {
      const res = await asm("install", join(batch, "w-bad"), ...global);
      expect(res.exitCode).toBe(1);
      expect(res.stderr).toContain("1 skill(s) failed to install:");
      expect(
        res.stderr
          .split("\n")
          .find((l) => l.includes("✗ w-bad: Failed to install: ")),
      ).toContain("EACCES");
      expect(res.stderr).not.toContain("Done!");
    });

    test("--all, one skill failing: the other installs, exit 1, the failed one named", async () => {
      const res = await asm("install", batch, "--all", ...global);
      expect(res.exitCode).toBe(1);
      expect(await okInstalled()).toContain("# w-ok");
      expect(res.stdout).toMatch(/✓ w-ok installed to /);
      expect(res.stderr).toContain("1 skill(s) failed to install:");
      expect(res.stderr).toContain("✗ w-bad: ");
      expect(res.stderr).not.toContain("Done!");
    });

    test("--json, --all with one failing: one JSON document with installed and failed, exit 1", async () => {
      const res = await asm("install", batch, "--all", ...global, "--json");
      expect(res.exitCode).toBe(1);
      const out = JSON.parse(res.stdout);
      expect(out.success).toBe(false);
      expect(out.error).toBe("1 skill(s) failed to install: w-bad");
      expect(out.installed.map((r: { name: string }) => r.name)).toEqual([
        "w-ok",
      ]);
      expect(out.installed[0].path).toBe(join(skills, "w-ok"));
      expect(out.failed).toHaveLength(1);
      expect(out.failed[0].name).toBe("w-bad");
      expect(out.failed[0].error).toContain("EACCES");
      expect(await okInstalled()).toContain("# w-ok");
    });

    test("--json, one skill: success false, nothing installed, exit 1", async () => {
      const res = await asm(
        "install",
        join(batch, "w-bad"),
        ...global,
        "--json",
      );
      expect(res.exitCode).toBe(1);
      const out = JSON.parse(res.stdout);
      expect(out.success).toBe(false);
      expect(out.installed).toEqual([]);
      expect(out.failed.map((f: { name: string }) => f.name)).toEqual([
        "w-bad",
      ]);
    });

    test("--machine, --all with one failing: an INSTALL_FAILED envelope with installed and failed in details, exit 1", async () => {
      const res = await asm("install", batch, "--all", ...global, "--machine");
      expect(res.exitCode).toBe(1);
      const env = JSON.parse(res.stdout);
      expect(env.status).toBe("error");
      expect(env.error.code).toBe("INSTALL_FAILED");
      expect(env.error.message).toBe("1 skill(s) failed to install: w-bad");
      expect(env.error.details.installed).toHaveLength(1);
      expect(env.error.details.installed[0]).toMatchObject({
        name: "w-ok",
        path: join(skills, "w-ok"),
      });
      expect(env.error.details.failed[0].name).toBe("w-bad");
      expect(env.error.details.failed[0].error).toContain("EACCES");
      expect(await okInstalled()).toContain("# w-ok");
    });

    test("--library, --all with one failing: the other is saved, exit 1, the failed one named", async () => {
      const first = await asm(
        "install",
        join(batch, "w-bad"),
        "--library",
        "-y",
      );
      expect(first.exitCode).toBe(0);
      const res = await asm("install", batch, "--library", "--all", "-y");
      expect(res.exitCode).toBe(1);
      expect(res.stderr).toContain("1 skill(s) failed to install:");
      expect(res.stderr).toMatch(/✗ w-bad: Library skill already exists/);
      expect(res.stdout).toMatch(/✓ w-ok installed to /);
    });

    test("bundle install with one failing: the other installs, exit 1, human and --json", async () => {
      const bundle = await writeBundle();
      const human = await asm(
        "bundle",
        "install",
        bundle,
        "--force",
        ...global,
      );
      expect(human.exitCode).toBe(1);
      expect(
        human.stderr.split("\n").find((l) => l.includes("!!! w-bad: ")),
      ).toContain("EACCES");
      expect(human.stderr).toContain("1 installed");
      expect(human.stderr).toContain("1 failed");
      expect(await okInstalled()).toContain("# w-ok");

      const json = await asm(
        "bundle",
        "install",
        bundle,
        "--force",
        ...global,
        "--json",
      );
      expect(json.exitCode).toBe(1);
      const out = JSON.parse(json.stdout);
      expect(out.failed).toBe(1);
      expect(out.installed).toBe(1);
    });

    // The issue's steps: the target is a link to a path that does not exist.
    for (const flags of [[], ["-f"], ["--json"], ["--machine"]]) {
      test(`a dangling link at the target (${flags.join(" ") || "plain"}): unlinked, never followed, installed, exit 0`, async () => {
        const target = join(skills, "w-ok");
        await symlink(join(base, "nowhere"), target);
        const res = await asm(
          "install",
          join(batch, "w-ok"),
          ...global,
          ...flags,
        );
        expect(res.exitCode).toBe(0);
        expect((await lstat(target)).isDirectory()).toBe(true);
        expect(await okInstalled()).toContain("# w-ok");
        expect(existsSync(join(base, "nowhere"))).toBe(false);
        expect(res.stdout + res.stderr).not.toContain("EISDIR");
      });
    }

    test("a dangling link at a bundle skill's target: unlinked, never followed, installed, exit 0", async () => {
      await chmod(join(skills, "w-bad", "locked"), 0o755);
      await rm(join(skills, "w-bad"), { recursive: true });
      await symlink(join(base, "nowhere"), join(skills, "w-ok"));
      await symlink(join(base, "nowhere-2"), join(skills, "w-bad"));
      const res = await asm(
        "bundle",
        "install",
        await writeBundle(),
        ...global,
      );
      expect(res.exitCode).toBe(0);
      expect(await okInstalled()).toContain("# w-ok");
      expect((await lstat(join(skills, "w-bad"))).isDirectory()).toBe(true);
      expect(existsSync(join(base, "nowhere"))).toBe(false);
      expect(existsSync(join(base, "nowhere-2"))).toBe(false);
    });
  },
);

// ─── CLI integration: install -p all (#908) ─────────────────────────────────

describe("CLI integration: install -p all detects agents (#908)", () => {
  test("installs only to providers whose agent home exists and names the rest", async () => {
    const src = await mkdtemp(join(tmpdir(), "asm-908-src-"));
    const skillDir = join(src, "detect-908-skill");
    const claudeHome = join(homedir(), ".claude");
    const providers = getDefaultConfig().providers;
    try {
      await mkdir(skillDir, { recursive: true });
      await writeFile(
        join(skillDir, "SKILL.md"),
        "---\nname: detect-908-skill\nversion: 1.0.0\n---\n# Detect\n",
      );
      await mkdir(claudeHome, { recursive: true });
      const absentBefore = providers.filter(
        (p) => !existsSync(getAgentHome(p)),
      );
      expect(absentBefore.length).toBeGreaterThan(0);

      const { stderr, exitCode } = await runCLI(
        "install",
        skillDir,
        "-p",
        "all",
        "-s",
        "global",
        "--yes",
        "--json",
      );
      expect(exitCode).toBe(0);
      expect(stderr).toContain(formatSkippedProviders(absentBefore));
      for (const p of absentBefore) {
        expect(existsSync(getAgentHome(p))).toBe(false);
      }
      expect(existsSync(join(claudeHome, "skills", "detect-908-skill"))).toBe(
        true,
      );
    } finally {
      await runCLI("uninstall", "detect-908-skill", "--yes");
      await rm(src, { recursive: true, force: true });
    }
  });

  test("--all-enabled alone implies -p all and keeps absent providers", async () => {
    const src = await mkdtemp(join(tmpdir(), "asm-908-all-"));
    const skillDir = join(src, "enabled-908-skill");
    const providers = getDefaultConfig().providers;
    const absentBefore = providers.filter((p) => !existsSync(getAgentHome(p)));
    try {
      await mkdir(skillDir, { recursive: true });
      await writeFile(
        join(skillDir, "SKILL.md"),
        "---\nname: enabled-908-skill\nversion: 1.0.0\n---\n# Enabled\n",
      );
      expect(absentBefore.length).toBeGreaterThan(0);
      const { stderr, exitCode } = await runCLI(
        "install",
        skillDir,
        "--all-enabled",
        "-s",
        "global",
        "--yes",
        "--json",
      );
      expect(exitCode).toBe(0);
      expect(stderr).not.toContain("whose agent is not installed");
      const target = providers.find((p) => p.name === "codex")!;
      expect(
        existsSync(join(getAgentHome(target), "skills", "enabled-908-skill")),
      ).toBe(true);
    } finally {
      await runCLI("uninstall", "enabled-908-skill", "--yes");
      for (const p of absentBefore) {
        await rm(getAgentHome(p), { recursive: true, force: true });
      }
      await rm(src, { recursive: true, force: true });
    }
  });

  test("--all-enabled rejects a single named provider", async () => {
    const { stderr, exitCode } = await runCLI(
      "install",
      "./x",
      "-p",
      "claude",
      "--all-enabled",
    );
    expect(exitCode).toBe(2);
    expect(stderr).toContain('--all-enabled applies only with "-p all"');
  });

  test("--all-enabled is refused outside install", async () => {
    const { stderr, exitCode } = await runCLI("list", "--all-enabled");
    expect(exitCode).toBe(2);
    expect(stderr).toContain("--all-enabled applies only to");
  });
});

// ─── CLI integration: install --library ─────────────────────────────────────

describe("CLI integration: install --library", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "asm-test-install-library-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  test("installs selected local skills into the neutral library", async () => {
    const sourceDir = join(tempDir, "source");
    await mkdir(join(sourceDir, "one"), { recursive: true });
    await mkdir(join(sourceDir, "two"), { recursive: true });
    await writeFile(
      join(sourceDir, "one", "SKILL.md"),
      `---\nname: one\nversion: 1.0.0\n---\n# One\n`,
    );
    await writeFile(
      join(sourceDir, "two", "SKILL.md"),
      `---\nname: two\nversion: 1.0.0\n---\n# Two\n`,
    );

    const homeDir = join(tempDir, "home");
    const res = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "install",
        sourceDir,
        "--library",
        "--all",
        "-y",
        "--json",
      ],
      {
        env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
      },
    );

    expect(res.exitCode).toBe(0);
    const jsonStart = res.stdout.lastIndexOf("[\n  {");
    expect(jsonStart).toBeGreaterThanOrEqual(0);
    const payload = JSON.parse(res.stdout.slice(jsonStart).trim());
    expect(payload.map((r: { name: string }) => r.name).sort()).toEqual([
      "one",
      "two",
    ]);

    const librarySkillsDir = join(
      homeDir,
      ".config",
      "agent-skill-manager",
      "library",
      "skills",
    );
    await expect(
      readFile(join(librarySkillsDir, "one", "SKILL.md"), "utf-8"),
    ).resolves.toContain("# One");
    await expect(
      readFile(join(librarySkillsDir, "two", "SKILL.md"), "utf-8"),
    ).resolves.toContain("# Two");
    await expect(
      readFile(
        join(
          homeDir,
          ".config",
          "agent-skill-manager",
          "library",
          "library-lock.json",
        ),
        "utf-8",
      ),
    ).resolves.toContain('"one"');
    await expect(
      lstat(join(homeDir, ".claude", "skills", "one")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("library list --json returns centrally installed skills", async () => {
    const source = join(tempDir, "source");
    await mkdir(join(source, "skills", "one"), { recursive: true });
    await writeFile(
      join(source, "skills", "one", "SKILL.md"),
      "---\nname: one\nversion: 1.0.0\n---\n# One\n",
    );

    const homeDir = join(tempDir, "home");
    await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "install",
        source,
        "--library",
        "--all",
        "-y",
        "--json",
      ],
      {
        env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
      },
    );

    const res = await runCliInProcess(
      ["npx", "tsx", CLI_BIN, "library", "list", "--json"],
      {
        env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
      },
    );

    expect(res.exitCode).toBe(0);
    const rows = JSON.parse(res.stdout);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      dirName: "one",
      name: "one",
      version: "1.0.0",
      source: "local:" + source,
      skillPath: "skills/one",
    });
  });

  test("library update refreshes a local-source skill and outputs JSON summary", async () => {
    const source = join(tempDir, "source");
    const sourceSkillDir = join(source, "skills", "brainstorming");
    await mkdir(sourceSkillDir, { recursive: true });
    await writeFile(
      join(sourceSkillDir, "SKILL.md"),
      "---\nname: brainstorming\nversion: 1.0.0\n---\n# Old\n",
    );

    const homeDir = join(tempDir, "home");
    const installRes = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "install",
        source,
        "--library",
        "--all",
        "-y",
        "--json",
      ],
      { env: { ...process.env, HOME: homeDir, NO_COLOR: "1" } },
    );
    expect(installRes.exitCode).toBe(0);

    await writeFile(
      join(sourceSkillDir, "SKILL.md"),
      "---\nname: brainstorming\nversion: 2.0.0\n---\n# New\n",
    );

    const updateRes = await runCliInProcess(
      ["npx", "tsx", CLI_BIN, "library", "update", "brainstorming", "--json"],
      { env: { ...process.env, HOME: homeDir, NO_COLOR: "1" } },
    );

    expect(updateRes.exitCode).toBe(0);
    const payload = JSON.parse(updateRes.stdout);
    expect(payload.results[0]).toMatchObject({
      name: "brainstorming",
      status: "updated",
      oldVersion: "1.0.0",
      newVersion: "2.0.0",
    });
    await expect(
      readFile(
        join(
          homeDir,
          ".config",
          "agent-skill-manager",
          "library",
          "skills",
          "brainstorming",
          "SKILL.md",
        ),
        "utf-8",
      ),
    ).resolves.toContain("# New");
  });

  test("install --library records a root skillPath that library update can refresh", async () => {
    const sourceSkillDir = join(tempDir, "root-skill");
    await mkdir(sourceSkillDir, { recursive: true });
    await writeFile(
      join(sourceSkillDir, "SKILL.md"),
      "---\nname: root-skill\nversion: 1.0.0\n---\n# Old Root\n",
    );

    const homeDir = join(tempDir, "home-root-library");
    const installRes = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "install",
        sourceSkillDir,
        "--library",
        "-y",
        "--json",
      ],
      { env: { ...process.env, HOME: homeDir, NO_COLOR: "1" } },
    );
    expect(installRes.exitCode).toBe(0);
    const lock = JSON.parse(
      await readFile(
        join(
          homeDir,
          ".config",
          "agent-skill-manager",
          "library",
          "library-lock.json",
        ),
        "utf-8",
      ),
    );
    expect(lock.skills["root-skill"]).toMatchObject({
      name: "root-skill",
      skillPath: "",
    });

    await writeFile(
      join(sourceSkillDir, "SKILL.md"),
      "---\nname: root-skill\nversion: 2.0.0\n---\n# New Root\n",
    );

    const updateRes = await runCliInProcess(
      ["npx", "tsx", CLI_BIN, "library", "update", "root-skill", "--json"],
      { env: { ...process.env, HOME: homeDir, NO_COLOR: "1" } },
    );

    expect(updateRes.exitCode).toBe(0);
    const payload = JSON.parse(updateRes.stdout);
    expect(payload.results[0]).toMatchObject({
      name: "root-skill",
      status: "updated",
      oldVersion: "1.0.0",
      newVersion: "2.0.0",
    });
    await expect(
      readFile(
        join(
          homeDir,
          ".config",
          "agent-skill-manager",
          "library",
          "skills",
          "root-skill",
          "SKILL.md",
        ),
        "utf-8",
      ),
    ).resolves.toContain("# New Root");
  });

  test("library update unknown skill suggests library list and exits 1 with JSON summary", async () => {
    const homeDir = join(tempDir, "home");
    const res = await runCliInProcess(
      ["npx", "tsx", CLI_BIN, "library", "update", "missing", "--json"],
      { env: { ...process.env, HOME: homeDir, NO_COLOR: "1" } },
    );

    expect(res.exitCode).toBe(1);
    const payload = JSON.parse(res.stdout);
    expect(payload.failedCount).toBe(1);
    expect(payload.results[0]).toMatchObject({
      name: "missing",
      status: "failed",
      reason: 'Library skill "missing" not found. Run "asm library list".',
    });
  });

  test("library update --all --json reports partial failures with counts", async () => {
    const source = join(tempDir, "source");
    await mkdir(join(source, "skills", "good"), { recursive: true });
    await mkdir(join(source, "skills", "bad"), { recursive: true });
    await writeFile(
      join(source, "skills", "good", "SKILL.md"),
      "---\nname: good\nversion: 1.0.0\n---\n# Good Old\n",
    );
    await writeFile(
      join(source, "skills", "bad", "SKILL.md"),
      "---\nname: bad\nversion: 1.0.0\n---\n# Bad Old\n",
    );

    const homeDir = join(tempDir, "home");
    const installRes = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "install",
        source,
        "--library",
        "--all",
        "-y",
        "--json",
      ],
      { env: { ...process.env, HOME: homeDir, NO_COLOR: "1" } },
    );
    expect(installRes.exitCode).toBe(0);

    await writeFile(
      join(source, "skills", "good", "SKILL.md"),
      "---\nname: good\nversion: 2.0.0\n---\n# Good New\n",
    );
    await rm(join(source, "skills", "bad", "SKILL.md"), { force: true });

    const updateRes = await runCliInProcess(
      ["npx", "tsx", CLI_BIN, "library", "update", "--all", "--json"],
      { env: { ...process.env, HOME: homeDir, NO_COLOR: "1" } },
    );

    expect(updateRes.exitCode).toBe(1);
    const payload = JSON.parse(updateRes.stdout);
    expect(payload.updatedCount).toBe(1);
    expect(payload.failedCount).toBe(1);
    expect(payload.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "good", status: "updated" }),
        expect.objectContaining({ name: "bad", status: "failed" }),
      ]),
    );
  });

  test("activate links a library skill into a project provider", async () => {
    const source = join(tempDir, "source");
    const sourceSkillDir = join(source, "skills", "brainstorming");
    await mkdir(sourceSkillDir, { recursive: true });
    await writeFile(
      join(sourceSkillDir, "SKILL.md"),
      "---\nname: brainstorming\nversion: 1.0.0\n---\n# Brainstorming\n",
    );

    const homeDir = join(tempDir, "home");
    const installRes = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "install",
        sourceSkillDir,
        "--library",
        "-y",
        "--json",
      ],
      {
        env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
      },
    );
    expect(installRes.exitCode).toBe(0);

    const projectDir = join(tempDir, "project");
    await mkdir(projectDir, { recursive: true });
    const activateRes = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "activate",
        "brainstorming",
        "-p",
        "codex",
        "-s",
        "project",
        "--json",
      ],
      {
        cwd: projectDir,
        env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
      },
    );

    expect(activateRes.exitCode).toBe(0);
    const payload = JSON.parse(activateRes.stdout);
    expect(payload.name).toBe("brainstorming");

    const targetPath = join(projectDir, ".codex", "skills", "brainstorming");
    const libraryPath = join(
      homeDir,
      ".config",
      "agent-skill-manager",
      "library",
      "skills",
      "brainstorming",
    );
    expect((await lstat(targetPath)).isSymbolicLink()).toBe(true);
    await expect(readlink(targetPath)).resolves.toBe(libraryPath);
  });

  test("activate unknown library skill exits with actionable message", async () => {
    const homeDir = join(tempDir, "home");
    const projectDir = join(tempDir, "project");
    await mkdir(projectDir, { recursive: true });

    const res = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "activate",
        "missing-skill",
        "-p",
        "codex",
        "-s",
        "project",
      ],
      {
        cwd: projectDir,
        env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
      },
    );

    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('Library skill "missing-skill" not found');
    expect(res.stderr).toContain("asm library list");
  });

  test("activate refuses existing target without force", async () => {
    const source = join(tempDir, "source");
    const sourceSkillDir = join(source, "skills", "brainstorming");
    await mkdir(sourceSkillDir, { recursive: true });
    await writeFile(
      join(sourceSkillDir, "SKILL.md"),
      "---\nname: brainstorming\nversion: 1.0.0\n---\n# Brainstorming\n",
    );

    const homeDir = join(tempDir, "home");
    const installRes = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "install",
        sourceSkillDir,
        "--library",
        "-y",
        "--json",
      ],
      {
        env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
      },
    );
    expect(installRes.exitCode).toBe(0);

    const projectDir = join(tempDir, "project");
    const targetPath = join(projectDir, ".codex", "skills", "brainstorming");
    await mkdir(targetPath, { recursive: true });

    const res = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "activate",
        "brainstorming",
        "-p",
        "codex",
        "-s",
        "project",
      ],
      {
        cwd: projectDir,
        env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
      },
    );

    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("Target already exists");
    expect(res.stderr).toContain("--force");
  });

  test("deactivate removes a project activation symlink after install+activate", async () => {
    const source = join(tempDir, "source");
    const sourceSkillDir = join(source, "skills", "brainstorming");
    await mkdir(sourceSkillDir, { recursive: true });
    await writeFile(
      join(sourceSkillDir, "SKILL.md"),
      "---\nname: brainstorming\nversion: 1.0.0\n---\n# Brainstorming\n",
    );

    const homeDir = join(tempDir, "home");
    const installRes = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "install",
        sourceSkillDir,
        "--library",
        "-y",
        "--json",
      ],
      {
        env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
      },
    );
    expect(installRes.exitCode).toBe(0);

    const projectDir = join(tempDir, "project");
    await mkdir(projectDir, { recursive: true });
    const activateRes = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "activate",
        "brainstorming",
        "-p",
        "codex",
        "-s",
        "project",
        "--json",
      ],
      {
        cwd: projectDir,
        env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
      },
    );
    expect(activateRes.exitCode).toBe(0);

    const targetPath = join(projectDir, ".codex", "skills", "brainstorming");
    expect((await lstat(targetPath)).isSymbolicLink()).toBe(true);
    const resolvedProjectDir = await realpath(projectDir);
    const resolvedTargetPath = join(
      resolvedProjectDir,
      ".codex",
      "skills",
      "brainstorming",
    );

    const deactivateRes = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "deactivate",
        "brainstorming",
        "-p",
        "codex",
        "-s",
        "project",
        "--json",
      ],
      {
        cwd: projectDir,
        env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
      },
    );

    expect(deactivateRes.exitCode).toBe(0);
    const payload = JSON.parse(deactivateRes.stdout);
    expect(payload).toMatchObject({
      name: "brainstorming",
      provider: "codex",
      scope: "project",
      path: resolvedTargetPath,
    });
    await expect(lstat(targetPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      readFile(
        join(
          homeDir,
          ".config",
          "agent-skill-manager",
          "library",
          "skills",
          "brainstorming",
          "SKILL.md",
        ),
        "utf-8",
      ),
    ).resolves.toContain("# Brainstorming");
  });

  test("deactivate refuses a real provider directory", async () => {
    const homeDir = join(tempDir, "home");
    const projectDir = join(tempDir, "project");
    const targetPath = join(projectDir, ".codex", "skills", "brainstorming");
    await mkdir(targetPath, { recursive: true });

    const res = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "deactivate",
        "brainstorming",
        "-p",
        "codex",
        "-s",
        "project",
      ],
      {
        cwd: projectDir,
        env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
      },
    );

    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("Refusing to deactivate non-symlink target");
    expect(res.stderr).not.toMatch(/\n\s+at\s+/);
    await expect(lstat(targetPath)).resolves.toBeTruthy();
  });

  test("deactivate reports missing activation", async () => {
    const homeDir = join(tempDir, "home");
    const projectDir = join(tempDir, "project");
    await mkdir(projectDir, { recursive: true });

    const res = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "deactivate",
        "brainstorming",
        "-p",
        "codex",
        "-s",
        "project",
      ],
      {
        cwd: projectDir,
        env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
      },
    );

    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('Skill "brainstorming" is not active');
    expect(res.stderr).not.toMatch(/\n\s+at\s+/);
  });

  test("deactivate missing activation --json returns structured error", async () => {
    const homeDir = join(tempDir, "home");
    const projectDir = join(tempDir, "project");
    await mkdir(projectDir, { recursive: true });

    const res = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "deactivate",
        "brainstorming",
        "-p",
        "codex",
        "-s",
        "project",
        "--json",
      ],
      {
        cwd: projectDir,
        env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
      },
    );

    expect(res.exitCode).toBe(1);
    expect(JSON.parse(res.stdout)).toEqual({
      error: 'Skill "brainstorming" is not active for codex/project.',
    });
    expect(res.stderr).not.toMatch(/\n\s+at\s+/);
  });

  test("deactivate unknown provider exits 2 with usage error", async () => {
    const homeDir = join(tempDir, "home");
    const projectDir = join(tempDir, "project");
    await mkdir(projectDir, { recursive: true });

    const res = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "deactivate",
        "brainstorming",
        "-p",
        "no-such-provider",
        "-s",
        "project",
        "--json",
      ],
      {
        cwd: projectDir,
        env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
      },
    );

    expect(res.exitCode).toBe(2);
    expect(res.stderr).toContain("Unknown provider");
    expect(res.stdout).toBe("");
    expect(res.stderr).not.toMatch(/\n\s+at\s+/);
  });

  // Dismissing the interactive scope picker (Esc, or Enter with nothing
  // checked) makes resolveInstallScope throw. Like `asm install`, activate
  // and deactivate must render that as a clean "Error:" line — not a
  // "Fatal error:" stack dump from the bin-level catch.
  test("activate exits 1 cleanly when the scope picker is dismissed", async () => {
    const homeDir = join(tempDir, "home");
    const projectDir = join(tempDir, "project");
    await mkdir(projectDir, { recursive: true });

    const librarySkillDir = join(
      homeDir,
      ".config",
      "agent-skill-manager",
      "library",
      "skills",
      "brainstorming",
    );
    await mkdir(librarySkillDir, { recursive: true });
    await writeFile(
      join(librarySkillDir, "SKILL.md"),
      "---\nname: brainstorming\nversion: 1.0.0\n---\n# Brainstorming\n",
    );
    await writeFile(
      join(
        homeDir,
        ".config",
        "agent-skill-manager",
        "library",
        "library-lock.json",
      ),
      JSON.stringify(
        {
          version: 1,
          skills: {
            brainstorming: {
              name: "brainstorming",
              version: "1.0.0",
              source: "local:/existing",
              sourceType: "local",
              commitHash: "unknown",
              ref: "main",
              skillPath: "brainstorming",
              libraryPath: librarySkillDir,
              installedAt: "2026-01-01T00:00:00.000Z",
            },
          },
        },
        null,
        2,
      ) + "\n",
    );

    const origIsTTY = process.stdin.isTTY;
    const pickerSpy = vi
      .spyOn(checkboxPickerMod, "checkboxPicker")
      .mockResolvedValue([]);
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      configurable: true,
    });
    try {
      const res = await runCliInProcess(
        ["npx", "tsx", CLI_BIN, "activate", "brainstorming", "-p", "codex"],
        {
          cwd: projectDir,
          env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
        },
      );

      expect(pickerSpy).toHaveBeenCalled();
      expect(res.exitCode).toBe(1);
      expect(res.stderr).toContain("No scope selected. Aborting.");
      expect(res.stderr).not.toContain("Fatal error");
      expect(res.stderr).not.toMatch(/\n\s+at\s+/);
    } finally {
      Object.defineProperty(process.stdin, "isTTY", {
        value: origIsTTY,
        configurable: true,
      });
      pickerSpy.mockRestore();
    }
  });

  test("deactivate exits 1 cleanly when the scope picker is dismissed", async () => {
    const homeDir = join(tempDir, "home");
    const projectDir = join(tempDir, "project");
    await mkdir(projectDir, { recursive: true });

    const origIsTTY = process.stdin.isTTY;
    const pickerSpy = vi
      .spyOn(checkboxPickerMod, "checkboxPicker")
      .mockResolvedValue([]);
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      configurable: true,
    });
    try {
      const res = await runCliInProcess(
        ["npx", "tsx", CLI_BIN, "deactivate", "brainstorming", "-p", "codex"],
        {
          cwd: projectDir,
          env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
        },
      );

      expect(pickerSpy).toHaveBeenCalled();
      expect(res.exitCode).toBe(1);
      expect(res.stderr).toContain("No scope selected. Aborting.");
      expect(res.stderr).not.toContain("Fatal error");
      expect(res.stderr).not.toMatch(/\n\s+at\s+/);
    } finally {
      Object.defineProperty(process.stdin, "isTTY", {
        value: origIsTTY,
        configurable: true,
      });
      pickerSpy.mockRestore();
    }
  });

  test("deactivate --json emits a structured error when the scope picker is dismissed", async () => {
    const homeDir = join(tempDir, "home");
    const projectDir = join(tempDir, "project");
    await mkdir(projectDir, { recursive: true });

    const origIsTTY = process.stdin.isTTY;
    const pickerSpy = vi
      .spyOn(checkboxPickerMod, "checkboxPicker")
      .mockResolvedValue([]);
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      configurable: true,
    });
    try {
      const res = await runCliInProcess(
        [
          "npx",
          "tsx",
          CLI_BIN,
          "deactivate",
          "brainstorming",
          "-p",
          "codex",
          "--json",
        ],
        {
          cwd: projectDir,
          env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
        },
      );

      expect(pickerSpy).toHaveBeenCalled();
      expect(res.exitCode).toBe(1);
      expect(JSON.parse(res.stdout)).toEqual({
        error: "No scope selected. Aborting.",
      });
      expect(res.stderr).not.toContain("Fatal error");
      expect(res.stderr).not.toMatch(/\n\s+at\s+/);
    } finally {
      Object.defineProperty(process.stdin, "isTTY", {
        value: origIsTTY,
        configurable: true,
      });
      pickerSpy.mockRestore();
    }
  });

  test("install --library previews the library tool and target, not a provider", async () => {
    const sourceSkillDir = join(tempDir, "source", "library-preview");
    await mkdir(sourceSkillDir, { recursive: true });
    await writeFile(
      join(sourceSkillDir, "SKILL.md"),
      `---\nname: library-preview\nversion: 1.0.0\n---\n# Library preview\n`,
    );

    const homeDir = join(tempDir, "home");
    const librarySkillDir = join(
      homeDir,
      ".config",
      "agent-skill-manager",
      "library",
      "skills",
      "library-preview",
    );

    const res = await runCliInProcess(
      ["npx", "tsx", CLI_BIN, "install", sourceSkillDir, "--library", "-y"],
      { env: { ...process.env, HOME: homeDir, NO_COLOR: "1" } },
    );

    expect(res.exitCode, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`).toBe(
      0,
    );
    expect(res.stdout).toContain("Tool:    Library");

    const targetLine = res.stdout
      .split("\n")
      .find((line) => line.includes("Target:"));
    expect(targetLine).toBeDefined();
    expect(targetLine).toContain(librarySkillDir);

    // A library install is provider-independent: the preview must not describe
    // a provider destination, provider scope, or an agents install (#798).
    expect(res.stdout).not.toContain("Tool:    Agents");
    expect(res.stdout).not.toContain("Scope:       Global");
    expect(res.stdout).not.toContain(
      join(".agents", "skills", "library-preview"),
    );

    // The reported install path is the library copy, not a provider one.
    expect(res.stderr).toContain(`to ${librarySkillDir}`);
    await expect(
      readFile(join(librarySkillDir, "SKILL.md"), "utf-8"),
    ).resolves.toContain("# Library preview");
  });

  test("batch library install shows Library settings without a scope line", async () => {
    const sourceDir = join(tempDir, "batch-source");
    await mkdir(join(sourceDir, "alpha"), { recursive: true });
    await mkdir(join(sourceDir, "beta"), { recursive: true });
    await writeFile(
      join(sourceDir, "alpha", "SKILL.md"),
      `---\nname: alpha\nversion: 1.0.0\n---\n# Alpha\n`,
    );
    await writeFile(
      join(sourceDir, "beta", "SKILL.md"),
      `---\nname: beta\nversion: 1.0.0\n---\n# Beta\n`,
    );

    const homeDir = join(tempDir, "home");
    const librarySkillsDir = join(
      homeDir,
      ".config",
      "agent-skill-manager",
      "library",
      "skills",
    );

    const res = await runCliInProcess(
      ["npx", "tsx", CLI_BIN, "install", sourceDir, "--all", "--library", "-y"],
      { env: { ...process.env, HOME: homeDir, NO_COLOR: "1" } },
    );

    expect(res.exitCode, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`).toBe(
      0,
    );

    const settingsStart = res.stdout.indexOf("Install settings:");
    expect(settingsStart).toBeGreaterThanOrEqual(0);
    const settings = res.stdout.slice(settingsStart);
    expect(settings).toContain("Tool:    Library");
    expect(settings).toContain(`Target:      ${librarySkillsDir}`);
    expect(settings).not.toMatch(/Scope:\s/);
    expect(res.stdout).toContain(`Target: ${join(librarySkillsDir, "alpha")}`);
    expect(res.stdout).toContain(`Target: ${join(librarySkillsDir, "beta")}`);

    await expect(
      readFile(join(librarySkillsDir, "alpha", "SKILL.md"), "utf-8"),
    ).resolves.toContain("# Alpha");
    await expect(
      readFile(join(librarySkillsDir, "beta", "SKILL.md"), "utf-8"),
    ).resolves.toContain("# Beta");
    await expect(
      lstat(join(homeDir, ".agents", "skills", "alpha")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("library install ignores a same-named provider copy and keeps it untouched", async () => {
    const sourceSkillDir = join(tempDir, "source", "isolation");
    await mkdir(sourceSkillDir, { recursive: true });
    await writeFile(
      join(sourceSkillDir, "SKILL.md"),
      `---\nname: isolation\nversion: 1.0.0\n---\n# Provider copy v1\n`,
    );

    const homeDir = join(tempDir, "home");
    const providerSkillDir = join(homeDir, ".agents", "skills", "isolation");
    const librarySkillDir = join(
      homeDir,
      ".config",
      "agent-skill-manager",
      "library",
      "skills",
      "isolation",
    );

    const providerInstall = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "install",
        sourceSkillDir,
        "-p",
        "agents",
        "-s",
        "global",
        "-y",
      ],
      { env: { ...process.env, HOME: homeDir, NO_COLOR: "1" } },
    );
    expect(
      providerInstall.exitCode,
      `stdout:\n${providerInstall.stdout}\nstderr:\n${providerInstall.stderr}`,
    ).toBe(0);
    await expect(
      readFile(join(providerSkillDir, "SKILL.md"), "utf-8"),
    ).resolves.toContain("# Provider copy v1");

    // Differentiate the two copies so the untouched provider copy is provable.
    await writeFile(
      join(sourceSkillDir, "SKILL.md"),
      `---\nname: isolation\nversion: 2.0.0\n---\n# Library copy v2\n`,
    );

    const libraryInstall = await runCliInProcess(
      ["npx", "tsx", CLI_BIN, "install", sourceSkillDir, "--library", "-y"],
      { env: { ...process.env, HOME: homeDir, NO_COLOR: "1" } },
    );

    expect(
      libraryInstall.exitCode,
      `stdout:\n${libraryInstall.stdout}\nstderr:\n${libraryInstall.stderr}`,
    ).toBe(0);
    expect(libraryInstall.stdout).toContain("[NEW]");
    expect(libraryInstall.stdout).not.toContain("UPDATE");
    expect(libraryInstall.stdout).not.toContain("LINK_AVAILABLE");
    expect(libraryInstall.stdout).not.toContain("Already installed in");

    await expect(
      readFile(join(librarySkillDir, "SKILL.md"), "utf-8"),
    ).resolves.toContain("# Library copy v2");
    await expect(
      readFile(join(providerSkillDir, "SKILL.md"), "utf-8"),
    ).resolves.toContain("# Provider copy v1");
  });

  test("reinstalling an existing library skill previews UPDATE and overwrites it", async () => {
    const sourceSkillDir = join(tempDir, "source", "refresh");
    await mkdir(sourceSkillDir, { recursive: true });
    await writeFile(
      join(sourceSkillDir, "SKILL.md"),
      `---\nname: refresh\nversion: 1.0.0\n---\n# Library v1\n`,
    );

    const homeDir = join(tempDir, "home");
    const librarySkillDir = join(
      homeDir,
      ".config",
      "agent-skill-manager",
      "library",
      "skills",
      "refresh",
    );

    const firstInstall = await runCliInProcess(
      ["npx", "tsx", CLI_BIN, "install", sourceSkillDir, "--library", "-y"],
      { env: { ...process.env, HOME: homeDir, NO_COLOR: "1" } },
    );
    expect(
      firstInstall.exitCode,
      `stdout:\n${firstInstall.stdout}\nstderr:\n${firstInstall.stderr}`,
    ).toBe(0);

    await writeFile(
      join(sourceSkillDir, "SKILL.md"),
      `---\nname: refresh\nversion: 2.0.0\n---\n# Library v2\n`,
    );

    // The library's own overwrite guard still applies: without --force the
    // preview reports EXISTS from library state and the copy is left alone.
    const guardedInstall = await runCliInProcess(
      ["npx", "tsx", CLI_BIN, "install", sourceSkillDir, "--library", "-y"],
      { env: { ...process.env, HOME: homeDir, NO_COLOR: "1" } },
    );
    expect(
      guardedInstall.exitCode,
      `stdout:\n${guardedInstall.stdout}\nstderr:\n${guardedInstall.stderr}`,
    ).not.toBe(0);
    expect(guardedInstall.stdout).toContain(
      "[EXISTS: 1.0.0 (--force to overwrite)]",
    );
    await expect(
      readFile(join(librarySkillDir, "SKILL.md"), "utf-8"),
    ).resolves.toContain("# Library v1");

    const forcedInstall = await runCliInProcess(
      [
        "npx",
        "tsx",
        CLI_BIN,
        "install",
        sourceSkillDir,
        "--library",
        "--force",
        "-y",
      ],
      { env: { ...process.env, HOME: homeDir, NO_COLOR: "1" } },
    );

    expect(
      forcedInstall.exitCode,
      `stdout:\n${forcedInstall.stdout}\nstderr:\n${forcedInstall.stderr}`,
    ).toBe(0);
    expect(forcedInstall.stdout).toContain("[UPDATE: 1.0.0 → 2.0.0]");
    await expect(
      readFile(join(librarySkillDir, "SKILL.md"), "utf-8"),
    ).resolves.toContain("# Library v2");
  });

  test("does not overwrite an existing library skill when only provider install exists", async () => {
    const homeDir = join(tempDir, "home");
    const providerSkillDir = join(homeDir, ".claude", "skills", "foo");
    await mkdir(providerSkillDir, { recursive: true });
    await writeFile(
      join(providerSkillDir, "SKILL.md"),
      `---\nname: foo\nversion: 1.0.0\n---\n# Existing provider\n`,
    );

    const librarySkillDir = join(
      homeDir,
      ".config",
      "agent-skill-manager",
      "library",
      "skills",
      "foo",
    );
    await mkdir(librarySkillDir, { recursive: true });
    await writeFile(
      join(librarySkillDir, "SKILL.md"),
      `---\nname: foo\nversion: 1.0.0\n---\n# Existing library\n`,
    );
    await mkdir(join(homeDir, ".config", "agent-skill-manager", "library"), {
      recursive: true,
    });
    await writeFile(
      join(
        homeDir,
        ".config",
        "agent-skill-manager",
        "library",
        "library-lock.json",
      ),
      JSON.stringify(
        {
          version: 1,
          skills: {
            foo: {
              name: "foo",
              version: "1.0.0",
              source: "local:/existing",
              sourceType: "local",
              commitHash: "unknown",
              ref: "main",
              skillPath: "foo",
              libraryPath: librarySkillDir,
              installedAt: "2026-01-01T00:00:00.000Z",
            },
          },
        },
        null,
        2,
      ) + "\n",
    );

    const sourceSkillDir = join(tempDir, "source", "foo");
    await mkdir(sourceSkillDir, { recursive: true });
    await writeFile(
      join(sourceSkillDir, "SKILL.md"),
      `---\nname: foo\nversion: 2.0.0\n---\n# New source\n`,
    );

    const res = await runCliInProcess(
      ["npx", "tsx", CLI_BIN, "install", sourceSkillDir, "--library", "-y"],
      {
        env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
      },
    );

    expect(
      res.exitCode,
      `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
    ).not.toBe(0);
    expect(`${res.stdout}\n${res.stderr}`).toMatch(
      /Library skill already exists|--force/,
    );

    // The preview must describe the library target and its own overwrite
    // guard, not the same-named provider copy (#798).
    expect(res.stdout).toContain("Tool:    Library");
    const targetLine = res.stdout
      .split("\n")
      .find((line) => line.includes("Target:"));
    expect(targetLine).toBeDefined();
    expect(targetLine).toContain(librarySkillDir);
    const statusLine = res.stdout
      .split("\n")
      .find((line) => line.includes("Status:"));
    expect(statusLine).toBeDefined();
    expect(statusLine).toContain("EXISTS:");
    expect(res.stdout).not.toContain("[NEW]");
    expect(res.stdout).not.toContain("[UPDATE");

    // Refused, so the existing library copy is untouched.
    const librarySkillMd = await readFile(
      join(librarySkillDir, "SKILL.md"),
      "utf-8",
    );
    expect(librarySkillMd).toContain("# Existing library");
    const providerSkillMd = await readFile(
      join(providerSkillDir, "SKILL.md"),
      "utf-8",
    );
    expect(providerSkillMd).toContain("# Existing provider");
  });

  test("rejects Vercel method for library installs before provider delegation", async () => {
    const homeDir = join(tempDir, "home");

    const sourceSkillDir = join(tempDir, "source-vercel", "foo");
    await mkdir(sourceSkillDir, { recursive: true });
    await writeFile(
      join(sourceSkillDir, "SKILL.md"),
      `---\nname: foo\nversion: 2.0.0\n---\n# New source\n`,
    );

    const fakeBinDir = join(tempDir, "fake-bin");
    await mkdir(fakeBinDir, { recursive: true });
    const fakeNpx = join(fakeBinDir, "npx");
    await writeFile(
      fakeNpx,
      `#!/bin/sh
	if [ "$1" = "--version" ]; then
	  echo "10.0.0"
	  exit 0
	fi
	echo "unexpected npx delegate"
	exit 42
	`,
    );
    await chmod(fakeNpx, 0o755);

    const res = await runCliInProcess(
      [
        process.env.npm_node_execpath || process.execPath,
        "--import",
        "tsx",
        CLI_BIN,
        "install",
        sourceSkillDir,
        "--library",
        "--method",
        "vercel",
        "-y",
        "--json",
      ],
      {
        env: {
          ...process.env,
          HOME: homeDir,
          NO_COLOR: "1",
          PATH: `${fakeBinDir}:${process.env.PATH}`,
        },
      },
    );

    expect(
      res.exitCode,
      `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
    ).not.toBe(0);
    expect(`${res.stdout}\n${res.stderr}`).toContain(
      "--library cannot be combined with --method vercel",
    );
    expect(`${res.stdout}\n${res.stderr}`).not.toContain(
      "unexpected npx delegate",
    );
    await expect(
      lstat(join(homeDir, ".claude", "skills", "foo")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      lstat(
        join(
          homeDir,
          ".config",
          "agent-skill-manager",
          "library",
          "skills",
          "foo",
        ),
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });
});

// ─── CLI integration: install registry resolution ─────────────────────────

describe("CLI integration: install registry resolution", () => {
  test("bare name resolves via registry when fetch returns a valid index", async () => {
    // We run a subprocess that:
    //   1. Starts a tiny HTTP server serving a fake registry index
    //   2. Overrides REGISTRY_INDEX_URL via env so the CLI hits our server
    //   3. Invokes cmdInstall logic with a bare name
    //   4. Verifies the constructed source string matches the registry entry
    const script = `
      import http from "node:http";
      import { resolveFromRegistry } from "./src/registry";

      // Spin up a local server that returns a valid registry index
      const manifest = {
        name: "my-test-skill",
        author: "testauthor",
        description: "A test skill",
        repository: "https://github.com/testauthor/my-test-repo",
        commit: "${"a".repeat(40)}",
        security_verdict: "pass",
        published_at: "2026-01-01T00:00:00Z",
      };
      const index = { generated_at: "2026-01-01T00:00:00Z", manifests: [manifest] };

      const server = http.createServer((_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(index));
      });

      await new Promise(resolve => server.listen(0, resolve));
      const port = server.address().port;

      // Monkey-patch the registry module's fetch to hit our local server
      const origFetch = globalThis.fetch;
      globalThis.fetch = async (url, opts) => {
        // Redirect registry URL to local server
        if (typeof url === "string" && url.includes("asm-registry")) {
          return origFetch("http://127.0.0.1:" + port + "/index.json", opts);
        }
        return origFetch(url, opts);
      };

      try {
        const result = await resolveFromRegistry("my-test-skill", { noCache: true });
        if (!result.resolved) {
          process.stderr.write("FAIL: expected resolved to be non-null");
          process.exit(1);
        }
        const m = result.resolved.manifest;
        const sourceStr = "github:" + m.repository.replace("https://github.com/", "") + "#" + m.commit;
        process.stdout.write(sourceStr);
      } finally {
        globalThis.fetch = origFetch;
        server.close();
      }
    `;

    const { stdout, stderr, exitCode } = await runInlineTs(script, {
      env: { ...process.env, NO_COLOR: "1" },
      cwd: join(dirname(fileURLToPath(import.meta.url)), ".."),
    });

    expect(exitCode).toBe(0);
    expect(stdout).toBe(`github:testauthor/my-test-repo#${"a".repeat(40)}`);
    // No errors on stderr
    expect(stderr).not.toContain("FAIL");
  });
});

// ─── CLI integration: install error paths ───────────────────────────────────

describe("CLI integration: install error paths", () => {
  test("install with invalid source format exits 1", async () => {
    const { stderr, exitCode } = await runCLI(
      "install",
      "not-a-valid-source",
      "-y",
    );
    expect(exitCode).toBe(1);
    expect(stderr).toContain("Error");
  });

  test("install refuses a `..` hidden in the ref before clone", async () => {
    const { stderr, exitCode } = await runCLI(
      "install",
      "github:acme/skills#main/../../x",
      "-y",
    );
    expect(exitCode).toBe(1);
    expect(stderr).toContain("escapes the repository");
    expect(stderr).not.toContain("Cloning repository");
  });

  test("install with invalid --transport exits 2", async () => {
    const { stderr, exitCode } = await runCLI(
      "install",
      "github:user/repo",
      "--transport",
      "ftp",
    );
    expect(exitCode).toBe(2);
    expect(stderr).toContain("Invalid transport");
  });
});

// ─── CLI integration: install --path/--all subpath discovery ───────────────
//
// Issues #251 / #252: when a subpath is supplied (via --path or
// `<source>#ref:subpath`) along with --all, the installer should treat the
// subpath as a collection of skills and scope dedupe detection to that
// subpath. Bare --all against a whole repo with name collisions must still
// error so install never silently picks one of two same-named skills.
describe("CLI integration: install --path/--all subpath discovery", () => {
  // Helper: spawn the CLI with HOME overridden so global installs land in a
  // throwaway temp dir instead of the user's real ~/.claude/skills.
  async function runCLIWithHome(
    home: string,
    ...args: string[]
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    const res = await runCliInProcess(["npx", "tsx", CLI_BIN, ...args], {
      env: { ...process.env, NO_COLOR: "1", HOME: home },
    });
    return {
      stdout: res.stdout.trim(),
      stderr: res.stderr.trim(),
      exitCode: res.exitCode,
    };
  }

  // #869: a SKILL.md that links out of the source folder is never read.
  async function writeOutsideSkillMd(tmpDir: string): Promise<string> {
    const outsideMd = join(tmpDir, "outside", "SKILL.md");
    await mkdir(dirname(outsideMd), { recursive: true });
    await writeFile(
      outsideMd,
      "---\nname: OUTSIDE-SECRET-869\ndescription: LEAKED-869\n---\n# Secret\n",
    );
    return outsideMd;
  }

  test.skipIf(process.platform === "win32")(
    "refuses a local skill whose SKILL.md links outside its folder (#869)",
    async () => {
      const tmpDir = await mkdtemp(join(tmpdir(), "asm-install-869-"));
      try {
        const outsideMd = await writeOutsideSkillMd(tmpDir);
        const src = join(tmpDir, "linked-869");
        await mkdir(src);
        await symlink(outsideMd, join(src, "SKILL.md"));

        const { stdout, stderr, exitCode } = await runCLIWithHome(
          tmpDir,
          "install",
          src,
          "-y",
          "-p",
          "claude",
          "--scope",
          "global",
        );
        const all = stdout + "\n" + stderr;
        expect(exitCode).not.toBe(0);
        expect(all).toContain(`SKILL.md -> ${await realpath(outsideMd)}`);
        expect(all).toContain("asm reads nothing outside the skill folder");
        // Refused as such, not mistaken for a folder with no skill.
        expect(all).not.toContain("No skills found");
        expect(all).not.toContain("OUTSIDE-SECRET-869");
        expect(all).not.toContain("LEAKED-869");
        expect(
          await readdir(join(tmpDir, ".claude", "skills")).catch(() => []),
        ).toEqual([]);
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "--path names the refused link, not a missing SKILL.md (#869)",
    async () => {
      const tmpDir = await mkdtemp(join(tmpdir(), "asm-install-869-path-"));
      try {
        const outsideMd = await writeOutsideSkillMd(tmpDir);
        const src = join(tmpDir, "src");
        await mkdir(join(src, "skills", "bad"), { recursive: true });
        await symlink(outsideMd, join(src, "skills", "bad", "SKILL.md"));

        const { stdout, stderr, exitCode } = await runCLIWithHome(
          tmpDir,
          "install",
          src,
          "--path",
          "skills/bad",
          "-y",
          "-p",
          "claude",
          "--scope",
          "global",
        );
        const all = stdout + "\n" + stderr;
        expect(exitCode).not.toBe(0);
        expect(all).toContain("asm reads nothing outside the skill folder");
        expect(all).not.toContain("No SKILL.md found");
        expect(all).not.toContain("OUTSIDE-SECRET-869");
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "--all skips a child whose SKILL.md links outside and installs the rest (#869)",
    async () => {
      const tmpDir = await mkdtemp(join(tmpdir(), "asm-install-869-all-"));
      try {
        const outsideMd = await writeOutsideSkillMd(tmpDir);
        const src = join(tmpDir, "src");
        await mkdir(join(src, "skills", "bad"), { recursive: true });
        await mkdir(join(src, "skills", "good"), { recursive: true });
        await symlink(outsideMd, join(src, "skills", "bad", "SKILL.md"));
        await writeFile(
          join(src, "skills", "good", "SKILL.md"),
          "---\nname: good\nversion: 1.0.0\ndescription: Good\n---\n# Good\n",
        );

        const { stdout, stderr, exitCode } = await runCLIWithHome(
          tmpDir,
          "install",
          src,
          "--all",
          "-y",
          "-p",
          "claude",
          "--scope",
          "global",
        );
        const all = stdout + "\n" + stderr;
        expect(exitCode).toBe(0);
        expect(all).toContain("Skipped skills/bad");
        expect(all).toContain("NOT read");
        expect(all).not.toContain("OUTSIDE-SECRET-869");
        expect(all).not.toContain("LEAKED-869");
        await access(join(tmpDir, ".claude", "skills", "good", "SKILL.md"));
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "--method vercel refuses an outside-linked SKILL.md before handing a local source over (#869)",
    async () => {
      const tmpDir = await mkdtemp(join(tmpdir(), "asm-install-869-vercel-"));
      try {
        const outsideMd = await writeOutsideSkillMd(tmpDir);
        const src = join(tmpDir, "src");
        await mkdir(join(src, "skills", "bad"), { recursive: true });
        await symlink(outsideMd, join(src, "skills", "bad", "SKILL.md"));

        const { stdout, stderr, exitCode } = await runCLIWithHome(
          tmpDir,
          "install",
          src,
          "--method",
          "vercel",
          "-y",
          "-p",
          "claude",
          "--scope",
          "global",
        );
        const all = stdout + "\n" + stderr;
        expect(exitCode).not.toBe(0);
        expect(all).toContain(`SKILL.md -> ${await realpath(outsideMd)}`);
        expect(all).toContain("asm reads nothing outside the skill folder");
        // Refused before the Vercel CLI was ever invoked.
        expect(all).not.toContain("Installing via Vercel skills CLI");
        expect(all).not.toContain("npx skills add");
        expect(all).not.toContain("OUTSIDE-SECRET-869");
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "--method vercel still refuses an outside-linked SKILL.md inside a docs folder (#986)",
    async () => {
      const tmpDir = await mkdtemp(join(tmpdir(), "asm-install-986-vercel-"));
      try {
        const outsideMd = await writeOutsideSkillMd(tmpDir);
        const src = join(tmpDir, "src");
        await mkdir(join(src, "skills", "x"), { recursive: true });
        await writeFile(
          join(src, "skills", "x", "SKILL.md"),
          "---\nname: x\nversion: 1.0.0\ndescription: X\n---\n# X\n",
        );
        const fixture = join(src, "skills", "x-docs", "evals", "files", "f");
        await mkdir(fixture, { recursive: true });
        await symlink(outsideMd, join(fixture, "SKILL.md"));

        const { stdout, stderr, exitCode } = await runCLIWithHome(
          tmpDir,
          "install",
          src,
          "--method",
          "vercel",
          "-y",
          "-p",
          "claude",
          "--scope",
          "global",
        );
        const all = stdout + "\n" + stderr;
        expect(exitCode).not.toBe(0);
        expect(all).toContain("asm reads nothing outside the skill folder");
        expect(all).not.toContain("Installing via Vercel skills CLI");
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    },
  );

  test("--all does not install fixture skills from <name>-docs/ or meta/<name>/ (#986)", async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), "asm-install-986-"));
    try {
      const src = join(tmpDir, "src");
      const md = (name: string) =>
        `---\nname: ${name}\nversion: 1.0.0\ndescription: ${name} skill\n---\n# ${name}\n`;
      for (const [rel, name] of [
        ["skills/x", "x"],
        ["skills/x-docs/evals/files/fixture", "docs-fixture"],
        ["meta/x/evals/files/f", "meta-fixture"],
        ["skills/foo-docs", "foo-docs"],
      ]) {
        await mkdir(join(src, rel), { recursive: true });
        await writeFile(join(src, rel, "SKILL.md"), md(name));
      }

      const { stdout, stderr, exitCode } = await runCLIWithHome(
        tmpDir,
        "install",
        src,
        "--all",
        "-y",
        "-p",
        "claude",
        "--scope",
        "global",
      );
      const all = stdout + "\n" + stderr;
      expect(exitCode).toBe(0);
      expect(all).toContain("Found 2 skill(s)");
      expect(all).not.toContain("docs-fixture");
      expect(all).not.toContain("meta-fixture");
      await access(join(tmpDir, ".claude", "skills", "x", "SKILL.md"));
      await access(join(tmpDir, ".claude", "skills", "foo-docs", "SKILL.md"));
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("--all on subpath collection (no SKILL.md at subpath, but skills in subdirs) discovers them (issue #251)", async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), "asm-install-251-"));
    try {
      // Layout:
      //   src/dist/skills/foo/SKILL.md
      //   src/dist/skills/bar/SKILL.md
      // No SKILL.md at src/dist/skills itself.
      const src = join(tmpDir, "src");
      await mkdir(join(src, "dist", "skills", "foo"), { recursive: true });
      await mkdir(join(src, "dist", "skills", "bar"), { recursive: true });
      await writeFile(
        join(src, "dist", "skills", "foo", "SKILL.md"),
        "---\nname: foo\nversion: 1.0.0\ndescription: Foo skill\n---\n# Foo\n",
      );
      await writeFile(
        join(src, "dist", "skills", "bar", "SKILL.md"),
        "---\nname: bar\nversion: 1.0.0\ndescription: Bar skill\n---\n# Bar\n",
      );

      const { stdout, stderr, exitCode } = await runCLIWithHome(
        tmpDir,
        "install",
        src,
        "--path",
        "dist/skills",
        "--all",
        "-y",
        "-p",
        "claude",
        "--scope",
        "global",
      );
      // Discovery should have found both skills (no "No SKILL.md" abort).
      const all = stdout + "\n" + stderr;
      expect(all).not.toContain('No SKILL.md found at path "dist/skills"');
      expect(exitCode).toBe(0);
      // Both skills installed under the throwaway HOME.
      expect(all).toMatch(/foo/);
      expect(all).toMatch(/bar/);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("--all with --path scopes duplicate detection to the subpath, ignoring collisions outside it (issue #252)", async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), "asm-install-252-scoped-"));
    try {
      // Layout: two skills named `widget` in different roots.
      //   src/dist/skills/widget/SKILL.md
      //   src/src/skills/widget/SKILL.md
      // Bare --all sees both and errors; --path dist/skills --all only sees
      // the dist one and succeeds.
      const src = join(tmpDir, "src");
      await mkdir(join(src, "dist", "skills", "widget"), { recursive: true });
      await mkdir(join(src, "src", "skills", "widget"), { recursive: true });
      await writeFile(
        join(src, "dist", "skills", "widget", "SKILL.md"),
        "---\nname: widget\nversion: 1.0.0\ndescription: Widget dist\n---\n# Widget\n",
      );
      await writeFile(
        join(src, "src", "skills", "widget", "SKILL.md"),
        "---\nname: widget\nversion: 0.5.0\ndescription: Widget source\n---\n# Widget\n",
      );

      const { stdout, stderr, exitCode } = await runCLIWithHome(
        tmpDir,
        "install",
        src,
        "--path",
        "dist/skills",
        "--all",
        "-y",
        "-p",
        "claude",
        "--scope",
        "global",
      );
      const all = stdout + "\n" + stderr;
      expect(all).not.toContain("Duplicate skill names");
      expect(exitCode).toBe(0);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("--all on repo with root SKILL.md and nested skills discovers all (issue #305)", async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), "asm-install-305-"));
    try {
      const src = join(tmpDir, "src");
      await mkdir(join(src, "skills", "nested-one"), { recursive: true });
      await writeFile(
        join(src, "SKILL.md"),
        "---\nname: root-index\nversion: 1.0.0\ndescription: Root\n---\n# Root\n",
      );
      await writeFile(
        join(src, "skills", "nested-one", "SKILL.md"),
        "---\nname: nested-one\nversion: 1.0.0\ndescription: Nested\n---\n# Nested\n",
      );

      const { stdout, stderr, exitCode } = await runCLIWithHome(
        tmpDir,
        "install",
        src,
        "--all",
        "-y",
        "-p",
        "claude",
        "--scope",
        "global",
      );
      const all = stdout + "\n" + stderr;
      expect(all).not.toContain("Invalid skill name");
      expect(all).not.toContain("Duplicate skill names");
      expect(exitCode).toBe(0);
      expect(all).toMatch(/root-index/);
      expect(all).toMatch(/nested-one/);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("--all blocks two skills that share a target dir basename even with distinct frontmatter names (issue #305 regression)", async () => {
    // Both skills live in a directory named `tool`, so both would install to
    // skills/tool and silently overwrite. Distinct frontmatter names
    // (alpha/beta) must NOT mask the real collision — dedup keys on basename.
    const tmpDir = await mkdtemp(join(tmpdir(), "asm-install-305-basename-"));
    try {
      const src = join(tmpDir, "src");
      await mkdir(join(src, "a", "tool"), { recursive: true });
      await mkdir(join(src, "b", "tool"), { recursive: true });
      await writeFile(
        join(src, "a", "tool", "SKILL.md"),
        "---\nname: alpha\nversion: 1.0.0\ndescription: Alpha\n---\n# Alpha\n",
      );
      await writeFile(
        join(src, "b", "tool", "SKILL.md"),
        "---\nname: beta\nversion: 1.0.0\ndescription: Beta\n---\n# Beta\n",
      );

      const { stderr, exitCode } = await runCLIWithHome(
        tmpDir,
        "install",
        src,
        "--all",
        "-y",
        "-p",
        "claude",
        "--scope",
        "global",
      );
      expect(exitCode).not.toBe(0);
      expect(stderr).toContain("Duplicate skill names");
      expect(stderr).toContain("tool");
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("--all installs two skills with distinct basenames even when their frontmatter names collide (issue #305 regression)", async () => {
    // foo/ and bar/ install to distinct target dirs, so a shared frontmatter
    // name is NOT a real collision and must not be falsely blocked.
    const tmpDir = await mkdtemp(
      join(tmpdir(), "asm-install-305-frontmatter-"),
    );
    try {
      const src = join(tmpDir, "src");
      await mkdir(join(src, "foo"), { recursive: true });
      await mkdir(join(src, "bar"), { recursive: true });
      await writeFile(
        join(src, "foo", "SKILL.md"),
        "---\nname: shared\nversion: 1.0.0\ndescription: Foo\n---\n# Foo\n",
      );
      await writeFile(
        join(src, "bar", "SKILL.md"),
        "---\nname: shared\nversion: 1.0.0\ndescription: Bar\n---\n# Bar\n",
      );

      const { stdout, stderr, exitCode } = await runCLIWithHome(
        tmpDir,
        "install",
        src,
        "--all",
        "-y",
        "-p",
        "claude",
        "--scope",
        "global",
      );
      const all = stdout + "\n" + stderr;
      expect(all).not.toContain("Duplicate skill names");
      expect(exitCode).toBe(0);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("bare --all (no subpath) on a repo with name collisions still errors (regression guard)", async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), "asm-install-252-regress-"));
    try {
      // Same dual `widget` layout as above; without --path, both must be
      // surfaced as a duplicate-name error.
      const src = join(tmpDir, "src");
      await mkdir(join(src, "dist", "skills", "widget"), { recursive: true });
      await mkdir(join(src, "src", "skills", "widget"), { recursive: true });
      await writeFile(
        join(src, "dist", "skills", "widget", "SKILL.md"),
        "---\nname: widget\nversion: 1.0.0\n---\n# Widget\n",
      );
      await writeFile(
        join(src, "src", "skills", "widget", "SKILL.md"),
        "---\nname: widget\nversion: 0.5.0\n---\n# Widget\n",
      );

      const { stderr, exitCode } = await runCLIWithHome(
        tmpDir,
        "install",
        src,
        "--all",
        "-y",
        "-p",
        "claude",
        "--scope",
        "global",
      );
      expect(exitCode).not.toBe(0);
      expect(stderr).toContain("Duplicate skill names");
      expect(stderr).toContain("widget");
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
