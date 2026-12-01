/**
 * `asm sync <host>` (#919): push global skills to another machine over the
 * user's existing SSH setup. The comparison, the remote operations and their
 * safety rules live in `src/sync.ts`; this file is the CLI surface.
 */

import { loadConfig } from "../config";
import { scanAllSkills } from "../scanner";
import { ansi } from "../formatter";
import { addContentDigests, buildManifest } from "../exporter";
import { readLock } from "../utils/lock";
import { VERSION } from "../utils/version";
import { checkboxPicker, type CheckboxItem } from "../utils/checkbox-picker";
import {
  stringifyForOutput,
  stripControlBytes,
  stripControlBytesLine,
} from "../utils/control-chars";
import {
  compareInventories,
  connectTimeoutFromEnv,
  isDefaultSelected,
  isPushable,
  planInstall,
  pushSkills,
  selectByNames,
  SshRemote,
  SYNC_GROUPS,
  SyncError,
  tailText,
  validateHost,
  type SyncEntry,
  type SyncGroup,
  type SyncResult,
} from "../sync";
import type { LockFile } from "../utils/types";
import { error, readLine } from "./shared";
import type { ParsedArgs } from "../cli";

export function printSyncHelp() {
  console.log(`${ansi.bold("Usage:")} asm sync <host> [options]

Compare this machine's global skills with another machine reached over SSH,
then install the ones you pick there. Push only: nothing on this machine
changes, and nothing is removed on the remote.

<host> is anything ssh accepts as a destination: an alias from
~/.ssh/config (User, Port, IdentityFile, ProxyJump all apply), a host name,
or user@host. asm runs the system ssh client non-interactively
(BatchMode=yes, ConnectTimeout); it never asks for, stores or generates a
password or key and never writes to ~/.ssh. If SSH would need a prompt
(unknown host key, password), the command stops: run "ssh <host>" once in
a terminal, then retry.

asm must already be installed on the remote. Each skill is installed by
the remote asm ("asm install ... -s global"), so its security audit runs
and its lockfile records the source: a skill installed here from GitHub is
installed there from the same source and ref; any other skill is copied
over SSH into a temp folder on the remote (removed afterwards) and
installed from it. A skill already on the remote is replaced. Edits made
here to a GitHub-installed skill are not carried: the remote gets the
recorded source and ref (the dry run shows "from github:...").

${ansi.bold("Groups:")}
  only here          Not on the remote                    (ticked by default)
  newer here         Differs; this machine's is newer     (ticked by default)
  newer on <host>    Differs; the remote's is newer, or neither side is
  only on <host>     Not on this machine (never pushed)
  same               Identical content (never pushed)
  "Newer" compares versions, then the latest file edit, as asm import does.

${ansi.bold("Options:")}
  --dry-run          Show the comparison and what would be installed;
                     change nothing on either machine
  --skills <a,b>     Push these skills (name, folder name or tool/folder);
                     repeatable
  --all              Push every skill ticked by default (only here + newer here)
  -y, --yes          Skip the confirmation prompt
  --json             Print the comparison and results as JSON (see below)
  --no-color         Disable ANSI colors
  -V, --verbose      Also list the skills that are the same

In a terminal, without --skills or --all, a checklist picks the skills.
Without a terminal, pass --skills or --all, and -y to install.

${ansi.bold("JSON (--json):")}
  { "host", "dryRun", "asm": { "local", "remote" },
    "counts": { "only-here", "newer-here", "newer-there", "only-there", "same" },
    "skills": [ { "key", "name", "dirName", "provider", "group",
                  "basis": "version" | "modified" | "unknown" | null,
                  "local": { "version", "digest", "modified" } | null,
                  "remote": { "version", "digest", "modified" } | null,
                  "selected" } ],
    "results": [ { "key", "name", "provider",
                   "status": "installed" | "skipped" | "failed" | "dry-run",
                   "method": "github" | "copy" | null, "source"?, "reason"? } ],
    "summary": { "installed", "skipped", "failed", "dryRun" } }
  On a connection or remote error: { "host", "error", "hint" } and exit 1.

${ansi.bold("Environment:")}
  ASM_SYNC_CONNECT_TIMEOUT   SSH connect timeout in seconds (default 10)

${ansi.bold("Exit codes:")}
  0 done (or nothing to do), 1 a skill failed or the remote could not be
  used, 2 usage error

${ansi.bold("Examples:")}
  asm sync devbox --dry-run                ${ansi.dim("Compare only")}
  asm sync devbox                          ${ansi.dim("Compare, pick, confirm, install")}
  asm sync me@10.0.0.5 --all -y            ${ansi.dim("Push the default picks, no prompts")}
  asm sync devbox --skills code-review -y  ${ansi.dim("Push one skill")}
  asm sync devbox --dry-run --json         ${ansi.dim("Comparison for scripts")}`);
}

