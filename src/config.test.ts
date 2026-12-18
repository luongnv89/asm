import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import {
  getDefaultConfig,
  resolveProviderPath,
  getConfigDir,
  getConfigPath,
  getIndexDir,
  getSkillTagsPath,
  legacyGlobalDir,
  loadConfig,
  readConfigReadOnly,
  saveConfig,
  saveSelectedTools,
} from "./config";
import { setVerbose } from "./logger";
import { homedir } from "os";
import { resolve, join, dirname } from "path";
import { writeFile, readFile, readdir, rm, mkdir, mkdtemp } from "fs/promises";
import { tmpdir } from "os";

const HOME = homedir();

describe("getDefaultConfig", () => {
  it("returns a config with version 1", () => {
    const config = getDefaultConfig();
    expect(config.version).toBe(1);
  });

  it("returns 21 default providers", () => {
    const config = getDefaultConfig();
    expect(config.providers).toHaveLength(21);
  });

  it("includes all 21 default providers in priority order", () => {
    const config = getDefaultConfig();
    const names = config.providers.map((p) => p.name);
    expect(names).toEqual([
      "agents",
      "claude",
      "pi",
      "opencode",
      "codex",
      "omp",
      "grok",
      "hermes",
      "openclaw",
      "cursor",
      "copilot",
      "windsurf",
      "antigravity",
      "gemini",
      "cline",
      "roocode",
      "continue",
      "aider",
      "zed",
      "augment",
      "amp",
    ]);
  });

  it("all 21 providers are enabled by default", () => {
    const config = getDefaultConfig();
    expect(config.providers).toHaveLength(21);
    expect(config.providers.every((p) => p.enabled)).toBe(true);
  });

  it("has empty customPaths", () => {
    const config = getDefaultConfig();
    expect(config.customPaths).toEqual([]);
  });

  it('defaults to scope "both" and sort "name"', () => {
    const config = getDefaultConfig();
    expect(config.preferences.defaultScope).toBe("both");
    expect(config.preferences.defaultSort).toBe("name");
  });

  it("returns a fresh copy each time (not shared reference)", () => {
    const a = getDefaultConfig();
    const b = getDefaultConfig();
    a.providers[0].name = "mutated";
    expect(b.providers[0].name).toBe("agents");
  });
});

describe("resolveProviderPath", () => {
  // Expectations are built with join() rather than "/" templates:
  // resolveProviderPath returns native separators, i.e. backslashes on Windows.
  it("resolves ~ paths to home directory", () => {
    const result = resolveProviderPath("~/.claude/skills");
    expect(result).toBe(join(HOME, ".claude", "skills"));
  });

  it("preserves absolute paths", () => {
    const result = resolveProviderPath("/usr/local/skills");
    expect(result).toBe("/usr/local/skills");
  });

  it("resolves relative paths from cwd", () => {
    const result = resolveProviderPath(".claude/skills");
    expect(result).toBe(resolve(".claude/skills"));
  });

  it("handles ~/path with deeper nesting", () => {
    const result = resolveProviderPath("~/a/b/c/d");
    expect(result).toBe(join(HOME, "a", "b", "c", "d"));
  });

  it("handles ~ alone as prefix", () => {
    const result = resolveProviderPath("~/");
    expect(result).toBe(HOME);
  });
});

describe("getConfigPath", () => {
  it("returns a path under ~/.config/agent-skill-manager", () => {
    const path = getConfigPath();
    expect(path).toContain(
      join(".config", "agent-skill-manager", "config.json"),
    );
  });
});

