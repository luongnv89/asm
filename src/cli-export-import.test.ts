import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { printImportConflictDiffs, promptForImportConflict } from "./cli";
import { join } from "path";
import {
  mkdtemp,
  rm,
  writeFile,
  mkdir,
  readFile,
  realpath,
  symlink,
} from "fs/promises";
import { spawnSync } from "child_process";
import { tmpdir } from "os";
import { runCLI, runCliInProcess, CLI_BIN } from "./cli-test-harness";
import type { ImportConflict, ImportResult } from "./utils/types";
import { importResultLines } from "./commands/export-import";
import { snapshotTree } from "./utils/test-tree-snapshot";

// `asm export`/`asm import` CLI tests — split from cli.test.ts (issue #678).
// ─── CLI integration: export ────────────────────────────────────────────────

describe("CLI integration: export", () => {
  test("export outputs valid JSON manifest", async () => {
    const { stdout, exitCode } = await runCLI("export");
    expect(exitCode).toBe(0);
    const data = JSON.parse(stdout);
    expect(data).toHaveProperty("version");
    expect(data).toHaveProperty("exportedAt");
    expect(data).toHaveProperty("skills");
    expect(Array.isArray(data.skills)).toBe(true);
  });

  test("export manifest version is 1", async () => {
    const { stdout, exitCode } = await runCLI("export");
    expect(exitCode).toBe(0);
    const data = JSON.parse(stdout);
    expect(data.version).toBe(1);
  });

  test("export manifest has valid exportedAt timestamp", async () => {
    const { stdout } = await runCLI("export");
    const data = JSON.parse(stdout);
    const date = new Date(data.exportedAt);
    expect(date.getTime()).not.toBeNaN();
  });

  test("export skills include expected fields", async () => {
    const { stdout } = await runCLI("export");
    const data = JSON.parse(stdout);
    if (data.skills.length > 0) {
      const skill = data.skills[0];
      expect(skill).toHaveProperty("name");
      expect(skill).toHaveProperty("version");
      expect(skill).toHaveProperty("dirName");
      expect(skill).toHaveProperty("provider");
      expect(skill).toHaveProperty("scope");
      expect(skill).toHaveProperty("path");
      expect(skill).toHaveProperty("isSymlink");
    }
  });

  test("export --digest adds digest and modified per skill (#919)", async () => {
    const { stdout, exitCode } = await runCLI(
      "export",
      "-s",
      "global",
      "--digest",
    );
    expect(exitCode).toBe(0);
    const data = JSON.parse(stdout);
    expect(data.digest).toBe("sha256-tree-v2");
    for (const skill of data.skills) {
      expect(skill).toHaveProperty("digest");
      expect(skill).toHaveProperty("modified");
    }
  });

  test("export without --digest keeps the old shape", async () => {
    const { stdout } = await runCLI("export");
    const data = JSON.parse(stdout);
    expect(data).not.toHaveProperty("digest");
  });

  test("export --scope global filters to global only", async () => {
    const { stdout, exitCode } = await runCLI("export", "--scope", "global");
    expect(exitCode).toBe(0);
    const data = JSON.parse(stdout);
    for (const skill of data.skills) {
      expect(skill.scope).toBe("global");
    }
  });

  test("export --scope project filters to project only", async () => {
    const { stdout, exitCode } = await runCLI("export", "--scope", "project");
    expect(exitCode).toBe(0);
    const data = JSON.parse(stdout);
    for (const skill of data.skills) {
      expect(skill.scope).toBe("project");
    }
  });

  test("main --help includes export command", async () => {
    const { stdout } = await runCLI("--help");
    expect(stdout).toContain("export");
  });

  test("main --help includes import command", async () => {
    const { stdout } = await runCLI("--help");
    expect(stdout).toContain("import");
  });
});

// ─── Import conflict CLI behavior ──────────────────────────────────────────

function makeImportConflict(
  newer: ImportConflict["newer"] = "local",
): ImportConflict {
  return {
    skillName: "test-skill",
    provider: "claude",
    scope: "global",
    targetDir: "/tmp/local",
    sourcePath: "/tmp/imported",
    localModified: "2026-01-02T00:00:00.000Z",
    importedModified: "2026-01-01T00:00:00.000Z",
    newer,
  };
}