// ─── Rendering ───────────────────────────────────────────────────────────────

function groupTitle(group: SyncGroup, host: string): string {
  switch (group) {
    case "only-here":
      return "Only here";
    case "newer-here":
      return "Newer here";
    case "newer-there":
      return `Newer on ${host}`;
    case "only-there":
      return `Only on ${host}`;
    case "same":
      return "Same";
  }
}

const GROUP_STYLE: Record<
  SyncGroup,
  { mark: string; color: (s: string) => string }
> = {
  "only-here": { mark: "+", color: ansi.green },
  "newer-here": { mark: "↑", color: ansi.cyan },
  "newer-there": { mark: "↓", color: ansi.yellow },
  "only-there": { mark: " ", color: ansi.dim },
  same: { mark: "=", color: ansi.dim },
};

/** A skill's display name: stripped, plus its tool when several are present. */
function displayName(entry: SyncEntry, showProvider: boolean): string {
  const name = stripControlBytesLine(entry.name);
  return showProvider
    ? `${name} ${ansi.dim(`[${stripControlBytesLine(entry.provider)}]`)}`
    : name;
}

function version(v: string | undefined): string {
  return stripControlBytesLine(v || "-");
}

function entryDetail(entry: SyncEntry, host: string): string {
  const here = entry.local ? version(entry.local.version) : "";
  const there = entry.remote ? version(entry.remote.version) : "";
  switch (entry.group) {
    case "only-here":
      return here;
    case "only-there":
    case "same":
      return entry.group === "same" ? here : there;
    case "newer-here":
    case "newer-there": {
      const note =
        entry.basis === "modified"
          ? entry.group === "newer-here"
            ? "edited later here"
            : `edited later on ${host}`
          : entry.basis === "unknown"
            ? "content differs, no newer side"
            : null;
      const vs = `${here}  ${ansi.dim(`(${host}: ${there}${note ? `; ${note}` : ""})`)}`;
      return vs;
    }
  }
}

/** The comparison block: one heading per group, one line per skill. */
export function formatComparison(
  entries: readonly SyncEntry[],
  host: string,
  verbose = false,
): string {
  const showProvider = new Set(entries.map((e) => e.provider)).size > 1;
  const lines: string[] = [];
  for (const group of SYNC_GROUPS) {
    const members = entries.filter((e) => e.group === group);
    const { mark, color } = GROUP_STYLE[group];
    lines.push(
      `  ${color(ansi.bold(`${groupTitle(group, host)} (${members.length})`))}`,
    );
    if (group === "same" && !verbose) continue;
    for (const e of members) {
      lines.push(
        `    ${color(mark)} ${displayName(e, showProvider)}  ${entryDetail(e, host)}`,
      );
    }
  }
  return lines.join("\n");
}

/** Picker rows for the pushable entries, ticked per the group defaults. */
export function pickerItems(
  entries: readonly SyncEntry[],
  host: string,
): CheckboxItem[] {
  const showProvider = new Set(entries.map((e) => e.provider)).size > 1;
  return entries.map((e) => {
    const here = version(e.local?.version);
    const there = version(e.remote?.version);
    const why =
      e.group === "only-here"
        ? "only here"
        : e.group === "newer-here"
          ? `newer here (${host}: ${there})`
          : `older than ${host}'s ${there}`;
    const label = showProvider
      ? `${stripControlBytesLine(e.name)} [${stripControlBytesLine(e.provider)}]`
      : stripControlBytesLine(e.name);
    return {
      label,
      hint: `${here}  ${e.group === "newer-there" && e.basis !== "version" ? `differs from ${host}` : why}`,
      checked: isDefaultSelected(e),
    };
  });
}

function resultLine(r: SyncResult): string {
  const name = stripControlBytesLine(r.name);
  const how =
    r.method === "github"
      ? ansi.dim(` from ${stripControlBytes(r.source ?? "")}`)
      : r.method === "copy"
        ? ansi.dim(" (copied)")
        : "";
  switch (r.status) {
    case "installed":
      return `  ${ansi.green("✓")} ${name}  installed${how}`;
    case "dry-run":
      return `  ${ansi.cyan("~")} ${name}  would install${how}`;
    case "skipped":
      return `  ${ansi.yellow("-")} ${name}  skipped: ${stripControlBytes(r.reason ?? "")}`;
    case "failed":
      return `  ${ansi.red("✗")} ${name}  failed: ${stripControlBytes(r.reason ?? "")}`;
  }
}

