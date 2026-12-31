/**
 * MCP server configs a skill ships, as `asm eval` warnings (#903).
 *
 * A shipped tool server preloads every tool definition into each call. The
 * detector is the one `asm audit security` uses (`scanAgentConfigs`, #886),
 * fed by the same confined walk the audit makes: nothing outside the skill
 * folder is read, and a link out of it is reported by the detector as a
 * config it did not read. Report only: no score changes.
 */

import {
  isAgentConfigFile,
  lowerBaseName,
  MCP_CONFIG_NAMES,
  scanAgentConfigs,
  stripControlBytes,
} from "./security-auditor-scan";
import type { EvalWarning } from "./evaluator-types";
import { readFilesRecursive, walkFiles } from "./utils/fs";
import type { ExternalSymlink } from "./utils/types";

export const SHIPS_MCP_CONFIG = "ships-mcp-config";

const ADVICE =
  "the server preloads its tool definitions into every call; prefer a script that calls the tool";

function isMcpConfigFile(relPath: string): boolean {
  return MCP_CONFIG_NAMES.has(lowerBaseName(relPath));
}

/**
 * Folders whose settings files hold hooks and editor options, not MCP
 * servers (Claude Code and VS Code keep servers in `.mcp.json` /
 * `.vscode/mcp.json`), and are often JSONC (#892): left to
 * `asm audit security` when unread.
 */
const SETTINGS_NAMES = new Set(["settings.json", "settings.local.json"]);
const HOOK_SETTINGS_FOLDERS = new Set([".claude", ".vscode"]);

/**
 * Whether a config asm did not read may declare MCP servers: anything but a
 * hooks file, a manifest's `hooks` reference, or a settings file in
 * `.claude/` or `.vscode/` (so `.gemini/settings.json`, or a settings file
 * a manifest names as its server file, still warns).
 */
function mayHideServers(file: string, name: string): boolean {
  if (name.startsWith("hooks names ")) return false;
  const base = lowerBaseName(file);
  if (base === "hooks.json") return false;
  if (SETTINGS_NAMES.has(base)) {
    const folder = file.toLowerCase().split("/").at(-2) ?? "";
    return !HOOK_SETTINGS_FOLDERS.has(folder);
  }
  return true;
}

/**
 * Whether the folder holds anything the detector looks at: a file, a link
 * or an unread entry named like an agent config. A name-only confined walk
 * with the audit's skip set (`.git` and `node_modules` only, so hidden
 * folders such as `.claude-plugin` are seen), so a skill without one is not
 * read a second time.
 */
async function hasAgentConfig(
  dir: string,
  anchored: boolean | undefined,
): Promise<{ found: boolean; depthLimited: string[] }> {
  let found = false;
  const depthLimited: string[] = [];
  const see = (relPath: string) => {
    if (isAgentConfigFile(relPath)) found = true;
  };
  await walkFiles(dir, ({ relPath }) => see(relPath), {
    anchored,
    onExternalSymlink: (link) => see(link.path),
    onOtherEntry: see,
    onDepthLimit: (relPath) => depthLimited.push(relPath),
  });
  return { found, depthLimited };
}

/**
 * One `ships-mcp-config` warning per MCP server the skill ships, from the
 * audit's detector over the audit's confined walk of `dir`. A config asm
 * did not read (a link out, a path out of the folder, over the size cap,
 * not valid JSON) is a warning too, since it may declare servers; hooks
 * files and `.claude/` / `.vscode/` settings are left to
 * `asm audit security`. Never throws.
 */
export async function shipsMcpConfigWarnings(
  dir: string,
  options: { anchored?: boolean } = {},
): Promise<EvalWarning[]> {
  try {
    const scan = await hasAgentConfig(dir, options.anchored);
    if (!scan.found && scan.depthLimited.length === 0) return [];
    const warnings: EvalWarning[] = [];
    const depthLimited = new Set(scan.depthLimited);
    if (scan.found) {
      const links: ExternalSymlink[] = [];
      const unread: string[] = [];
      const files = await readFilesRecursive(dir, {
        anchored: options.anchored,
        onExternalSymlink: (link) => links.push(link),
        onUnreadFile: (relPath) => unread.push(relPath),
        onDepthLimit: (relPath) => depthLimited.add(relPath),
      });
      const findings = scanAgentConfigs({
        files,
        unread,
        externalSymlinks: links,
      });
      // A fold note counts servers and hooks together, and a manifest folds
      // the servers of the files it names under its own name: it is a warning
      // when the skill ships any server, unless it folds a hooks file.
      const shipsServers = findings.some((f) => f.kind === "mcp-server");
      for (const f of findings) {
        if (f.kind === "mcp-server") {
          warnings.push({
            code: SHIPS_MCP_CONFIG,
            message: `MCP server "${f.name}" (${f.file}:${f.line}): ${ADVICE}`,
            file: f.file,
            line: f.line,
          });
        } else if (
          f.folded &&
          f.folded.entries > 0 &&
          (shipsServers || isMcpConfigFile(f.file)) &&
          lowerBaseName(f.file) !== "hooks.json"
        ) {
          warnings.push({
            code: SHIPS_MCP_CONFIG,
            message: `${f.folded.entries} more servers or hooks in ${f.file} not listed: ${ADVICE}`,
            file: f.file,
            line: f.line,
          });
        } else if (f.kind === "unreadable" && mayHideServers(f.file, f.name)) {
          warnings.push({
            code: SHIPS_MCP_CONFIG,
            message: `${f.file}: ${f.name}; asm could not check it for MCP servers or hooks`,
            file: f.file,
          });
        }
      }
    }
    for (const relPath of depthLimited) {
      const clean = stripControlBytes(relPath);
      warnings.push({
        code: SHIPS_MCP_CONFIG,
        message: `${clean}: folder nested past the maximum walk depth; asm could not check it for MCP servers or hooks`,
        file: clean,
      });
    }
    return warnings;
  } catch {
    return [];
  }
}