describe("getConfigDir", () => {
  it("uses ASM_CONFIG_DIR when set", () => {
    expect(process.env.ASM_CONFIG_DIR).toBeTruthy();
    expect(getConfigDir()).toBe(process.env.ASM_CONFIG_DIR);
    expect(getIndexDir()).toBe(
      join(process.env.ASM_CONFIG_DIR!, "skill-index"),
    );
  });

  it("does not resolve to the host ~/.config/agent-skill-manager", () => {
    const hostHome = process.env.ASM_TEST_HOST_HOME;
    expect(hostHome).toBeTruthy();
    expect(getConfigDir()).not.toBe(
      join(hostHome!, ".config", "agent-skill-manager"),
    );
    expect(homedir()).not.toBe(hostHome);
  });

  it("reads ASM_CONFIG_DIR at call time, not at module load", () => {
    const previous = process.env.ASM_CONFIG_DIR;
    const override = join(tmpdir(), "asm-config-override");
    try {
      process.env.ASM_CONFIG_DIR = override;
      expect(getConfigDir()).toBe(override);
      expect(getConfigPath()).toBe(join(override, "config.json"));
      expect(getSkillTagsPath()).toBe(join(override, "skill-tags.json"));
    } finally {
      if (previous === undefined) delete process.env.ASM_CONFIG_DIR;
      else process.env.ASM_CONFIG_DIR = previous;
    }
  });
});

describe("config backup on corruption", () => {
  const configPath = getConfigPath();
  const backupPath = configPath + ".bak";
  let originalContent: string | null = null;
  let stderrSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    // Save original config if it exists
    try {
      originalContent = await readFile(configPath, "utf-8");
    } catch {
      originalContent = null;
    }
    // Remove backup if it exists
    try {
      await rm(backupPath);
    } catch {
      /* ignore missing path */
    }
  });

  afterEach(async () => {
    stderrSpy.mockRestore();
    // Restore original config
    if (originalContent !== null) {
      await mkdir(dirname(configPath), { recursive: true });
      await writeFile(configPath, originalContent, "utf-8");
    } else {
      try {
        await rm(configPath);
      } catch {
        /* ignore missing path */
      }
    }
    // Clean up backup
    try {
      await rm(backupPath);
    } catch {
      /* ignore missing path */
    }
  });

  it("creates .bak and warns on corrupted config", async () => {
    await mkdir(dirname(configPath), { recursive: true });
    await writeFile(configPath, "this is not valid json!!!", "utf-8");

    const config = await loadConfig();

    // Should return defaults
    expect(config.version).toBe(1);
    expect(config.providers).toHaveLength(21);

    // Should have created backup
    const backup = await readFile(backupPath, "utf-8");
    expect(backup).toBe("this is not valid json!!!");

    // Should have warned to stderr
    const output = stderrSpy.mock.calls
      .map((c: unknown[]) => c[0] as string)
      .join("\n");
    expect(output).toContain("corrupted");
    expect(output).toContain(".bak");
  });

  it("silently creates defaults for missing config", async () => {
    try {
      await rm(configPath);
    } catch {
      /* ignore missing path */
    }

    const config = await loadConfig();

    // Should return defaults
    expect(config.version).toBe(1);

    // Should NOT have created backup
    let backupExists = false;
    try {
      await readFile(backupPath);
      backupExists = true;
    } catch {
      /* ignore missing path */
    }
    expect(backupExists).toBe(false);

    // Should NOT have warned
    const output = stderrSpy.mock.calls
      .map((c: unknown[]) => c[0] as string)
      .join("\n");
    expect(output).not.toContain("corrupted");
  });

  it("treats empty file as parse error and backs up", async () => {
    await mkdir(dirname(configPath), { recursive: true });
    await writeFile(configPath, "", "utf-8");

    const config = await loadConfig();

    // Should return defaults
    expect(config.version).toBe(1);

    // Should have created backup of empty file
    const backup = await readFile(backupPath, "utf-8");
    expect(backup).toBe("");

    // Should have warned
    const output = stderrSpy.mock.calls
      .map((c: unknown[]) => c[0] as string)
      .join("\n");
    expect(output).toContain("corrupted");
  });
});