function summarize(results: readonly SyncResult[]) {
  const count = (s: SyncResult["status"]) =>
    results.filter((r) => r.status === s).length;
  return {
    installed: count("installed"),
    skipped: count("skipped"),
    failed: count("failed"),
    dryRun: count("dry-run"),
  };
}

function sideJson(skill: SyncEntry["local"]) {
  return skill
    ? {
        version: skill.version,
        digest: skill.digest ?? null,
        modified: skill.modified ?? null,
      }
    : null;
}

function buildJson(o: {
  host: string;
  dryRun: boolean;
  remoteVersion: string;
  entries: readonly SyncEntry[];
  selected: ReadonlySet<SyncEntry>;
  results: readonly SyncResult[];
}) {
  const counts = Object.fromEntries(
    SYNC_GROUPS.map((g) => [g, o.entries.filter((e) => e.group === g).length]),
  );
  return {
    host: o.host,
    dryRun: o.dryRun,
    asm: { local: VERSION, remote: o.remoteVersion },
    counts,
    skills: o.entries.map((e) => ({
      key: e.key,
      name: e.name,
      dirName: e.dirName,
      provider: e.provider,
      group: e.group,
      basis: e.basis,
      local: sideJson(e.local),
      remote: sideJson(e.remote),
      selected: o.selected.has(e),
    })),
    results: o.results,
    summary: summarize(o.results),
  };
}

// ─── Command ─────────────────────────────────────────────────────────────────

function usageError(message: string): never {
  error(message);
  console.error(`Run "asm sync --help" for usage.`);
  process.exit(2);
}

function reportSyncError(err: SyncError, host: string, json: boolean): never {
  if (json) {
    console.log(
      stringifyForOutput(
        { host, error: err.message, hint: err.hint ?? null },
        null,
        2,
      ),
    );
  }
  error(err.message);
  const detail = err.detail ? tailText(err.detail) : "";
  if (detail) {
    for (const line of detail.split("\n")) {
      console.error(ansi.dim(`  ${host}: ${stripControlBytes(line)}`));
    }
  }
  if (err.hint) console.error(err.hint);
  process.exit(1);
}