describe("import conflict prompt", () => {
  test.each([
    ["k", "keep-local"],
    ["u", "use-imported"],
    ["s", "skip"],
  ] as const)("maps %s to %s", async (answer, expected) => {
    const choice = await promptForImportConflict(makeImportConflict(), {
      readAnswer: async () => answer,
      writeLine: () => {},
      writePrompt: () => {},
    });

    expect(choice).toBe(expected);
  });

  test("shows a diff for d, then prompts again for a resolution", async () => {
    const answers = ["d", "k"];
    const lines: string[] = [];
    const prompts: string[] = [];
    let renders = 0;

    const choice = await promptForImportConflict(makeImportConflict(), {
      readAnswer: async () => answers.shift() ?? "s",
      renderDiff: async () => {
        renders += 1;
        return "--- local/SKILL.md\n+++ imported/SKILL.md";
      },
      writeLine: (line) => lines.push(line),
      writePrompt: (prompt) => prompts.push(prompt),
    });

    expect(choice).toBe("keep-local");
    expect(renders).toBe(1);
    expect(lines.join("\n")).toContain("--- local/SKILL.md");
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain("[d] show diff");
    expect(prompts[1]).not.toContain("[d] show diff");
  });

  test.each([
    ["local", "local:", "imported:"],
    ["imported", "imported:", "local:"],
  ] as const)(
    "marks the %s side newer and the other side older",
    async (newer, newerLabel, olderLabel) => {
      const lines: string[] = [];
      await promptForImportConflict(makeImportConflict(newer), {
        readAnswer: async () => "s",
        writeLine: (line) => lines.push(line),
        writePrompt: () => {},
      });

      const newerLine = lines.find((line) => line.includes(newerLabel));
      const olderLine = lines.find((line) => line.includes(olderLabel));
      expect(newerLine).toContain("(newer)");
      expect(olderLine).toContain("(older)");
    },
  );

  test("notes unknown recency when timestamps are incomplete (#961)", async () => {
    const lines: string[] = [];
    await promptForImportConflict(
      {
        ...makeImportConflict("unknown"),
        localModified: "unknown",
      },
      {
        readAnswer: async () => "s",
        writeLine: (line) => lines.push(line),
        writePrompt: () => {},
      },
    );

    const output = lines.join("\n");
    expect(output).toContain("local:    unknown");
    expect(output).not.toContain("(newer)");
    expect(output).not.toContain("(older)");
    expect(output).toContain("could not determine which version is newer");
  });

  test("--diff renders before prompting and hides the d choice", async () => {
    const lines: string[] = [];
    const prompts: string[] = [];
    await promptForImportConflict(makeImportConflict(), {
      showDiff: true,
      readAnswer: async () => "s",
      renderDiff: async () => "conflict diff",
      writeLine: (line) => lines.push(line),
      writePrompt: (prompt) => prompts.push(prompt),
    });

    expect(lines.join("\n")).toContain("conflict diff");
    expect(prompts[0]).not.toContain("[d] show diff");
  });
});

describe("non-interactive import conflict diffs", () => {
  test("prints every collected conflict and skips non-conflict results", async () => {
    const conflict = makeImportConflict();
    const results: ImportResult[] = [
      {
        skillName: "test-skill",
        provider: "claude",
        scope: "global",
        status: "skipped",
        conflict,
      },
      {
        skillName: "unchanged-skill",
        provider: "claude",
        scope: "global",
        status: "skipped",
      },
    ];
    const lines: string[] = [];

    await printImportConflictDiffs(
      results,
      async () => "--- local/SKILL.md\n+++ imported/SKILL.md",
      (line) => lines.push(line),
    );

    expect(lines.join("\n")).toContain("Conflict diff: test-skill");
    expect(lines.join("\n")).toContain("local -> imported");
    expect(lines.join("\n")).toContain("+++ imported/SKILL.md");
    expect(lines.join("\n")).not.toContain("unchanged-skill");
  });

  test("the conflict header and diff title strip manifest control bytes (#830)", async () => {
    const H = "\x1b[31m\x07\u009b\x7f";
    const conflict = {
      ...makeImportConflict(),
      skillName: `n${H}`,
      provider: `p${H}`,
      scope: `s${H}` as ImportConflict["scope"],
    };
    const lines: string[] = [];
    await promptForImportConflict(conflict, {
      readAnswer: async () => "s",
      writeLine: (line) => lines.push(line),
      writePrompt: () => {},
    });
    await printImportConflictDiffs(
      [
        {
          skillName: conflict.skillName,
          provider: conflict.provider,
          scope: conflict.scope,
          status: "skipped",
          conflict,
        } as ImportResult,
      ],
      async () => "",
      (line) => lines.push(line),
    );
    const out = lines.join("\n");
    expect(out).toContain("n?[31m??? (p?[31m???/s?[31m???)");
    expect(out).toContain("Conflict diff: n?[31m???");
    // eslint-disable-next-line no-control-regex
    expect(out).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
  });
});

