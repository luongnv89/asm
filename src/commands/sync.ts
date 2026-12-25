/**
 * `asm sync <host>` (#919): push global skills to another machine over the
 * user's existing SSH setup. The comparison, the remote operations and their
 * safety rules live in `src/sync.ts`; this file is the CLI surface.
 */

import { readConfigReadOnly } from "../config";
import { scanAllSkills } from "../scanner";
import { ansi } from "../formatter";
import { addContentDigests, buildManifest } from "../exporter";
import { readLockReadOnly } from "../utils/lock";
import { VERSION } from "../utils/version";
import { checkboxPicker, type CheckboxItem } from "../utils/checkbox-picker";
import {
  clipText,
  stringifyForOutput,
  stripControlBytes,
  stripControlBytesLine,
} from "../utils/control-chars";
import {
  changedOnRemote,
  compareInventories,
  connectTimeoutFromEnv,
  copyRefusal,
  editNotCarried,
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
  type InstallPlan,
  type PushControl,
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
password or key. For <host> itself ssh also never writes to ~/.ssh
(StrictHostKeyChecking=yes, UpdateHostKeys=no: ssh adds no host key, even
under accept-new). These options win over your ~/.ssh/config, so a host
whose key is not kept in known_hosts ("StrictHostKeyChecking no" with
"UserKnownHostsFile /dev/null", as Vagrant and dev containers set up)
cannot be synced. They reach <host> only: a ProxyJump hop follows your
~/.ssh/config alone, so it may prompt or add its key there. If SSH would
need a prompt (unknown host key, password), the command stops: run
"ssh <host>" once in a terminal, then retry.

asm must already be installed on the remote. Each skill is installed by
the remote asm ("asm install ... -s global"), so its security audit runs
and its lockfile records the source: a skill installed here from GitHub is
installed there from the same source and ref; any other skill is copied
over SSH into a temp folder on the remote (removed afterwards) and
installed from it. A skill already on the remote is replaced, unless it
changed there since the comparison (then it is skipped). Edits made
here to a GitHub-installed skill are not carried: the remote gets the
recorded source and ref. The comparison, the checklist and the
confirmation show "from github:..." for those skills and add "edits here
are not carried" to one whose difference is such an edit, which is not
ticked.
Only regular files inside a skill folder are copied: a skill with a link
leaving its folder, a dangling or looping link, a FIFO, socket or device,
a folder or file asm cannot read, or more than 64 MiB of files is not
copied (the result names the reason; --dry-run names it too). Ctrl-C at
any point stops the ssh call in flight and removes the remote temp folder.

${ansi.bold("Groups:")}
  only here          Not on the remote                    (ticked by default)
  newer here         Differs; this machine's is newer     (ticked by default)
  newer on <host>    Differs; the remote's is newer, or neither side is
  only on <host>     Not on this machine (never pushed)
  same               Identical content (never pushed)
  "Newer" compares versions (semver: 2.0.0-rc.1 is older than 2.0.0), then
  the latest file edit, as asm import does.

${ansi.bold("Options:")}
  --dry-run          Show the comparison and what would be installed
                     (the default picks, or --skills/--all; no checklist);
                     change nothing on either machine
  --skills <a,b>     Push these skills (name, folder name or tool/folder);
                     repeatable. A name several skills share selects all
                     of them; use the folder name or tool/folder for one
  --all              Push every skill ticked by default (only here + newer
                     here, except GitHub skills whose only change is an
                     edit made here, which the remote would not get)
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

/** Longest remote-or-author string shown on one line (#919 N3). */
const SHOW_MAX = 80;

/** `text` for one display line: control bytes replaced, clipped with `…`. */
function show(text: string, max = SHOW_MAX): string {
  return clipText(stripControlBytesLine(text), max, "…");
}

/** `text` for a reason or message: control bytes replaced, clipped. */
function showReason(text: string): string {
  return clipText(stripControlBytes(text), 300, "…");
}

/** Keys whose `name` is shared with another skill of the same tool. */
function collidingKeys(entries: readonly SyncEntry[]): Set<string> {
  const byName = new Map<string, SyncEntry[]>();
  for (const e of entries) {
    const k = `${e.provider}\0${e.name}`;
    byName.set(k, [...(byName.get(k) ?? []), e]);
  }
  const out = new Set<string>();
  for (const group of byName.values()) {
    if (group.length > 1) for (const e of group) out.add(e.key);
  }
  return out;
}

/**
 * A skill's display name: stripped and clipped, plus its folder when that
 * differs from the name or the name is shared (#919 N5), plus its tool when
 * several are present.
 */
function displayName(
  entry: { name: string; dirName: string; provider: string; key: string },
  showProvider: boolean,
  colliding: ReadonlySet<string>,
  plain = false,
): string {
  let text = show(entry.name);
  if (entry.dirName !== entry.name || colliding.has(entry.key)) {
    const folder = `(folder ${show(entry.dirName)})`;
    text += ` ${plain ? folder : ansi.dim(folder)}`;
  }
  if (showProvider) {
    const tool = `[${show(entry.provider)}]`;
    text += ` ${plain ? tool : ansi.dim(tool)}`;
  }
  return text;
}

function version(v: string | undefined): string {
  return show(v || "-", 40);
}

/** What a skill's GitHub plan means for it (#919 S2, review nit 6). */
interface GithubNote {
  /** `from <source>`, for every skill the remote installs from GitHub. */
  from: string;
  /** Only when its difference here is an edit the plan cannot carry. */
  edited: boolean;
}

function githubNote(
  entry: SyncEntry,
  plan: InstallPlan | null,
  lock: LockFile,
): GithubNote | null {
  if (plan?.method !== "github") return null;
  return {
    from: `from ${show(plan.source, 160)}`,
    edited: editNotCarried(entry, lock),
  };
}

const NOT_CARRIED = "edits here are not carried";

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
  lock: LockFile = { version: 1, skills: {} },
): string {
  const showProvider = new Set(entries.map((e) => e.provider)).size > 1;
  const colliding = collidingKeys(entries);
  const lines: string[] = [];
  for (const group of SYNC_GROUPS) {
    const members = entries.filter((e) => e.group === group);
    const { mark, color } = GROUP_STYLE[group];
    lines.push(
      `  ${color(ansi.bold(`${groupTitle(group, host)} (${members.length})`))}`,
    );
    if (group === "same" && !verbose) continue;
    for (const e of members) {
      const note = isPushable(e)
        ? githubNote(e, planInstall(e.local!, lock), lock)
        : null;
      const shown = !note
        ? ""
        : note.edited
          ? `  ${ansi.yellow(`${note.from} — ${NOT_CARRIED}`)}`
          : `  ${ansi.dim(note.from)}`;
      lines.push(
        `    ${color(mark)} ${displayName(e, showProvider, colliding)}  ${entryDetail(e, host)}${shown}`,
      );
    }
  }
  return lines.join("\n");
}