describe("config verbose output", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    setVerbose(false);
    stderrSpy.mockRestore();
  });

  it("emits debug lines when verbose is enabled", async () => {
    setVerbose(true);
    await loadConfig();
    const output = stderrSpy.mock.calls
      .map((c: unknown[]) => c[0] as string)
      .join("\n");
    expect(output).toContain("[verbose]");
    expect(output).toContain("config:");
  });

  it("logs 'loaded from' when config file exists", async () => {
    setVerbose(true);
    await loadConfig();
    const output = stderrSpy.mock.calls
      .map((c: unknown[]) => c[0] as string)
      .join("\n");
    // Either loaded from file or using defaults — both are valid
    const hasLoaded =
      output.includes("loaded from") || output.includes("using defaults");
    expect(hasLoaded).toBe(true);
  });

  it("emits no debug lines when verbose is disabled", async () => {
    setVerbose(false);
    await loadConfig();
    const output = stderrSpy.mock.calls
      .map((c: unknown[]) => c[0] as string)
      .join("\n");
    expect(output).not.toContain("[verbose]");
  });
});

describe("selectedTools preference", () => {
  const configPath = getConfigPath();
  let originalContent: string | null = null;

  beforeEach(async () => {
    try {
      originalContent = await readFile(configPath, "utf-8");
    } catch {
      originalContent = null;
    }
  });

  afterEach(async () => {
    if (originalContent !== null) {
      await mkdir(dirname(configPath), { recursive: true });
      await writeFile(configPath, originalContent, "utf-8");
    } else {
      try {
        await rm(configPath);
      } catch {
        /* ignore missing path */
      }
    }
  });

  it("default config has no selectedTools", () => {
    const config = getDefaultConfig();
    expect(config.preferences.selectedTools).toBeUndefined();
  });

  it("saveSelectedTools persists tool names to config", async () => {
    await saveSelectedTools(["claude", "codex"]);
    const config = await loadConfig();
    expect(config.preferences.selectedTools).toEqual(["claude", "codex"]);
  });

  it("saveSelectedTools overwrites previous selection", async () => {
    await saveSelectedTools(["claude", "codex"]);
    await saveSelectedTools(["agents"]);
    const config = await loadConfig();
    expect(config.preferences.selectedTools).toEqual(["agents"]);
  });

  it("loadConfig preserves selectedTools from saved config", async () => {
    const config = await loadConfig();
    config.preferences.selectedTools = ["opencode", "cursor"];
    await saveConfig(config);

    const reloaded = await loadConfig();
    expect(reloaded.preferences.selectedTools).toEqual(["opencode", "cursor"]);
  });

  it("mergeWithDefaults preserves selectedTools from saved config", async () => {
    // Write a partial config with selectedTools
    await mkdir(dirname(configPath), { recursive: true });
    const partial = {
      version: 1,
      providers: [],
      preferences: {
        defaultScope: "both",
        defaultSort: "name",
        selectedTools: ["claude", "agents"],
      },
    };
    await writeFile(configPath, JSON.stringify(partial), "utf-8");

    const config = await loadConfig();
    expect(config.preferences.selectedTools).toEqual(["claude", "agents"]);
  });
});

