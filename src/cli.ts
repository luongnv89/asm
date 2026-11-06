import { ansi, formatIgnoredFlag, formatNoDryRun } from "./formatter";
import { stripControlBytes } from "./utils/control-chars";
import type { InstallMethod } from "./utils/types";
import { getVersionString } from "./utils/version";
import { buildShadowingReport } from "./utils/path-shadowing";
import { setVerbose } from "./logger";
import { parseThresholdValue } from "./eval-threshold";
import type { Scope, SortBy, TransportMode } from "./utils/types";

// ─── Shared helpers (re-exported for backward compat) ─────────────────────────
import {
  enrichWithHealth,
  readLine,
  groupBySource,
  type SiblingGroup,
} from "./commands/shared";
export { enrichWithHealth, readLine, groupBySource, type SiblingGroup };

export interface ParsedArgs {
  command: string | null;
  subcommand: string | null;
  positional: string[];
  flags: {
    help: boolean;
    version: boolean;
    json: boolean;
    yes: boolean;
    noColor: boolean;
    scope: Scope;
    /**
     * True when `--scope`/`-s` was passed explicitly. The default scope is
     * `both`, so consumers that must reject an explicit scope filter (e.g.
     * `uninstall --library`) need this instead of comparing to the default.
     */
    scopeExplicit: boolean;
    /**
     * True when `-p`/`--tool`/`--provider` was passed explicitly, even when no
     * value followed and `provider` is therefore null.
     */
    providerExplicit: boolean;
    sort: SortBy;
    provider: string | null;
    name: string | null;
    force: boolean;
    path: string | null;
    /** `asm get --path` borrows a full directory; install/init retain string path. */
    getPath: boolean;
    all: boolean;
    library: boolean;
    verbose: boolean;
    flat: boolean;
    transport: TransportMode;
    method: InstallMethod;
    installed: boolean;
    available: boolean;
    has: string[];
    missing: string[];
    modelInvocable: boolean;
    userInvocable: boolean;
    /** Repeatable/comma-separated tag filters for list and search. */
    tagFilters: string[];
    /** `asm index ingest --exclude` — repeatable/comma-separated skill names (#837). */
    exclude: string[];
    /**
     * `asm search --fuzzy` — fuzzy-ranked search of installed skills in every
     * tool's global skill dir (issue #735).
     */
    fuzzy: boolean;
    /**
     * `asm search --root <dir>` — fuzzy search that also walks <dir> for
     * project-local installs; implies `--fuzzy` (issue #735).
     */
    root: string | null;
    dryRun: boolean;
    /** `asm import --diff` — show unified diffs for conflicts. */
    diff: boolean;
    /** `asm export --digest` — add a content digest per skill (#919). */
    digest: boolean;
    /** `asm sync --skills <a,b>` — repeatable/comma-separated selection (#919). */
    skills: string[];
    machine: boolean;
    noCache: boolean;
    fix: boolean;
    /** `asm list --compact` — one-line-per-skill dense view (issue #192). */
    compact: boolean;
    /**
     * `asm list --summary` — print only the compact summary (counts by
     * tool/scope/effort), no full table (issue #192).
     */
    summary: boolean;
    /** `asm list --group-by <tool|scope|effort>` axis (issue #192). */
    groupBy: "tool" | "scope" | "effort" | null;
    /**
     * `asm list --limit <N>` — cap rendered rows; 0 or negative means no
     * limit. When truncated, the formatter prints a "… N more not shown"
     * hint (issue #192).
     */
    limit: number;
    /**
     * `asm eval --concurrency <N>` — cap parallel per-skill evaluations in
     * batch mode (issue #194). 0 = use the default (4).
     */
    concurrency: number;
    /**
     * `asm eval --min-score <N>` — inclusive 0–100 floor for a skill's
     * overall score; any skill below it fails and the run exits 1 (issue #773).
     */
    minScore: number | null;
    /**
     * `asm eval --min-category <N>` — inclusive 0–10 floor for every category
     * score; any category below it fails the skill (issue #773).
     */
    minCategory: number | null;
    /**
     * `asm eval --keep` — preserve the temp dir used for remote clones so
     * users can inspect what was fetched (issue #193).
     */
    keep: boolean;
    /**
     * `asm stats --tokens` — attention-budget view over the installed set:
     * resident (frontmatter description, paid every message) vs body (full
     * SKILL.md, paid only when the skill fires) tokens (issue #421).
     */
    tokens: boolean;
    /** `asm bundle modify --add <installUrl>` — skill install URL to add (issue #204). */
    add: string | null;
    /** `asm bundle modify --remove <skillName>` — skill name to remove (issue #204). */
    remove: string | null;
    /** `asm bundle modify --description <desc>` — new description for bundle (issue #204). */
    description: string | null;
    /** `asm bundle modify --author <author>` — new author for bundle (issue #204). */
    author: string | null;
    /** `asm bundle modify --tags <tag,...>` — comma-separated tags for bundle (issue #204). */
    tags: string | null;
    /** `asm bundle list --predefined` — show pre-defined bundles shipped with ASM (issue #206). */
    predefined: boolean;
    /** `asm get --audit` — print the full security audit report for a fetched skill (issue #422). */
    audit: boolean;
    /** `asm index overlap --threshold <N>` — minimum similarity score (0..1). */
    threshold: number | null;
    /** Caller-owned identity for temporary dependency lease operations. */
    session: string | null;
    /** Explicit ISO-8601 cutoff for dependency stale-session recovery. */
    staleBefore: string | null;
    /** `asm update <name> --rollback` — reinstall the lock's previous commit (#906). */
    rollback: boolean;
    /** `asm install -p all --all-enabled` — keep providers whose agent home is missing (#908). */
    allEnabled: boolean;
    /** `asm papercut add --tried <text>` — what was tried (#909). */
    tried: string | null;
    /** `asm papercut add --expected <text>` — what was expected (#909). */
    expected: string | null;
    /** `asm papercut add --happened <text>` — what happened instead (#909). */
    happened: string | null;
    /**
     * `asm papercut add --fix <text>` — what would fix it (#909). Under
     * `papercut`, `--fix` takes a value; elsewhere it stays the boolean `fix`.
     */
    papercutFix: string | null;
    /** `asm papercut list --by-skill` — group and count by skill (#909). */
    bySkill: boolean;
    /** `asm eval trace --skill <name>`: the skill to report and grade (#953). */
    skill: string | null;
    /** `asm eval trace --case <evals.json#id>` (#953). */
    case: string | null;
  };
}

