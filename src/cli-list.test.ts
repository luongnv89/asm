import { describe, test, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "fs/promises";
import { homedir } from "os";
import { join } from "path";
import { compareSemver } from "./scanner";
import { runCLI, runCliInProcess } from "./cli-test-harness";

// `asm list` CLI tests — split from cli.test.ts (issue #678).
describe("CLI integration: list", () => {
  test("lists skills as table", async () => {
    const { stdout, exitCode } = await runCLI("list");
    expect(exitCode).toBe(0);
    // Output depends on whether skills are installed on the host
    if (stdout !== "No skills found.") {
      expect(stdout).toContain("Name");
      expect(stdout).toContain("Version");
      expect(stdout).toContain("Tool");
    }
  });

  test("lists skills as JSON with --json", async () => {
    const { stdout, exitCode } = await runCLI("list", "--json");
    expect(exitCode).toBe(0);
    const data = JSON.parse(stdout);
    expect(Array.isArray(data)).toBe(true);
    if (data.length > 0) {
      expect(data[0]).toHaveProperty("name");
      expect(data[0]).toHaveProperty("version");
      expect(data[0]).toHaveProperty("path");
    }
    for (const skill of data) {
      expect(skill).not.toHaveProperty("_skillMdContent");
    }
  });

  test("--scope global filters to global only", async () => {
    const { stdout, exitCode } = await runCLI(
      "list",
      "--scope",
      "global",
      "--json",
    );
    expect(exitCode).toBe(0);
    const data = JSON.parse(stdout);
    for (const skill of data) {
      expect(skill.scope).toBe("global");
    }
  });

  test("--scope project filters to project only", async () => {
    const { stdout, exitCode } = await runCLI(
      "list",
      "--scope",
      "project",
      "--json",
    );
    expect(exitCode).toBe(0);
    const data = JSON.parse(stdout);
    for (const skill of data) {
      expect(skill.scope).toBe("project");
    }
  });

  test("--sort version sorts by version", async () => {
    const { stdout, exitCode } = await runCLI(
      "list",
      "--sort",
      "version",
      "--json",
    );
    expect(exitCode).toBe(0);
    const data = JSON.parse(stdout);
    if (data.length > 1) {
      for (let i = 1; i < data.length; i++) {
        expect(compareSemver(data[i].version, data[i - 1].version) >= 0).toBe(
          true,
        );
      }
    }
  });
});

// ─── CLI integration: list additional flags ─────────────────────────────────

describe("CLI integration: list --flat", () => {
  test("list --flat exits 0 and produces output", async () => {
    const { stdout, exitCode } = await runCLI("list", "--flat");
    expect(exitCode).toBe(0);
    if (stdout !== "No skills found.") {
      expect(stdout).toContain("Name");
    }
  });
});

describe("CLI integration: list --tool", () => {
  test("--tool claude filters by provider in JSON", async () => {
    const { stdout, exitCode } = await runCLI(
      "list",
      "--tool",
      "claude",
      "--json",
    );
    expect(exitCode).toBe(0);
    const data = JSON.parse(stdout);
    for (const skill of data) {
      expect(skill.provider).toBe("claude");
    }
  });

  test("-p codex filters by provider in JSON", async () => {
    const { stdout, exitCode } = await runCLI("list", "-p", "codex", "--json");
    expect(exitCode).toBe(0);
    const data = JSON.parse(stdout);
    for (const skill of data) {
      expect(skill.provider).toBe("codex");
    }
  });

  test("--provider alias works same as --tool", async () => {
    const { stdout, exitCode } = await runCLI(
      "list",
      "--provider",
      "claude",
      "--json",
    );
    expect(exitCode).toBe(0);
    const data = JSON.parse(stdout);
    for (const skill of data) {
      expect(skill.provider).toBe("claude");
    }
  });
});

// ─── CLI integration: list from HOME (#806) ─────────────────────────────────

describe("CLI integration: list with cwd = HOME (#806)", () => {
  test("lists each global skill once, as global, and counts it once", async () => {
    // A fresh home inside the src/test-setup.ts sandbox, never the real home.
    const home = await mkdtemp(join(homedir(), "home-806-"));
    try {
      const skillDir = join(home, ".claude", "skills", "s1");
      await mkdir(skillDir, { recursive: true });
      await writeFile(
        join(skillDir, "SKILL.md"),
        "---\nname: s1\ndescription: test\n---\n# s1\n",
      );
      const opts = { env: { HOME: home }, cwd: home };

      const table = await runCliInProcess(["list"], opts);
      expect(table.exitCode).toBe(0);
      expect(table.stdout.trim().split("\n").pop()).toBe(
        "1 skills (1 unique) across 1 tools | 1 global, 0 project",
      );

      const json = await runCliInProcess(["list", "--json"], opts);
      expect(json.exitCode).toBe(0);
      const data = JSON.parse(json.stdout);
      expect(
        data.map((s: { name: string; scope: string }) => [s.name, s.scope]),
      ).toEqual([["s1", "global"]]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe("CLI integration: list disabled skills with cwd = HOME (#806)", () => {
  test("old {global,project} disabled state lists the skill once, as global", async () => {
    // A fresh home inside the src/test-setup.ts sandbox, never the real home.
    const home = await mkdtemp(join(homedir(), "home-806-disabled-"));
    try {
      const skillDir = join(home, ".claude", "skills", "s1");
      await mkdir(skillDir, { recursive: true });
      await writeFile(
        join(skillDir, "SKILL.md.disabled"),
        "---\nname: s1\ndescription: test\n---\n# s1\n",
      );
      // State as a pre-fix `asm disable s1` from HOME wrote it.
      const configDir = join(home, ".config", "agent-skill-manager");
      await mkdir(configDir, { recursive: true });
      await writeFile(
        join(configDir, "skill-state.json"),
        JSON.stringify({
          version: 1,
          disabled: { s1: { claude: { global: true, project: true } } },
        }),
      );
      const opts = { env: { HOME: home }, cwd: home };

      const json = await runCliInProcess(["list", "--json"], opts);
      expect(json.exitCode).toBe(0);
      const rows = JSON.parse(json.stdout).map(
        (s: { name: string; scope: string; disabled?: boolean }) => [
          s.name,
          s.scope,
          s.disabled,
        ],
      );
      expect(rows).toEqual([["s1", "global", true]]);

      const table = await runCliInProcess(["list"], opts);
      expect(table.exitCode).toBe(0);
      expect(table.stdout).toContain("1 global, 0 project");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test.skipIf(process.platform === "win32")(
    "a disabled skill whose SKILL.md.disabled links outside carries the warning (#869)",
    async () => {
      // A fresh home inside the src/test-setup.ts sandbox, never the real home.
      const home = await mkdtemp(join(homedir(), "home-869-disabled-"));
      try {
        const skillDir = join(home, ".claude", "skills", "s1");
        await mkdir(skillDir, { recursive: true });
        const outsideMd = join(home, "outside.md");
        await writeFile(
          outsideMd,
          "---\nname: OUTSIDE-SECRET-869\ndescription: LEAKED-869\n---\n",
        );
        await symlink(outsideMd, join(skillDir, "SKILL.md.disabled"));
        const configDir = join(home, ".config", "agent-skill-manager");
        await mkdir(configDir, { recursive: true });
        await writeFile(
          join(configDir, "skill-state.json"),
          JSON.stringify({
            version: 1,
            disabled: { s1: { claude: { global: true } } },
          }),
        );
        const opts = { env: { HOME: home }, cwd: home };

        const json = await runCliInProcess(["list", "--json"], opts);
        expect(json.exitCode).toBe(0);
        expect(json.stdout).not.toContain("OUTSIDE-SECRET-869");
        expect(json.stdout).not.toContain("LEAKED-869");
        const rows = JSON.parse(json.stdout) as {
          name: string;
          disabled?: boolean;
          warnings?: { category: string }[];
        }[];
        expect(
          rows.map((s) => [
            s.name,
            s.disabled,
            s.warnings?.map((w) => w.category),
          ]),
        ).toEqual([["s1", true, ["skill-md-outside-folder"]]]);
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    },
  );
});

describe("CLI integration: list shows dangling symlinks clearly (#1025)", () => {
  test.skipIf(process.platform === "win32")(
    "a dangling Pi link keeps the legacy global folder warning",
    async () => {
      const home = await mkdtemp(join(homedir(), "home-1025-pi-"));
      try {
        const dir = join(home, ".pi", "skills");
        await mkdir(dir, { recursive: true });
        await symlink("missing", join(dir, "w4"));
        const result = await runCliInProcess(["list", "-p", "pi", "--json"], {
          env: { HOME: home },
          cwd: home,
        });
        expect(result.exitCode).toBe(0);
        const rows = JSON.parse(result.stdout);
        expect(rows).toHaveLength(1);
        expect(
          rows[0].warnings.map((w: { category: string }) => w.category),
        ).toEqual(["legacy-provider-path", "dangling-symlink"]);
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "shows dangling links in default, --flat, --compact, --json and --machine outputs",
    async () => {
      const home = await mkdtemp(join(homedir(), "home-1025-list-"));
      try {
        const skillsDir = join(home, ".claude", "skills");
        await mkdir(skillsDir, { recursive: true });
        const missingTarget = join(home, "moved-source", "w4");
        await symlink(missingTarget, join(skillsDir, "w4"));

        const opts = { env: { HOME: home, NO_COLOR: "1" }, cwd: home };

        const table = await runCliInProcess(["list"], opts);
        expect(table.exitCode).toBe(0);
        expect(table.stdout).toContain("w4 [dangling]");
        expect(table.stdout).toContain("dangling symlink");
        expect(table.stdout).toContain("1 global, 0 project");

        const flat = await runCliInProcess(["list", "--flat"], opts);
        expect(flat.exitCode).toBe(0);
        expect(flat.stdout).toContain("w4 [dangling]");
        expect(flat.stdout).toContain("dangling symlink");
        expect(flat.stdout).toContain("-> ~/moved-source/w4");

        const compact = await runCliInProcess(["list", "--compact"], opts);
        expect(compact.exitCode).toBe(0);
        expect(compact.stdout).toContain("w4 [dangling]");

        const json = await runCliInProcess(["list", "--json"], opts);
        expect(json.exitCode).toBe(0);
        const rows = JSON.parse(json.stdout) as Array<{
          name: string;
          dangling?: boolean;
          isSymlink: boolean;
          symlinkTarget: string | null;
          warnings?: Array<{ category: string }>;
        }>;
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          name: "w4",
          dangling: true,
          isSymlink: true,
          symlinkTarget: missingTarget,
        });
        expect(rows[0].warnings?.map((w) => w.category)).toEqual([
          "dangling-symlink",
        ]);

        const machine = await runCliInProcess(["list", "--machine"], opts);
        expect(machine.exitCode).toBe(0);
        const env = JSON.parse(machine.stdout);
        expect(env.data).toEqual([
          expect.objectContaining({
            name: "w4",
            dangling: true,
            symlinkTarget: missingTarget,
          }),
        ]);

        // Provider filter excludes unmatched providers.
        const codexOnly = await runCliInProcess(
          ["list", "-p", "codex", "--json"],
          opts,
        );
        expect(codexOnly.exitCode).toBe(0);
        expect(JSON.parse(codexOnly.stdout)).toEqual([]);
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "retains a dangling link in one global custom path when another custom path has an active skill of the same dirName",
    async () => {
      const home = await mkdtemp(join(homedir(), "home-1025-custom-list-"));
      try {
        const customA = join(home, "skills-a");
        const customB = join(home, "skills-b");
        await mkdir(join(customA, "review"), { recursive: true });
        await writeFile(
          join(customA, "review", "SKILL.md"),
          "---\nname: review\ndescription: Active review skill\nversion: 1.0.0\n---\n# Review\n",
        );
        await mkdir(customB, { recursive: true });
        const missingTarget = join(home, "moved-review");
        const danglingPath = join(customB, "review");
        await symlink(missingTarget, danglingPath);

        const opts = { env: { HOME: home, NO_COLOR: "1" }, cwd: home };
        const cfgPath = (
          await runCliInProcess(["config", "path"], opts)
        ).stdout.trim();
        await mkdir(join(cfgPath, ".."), { recursive: true });
        await writeFile(
          cfgPath,
          JSON.stringify(
            {
              version: 1,
              providers: [],
              customPaths: [
                { path: customA, label: "Custom A", scope: "global" },
                { path: customB, label: "Custom B", scope: "global" },
              ],
              preferences: { defaultScope: "both", defaultSort: "name" },
            },
            null,
            2,
          ),
        );

        const json = await runCliInProcess(["list", "--json"], opts);
        expect(json.exitCode).toBe(0);
        const rows = JSON.parse(json.stdout) as Array<{
          dirName: string;
          originalPath: string;
          dangling?: boolean;
          provider: string;
        }>;
        expect(rows).toHaveLength(2);
        expect(
          rows.find((r) => r.originalPath === join(customA, "review")),
        ).toMatchObject({
          dirName: "review",
          provider: "custom",
        });
        expect(rows.find((r) => r.originalPath === danglingPath)).toMatchObject(
          {
            dirName: "review",
            provider: "custom",
            dangling: true,
          },
        );
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    },
  );
});