describe("mergeWithDefaults priority-order insertion", () => {
  const configPath = getConfigPath();
  let originalContent: string | null = null;

  beforeEach(async () => {
    try {
      originalContent = await readFile(configPath, "utf-8");
    } catch {
      originalContent = null;
    }
  });

  afterEach(async () => {
    if (originalContent !== null) {
      await mkdir(dirname(configPath), { recursive: true });
      await writeFile(configPath, originalContent, "utf-8");
    } else {
      try {
        await rm(configPath);
      } catch {
        /* ignore missing path */
      }
    }
  });

  it("inserts a new default provider in its canonical priority slot", async () => {
    // Simulate an existing user upgrading: their saved config predates the
    // addition of `pi`, so it has the other 18 default providers in the
    // pre-#291 order.
    await mkdir(dirname(configPath), { recursive: true });
    const legacyNames = [
      "claude",
      "codex",
      "opencode",
      "hermes",
      "openclaw",
      "agents",
      "cursor",
      "copilot",
      "windsurf",
      "antigravity",
      "gemini",
      "cline",
      "roocode",
      "continue",
      "aider",
      "zed",
      "augment",
      "amp",
    ];
    const partial = {
      version: 1,
      providers: legacyNames.map((name) => ({
        name,
        label: name,
        global: `~/.${name}/skills`,
        project: `.${name}/skills`,
        enabled: true,
      })),
      preferences: { defaultScope: "both", defaultSort: "name" },
    };
    await writeFile(configPath, JSON.stringify(partial), "utf-8");

    const config = await loadConfig();
    const piIdx = config.providers.findIndex((p) => p.name === "pi");
    const claudeIdx = config.providers.findIndex((p) => p.name === "claude");
    const opencodeIdx = config.providers.findIndex(
      (p) => p.name === "opencode",
    );

    // Post-#617 canonical slot: pi sits between claude and opencode.
    expect(piIdx).toBeGreaterThan(claudeIdx);
    expect(piIdx).toBeLessThan(opencodeIdx);
  });

  it("canonicalizes a saved config that predates the #617 reorder", async () => {
    await mkdir(dirname(configPath), { recursive: true });
    // Pre-#617 saved order: claude first, agents seventh, no omp/grok.
    const legacyNames = [
      "claude",
      "codex",
      "opencode",
      "pi",
      "hermes",
      "openclaw",
      "agents",
      "cursor",
      "copilot",
      "windsurf",
      "antigravity",
      "gemini",
      "cline",
      "roocode",
      "continue",
      "aider",
      "zed",
      "augment",
      "amp",
    ];
    const partial = {
      version: 1,
      providers: legacyNames.map((name) => ({
        name,
        label: name,
        global: `~/.${name}/skills`,
        project: `.${name}/skills`,
        enabled: true,
      })),
      preferences: { defaultScope: "both", defaultSort: "name" },
    };
    await writeFile(configPath, JSON.stringify(partial), "utf-8");

    const config = await loadConfig();
    const names = config.providers.map((p) => p.name);

    expect(names.slice(0, 7)).toEqual([
      "agents",
      "claude",
      "pi",
      "opencode",
      "codex",
      "omp",
      "grok",
    ]);
    expect(names).toHaveLength(21);
    // Nothing the user had is dropped by the reorder.
    for (const name of legacyNames) expect(names).toContain(name);
  });

  it("preserves user-added custom providers in place when adding new defaults", async () => {
    await mkdir(dirname(configPath), { recursive: true });
    // User has claude + a custom provider + amp (last default); upgrade should
    // add the rest of the defaults without dislodging the custom one.
    const partial = {
      version: 1,
      providers: [
        {
          name: "claude",
          label: "Claude Code",
          global: "~/.claude/skills",
          project: ".claude/skills",
          enabled: true,
        },
        {
          name: "my-tool",
          label: "My Tool",
          global: "~/.mytool/skills",
          project: ".mytool/skills",
          enabled: true,
        },
        {
          name: "amp",
          label: "Amp",
          global: "~/.amp/skills",
          project: ".amp/skills",
          enabled: true,
        },
      ],
      preferences: { defaultScope: "both", defaultSort: "name" },
    };
    await writeFile(configPath, JSON.stringify(partial), "utf-8");

    const config = await loadConfig();
    const names = config.providers.map((p) => p.name);

    expect(names).toContain("my-tool");
    // my-tool sits between claude and amp in the saved config; new defaults
    // (codex, opencode, pi, …) anchor off claude and slot in after it,
    // pushing my-tool back but keeping it before amp.
    const myToolIdx = names.indexOf("my-tool");
    const ampIdx = names.indexOf("amp");
    expect(myToolIdx).toBeLessThan(ampIdx);
    expect(names.indexOf("claude")).toBeLessThan(myToolIdx);
  });
});