export function parseArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2); // skip node and script path

  const result: ParsedArgs = {
    command: null,
    subcommand: null,
    positional: [],
    flags: {
      help: false,
      version: false,
      json: false,
      yes: false,
      noColor: false,
      scope: "both",
      scopeExplicit: false,
      providerExplicit: false,
      sort: "name",
      provider: null,
      name: null,
      force: false,
      path: null,
      getPath: false,
      all: false,
      library: false,
      verbose: false,
      flat: false,
      transport: "auto",
      method: "default",
      installed: false,
      available: false,
      has: [],
      missing: [],
      modelInvocable: false,
      userInvocable: false,
      tagFilters: [],
      exclude: [],
      fuzzy: false,
      root: null,
      dryRun: false,
      diff: false,
      digest: false,
      skills: [],
      machine: false,
      noCache: false,
      fix: false,
      compact: false,
      summary: false,
      groupBy: null,
      limit: 0,
      concurrency: 0,
      minScore: null,
      minCategory: null,
      keep: false,
      tokens: false,
      add: null,
      remove: null,
      description: null,
      author: null,
      tags: null,
      predefined: false,
      audit: false,
      threshold: null,
      session: null,
      staleBefore: null,
      rollback: false,
      allEnabled: false,
      tried: null,
      expected: null,
      happened: null,
      papercutFix: null,
      bySkill: false,
      skill: null,
      case: null,
    },
  };

  let i = 0;
  while (i < args.length) {
    const arg = args[i];

    // Flags
    if (arg === "--help" || arg === "-h") {
      result.flags.help = true;
    } else if (arg === "--version" || arg === "-v") {
      result.flags.version = true;
    } else if (arg === "--json") {
      result.flags.json = true;
    } else if (arg === "--yes" || arg === "-y") {
      result.flags.yes = true;
    } else if (arg === "--no-color") {
      result.flags.noColor = true;
    } else if (arg === "--scope" || arg === "-s") {
      result.flags.scopeExplicit = true;
      i++;
      const val = args[i];
      // Accept "local" as an alias for "project" (issue #91 examples use it);
      // normalize internally to "project".
      const normalized = val === "local" ? "project" : val;
      if (
        normalized === "global" ||
        normalized === "project" ||
        normalized === "both"
      ) {
        result.flags.scope = normalized;
      } else {
        error(
          `Invalid scope: "${val}". Must be global, local, project, or both.`,
        );
        process.exit(2);
      }
    } else if (arg === "--sort") {
      i++;
      const val = args[i];
      if (val === "name" || val === "version" || val === "location") {
        result.flags.sort = val;
      } else {
        error(`Invalid sort: "${val}". Must be name, version, or location.`);
        process.exit(2);
      }
    } else if (arg === "--provider" || arg === "-p" || arg === "--tool") {
      result.flags.providerExplicit = true;
      i++;
      result.flags.provider = args[i] || null;
    } else if (arg === "--name") {
      i++;
      result.flags.name = args[i] || null;
    } else if (arg === "--force" || arg === "-f") {
      result.flags.force = true;
    } else if (arg === "--path") {
      if (result.command === "get") {
        result.flags.getPath = true;
      } else {
        i++;
        result.flags.path = args[i] || null;
      }
    } else if (arg === "--all") {
      result.flags.all = true;
    } else if (arg === "--library") {
      result.flags.library = true;
    } else if (arg === "--verbose" || arg === "-V") {
      result.flags.verbose = true;
    } else if (arg === "--flat") {
      result.flags.flat = true;
    } else if (arg === "--compact") {
      result.flags.compact = true;
    } else if (arg === "--summary") {
      result.flags.summary = true;
    } else if (arg === "--group-by") {
      i++;
      const val = args[i];
      if (val === "tool" || val === "scope" || val === "effort") {
        result.flags.groupBy = val;
      } else {
        error(`Invalid --group-by: "${val}". Must be tool, scope, or effort.`);
        process.exit(2);
      }
    } else if (arg === "--limit") {
      i++;
      const val = args[i];
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
        error(
          `Invalid --limit: "${val}". Must be a non-negative integer (0 means no limit).`,
        );
        process.exit(2);
      }
      result.flags.limit = n;
    } else if (arg === "--installed") {
      result.flags.installed = true;
    } else if (arg === "--available") {
      result.flags.available = true;
    } else if (arg === "--concurrency") {
      i++;
      const val = args[i];
      const n = Number(val);
      if (!Number.isFinite(n) || n < 1 || !Number.isInteger(n)) {
        error(`Invalid --concurrency: "${val}". Must be a positive integer.`);
        process.exit(2);
      }
      result.flags.concurrency = n;
    } else if (arg === "--min-score" || arg === "--min-category") {
      const already =
        arg === "--min-score"
          ? result.flags.minScore !== null
          : result.flags.minCategory !== null;
      if (already) {
        error(`${arg} was given more than once. Pass it a single time.`);
        process.exit(2);
      }
      i++;
      const parsed = parseThresholdValue(arg, args[i]);
      if ("error" in parsed) {
        error(parsed.error);
        process.exit(2);
      }
      if (arg === "--min-score") result.flags.minScore = parsed.value;
      else result.flags.minCategory = parsed.value;
    } else if (arg === "--keep") {
      result.flags.keep = true;
    } else if (arg === "--rollback") {
      result.flags.rollback = true;
    } else if (arg === "--all-enabled") {
      result.flags.allEnabled = true;
    } else if (arg === "--tokens") {
      result.flags.tokens = true;
    } else if (arg === "--transport" || arg === "-t") {
      i++;
      const val = args[i];
      if (val === "https" || val === "ssh" || val === "auto") {
        result.flags.transport = val;
      } else {
        error(`Invalid transport: "${val}". Must be https, ssh, or auto.`);
        process.exit(2);
      }
    } else if (arg === "--method" || arg === "-m") {
      i++;
      const val = args[i];
      if (val === "default" || val === "vercel") {
        result.flags.method = val;
      } else {
        error(`Invalid method: "${val}". Must be default or vercel.`);
        process.exit(2);
      }
    } else if (arg === "--skill" && result.command === "eval") {
      i++;
      const val = args[i];
      if (val === undefined || val === "" || val.startsWith("--")) {
        error('Missing value for "--skill". Give the skill name after it.');
        process.exit(2);
      }
      result.flags.skill = val;
    } else if (arg === "--case") {
      i++;
      const val = args[i];
      if (val === undefined || val === "" || val.startsWith("--")) {
        error('Missing value for "--case". Use --case <evals.json>#<id>.');
        process.exit(2);
      }
      result.flags.case = val;
    } else if (arg === "--skill") {
      // Vercel-style --skill flag: capture as --path for compatibility
      i++;
      result.flags.path = args[i] || null;
    } else if (arg === "--dry-run") {
      result.flags.dryRun = true;
    } else if (arg === "--diff") {
      result.flags.diff = true;
    } else if (
      arg === "--tried" ||
      arg === "--expected" ||
      arg === "--happened" ||
      (arg === "--fix" && result.command === "papercut")
    ) {
      i++;
      const val = args[i];
      if (val === undefined || val.startsWith("--")) {
        error(
          `Missing value for "${arg}". Put the text right after it; it cannot start with "--".`,
        );
        process.exit(2);
      }
      if (arg === "--tried") result.flags.tried = val;
      else if (arg === "--expected") result.flags.expected = val;
      else if (arg === "--happened") result.flags.happened = val;
      else result.flags.papercutFix = val;
    } else if (arg === "--by-skill") {
      result.flags.bySkill = true;
    } else if (arg === "--digest") {
      result.flags.digest = true;
    } else if (arg === "--skills") {
      i++;
      // Same rules as --exclude: a long flag or only commas is no value.
      const names = (args[i]?.startsWith("--") ? "" : (args[i] ?? ""))
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name.length > 0);
      if (names.length === 0) {
        error('Missing value for "--skills".');
        process.exit(2);
      }
      result.flags.skills.push(...names);
    } else if (arg === "--fix") {
      result.flags.fix = true;
    } else if (arg === "--machine") {
      result.flags.machine = true;
    } else if (arg === "--no-cache") {
      result.flags.noCache = true;
    } else if (arg === "--has") {
      i++;
      if (args[i]) result.flags.has.push(args[i]);
    } else if (arg === "--missing") {
      i++;
      if (args[i]) result.flags.missing.push(args[i]);
    } else if (arg === "--model-invocable") {
      result.flags.modelInvocable = true;
    } else if (arg === "--user-invocable") {
      result.flags.userInvocable = true;
    } else if (arg === "--tag") {
      i++;
      if (!args[i]) {
        error('Missing value for "--tag".');
        process.exit(2);
      }
      result.flags.tagFilters.push(args[i]);
    } else if (arg === "--exclude") {
      i++;
      // A value that is another long flag (`--exclude --json`) or splits to
      // no names (`--exclude ,`) is a missing value, not a skill name.
      const names = (args[i]?.startsWith("--") ? "" : (args[i] ?? ""))
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name.length > 0);
      if (names.length === 0) {
        error('Missing value for "--exclude".');
        process.exit(2);
      }
      result.flags.exclude.push(...names);
    } else if (arg === "--fuzzy") {
      result.flags.fuzzy = true;
    } else if (arg === "--root") {
      i++;
      if (!args[i]) {
        error('Missing value for "--root".');
        process.exit(2);
      }
      result.flags.root = args[i];
    } else if (arg === "--add") {
      i++;
      result.flags.add = args[i] || null;
    } else if (arg === "--remove") {
      i++;
      result.flags.remove = args[i] || null;
    } else if (arg === "--description") {
      i++;
      result.flags.description = args[i] || null;
    } else if (arg === "--author") {
      i++;
      result.flags.author = args[i] || null;
    } else if (arg === "--tags") {
      i++;
      result.flags.tags = args[i] || null;
    } else if (arg === "--predefined") {
      result.flags.predefined = true;
    } else if (arg === "--audit") {
      result.flags.audit = true;
    } else if (arg === "--threshold") {
      i++;
      const val = args[i];
      const n = Number(val);
      if (!isNaN(n) && n >= 0 && n <= 1) {
        result.flags.threshold = n;
      } else {
        error(
          `Invalid --threshold: "${val}". Must be a number between 0 and 1.`,
        );
        process.exit(2);
      }
    } else if (arg === "--session") {
      i++;
      result.flags.session = args[i] || null;
    } else if (arg === "--stale-before") {
      i++;
      result.flags.staleBefore = args[i] || null;
    } else if (arg.startsWith("-")) {
      error(`Unknown option: ${arg}`);
      console.error(`Run "asm --help" for usage.`);
      process.exit(2);
    } else {
      // Positional: first is command, second is subcommand, rest are positional args
      if (!result.command) {
        result.command = arg;
      } else if (!result.subcommand) {
        result.subcommand = arg;
      } else {
        result.positional.push(arg);
      }
    }

    i++;
  }

  return result;
}

