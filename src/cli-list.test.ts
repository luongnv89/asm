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

describe("CLI integration: list --sort version with grouped output (#998)", () => {
  test.skipIf(process.platform === "win32")(
    "preserves --sort version order across default, --compact, and --group-by scope views",
    async () => {
      const base = await mkdtemp(join(homedir(), "home-998-list-sort-"));
      try {
        const home = join(base, "home");
        const cwd = join(base, "cwd");
        const configDir = join(base, "config");
        await mkdir(cwd, { recursive: true });
        await mkdir(configDir, { recursive: true });

        const oldAlphaTarget = join(base, "old-alpha-target");
        await mkdir(oldAlphaTarget, { recursive: true });
        await writeFile(
          join(oldAlphaTarget, "SKILL.md"),
          "---\nname: alpha-sort\nversion: 1.0.0\ndescription: alpha v1\n---\n# alpha\n",
        );
        await mkdir(join(home, ".claude", "skills"), { recursive: true });
        await symlink(
          oldAlphaTarget,
          join(home, ".claude", "skills", "alpha-sort"),
        );

        const betaDir = join(home, ".claude", "skills", "beta-sort");
        await mkdir(betaDir, { recursive: true });
        await writeFile(
          join(betaDir, "SKILL.md"),
          "---\nname: beta-sort\nversion: 2.0.0\ndescription: beta v2\n---\n# beta\n",
        );

        const codexAlphaDir = join(home, ".codex", "skills", "alpha-sort");
        await mkdir(codexAlphaDir, { recursive: true });
        await writeFile(
          join(codexAlphaDir, "SKILL.md"),
          "---\nname: alpha-sort\nversion: 3.0.0\ndescription: alpha v3\n---\n# alpha\n",
        );

        const opts = {
          cwd,
          env: { HOME: home, ASM_CONFIG_DIR: configDir },
        };

        for (const extraArgs of [[], ["--compact"], ["--group-by", "scope"]]) {
          const res = await runCliInProcess(
            ["list", "--sort", "version", ...extraArgs],
            opts,
          );
          expect(res.exitCode).toBe(0);
          expect(res.stdout).toContain("beta-sort");
          expect(res.stdout).toContain("alpha-sort");
          expect(res.stdout).toContain("3.0.0");
          expect(res.stdout.indexOf("beta-sort")).toBeLessThan(
            res.stdout.indexOf("alpha-sort"),
          );
        }
      } finally {
        await rm(base, { recursive: true, force: true });
      }
    },
  );
});