describe("import result lines", () => {
  test("show a left backup as a warning under the installed line (#978)", () => {
    const H = "\x1b[31m\x07";
    const lines = importResultLines({
      skillName: "demo",
      provider: "claude",
      scope: "global",
      status: "installed",
      path: "/skills/demo",
      warning: `The old copy could not be removed and is left at /skills/demo.import-backup-1${H}; agents will load it as a second skill, so remove it by hand (ENAMETOOLONG).`,
    });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("demo (claude/global)");
    expect(lines[1]).toContain("warning:");
    expect(lines[1]).toContain(
      "left at /skills/demo.import-backup-1?[31m?; agents will load it as a second skill, so remove it by hand",
    );
    expect(
      importResultLines({
        skillName: "demo",
        provider: "claude",
        scope: "global",
        status: "installed",
      }),
    ).toHaveLength(1);
  });
});

// ─── CLI integration: import ────────────────────────────────────────────────

describe("CLI integration: import", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "import-test-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  test("import without argument shows error", async () => {
    const { stderr, exitCode } = await runCLI("import");
    expect(exitCode).toBe(2);
    expect(stderr).toContain("Missing required argument");
  });

  test("import nonexistent file shows error", async () => {
    const { stderr, exitCode } = await runCLI(
      "import",
      "/tmp/nonexistent-manifest-xyz.json",
      "--yes",
    );
    expect(exitCode).toBe(1);
    expect(stderr).toContain("Manifest file not found");
  });

  test("import rejects --force with --diff before reading the manifest", async () => {
    const { stderr, exitCode } = await runCLI(
      "import",
      "/tmp/nonexistent-manifest-xyz.json",
      "--force",
      "--diff",
    );

    expect(exitCode).toBe(2);
    expect(stderr).toContain("--force and --diff cannot be used together");
    expect(stderr).toContain("Run without --force to inspect conflicts");
    expect(stderr).not.toContain("Manifest file not found");
  });

  test("import --diff prints a collected conflict in non-interactive mode", async () => {
    const homeDir = join(tempDir, "home");
    const sourceDir = join(homeDir, ".claude", "skills", "diff-skill");
    const targetDir = join(tempDir, ".claude", "skills", "diff-skill");
    await mkdir(sourceDir, { recursive: true });
    await mkdir(targetDir, { recursive: true });
    await writeFile(
      join(sourceDir, "SKILL.md"),
      "---\nname: diff-skill\ndescription: imported\n---\n# Imported\n",
    );
    await writeFile(
      join(targetDir, "SKILL.md"),
      "---\nname: diff-skill\ndescription: local\n---\n# Local\n",
    );
    const manifestPath = join(tempDir, "manifest.json");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        exportedAt: new Date().toISOString(),
        skills: [
          {
            name: "diff-skill",
            version: "1.0.0",
            dirName: "diff-skill",
            provider: "claude",
            scope: "project",
            path: sourceDir,
            isSymlink: false,
            symlinkTarget: null,
          },
        ],
      }),
    );

    const result = await runCliInProcess(
      [
        join(process.cwd(), "node_modules", ".bin", "tsx"),
        CLI_BIN,
        "import",
        manifestPath,
        "--yes",
        "--diff",
      ],
      {
        cwd: tempDir,
        env: { ...process.env, HOME: homeDir, NO_COLOR: "1" },
      },
    );

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("Conflict diff: diff-skill");
    expect(result.stderr).toContain("local -> imported");
    expect(result.stderr).toContain("-# Local");
    expect(result.stderr).toContain("+# Imported");
    expect(await readFile(join(targetDir, "SKILL.md"), "utf-8")).toContain(
      "# Local",
    );
  });

  test("import invalid JSON shows error", async () => {
    const badFile = join(tempDir, "bad.json");
    await writeFile(badFile, "not json");
    const { stderr, exitCode } = await runCLI("import", badFile, "--yes");
    expect(exitCode).toBe(1);
    expect(stderr).toContain("not valid JSON");
  });

  test("import invalid manifest schema shows error", async () => {
    const badFile = join(tempDir, "bad-schema.json");
    await writeFile(badFile, JSON.stringify({ version: 99, skills: "wrong" }));
    const { stderr, exitCode } = await runCLI("import", badFile, "--yes");
    expect(exitCode).toBe(1);
    expect(stderr).toContain("Invalid manifest");
  });

  test("import empty manifest shows nothing to import", async () => {
    const emptyFile = join(tempDir, "empty.json");
    await writeFile(
      emptyFile,
      JSON.stringify({
        version: 1,
        exportedAt: new Date().toISOString(),
        skills: [],
      }),
    );
    const { stdout, exitCode } = await runCLI("import", emptyFile, "--yes");
    expect(exitCode).toBe(0);
    expect(stdout).toContain("no skills");
  });

  test("import with --json outputs valid JSON", async () => {
    // First export, then import
    const { stdout: exportOut } = await runCLI("export");
    const exportFile = join(tempDir, "export.json");
    await writeFile(exportFile, exportOut);

    const { stdout, exitCode } = await runCLI(
      "import",
      exportFile,
      "--yes",
      "--json",
    );
    expect(exitCode).toBe(0);
    const data = JSON.parse(stdout);
    expect(data).toHaveProperty("total");
    expect(data).toHaveProperty("installed");
    expect(data).toHaveProperty("skipped");
    expect(data).toHaveProperty("failed");
    expect(data).toHaveProperty("results");
    expect(Array.isArray(data.results)).toBe(true);
  });

  test("import existing skills are skipped", async () => {
    const { stdout: exportOut } = await runCLI("export");
    const data = JSON.parse(exportOut);
    if (data.skills.length === 0) return; // no skills to test with

    const exportFile = join(tempDir, "export.json");
    await writeFile(exportFile, exportOut);

    const { stdout, exitCode } = await runCLI(
      "import",
      exportFile,
      "--yes",
      "--json",
    );
    const result = JSON.parse(stdout);
    // A failed skill makes --json exit 1, as in the other modes (#1027).
    expect(exitCode).toBe(result.failed > 0 ? 1 : 0);
    // Importing an export of the host's own state: nothing should install,
    // every result is either skipped (provider present, already installed) or
    // failed (provider missing on this host). The per-host failed count is not
    // stable — it depends on which providers are configured — so we assert on
    // the invariant instead: no results outside {skipped, failed}.
    expect(result.installed).toBe(0);
    for (const r of result.results) {
      expect(["skipped", "failed"]).toContain(r.status);
    }
  });

  test("import --scope global filters to global only", async () => {
    const { stdout: exportOut } = await runCLI("export");
    const data = JSON.parse(exportOut);
    // Create a manifest with both global and project skills
    const manifest = {
      ...data,
      skills: [
        ...(data.skills.length > 0
          ? [{ ...data.skills[0], scope: "global" }]
          : []),
        {
          name: "fake-project-skill",
          version: "1.0.0",
          dirName: "fake-project-skill",
          provider: "claude",
          scope: "project",
          path: "/fake/path",
          isSymlink: false,
          symlinkTarget: null,
        },
      ],
    };

    const exportFile = join(tempDir, "export.json");
    await writeFile(exportFile, JSON.stringify(manifest));

    const { stdout, exitCode } = await runCLI(
      "import",
      exportFile,
      "--yes",
      "--json",
      "--scope",
      "global",
    );
    const result = JSON.parse(stdout);
    expect(exitCode).toBe(result.failed > 0 ? 1 : 0);
    // No project-scoped skills should appear in results
    for (const r of result.results) {
      expect(r.scope).toBe("global");
    }
  });

  // A failed skill exits 1 in every mode, --json included (#1027): it exited
  // 0 there while the human output exited 1.
  for (const json of [false, true]) {
    test(`a skill whose source is missing: reported as failed, exit 1${json ? " (--json)" : ""} (#1027)`, async () => {
      const home = join(tempDir, "home");
      const manifestPath = join(tempDir, "missing.json");
      await writeFile(
        manifestPath,
        JSON.stringify({
          version: 1,
          exportedAt: "2026-12-08T00:00:00.000Z",
          skills: [
            {
              name: "gone-skill",
              version: "1.0.0",
              dirName: "gone-skill",
              provider: "claude",
              scope: "global",
              path: join(tempDir, "no-such-folder"),
              isSymlink: false,
              symlinkTarget: null,
            },
          ],
        }),
      );
      const res = await runCliInProcess(
        ["import", manifestPath, "--yes", ...(json ? ["--json"] : [])],
        { cwd: tempDir, env: { HOME: home } },
      );
      expect(res.exitCode).toBe(1);
      if (json) {
        const out = JSON.parse(res.stdout);
        expect(out.failed).toBe(1);
        expect(out.results[0]).toMatchObject({
          skillName: "gone-skill",
          status: "failed",
        });
      } else {
        expect(res.stderr).toContain("!!! gone-skill (claude/global)");
        expect(res.stderr).toContain("1 failed");
      }
    });
  }
});