// ─── Output helpers ─────────────────────────────────────────────────────────

/** Same as `error()` in commands/shared.ts: argv echoes are stripped (#834). */
function error(msg: string) {
  const shown = msg.split("\n").map(stripControlBytes).join("\n");
  console.error(ansi.red(`Error: ${shown}`));
}

// ─── Help text ──────────────────────────────────────────────────────────────

function printMainHelp() {
  console.log(`${ansi.blueBold("agent-skill-manager")} (${ansi.bold("asm")}) ${getVersionString()}

Interactive TUI and CLI for managing installed skills for AI coding agents.

${ansi.bold("Usage:")}
  asm                        Launch interactive TUI
  asm <command> [options]     Run a CLI command

${ansi.bold("Commands:")}
  list                   List all discovered skills
  search <query>         Search skills by name/description/tool
  search <query> --fuzzy Fuzzy-find installed skills; --root <dir> adds projects
  tag add|remove         Edit local tags for an installed skill
  papercut <action>      Record skill friction locally (add, list, draft)
  inspect <name|path>    Show detailed info for a skill or skill folder
  get <skill>            Print a skill body, or borrow its directory with --path
  cleanup <path>         Remove an exact directory borrowed by get --path
  deps                   Manage caller-owned temporary dependency leases
  uninstall <skill-name> Remove a skill (with confirmation); --library removes
                         one library original instead
  disable <target>       Disable skill(s) without uninstalling
  enable <target>        Re-enable disabled skill(s)
  install <source>       Install a skill from GitHub or local path
  activate <skill>       Link a library skill into a provider
  deactivate <skill>     Remove a library activation from a provider
  library                Manage centrally installed library skills
  audit                  Detect duplicate skills across tools
  audit security <name>  Run security audit on a skill, local folder, or GitHub source
  export                 Export skill inventory as JSON manifest
  import <file>          Import skills from a previously exported manifest
  sync <host>            Compare with another machine over SSH and push skills
  init <name>            Scaffold a new skill with SKILL.md template
  stats                  Show aggregate skill metrics dashboard
  stats repo <repo>      Show per-repo stats (indexed skills)
  stats author <owner>   Show per-author stats (indexed skills)
  stats index            Show index-wide statistics
  link <path>            Symlink a local skill directory into an agent
  outdated               Show which installed skills have newer versions
  update [name...]       Update outdated skills with security re-audit
  publish [path]         Validate, audit, and submit a skill to the registry
  eval <skill-path>      Evaluate a skill against best practices and score it
  eval trace <file>      Report skill routing and tool use from an agent transcript
  eval-providers list    List registered eval providers (id, version, schema, …)
  bundle                 Manage skill bundles (create, install, list, show, remove)
  index                  Manage skill index (ingest, search, list)
  doctor                 Run environment health checks and diagnostics
  config show            Print current config
  config path            Print config file path
  config reset           Reset config to defaults
  config edit            Open config in $EDITOR

${ansi.bold("Global Options:")}
  -h, --help             Show help for any command
  -v, --version          Print version and exit
  --json                 Output as JSON (list, search, inspect)
  --machine              Stable machine-readable JSON envelope (v1)
  -s, --scope <scope>    Filter: global, project, or both (default: both)
  -p, --tool <name>      Filter by tool (list, search)
  --tag <tag[,tag]>      Filter by all tags; repeatable (list, search)
  --no-color             Disable ANSI colors
  --sort <field>         Sort by: name, version, or location (default: name)
  --flat                 Show one row per tool instance (list, search)
  -y, --yes              Skip confirmation prompts
  -V, --verbose          Show debug output`);
}