describe("readConfigReadOnly (#919)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "asm-config-ro-"));
    vi.stubEnv("ASM_CONFIG_DIR", join(dir, "cfg"));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it("returns the defaults without creating a config file", async () => {
    const config = await readConfigReadOnly();
    expect(config).toEqual(getDefaultConfig());
    expect(await readdir(dir)).toEqual([]);
  });

  it("leaves a corrupted file alone: no repair, no backup", async () => {
    await mkdir(getConfigDir(), { recursive: true });
    await writeFile(getConfigPath(), "not json", "utf-8");
    expect(await readConfigReadOnly()).toEqual(getDefaultConfig());
    expect(await readFile(getConfigPath(), "utf-8")).toBe("not json");
    expect(await readdir(getConfigDir())).toEqual(["config.json"]);
  });

  it("reads an existing file like loadConfig", async () => {
    await mkdir(getConfigDir(), { recursive: true });
    const saved = getDefaultConfig();
    saved.preferences.defaultSort = "version";
    await writeFile(getConfigPath(), JSON.stringify(saved), "utf-8");
    expect((await readConfigReadOnly()).preferences.defaultSort).toBe(
      "version",
    );
  });
});

// ─── Pi's global folder (#770) ──────────────────────────────────────────────

describe("pi global folder (#770)", () => {
  const configPath = getConfigPath();
  let originalContent: string | null = null;

  beforeEach(async () => {
    try {
      originalContent = await readFile(configPath, "utf-8");
    } catch {
      originalContent = null;
    }
  });

  afterEach(async () => {
    if (originalContent !== null) {
      await mkdir(dirname(configPath), { recursive: true });
      await writeFile(configPath, originalContent, "utf-8");
    } else {
      await rm(configPath, { force: true });
    }
  });

  const savePi = async (global: string) => {
    await mkdir(dirname(configPath), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        version: 1,
        providers: [
          {
            name: "pi",
            label: "Pi",
            global,
            project: ".pi/skills",
            enabled: true,
          },
        ],
      }),
      "utf-8",
    );
  };
  const pi = (c: { providers: { name: string; global: string }[] }) =>
    c.providers.find((p) => p.name === "pi")!;

  it("defaults to the folder pi-coding-agent reads", () => {
    expect(pi(getDefaultConfig())).toMatchObject({
      global: "~/.pi/agent/skills",
      project: ".pi/skills",
    });
  });

  it("reads a saved old default ~/.pi/skills as the new default, without rewriting the file", async () => {
    await savePi("~/.pi/skills");
    expect(pi(await loadConfig()).global).toBe("~/.pi/agent/skills");
    expect(pi(await readConfigReadOnly()).global).toBe("~/.pi/agent/skills");
    expect(await readFile(configPath, "utf-8")).toContain('"~/.pi/skills"');
  });

  it.each(["~/.pi/agent/skills", "/opt/pi/skills", "~/.pi/skills/", "~/my-pi"])(
    "keeps the user's own path %s",
    async (global) => {
      await savePi(global);
      expect(pi(await loadConfig()).global).toBe(global);
    },
  );

  it("scans ~/.pi/skills as legacy unless it is the configured folder", () => {
    const config = getDefaultConfig();
    const piProvider = config.providers.find((p) => p.name === "pi")!;
    expect(legacyGlobalDir(piProvider)).toBe(join(HOME, ".pi", "skills"));
    expect(
      legacyGlobalDir({ ...piProvider, global: "~/.pi/skills/" }),
    ).toBeNull();
    const claude = config.providers.find((p) => p.name === "claude")!;
    expect(legacyGlobalDir(claude)).toBeNull();
  });
});