export async function cmdSync(args: ParsedArgs) {
  if (args.flags.help) {
    printSyncHelp();
    return;
  }
  const host = args.subcommand;
  if (!host) usageError("Missing required argument: <host>");
  if (args.positional.length > 0) {
    usageError(
      `asm sync takes one host; got extra arguments: ${args.positional.join(" ")}`,
    );
  }
  const invalidHost = validateHost(host);
  if (invalidHost) usageError(invalidHost);
  if (args.flags.scope === "project") {
    usageError("asm sync works on global skills only; drop --scope.");
  }
  if (args.flags.all && args.flags.skills.length > 0) {
    usageError("Use either --all or --skills, not both.");
  }

  const json = args.flags.json;
  const interactive = !json && !!process.stdin.isTTY && !!process.stderr.isTTY;
  const say = (text: string) => {
    if (!json) console.log(text);
  };

  // This machine: the same inventory `asm export -s global --digest` prints.
  const config = await loadConfig();
  const localManifest = await addContentDigests(
    buildManifest(await scanAllSkills(config, "global")),
  );
  const lock: LockFile = await readLock();

  const remote = new SshRemote(host, {
    connectTimeoutSec: connectTimeoutFromEnv(),
  });
  if (!json) console.error(ansi.dim(`Connecting to ${host}…`));
  let remoteVersion: string;
  let entries: SyncEntry[];
  try {
    remoteVersion = await remote.asmVersion();
    const remoteManifest = await remote.inventory(remoteVersion);
    entries = compareInventories(localManifest.skills, remoteManifest.skills);
  } catch (err) {
    if (err instanceof SyncError) reportSyncError(err, host, json);
    throw err;
  }
  const shownRemoteVersion = stripControlBytesLine(remoteVersion);

  say(
    `${ansi.bold(`Comparing this machine with ${host}`)} ${ansi.dim(`(asm v${VERSION} here, v${shownRemoteVersion} on ${host})`)}\n`,
  );
  say(formatComparison(entries, host, args.flags.verbose));
  say("");

  // ── Selection ──
  const pushable = entries.filter(isPushable);
  let selected: SyncEntry[];
  const skipped: SyncResult[] = [];
  if (args.flags.skills.length > 0) {
    const pick = selectByNames(entries, args.flags.skills);
    if (pick.unknown.length > 0) {
      usageError(
        `No skill named ${pick.unknown.map((n) => `"${n}"`).join(", ")} on this machine or ${host}.`,
      );
    }
    selected = pick.selected;
    for (const e of pick.notPushable) {
      skipped.push({
        key: e.key,
        name: e.name,
        provider: e.provider,
        status: "skipped",
        method: null,
        reason:
          e.group === "same"
            ? `already the same on ${host}`
            : "not installed on this machine",
      });
    }
  } else if (args.flags.all) {
    selected = pushable.filter(isDefaultSelected);
  } else if (interactive && pushable.length > 0) {
    console.error(
      ansi.bold(
        `Select skills to install on ${host}  ${ansi.dim("(space toggles, a toggles all, enter confirms)")}`,
      ),
    );
    const picked = await checkboxPicker({
      items: pickerItems(pushable, host),
    });
    selected = picked.map((i) => pushable[i]);
  } else if (args.flags.dryRun || pushable.length === 0) {
    selected = pushable.filter(isDefaultSelected);
  } else {
    usageError(
      "No terminal for the skill picker: choose skills with --skills <a,b> or --all, and add -y to install.",
    );
  }
  const selectedSet = new Set(selected);

  const finish = (results: SyncResult[]) => {
    const all = [...skipped, ...results];
    if (json) {
      console.log(
        stringifyForOutput(
          buildJson({
            host,
            dryRun: args.flags.dryRun,
            remoteVersion,
            entries,
            selected: selectedSet,
            results: all,
          }),
          null,
          2,
        ),
      );
    }
    if (all.some((r) => r.status === "failed")) process.exitCode = 1;
  };

  for (const r of skipped) say(resultLine(r));
  if (selected.length === 0) {
    say(
      pushable.length === 0
        ? `Nothing to push: ${host} already has every skill from this machine.`
        : "No skills selected. Nothing changed.",
    );
    finish([]);
    return;
  }

  if (args.flags.dryRun) {
    const results: SyncResult[] = selected.map((e) => {
      const plan = planInstall(e.local!, lock);
      return {
        key: e.key,
        name: e.name,
        provider: e.provider,
        status: "dry-run",
        method: plan.method,
        ...(plan.method === "github" ? { source: plan.source } : {}),
      };
    });
    say(
      ansi.bold(
        `Dry run: would install ${results.length} skill${results.length === 1 ? "" : "s"} on ${host}; nothing was changed.`,
      ),
    );
    for (const r of results) say(resultLine(r));
    finish(results);
    return;
  }

  // ── Confirmation ──
  const n = selected.length;
  const label = `${n} skill${n === 1 ? "" : "s"}`;
  if (!args.flags.yes) {
    if (!process.stdin.isTTY) {
      usageError(
        `Not installing ${label} on ${host} without confirmation: add -y.`,
      );
    }
    process.stderr.write(`${ansi.bold(`Install ${label} on ${host}?`)} [y/N] `);
    const answer = (await readLine()).toLowerCase();
    if (answer !== "y" && answer !== "yes") {
      console.error("Aborted. Nothing changed.");
      finish([]);
      return;
    }
  }

  // ── Install through the remote asm ──
  if (!json) console.error(`Installing ${label} on ${host}…`);
  const outcome = await pushSkills(remote, selected, lock, (r) => {
    if (!json) console.error(resultLine(r));
  });
  const s = summarize(outcome.results);
  say(
    `\n${ansi.bold("Summary:")} ${ansi.green(`${s.installed} installed`)}, ${ansi.yellow(`${s.skipped + skipped.length} skipped`)}, ${ansi.red(`${s.failed} failed`)} on ${host} ${ansi.dim(`(installed by asm on ${host}: its security audit and lockfile apply)`)}`,
  );
  if (outcome.aborted) {
    error(outcome.aborted.message);
    if (outcome.aborted.hint) console.error(outcome.aborted.hint);
  }
  if (outcome.tempDir !== null && outcome.tempDirRemoved === false) {
    console.error(
      ansi.yellow(
        `Warning: could not remove the temp folder ${stripControlBytes(outcome.tempDir)} on ${host}; remove it by hand.`,
      ),
    );
  }
  finish(outcome.results);
}