// ─── Re-exports for backward compat (cli.test.ts, skill-state.test.ts) ──────
export {
  promptForImportConflict,
  printImportConflictDiffs,
} from "./commands/export-import";

// ─── Flags a command would ignore (#989) ────────────────────────────────────

function hasDryRun(args: ParsedArgs): boolean {
  switch (args.command) {
    case "sync":
    case "publish":
    case "cleanup":
      return true;
    case "eval":
      // `eval trace` refuses --dry-run itself.
      return args.flags.fix || args.subcommand === "trace";
    case "deps":
      return args.subcommand === "cleanup";
    default:
      return false;
  }
}

function dryRunCommandName(args: ParsedArgs): string {
  const command = args.command ?? "";
  const withSub = `${command} ${args.subcommand ?? ""}`;
  return (args.command === "deps" && args.subcommand) ||
    Object.hasOwn(NARROWING_FLAGS_READ, withSub)
    ? withSub
    : command;
}

type Flags = ParsedArgs["flags"];

/** Flags that narrow which skills a command changes, or where. */
const NARROWING_FLAGS = {
  provider: { flag: "-p/--tool", given: (f: Flags) => f.provider !== null },
  scope: { flag: "-s/--scope", given: (f: Flags) => f.scope !== "both" },
  name: { flag: "--name", given: (f: Flags) => f.name !== null },
  path: { flag: "--path/--skill", given: (f: Flags) => f.path !== null },
  library: { flag: "--library", given: (f: Flags) => f.library },
  tag: { flag: "--tag", given: (f: Flags) => f.tagFilters.length > 0 },
  has: { flag: "--has", given: (f: Flags) => f.has.length > 0 },
  missing: { flag: "--missing", given: (f: Flags) => f.missing.length > 0 },
  installed: { flag: "--installed", given: (f: Flags) => f.installed },
  available: { flag: "--available", given: (f: Flags) => f.available },
  modelInvocable: {
    flag: "--model-invocable",
    given: (f: Flags) => f.modelInvocable,
  },
  userInvocable: {
    flag: "--user-invocable",
    given: (f: Flags) => f.userInvocable,
  },
} as const;

