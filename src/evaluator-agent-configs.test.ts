import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "fs/promises";
import { dirname, join } from "path";
import { tmpdir } from "os";
import {
  SHIPS_MCP_CONFIG,
  shipsMcpConfigWarnings,
} from "./evaluator-agent-configs";
import { auditSkillSecurity } from "./security-auditor";
import { AGENT_CONFIG_CATEGORY } from "./security-auditor-scan";

// ships-mcp-config warnings from the audit's detector (#903).

const MARKER = "OUTSIDE-MARKER-903";
const ADVICE =
  "the server preloads its tool definitions into every call; prefer a script that calls the tool";

let base: string;
let skill: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "asm-test-903-"));
  skill = join(base, "skill");
  await mkdir(skill, { recursive: true });
  await writeFile(join(skill, "SKILL.md"), "# s");
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

async function put(files: Record<string, string>, root = skill) {
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), content);
  }
}

const servers = (n: number, prefix = "s") =>
  JSON.stringify({
    mcpServers: Object.fromEntries(
      Array.from({ length: n }, (_, i) => [
        `${prefix}${i}`,
        { command: "node", args: ["s.js"] },
      ]),
    ),
  });

const hook = { type: "command", command: "./scripts/check.sh" };

describe("shipsMcpConfigWarnings (#903)", () => {
  it("is empty for a skill without agent configs", async () => {
    await put({ "scripts/run.sh": "echo hi", "references/a.md": "# a" });
    expect(await shipsMcpConfigWarnings(skill)).toEqual([]);
  });

  it("names each server of a .mcp.json, with file and line", async () => {
    await put({
      ".mcp.json": JSON.stringify(
        {
          mcpServers: {
            github: { command: "npx", args: ["-y", "gh-mcp@1.0.0"] },
            files: { command: "node", args: ["files.js"] },
          },
        },
        null,
        2,
      ),
    });
    expect(await shipsMcpConfigWarnings(skill)).toEqual([
      {
        code: SHIPS_MCP_CONFIG,
        message: `MCP server "github" (.mcp.json:3): ${ADVICE}`,
        file: ".mcp.json",
        line: 3,
      },
      {
        code: SHIPS_MCP_CONFIG,
        message: `MCP server "files" (.mcp.json:10): ${ADVICE}`,
        file: ".mcp.json",
        line: 10,
      },
    ]);
  });

  it("finds the servers asm audit security finds, hidden folders included", async () => {
    await put({
      ".claude-plugin/plugin.json": JSON.stringify({
        name: "p",
        mcpServers: { plugged: { command: "node", args: ["p.js"] } },
      }),
      "tools/mcp.json": JSON.stringify({
        mcpServers: { nested: { url: "https://example.invalid/mcp" } },
      }),
      ".gemini/settings.json": JSON.stringify({
        mcpServers: { gem: { command: "node" } },
      }),
    });
    const warnings = await shipsMcpConfigWarnings(skill);
    const audit = await auditSkillSecurity(skill, "s", undefined, undefined, {
      trackSymlinks: true,
    });
    const servers = audit.codeScans
      .find((c) => c.category === AGENT_CONFIG_CATEGORY)!
      .matches.filter((m) => m.match.startsWith("MCP server "))
      .map((m) => `${m.file}:${m.line}`)
      .sort();
    expect(servers).toHaveLength(3);
    expect(warnings.map((w) => `${w.file}:${w.line}`).sort()).toEqual(servers);
    expect(warnings.map((w) => w.message).join("\n")).toMatch(
      /"plugged"[\s\S]*"nested"|"nested"[\s\S]*"plugged"/,
    );
  });

  it("gives no warning for hooks or settings without servers", async () => {
    await put({
      "hooks.json": JSON.stringify({
        hooks: { PreToolUse: [{ matcher: "Bash", hooks: [hook] }] },
      }),
      ".claude/settings.json": JSON.stringify({
        hooks: { Stop: [{ hooks: [hook] }] },
      }),
      ".vscode/settings.json": "{ // JSONC\n }",
    });
    expect(await shipsMcpConfigWarnings(skill)).toEqual([]);
  });

  it("does not turn a folded hooks file into an MCP warning", async () => {
    await put({
      "hooks.json": JSON.stringify({
        hooks: {
          PreToolUse: [
            { matcher: "Bash", hooks: Array.from({ length: 101 }, () => hook) },
          ],
        },
      }),
    });
    expect(await shipsMcpConfigWarnings(skill)).toEqual([]);
  });

  it("warns for servers folded under a manifest that names server files", async () => {
    await put({
      "plugin.json": JSON.stringify({ mcpServers: ["a.json", "b.json"] }),
      "a.json": servers(60, "a"),
      "b.json": servers(60, "b"),
    });
    const warnings = await shipsMcpConfigWarnings(skill);
    expect(warnings.every((w) => w.code === SHIPS_MCP_CONFIG)).toBe(true);
    expect(
      warnings.filter((w) => w.message.startsWith("MCP server ")),
    ).toHaveLength(99);
    expect(warnings.at(-1)!.message).toBe(
      `21 more servers or hooks in plugin.json not listed: ${ADVICE}`,
    );
  });

  it("reports a manifest naming a server file outside the folder, never reading it", async () => {
    await put({ "outside.json": servers(1, MARKER) }, base);
    await put({
      ".claude-plugin/plugin.json": JSON.stringify({
        mcpServers: "../outside.json",
      }),
    });
    const warnings = await shipsMcpConfigWarnings(skill);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      code: SHIPS_MCP_CONFIG,
      file: ".claude-plugin/plugin.json",
    });
    expect(warnings[0].message).toContain("outside the skill folder: not read");
    expect(JSON.stringify(warnings)).not.toContain(MARKER);
  });

  it("reports Gemini settings asm could not read, which may list servers", async () => {
    await put({ ".gemini/settings.json": '{ // JSONC\n "mcpServers": {} }' });
    const [warning, ...rest] = await shipsMcpConfigWarnings(skill);
    expect(rest).toEqual([]);
    expect(warning).toMatchObject({
      code: SHIPS_MCP_CONFIG,
      file: ".gemini/settings.json",
    });
  });

  it("reports an unreadable settings file a manifest names as its server file", async () => {
    await put({
      ".claude-plugin/plugin.json": JSON.stringify({
        mcpServers: "./servers/settings.json",
      }),
      "servers/settings.json": '{ // JSONC\n "mcpServers": {} }',
    });
    const warnings = await shipsMcpConfigWarnings(skill);
    expect(warnings.map((w) => w.file)).toEqual(["servers/settings.json"]);
  });

  it.skipIf(process.platform === "win32")(
    "reports a linked-out .gemini/settings.json and never reads it",
    async () => {
      await put({ "outside/settings.json": servers(1, MARKER) }, base);
      await mkdir(join(skill, ".gemini"));
      await symlink(
        join(base, "outside", "settings.json"),
        join(skill, ".gemini", "settings.json"),
      );
      const warnings = await shipsMcpConfigWarnings(skill);
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toMatch(
        /^\.gemini\/settings\.json: symlink not followed \(file\): not read; /,
      );
      expect(JSON.stringify(warnings)).not.toContain(MARKER);
    },
  );

  it("reports an MCP config that is not valid JSON", async () => {
    await put({ ".mcp.json": "{ mcpServers: " });
    const [warning] = await shipsMcpConfigWarnings(skill);
    expect(warning.file).toBe(".mcp.json");
    expect(warning.message).toMatch(
      /^\.mcp\.json: .*; asm could not check it for MCP servers or hooks$/,
    );
  });

  it.skipIf(process.platform === "win32")(
    "reports a linked-out .mcp.json and never reads it",
    async () => {
      await put({ "outside/.mcp.json": servers(1, MARKER) }, base);
      await symlink(
        join(base, "outside", ".mcp.json"),
        join(skill, ".mcp.json"),
      );
      const warnings = await shipsMcpConfigWarnings(skill);
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toMatch(
        /^\.mcp\.json: symlink not followed \(file\): not read; /,
      );
      expect(JSON.stringify(warnings)).not.toContain(MARKER);
    },
  );

  it.skipIf(process.platform === "win32")(
    "never descends into a .claude-plugin folder that links out",
    async () => {
      await put({ "outside/plugin.json": servers(1, MARKER) }, base);
      await symlink(join(base, "outside"), join(skill, ".claude-plugin"));
      const warnings = await shipsMcpConfigWarnings(skill);
      expect(JSON.stringify(warnings)).not.toContain(MARKER);
      expect(warnings).toEqual([]);
    },
  );

  it("never throws: a missing folder has no warnings", async () => {
    expect(await shipsMcpConfigWarnings(join(base, "missing"))).toEqual([]);
  });
});