// ─── asm import never replaces a real folder through a link (#1024) ────────
//
// The project links `.claude/skills -> ../skills` and commits its own w4;
// the user also has a global claude w4. A manifest listing w4 for claude,
// project scope, imported with --force replaced the project's w4 with the
// global one and exited 0.

describe.skipIf(process.platform === "win32")(
  "CLI integration: import --force never replaces a real folder reached through a linked provider folder (#1024)",
  () => {
    let base: string;
    let home: string;
    let proj: string;

    const writeSkill = async (dir: string, tag: string) => {
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "SKILL.md"),
        `---\nname: ${tag.toLowerCase()}\ndescription: d\n---\n# ${tag}\n`,
      );
      await writeFile(join(dir, "notes.md"), `${tag}\n`);
    };
    const git = (...args: string[]) => {
      const r = spawnSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
        { cwd: proj, encoding: "utf8" },
      );
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout;
    };
    const entry = (dirName: string, provider: string, scope: string) => ({
      name: dirName,
      version: "1.0.0",
      dirName,
      provider,
      scope,
      path: `/elsewhere/${provider}/${scope}/${dirName}`,
      isSymlink: false,
      symlinkTarget: null,
    });

    beforeEach(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "asm-1024-imp-")));
      home = join(base, "home");
      proj = join(base, "proj");
      await writeSkill(join(home, ".claude", "skills", "w4"), "OTHER");
      await writeSkill(join(home, ".claude", "skills", "w5"), "OTHER");
      await writeSkill(join(proj, "skills", "w4"), "MINE");
      await mkdir(join(proj, ".claude"));
      await symlink("../skills", join(proj, ".claude", "skills"));
      git("init", "-q", "-b", "main");
      git("add", "-A");
      git("commit", "-qm", "mine");
    });

    afterEach(async () => {
      await rm(base, { recursive: true, force: true });
    });

    const importManifest = async (...extra: string[]) => {
      const manifestPath = join(base, "m.json");
      await writeFile(
        manifestPath,
        JSON.stringify({
          version: 1,
          exportedAt: "2026-12-08T00:00:00.000Z",
          skills: [
            entry("w4", "claude", "project"),
            entry("w5", "codex", "global"),
          ],
        }),
      );
      return runCliInProcess(["import", manifestPath, "--force", ...extra], {
        cwd: proj,
        env: { HOME: home, NO_COLOR: "1" },
      });
    };

    test("the project's own w4 fails with its real path, exit 1, byte-identical and git-clean; the other skill still imports", async () => {
      const before = await snapshotTree(proj);
      const res = await importManifest();
      expect(res.exitCode).toBe(1);
      expect(res.stderr).toContain(
        `${join(proj, ".claude", "skills", "w4")} is reached through the linked folder ${join(proj, ".claude", "skills")} -> ../skills: it really lives at ${join(proj, "skills", "w4")}.`,
      );
      expect(res.stderr).toContain(
        "asm does not replace folders reached through a link",
      );
      expect(res.stderr).toContain("+++ w5 (codex/global)");
      expect(res.stderr).toContain("1 installed");
      expect(res.stderr).toContain("1 failed");
      expect(await snapshotTree(proj)).toEqual(before);
      expect(git("status", "--porcelain")).toBe("");
    });

    test("--json reports the refusal as a failed result and exits 1 (#1027)", async () => {
      const before = await snapshotTree(proj);
      const res = await importManifest("--json");
      expect(res.exitCode).toBe(1);
      const out = JSON.parse(res.stdout);
      expect(out.failed).toBe(1);
      expect(out.results[0].status).toBe("failed");
      expect(out.results[0].reason).toContain(
        `really lives at ${join(proj, "skills", "w4")}.`,
      );
      expect(await snapshotTree(proj)).toEqual(before);
      expect(git("status", "--porcelain")).toBe("");
    });
  },
);