type NarrowingFlag = keyof typeof NARROWING_FLAGS;

/**
 * Every command (or `command subcommand`) that changes state on each run,
 * with the narrowing flags its module reads. Commands that change state only
 * with a flag (`get --path`, `eval --fix`) and read-only commands are absent:
 * a flag they ignore cannot widen a change.
 */
const NARROWING_FLAGS_READ: Record<string, readonly NarrowingFlag[]> = {
  install: ["provider", "scope", "name", "path", "library"],
  uninstall: ["provider", "scope", "library"],
  update: [],
  import: ["scope"],
  link: ["provider", "name"],
  activate: ["provider", "scope", "name"],
  deactivate: ["provider", "scope", "name"],
  disable: ["provider", "scope"],
  enable: ["provider", "scope"],
  init: ["provider", "path"],
  sync: ["scope"],
  publish: [],
  cleanup: [],
  "bundle install": ["provider", "scope"],
  "bundle create": ["provider", "scope"],
  "bundle modify": ["provider", "scope"],
  "bundle remove": ["provider", "scope"],
  "index ingest": ["has", "missing", "modelInvocable", "userInvocable"],
  "index remove": ["has", "missing", "modelInvocable", "userInvocable"],
  "tag add": ["provider", "scope"],
  "tag remove": ["provider", "scope"],
  "library update": [],
  "deps acquire": ["scope"],
  "deps release": ["scope"],
  "deps cleanup": ["scope"],
  "papercut add": [],
  "config reset": [],
  "config edit": [],
};