/** Picker rows for the pushable entries, ticked per the group defaults. */
export function pickerItems(
  entries: readonly SyncEntry[],
  host: string,
  lock: LockFile = { version: 1, skills: {} },
): CheckboxItem[] {
  const showProvider = new Set(entries.map((e) => e.provider)).size > 1;
  const colliding = collidingKeys(entries);
  return entries.map((e) => {
    const here = version(e.local?.version);
    const there = version(e.remote?.version);
    const why =
      e.group === "only-here"
        ? "only here"
        : e.group === "newer-here"
          ? `newer here (${host}: ${there})`
          : `older than ${host}'s ${there}`;
    const label = displayName(e, showProvider, colliding, true);
    const note = githubNote(
      e,
      e.local ? planInstall(e.local, lock) : null,
      lock,
    );
    // The picker cuts a row at the terminal width: the warning goes first.
    const warning = note?.edited ? `${NOT_CARRIED} — ${note.from}  ` : "";
    const from = note && !note.edited ? `  ${note.from}` : "";
    return {
      label,
      hint: `${here}  ${warning}${e.group === "newer-there" && e.basis !== "version" ? `differs from ${host}` : why}${from}`,
      checked: isDefaultSelected(e, lock),
    };
  });
}

function resultLine(r: SyncResult): string {
  const dirName = r.key.slice(r.provider.length + 1);
  const name = displayName(
    { name: r.name, dirName, provider: r.provider, key: r.key },
    false,
    new Set(),
  );
  const how =
    r.method === "github"
      ? ansi.dim(` from ${show(r.source ?? "", 160)}`)
      : r.method === "copy"
        ? ansi.dim(" (copied)")
        : "";
  switch (r.status) {
    case "installed":
      return `  ${ansi.green("✓")} ${name}  installed${how}`;
    case "dry-run":
      return r.reason
        ? `  ${ansi.yellow("!")} ${name}  ${showReason(r.reason)}`
        : `  ${ansi.cyan("~")} ${name}  would install${how}`;
    case "skipped":
      return `  ${ansi.yellow("-")} ${name}  skipped: ${showReason(r.reason ?? "")}`;
    case "failed":
      return `  ${ansi.red("✗")} ${name}  failed: ${showReason(r.reason ?? "")}`;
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
  // The config is only read: asm sync never writes on this machine.
  const config = await readConfigReadOnly();
  const localManifest = await addContentDigests(
    buildManifest(await scanAllSkills(config, "global")),
  );
  const lock: LockFile = await readLockReadOnly();

  const remote = new SshRemote(host, {
    connectTimeoutSec: connectTimeoutFromEnv(),
  });
  // Ctrl-C at any point after this: kill the ssh call in flight, start no
  // further skill, remove the remote temp folder (bounded by its kill
  // timer), exit 130. A second Ctrl-C exits at once.
  const control: PushControl = {};
  const onSigint = () => {
    if (control.stop) process.exit(130);
    control.stop = true;
    // Kill the ssh call in flight (an install, an upload, the mkdir).
    remote.abortAll();
    const dir = control.tempDir;
    const suffix = control.tempSuffix;
    console.error(
      `\nInterrupted${dir || suffix ? `: removing the temp folder on ${host}…` : "."}`,
    );
    // The folder's name is known before it exists, so a Ctrl-C during its
    // mkdir still removes it.
    void (
      dir
        ? remote.removeDir(dir)
        : suffix
          ? remote.removeTempBySuffix(suffix)
          : Promise.resolve(true)
    ).then((removed) => {
      // Kill any ssh call started since the first abort (pushSkills' own
      // cleanup) so none outlives asm.
      remote.abortAll();
      if (!removed) {
        console.error(
          ansi.yellow(
            `Warning: could not remove the temp folder ${show(dir ?? `asm-sync.${suffix}`, 200)} on ${host}; remove it by hand.`,
          ),
        );
      }
      process.exit(130);
    });
  };
  process.on("SIGINT", onSigint);
  try {
    await syncWith(host, remote, control);
  } finally {
    process.removeListener("SIGINT", onSigint);
  }

  async function syncWith(
    host: string,
    remote: SshRemote,
    control: PushControl,
  ) {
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
    const shownRemoteVersion = version(remoteVersion);

    say(
      `${ansi.bold(`Comparing this machine with ${host}`)} ${ansi.dim(`(asm v${VERSION} here, v${shownRemoteVersion} on ${host})`)}\n`,
    );
    say(formatComparison(entries, host, args.flags.verbose, lock));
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
      selected = pushable.filter((e) => isDefaultSelected(e, lock));
    } else if (args.flags.dryRun || pushable.length === 0) {
      // A dry run compares only: no picker, the default picks are shown.
      selected = pushable.filter((e) => isDefaultSelected(e, lock));
    } else if (interactive) {
      console.error(
        ansi.bold(
          `Select skills to install on ${host}  ${ansi.dim("(space toggles, a toggles all, enter confirms)")}`,
        ),
      );
      const picked = await checkboxPicker({
        items: pickerItems(pushable, host, lock),
      });
      selected = picked.map((i) => pushable[i]);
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
      const results: SyncResult[] = [];
      for (const e of selected) {
        const plan = planInstall(e.local!, lock);
        // A folder the copy would refuse is named now, not at push time.
        const refusal =
          plan.method === "copy" ? await copyRefusal(e.local!.path) : null;
        results.push({
          key: e.key,
          name: e.name,
          provider: e.provider,
          status: "dry-run",
          method: plan.method,
          ...(plan.method === "github" ? { source: plan.source } : {}),
          ...(refusal ? { reason: `would fail: ${refusal}` } : {}),
        });
      }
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
    // Name every skill the remote installs from GitHub: edits made here do
    // not reach it (#919 S2).
    const fromGithub = selected.filter(
      (e) => planInstall(e.local!, lock).method === "github",
    );
    if (!json && fromGithub.length > 0) {
      console.error(ansi.bold(`From GitHub on ${host}:`));
      for (const e of fromGithub) {
        const note = githubNote(e, planInstall(e.local!, lock), lock)!;
        const edited = note.edited
          ? ansi.yellow(
              `  — ${NOT_CARRIED} (changed here: the remote will not get it)`,
            )
          : "";
        console.error(
          `  ${displayName(e, false, new Set())}  ${ansi.dim(note.from)}${edited}`,
        );
      }
    }
    if (!args.flags.yes) {
      if (!process.stdin.isTTY) {
        usageError(
          `Not installing ${label} on ${host} without confirmation: add -y.`,
        );
      }
      process.stderr.write(
        `${ansi.bold(`Install ${label} on ${host}?`)} [y/N] `,
      );
      const answer = (await readLine()).toLowerCase();
      if (answer !== "y" && answer !== "yes") {
        console.error("Aborted. Nothing changed.");
        finish([]);
        return;
      }
    }

    // ── Re-check the remote ──
    // A skill installed or changed there since the comparison is skipped:
    // installing would replace a revision the user never saw. Always, even
    // when every pick is "only here": the remote asm install replaces a
    // skill that appeared meanwhile (#975 M1). pushSkills also re-checks
    // before each later skill in case the remote changes mid-push (#979).
    let fresh;
    try {
      fresh = await remote.inventory(remoteVersion);
    } catch (err) {
      if (err instanceof SyncError) reportSyncError(err, host, json);
      throw err;
    }
    const changed = changedOnRemote(selected, fresh.skills, host);
    for (const [e, reason] of changed) {
      const r: SyncResult = {
        key: e.key,
        name: e.name,
        provider: e.provider,
        status: "skipped",
        method: null,
        reason,
      };
      skipped.push(r);
      if (!json) console.error(resultLine(r));
    }
    selected = selected.filter((e) => !changed.has(e));

    // ── Install through the remote asm ──
    const m = selected.length;
    if (!json && m > 0) {
      console.error(`Installing ${m} skill${m === 1 ? "" : "s"} on ${host}…`);
    }
    const outcome = await pushSkills(
      remote,
      selected,
      lock,
      (r) => {
        if (!json) console.error(resultLine(r));
      },
      control,
      { host, remoteVersion, initial: fresh.skills },
    );
    const s = summarize(outcome.results);
    say(
      `\n${ansi.bold("Summary:")} ${ansi.green(`${s.installed} installed`)}, ${ansi.yellow(`${s.skipped + skipped.length} skipped`)}, ${ansi.red(`${s.failed} failed`)} on ${host} ${ansi.dim(`(installed by asm on ${host}: its security audit and lockfile apply)`)}`,
    );
    if (outcome.aborted && !control.stop) {
      error(outcome.aborted.message);
      if (outcome.aborted.hint) console.error(outcome.aborted.hint);
    }
    // After a Ctrl-C the handler removes the folder and reports on it.
    if (
      outcome.tempDir !== null &&
      outcome.tempDirRemoved === false &&
      !control.stop
    ) {
      console.error(
        ansi.yellow(
          `Warning: could not remove the temp folder ${show(outcome.tempDir, 200)} on ${host}; remove it by hand.`,
        ),
      );
    }
    finish(outcome.results);
  }
}