function ignoredNarrowingFlag(
  args: ParsedArgs,
): { flag: string; command: string } | null {
  if (args.command === null) return null;
  const withSub = `${args.command} ${args.subcommand ?? ""}`;
  const command = Object.hasOwn(NARROWING_FLAGS_READ, withSub)
    ? withSub
    : Object.hasOwn(NARROWING_FLAGS_READ, args.command)
      ? args.command
      : null;
  if (command === null) return null;
  const read = NARROWING_FLAGS_READ[command];
  for (const [key, { flag, given }] of Object.entries(NARROWING_FLAGS)) {
    if (!read.includes(key as NarrowingFlag) && given(args.flags)) {
      return { flag, command };
    }
  }
  return null;
}

export async function runCLI(argv: string[]): Promise<void> {
  const args = parseArgs(argv);

  // --json and --machine are mutually exclusive
  if (args.flags.json && args.flags.machine) {
    error("--json and --machine are mutually exclusive. Use one or the other.");
    process.exit(2);
  }

  // --machine implies --yes so non-interactive agents don't get stuck on prompts
  if (args.flags.machine) {
    args.flags.yes = true;
  }

  // Apply --no-color
  if (args.flags.noColor) {
    globalThis.__CLI_NO_COLOR = true;
  }

  // Apply --verbose
  if (args.flags.verbose) {
    setVerbose(true);
  }

  // --skills selects what `asm sync` pushes; reject it elsewhere so it is
  // never silently ignored (same rule as --exclude, #837).
  if (args.flags.skills.length > 0 && args.command !== "sync") {
    error('--skills applies only to "asm sync".');
    process.exit(2);
  }

  // --exclude is parsed globally but only `index ingest` reads it; reject it
  // elsewhere so e.g. `asm install … --exclude x` cannot ignore it (#837).
  // Every accepted --exclude adds at least one name, so a non-empty list
  // means the flag was given.
  if (
    args.flags.exclude.length > 0 &&
    !(args.command === "index" && args.subcommand === "ingest")
  ) {
    error('--exclude applies only to "asm index ingest".');
    process.exit(2);
  }

  // --rollback is parsed globally but only `update` reads it (#906).
  if (args.flags.rollback && args.command !== "update") {
    error('--rollback applies only to "asm update".');
    process.exit(2);
  }

  // The papercut flags are parsed globally but only `papercut` reads them (#909).
  if (args.command !== "papercut") {
    const papercutFlag =
      args.flags.tried !== null
        ? "--tried"
        : args.flags.expected !== null
          ? "--expected"
          : args.flags.happened !== null
            ? "--happened"
            : args.flags.bySkill
              ? "--by-skill"
              : null;
    if (papercutFlag) {
      error(`${papercutFlag} applies only to "asm papercut".`);
      process.exit(2);
    }
  }

  // --dry-run is parsed globally but only these commands have one (#989);
  // `cleanup` refuses it itself, in its own --machine envelope.
  if (args.flags.dryRun && args.command !== null && !hasDryRun(args)) {
    error(formatNoDryRun(dryRunCommandName(args)));
    process.exit(2);
  }

  // A flag that narrows a change, given to a command that would ignore it,
  // must not widen the change silently (#989).
  const ignored = ignoredNarrowingFlag(args);
  if (ignored) {
    error(formatIgnoredFlag(ignored.flag, ignored.command));
    process.exit(2);
  }

  // --all-enabled widens `-p all` to every enabled provider (#908); alone it
  // implies `-p all`, and it means nothing for a single named provider.
  if (args.flags.allEnabled) {
    const installs =
      args.command === "install" ||
      (args.command === "bundle" && args.subcommand === "install");
    if (!installs) {
      error(
        '--all-enabled applies only to "asm install" and "asm bundle install".',
      );
      process.exit(2);
    }
    if (args.flags.provider === null) {
      args.flags.provider = "all";
    } else if (args.flags.provider !== "all") {
      error('--all-enabled applies only with "-p all".');
      process.exit(2);
    }
  }

  // --version at top level
  if (args.flags.version) {
    console.log(`asm ${getVersionString()}`);
    const report = await buildShadowingReport();
    if (args.flags.verbose && report.resolved) {
      console.log(`  path: ${report.resolved.path}`);
      if (report.resolved.realPath !== report.resolved.path) {
        console.log(`  real: ${report.resolved.realPath}`);
      }
    }
    if (report.shadowed.length > 0 && report.resolved) {
      console.error("");
      console.error(
        ansi.yellow(
          `Warning: ${report.shadowed.length + 1} \`asm\` binaries on PATH — you may be running a shadowed install.`,
        ),
      );
      console.error(`  resolved: ${report.resolved.path}`);
      for (const other of report.shadowed) {
        console.error(`  shadowed: ${other.path}`);
      }
      console.error(
        ansi.dim(
          `  Remove the shadowed install at ${report.shadowed[0].path} (e.g. \`npm uninstall -g agent-skill-manager\`) and keep ${report.resolved.path}.`,
        ),
      );
      console.error(
        ansi.dim("  See: https://github.com/luongnv89/asm#troubleshooting"),
      );
    }
    return;
  }

  // --help at top level (no command)
  if (!args.command && args.flags.help) {
    printMainHelp();
    return;
  }

  // No command → return null to signal TUI launch
  if (!args.command) {
    return;
  }

  switch (args.command) {
    case "list":
      await (await import("./commands/list")).cmdList(args);
      break;
    case "search":
      await (await import("./commands/search")).cmdSearch(args);
      break;
    case "tag":
      await (await import("./commands/tag")).cmdTag(args);
      break;
    case "papercut":
      await (await import("./commands/papercut")).cmdPapercut(args);
      break;
    case "inspect":
      await (await import("./commands/inspect")).cmdInspect(args);
      break;
    case "get":
      await (await import("./commands/get")).cmdGet(args);
      break;
    case "cleanup":
      await (await import("./commands/cleanup")).cmdCleanup(args);
      break;
    case "deps":
      await (await import("./commands/deps")).cmdDeps(args);
      break;
    case "uninstall":
      await (await import("./commands/uninstall")).cmdUninstall(args);
      break;
    case "disable":
      await (await import("./commands/toggle")).cmdDisable(args);
      break;
    case "enable":
      await (await import("./commands/toggle")).cmdEnable(args);
      break;
    case "audit":
      await (await import("./commands/audit")).cmdAudit(args);
      break;
    case "install":
      await (await import("./commands/install")).cmdInstall(args);
      break;
    case "activate":
      await (await import("./commands/activate")).cmdActivate(args);
      break;
    case "deactivate":
      await (await import("./commands/activate")).cmdDeactivate(args);
      break;
    case "library":
      await (await import("./commands/library")).cmdLibrary(args);
      break;
    case "config":
      await (await import("./commands/config")).cmdConfig(args);
      break;
    case "export":
      await (await import("./commands/export-import")).cmdExport(args);
      break;
    case "import":
      await (await import("./commands/export-import")).cmdImport(args);
      break;
    case "sync":
      await (await import("./commands/sync")).cmdSync(args);
      break;
    case "init":
      await (await import("./commands/init")).cmdInit(args);
      break;
    case "stats":
      await (await import("./commands/stats")).cmdStats(args);
      break;
    case "link":
      await (await import("./commands/link")).cmdLink(args);
      break;
    case "index":
      await (await import("./commands/index-cmd")).cmdIndex(args);
      break;
    case "bundle":
      await (await import("./commands/bundle")).cmdBundle(args);
      break;
    case "publish":
      await (await import("./commands/publish")).cmdPublish(args);
      break;
    case "outdated":
      await (await import("./commands/outdated-update")).cmdOutdated(args);
      break;
    case "update":
      await (await import("./commands/outdated-update")).cmdUpdate(args);
      break;
    case "doctor":
      await (await import("./commands/doctor")).cmdDoctor(args);
      break;
    case "eval":
      await (await import("./commands/eval")).cmdEval(args);
      break;
    case "eval-providers":
      await (await import("./commands/eval")).cmdEvalProviders(args);
      break;
    default:
      error(`Unknown command: "${args.command}"`);
      console.error(`Run "asm --help" for usage.`);
      process.exit(2);
  }
}

// ─── Check if CLI mode should run ──────────────────────────────────────────

export function isCLIMode(argv: string[]): boolean {
  const args = argv.slice(2);
  if (args.length === 0) return false;

  // Known commands
  const commands = [
    "list",
    "search",
    "tag",
    "papercut",
    "inspect",
    "get",
    "cleanup",
    "deps",
    "uninstall",
    "audit",
    "config",
    "install",
    "activate",
    "deactivate",
    "library",
    "export",
    "import",
    "sync",
    "init",
    "stats",
    "link",
    "index",
    "bundle",
    "publish",
    "outdated",
    "update",
    "doctor",
    "eval",
    "eval-providers",
    "disable",
    "enable",
  ];
  const first = args[0];

  // If the first arg is a known command, it's CLI mode
  if (commands.includes(first)) return true;

  // --help and --version are handled in CLI mode too
  if (first === "--help" || first === "-h") return true;
  if (first === "--version" || first === "-v") return true;

  // Unknown flags/commands → CLI mode (will show error)
  if (first.startsWith("-") || first.length > 0) return true;

  return false;
}
