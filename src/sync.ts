/**
 * `asm sync <host>` (#919): compare this machine's global skills with a
 * remote machine's over the user's own SSH setup, then install the chosen
 * ones there through the remote asm.
 *
 * - SSH is the system `ssh` client, started through `runCommand`
 *   (`utils/spawn.ts`, absolute PATH entries only) with `BatchMode=yes` and a
 *   connect timeout, stdin closed, and a kill timer, so it can never wait on
 *   a prompt for the destination. Everything else (aliases, `ProxyJump`,
 *   keys, agent, `known_hosts`) comes from the user's own ssh configuration;
 *   asm reads and writes no SSH file and handles no credential. The `-o`
 *   options reach the destination only: a `ProxyJump` hop runs with the
 *   user's config alone (ssh(1)), so the help says so (#975 M5).
 * - The host is checked by {@link validateHost} and passed after `--`.
 * - Every word of a remote command line goes through `shellQuote`
 *   (`utils/shell-quote.ts`), so the login shell (sh, bash, zsh, fish or
 *   csh) only ever sees plain single-quoted words; anything that needs shell
 *   syntax runs as a fixed `sh -c` script, values passed as its arguments.
 *   File contents go on stdin as a tar stream.
 * - Remote output is data: JSON is validated before use and every string
 *   is stripped of control bytes when printed (callers, #833/#881).
 */

import { compareSemver } from "./scanner";
import { validateManifest } from "./importer";
import { DIGEST_SCHEME, walkSkillTree, type UnreadEntry } from "./exporter";
import { hashBoundedFile, readBoundedFile, type WalkedFile } from "./utils/fs";
import { randomBytes } from "crypto";
import { isIPv6 } from "net";
import { runCommand, type RunCommandResult } from "./utils/spawn";
import { shellCommand } from "./utils/shell-quote";
import { buildTar, type TarEntry } from "./utils/tar";
import type {
  ExportedSkill,
  ExportManifest,
  LockEntry,
  LockFile,
} from "./utils/types";

// ─── Host ────────────────────────────────────────────────────────────────────

/**
 * `[user@]host`: an ssh_config alias, a DNS name or IPv4 address, or an IPv6
 * literal, bare (`::1`, two colons at least) or in brackets (`[::1]`). The
 * first character of the user and of a name is a letter, digit or `_`, so
 * the host can never read as an ssh option, and no shell or ssh
 * metacharacter (space, `;`, `$`, quotes, `%`, `/`) is accepted. A single
 * colon (`host:22`) is refused: ssh would not read it as a port.
 */
const HOST_PATTERN =
  /^(?:[A-Za-z0-9_][A-Za-z0-9._-]{0,63}@)?(?:[A-Za-z0-9_][A-Za-z0-9._-]{0,252}|\[?(?=[0-9A-Fa-f.]*:[0-9A-Fa-f.]*:)[0-9A-Fa-f:.]{2,45}\]?)$/;

/** The destination ssh is given for `host`: an IPv6 literal without brackets. */
export function sshDestination(host: string): string {
  return host.replace(/\[([0-9A-Fa-f:.]+)\]$/, "$1");
}

/** Null when `host` is usable, else the reason it is refused. */
export function validateHost(host: string): string | null {
  if (host.startsWith("-")) {
    return `Invalid host "${host}": a host cannot start with "-".`;
  }
  const bracketed = /\[/.test(host);
  if (!HOST_PATTERN.test(host) || bracketed !== /\]$/.test(host)) {
    return `Invalid host "${host}": use an ssh alias, host name or address, optionally as user@host (letters, digits, ".", "_", "-").`;
  }
  // A host part with a colon must be a real IPv6 literal, not just its
  // characters (`:::::::`, `abc:def:1`, `[.:.:]`).
  const hostPart = sshDestination(host).slice(host.lastIndexOf("@") + 1);
  if (hostPart.includes(":") && !isIPv6(hostPart)) {
    return `Invalid host "${host}": not a valid IPv6 address.`;
  }
  return null;
}

// ─── Comparison ──────────────────────────────────────────────────────────────

export type SyncGroup =
  "only-here" | "newer-here" | "newer-there" | "only-there" | "same";

/** Display and JSON order of the groups. */
export const SYNC_GROUPS: readonly SyncGroup[] = [
  "only-here",
  "newer-here",
  "newer-there",
  "only-there",
  "same",
];

/**
 * How a skill whose content differs was given a newer side: by `version`,
 * by the latest file edit (`modified`, as `asm import` decides), or
 * `unknown` when neither tells (then grouped `newer-there`, so it is not
 * ticked by default). Null for skills on one side only or identical.
 */
export type SyncBasis = "version" | "modified" | "unknown" | null;

export interface SyncEntry {
  /** `<provider>/<dirName>`: the identity matched across the machines. */
  key: string;
  name: string;
  dirName: string;
  provider: string;
  group: SyncGroup;
  basis: SyncBasis;
  local: ExportedSkill | null;
  remote: ExportedSkill | null;
}

export function skillKey(skill: ExportedSkill): string {
  return `${skill.provider}/${skill.dirName}`;
}

const SEMVER =
  /^v?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

/** Numeric strings by value, without Number's precision limit. */
function compareNumeric(a: string, b: string): number {
  const x = a.replace(/^0+(?=\d)/, "");
  const y = b.replace(/^0+(?=\d)/, "");
  if (x.length !== y.length) return x.length - y.length;
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * Semver precedence for two skill versions: the numeric core first, then a
 * prerelease (`2.0.0-rc.1`) sorts before its release, prerelease
 * identifiers compared one by one (numeric by value and below alphanumeric,
 * alphanumeric by ASCII, a shorter list first), build metadata ignored.
 * A version that is not semver-shaped falls back to `compareSemver`.
 */
export function compareVersions(a: string, b: string): number {
  const pa = SEMVER.exec(a);
  const pb = SEMVER.exec(b);
  if (!pa || !pb) return compareSemver(a, b);
  const ca = pa[1].split(".");
  const cb = pb[1].split(".");
  for (let i = 0; i < Math.max(ca.length, cb.length); i++) {
    const c = compareNumeric(ca[i] ?? "0", cb[i] ?? "0");
    if (c !== 0) return c;
  }
  const ra = pa[2]?.split(".") ?? [];
  const rb = pb[2]?.split(".") ?? [];
  if (ra.length === 0 || rb.length === 0) return rb.length - ra.length;
  for (let i = 0; i < Math.min(ra.length, rb.length); i++) {
    const x = ra[i];
    const y = rb[i];
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    const c =
      nx && ny
        ? compareNumeric(x, y)
        : nx !== ny
          ? nx
            ? -1
            : 1
          : x < y
            ? -1
            : x > y
              ? 1
              : 0;
    if (c !== 0) return c;
  }
  return ra.length - rb.length;
}

/** Within this many milliseconds two edit times count as equal (as import). */
const MODIFIED_EPSILON_MS = 2000;

function classify(
  local: ExportedSkill,
  remote: ExportedSkill,
): { group: SyncGroup; basis: SyncBasis } {
  if (local.digest && local.digest === remote.digest) {
    return { group: "same", basis: null };
  }
  const lv = local.version ?? "";
  const rv = remote.version ?? "";
  if (lv && rv && lv !== rv) {
    const cmp = compareVersions(lv, rv);
    if (cmp !== 0) {
      return {
        group: cmp > 0 ? "newer-here" : "newer-there",
        basis: "version",
      };
    }
  }
  const lm = local.modified ? Date.parse(local.modified) : NaN;
  const rm = remote.modified ? Date.parse(remote.modified) : NaN;
  if (
    Number.isFinite(lm) &&
    Number.isFinite(rm) &&
    Math.abs(lm - rm) > MODIFIED_EPSILON_MS
  ) {
    return {
      group: lm > rm ? "newer-here" : "newer-there",
      basis: "modified",
    };
  }
  return { group: "newer-there", basis: "unknown" };
}

/**
 * Every global skill of both inventories in exactly one group, sorted by
 * name then provider. Skills match on {@link skillKey}; a key repeated in
 * one inventory keeps its first entry.
 */
export function compareInventories(
  local: readonly ExportedSkill[],
  remote: readonly ExportedSkill[],
): SyncEntry[] {
  const byKey = (skills: readonly ExportedSkill[]) => {
    const map = new Map<string, ExportedSkill>();
    for (const s of skills) {
      if (s.scope !== "global") continue;
      const key = skillKey(s);
      if (!map.has(key)) map.set(key, s);
    }
    return map;
  };
  const here = byKey(local);
  const there = byKey(remote);
  const keys = new Set([...here.keys(), ...there.keys()]);
  const entries: SyncEntry[] = [];
  for (const key of keys) {
    const l = here.get(key) ?? null;
    const r = there.get(key) ?? null;
    const base = (l ?? r)!;
    const { group, basis } =
      l && r
        ? classify(l, r)
        : { group: (l ? "only-here" : "only-there") as SyncGroup, basis: null };
    entries.push({
      key,
      name: (l ?? r)!.name,
      dirName: base.dirName,
      provider: base.provider,
      group,
      basis,
      local: l,
      remote: r,
    });
  }
  entries.sort(
    (a, b) =>
      a.name.localeCompare(b.name) || a.provider.localeCompare(b.provider),
  );
  return entries;
}

/** Skills that can be pushed: present here and not identical there. */
export function isPushable(entry: SyncEntry): boolean {
  return (
    entry.local !== null &&
    (entry.group === "only-here" ||
      entry.group === "newer-here" ||
      entry.group === "newer-there")
  );
}

/**
 * True for a skill the remote would install from GitHub although its only
 * "newer" evidence here is a local edit (same version, `basis` `modified`
 * or `unknown`): that plan cannot carry the edit, so pushing it would not
 * make the machines match.
 */
export function editNotCarried(entry: SyncEntry, lock: LockFile): boolean {
  return (
    entry.local !== null &&
    entry.group === "newer-here" &&
    entry.basis !== "version" &&
    planInstall(entry.local, lock).method === "github"
  );
}

/**
 * The picker's default ticks, and what `--all` selects: only here and newer
 * here, except a skill {@link editNotCarried} names (when `lock` is given).
 */
export function isDefaultSelected(entry: SyncEntry, lock?: LockFile): boolean {
  if (entry.group !== "only-here" && entry.group !== "newer-here") return false;
  return lock === undefined || !editNotCarried(entry, lock);
}

export interface SkillSelection {
  selected: SyncEntry[];
  /** Named skills that cannot be pushed (identical, or only on the remote). */
  notPushable: SyncEntry[];
  /** Names that match no skill on either machine. */
  unknown: string[];
}

/**
 * The entries `--skills` names. A name matches a skill's `provider/dirName`
 * key, its folder name or its `name`; a name found under several tools
 * selects each of them.
 */
export function selectByNames(
  entries: readonly SyncEntry[],
  names: readonly string[],
): SkillSelection {
  const selected = new Set<SyncEntry>();
  const notPushable = new Set<SyncEntry>();
  const unknown: string[] = [];
  for (const raw of names) {
    const matches = entries.filter(
      (e) => e.key === raw || e.dirName === raw || e.name === raw,
    );
    if (matches.length === 0) {
      unknown.push(raw);
      continue;
    }
    for (const m of matches) {
      (isPushable(m) ? selected : notPushable).add(m);
    }
  }
  const order = (set: Set<SyncEntry>) => entries.filter((e) => set.has(e));
  return {
    selected: order(selected),
    notPushable: order(notPushable),
    unknown,
  };
}

// ─── Install plans ───────────────────────────────────────────────────────────

export type InstallPlan =
  { method: "github"; source: string } | { method: "copy" };

const GITHUB_REPO = /^github:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SAFE_REF = /^[A-Za-z0-9._/-]+$/;
/**
 * A repo subpath sent as one quoted word: the ref characters plus spaces and
 * `@+,`, which folder names in skill repos use; never a `..` segment.
 */
const SAFE_SKILL_PATH = /^[A-Za-z0-9._/ @+,-]+$/;

function isSafeSkillPath(path: string): boolean {
  return SAFE_SKILL_PATH.test(path) && !path.split("/").includes("..");
}

/**
 * How the remote installs `skill`: from the GitHub source and ref this
 * machine's lockfile records for this very folder, or else from a copy of
 * it (local, linked, unrecorded, or an entry for another folder).
 *
 * An entry is this folder's only when its `targetDir` is `skill.path`; an
 * older entry without `targetDir` counts only when it is keyed by the
 * folder name and recorded for the same tool. An entry found by the
 * frontmatter `name` is used only when its `targetDir` is this folder: a
 * renamed, edited copy that kept `name:` would otherwise be replaced by the
 * upstream content. Of the entries under the folder name and under the
 * `name`, the one recorded for this folder wins, so an unrelated entry
 * under the folder name does not hide it.
 */
export function planInstall(skill: ExportedSkill, lock: LockFile): InstallPlan {
  const byDir: LockEntry | undefined = lock.skills[skill.dirName];
  const byName: LockEntry | undefined = lock.skills[skill.name];
  const ownsByTarget = (e: LockEntry | undefined) =>
    e !== undefined && e.targetDir !== undefined && e.targetDir === skill.path;
  const entry: LockEntry | undefined = ownsByTarget(byDir)
    ? byDir
    : ownsByTarget(byName)
      ? byName
      : byDir !== undefined &&
          byDir.targetDir === undefined &&
          byDir.provider === skill.provider
        ? byDir
        : undefined;
  if (!entry) return { method: "copy" };
  if (entry.sourceType === "local" || !GITHUB_REPO.test(entry.source)) {
    return { method: "copy" };
  }
  const ref = entry.ref ?? "";
  const skillPath = entry.skillPath ?? "";
  if (
    (ref && !SAFE_REF.test(ref)) ||
    (skillPath && !isSafeSkillPath(skillPath))
  ) {
    return { method: "copy" };
  }
  // `#ref:path` needs a ref; a path without one is copied instead.
  if (skillPath && !ref) return { method: "copy" };
  let source = entry.source;
  if (ref) source += `#${ref}`;
  if (skillPath) source += `:${skillPath}`;
  return { method: "github", source };
}

/** Largest skill folder `asm sync` copies (all file bytes). */
export const MAX_COPY_BYTES = 64 * 1024 * 1024;

/**
 * A tar archive of the skill folder `dir`, on asm's confined walk
 * (`walkSkillTree`, the walk the digest uses; docs/security/symlink-rule.md):
 * regular files inside the folder only, an in-folder link copied as the file
 * or folder it names. A link that leaves the folder, dangles or loops, or a
 * FIFO, socket or device, refuses the copy for this skill: copying it would
 * either read outside the folder or hand the remote audit a folder without
 * the link it should have flagged.
 */
export async function buildSkillArchive(
  dir: string,
  walk: typeof walkSkillTree = walkSkillTree,
): Promise<Buffer> {
  const { files, refusal } = await plannedCopy(dir, walk);
  if (refusal !== null) throw new Error(refusal);
  const dirs = new Set<string>();
  const fileEntries: TarEntry[] = [];
  for (const f of [...files].sort((a, b) =>
    a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0,
  )) {
    const parts = f.relPath.split("/");
    for (let i = 1; i < parts.length; i++) {
      dirs.add(parts.slice(0, i).join("/"));
    }
    // `root`: the file opened must still be the one inside the folder (#831).
    const data = await readBoundedFile(f.fullPath, f.stats.size, f.root);
    if (data === null) throw new Error(`could not read ${f.relPath}`);
    fileEntries.push({
      path: f.relPath,
      type: "file",
      data,
      mode: f.stats.mode & 0o777,
      mtimeMs: f.stats.mtimeMs,
    });
  }
  const dirEntries: TarEntry[] = [...dirs]
    .sort()
    .map((path) => ({ path, type: "dir" }));
  return buildTar([...dirEntries, ...fileEntries]);
}

/**
 * The walk {@link buildSkillArchive} copies and why it would refuse it, or
 * null: an entry it does not read, or file bytes past {@link MAX_COPY_BYTES}
 * (exactly the limit is copied). `--dry-run` shares it ({@link copyRefusal}).
 */
async function plannedCopy(
  dir: string,
  walk: typeof walkSkillTree = walkSkillTree,
): Promise<{ files: WalkedFile[]; refusal: string | null }> {
  const { files, unread } = await walk(dir);
  if (unread.length > 0) return { files, refusal: refusalReason(unread) };
  let total = 0;
  for (const f of files) total += f.stats.size;
  if (total > MAX_COPY_BYTES) {
    return {
      files,
      refusal: `skill folder is larger than ${MAX_COPY_BYTES / (1024 * 1024)} MiB`,
    };
  }
  return { files, refusal: null };
}

function refusalReason(unread: readonly UnreadEntry[]): string {
  const named = unread
    .map((u) => `${u.path} (${UNREAD_KIND[u.kind] ?? u.kind})`)
    .join(", ");
  return `not copied: ${named}; asm sync copies only regular files inside the skill folder`;
}

/**
 * Why {@link buildSkillArchive} would refuse `dir`, or null when it would
 * copy it, for `--dry-run`: the same walk, size cap and readability check
 * (each file opened with the same guards and hashed in chunks, never held
 * whole), so a dry run never promises a copy the push refuses.
 */
export async function copyRefusal(dir: string): Promise<string | null> {
  const { files, refusal } = await plannedCopy(dir);
  if (refusal !== null) return refusal;
  for (const f of files) {
    if ((await hashBoundedFile(f.fullPath, f.stats.size, f.root)) === null) {
      return `could not read ${f.relPath}`;
    }
  }
  return null;
}

/** Reason words for each entry `walkSkillTree` does not read. */
const UNREAD_KIND: Record<string, string> = {
  file: "link to a file outside the folder",
  directory: "link to a folder outside the folder",
  special: "link to a special file outside the folder",
  dangling: "dangling link",
  loop: "looping link",
  other: "not a regular file",
  unreadable: "could not be read",
  limit: "folder reached through too many in-folder links",
};

// ─── SSH ─────────────────────────────────────────────────────────────────────

/** Default `ConnectTimeout`, in seconds. */
export const DEFAULT_CONNECT_TIMEOUT_SEC = 10;

/** `ASM_SYNC_CONNECT_TIMEOUT` (1–300 s) or the default. */
export function connectTimeoutFromEnv(
  value: string | undefined = process.env.ASM_SYNC_CONNECT_TIMEOUT,
): number {
  if (value === undefined || value === "") return DEFAULT_CONNECT_TIMEOUT_SEC;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 300
    ? n
    : DEFAULT_CONNECT_TIMEOUT_SEC;
}

export type CommandRunner = (
  argv: string[],
  opts: {
    input?: Uint8Array;
    timeoutMs: number;
    maxOutputBytes: number;
    signal?: AbortSignal;
  },
) => Promise<RunCommandResult>;

/** Output cap per remote call: the inventory, and everything else. */
export const MAX_INVENTORY_BYTES = 32 * 1024 * 1024;
export const MAX_OUTPUT_BYTES = 1024 * 1024;

/** The suggested install command for a remote without (a recent) asm. */
export const REMOTE_INSTALL_COMMAND =
  "npm install -g agent-skill-manager@latest";

/** A failure that ends the sync, with an optional hint line. */
export class SyncError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
    /** Raw remote stderr, for the caller to print sanitised. */
    readonly detail?: string,
  ) {
    super(message);
  }
}

/** SSH itself failed: no connection, a prompt it refused, or the kill timer. */
export class SshConnectionError extends SyncError {}

/** Last non-empty lines of `text`, at most `max` characters. */
export function tailText(text: string, maxLines = 5, max = 600): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "");
  const tail = lines.slice(-maxLines).join("\n");
  return tail.length > max ? tail.slice(tail.length - max) : tail;
}

export class SshRemote {
  readonly host: string;
  readonly connectTimeoutSec: number;
  private readonly run: CommandRunner;
  /** One controller per call in flight, so an interrupt can stop them. */
  private readonly inflight = new Set<AbortController>();

  constructor(
    host: string,
    opts: { connectTimeoutSec?: number; run?: CommandRunner } = {},
  ) {
    const invalid = validateHost(host);
    if (invalid) throw new SyncError(invalid);
    this.host = sshDestination(host);
    this.connectTimeoutSec =
      opts.connectTimeoutSec ?? DEFAULT_CONNECT_TIMEOUT_SEC;
    this.run = opts.run ?? runCommand;
  }

  /**
   * The ssh argv for `remoteCommand`: `-T` (no tty), `BatchMode=yes` (never
   * prompt: an unknown host key, a password or a passphrase without an
   * agent fails at once), `StrictHostKeyChecking=yes` and
   * `UpdateHostKeys=no` (ssh never adds to `known_hosts`, even under a
   * user's `accept-new`: an unknown host is refused with the hint; being on
   * the command line, they also win over a user's `StrictHostKeyChecking
   * no`, #975 M4),
   * `ConnectTimeout`, then `--` and the host.
   */
  argv(remoteCommand: string): string[] {
    return [
      "ssh",
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      "UpdateHostKeys=no",
      "-o",
      `ConnectTimeout=${this.connectTimeoutSec}`,
      "--",
      this.host,
      remoteCommand,
    ];
  }

  /** The hint every connection failure prints. */
  sshHint(): string {
    return `Run "ssh ${this.host}" once in a terminal (accept the host key, load your key into ssh-agent), then retry. asm never answers SSH prompts and always checks the host key, even where ~/.ssh/config says "StrictHostKeyChecking no": a host whose key is not kept in known_hosts (UserKnownHostsFile /dev/null) cannot be synced.`;
  }

  /**
   * Run `remoteCommand`; `extraSec` is added to the connect timeout for the
   * kill timer. A connection failure (ssh exit 255, the timer, no ssh
   * client) throws {@link SshConnectionError}; output past `maxOutputBytes`
   * kills the call and throws {@link SyncError}; any other result is
   * returned.
   */
  async exec(
    remoteCommand: string,
    extraSec: number,
    input?: Uint8Array,
    maxOutputBytes: number = MAX_OUTPUT_BYTES,
  ): Promise<RunCommandResult> {
    const controller = new AbortController();
    this.inflight.add(controller);
    let result: RunCommandResult;
    try {
      result = await this.run(this.argv(remoteCommand), {
        input,
        timeoutMs: (this.connectTimeoutSec + extraSec) * 1000,
        maxOutputBytes,
        signal: controller.signal,
      });
    } finally {
      this.inflight.delete(controller);
    }
    if (result.aborted) {
      throw new SshConnectionError("Interrupted.");
    }
    if (result.outputLimitExceeded) {
      throw new SyncError(
        `${this.host} sent more than ${maxOutputBytes / (1024 * 1024)} MiB of output; the call was stopped.`,
      );
    }
    if (result.timedOut) {
      throw new SshConnectionError(
        `No answer from ${this.host} within ${this.connectTimeoutSec + extraSec}s; SSH may be waiting for a prompt or the host is unreachable.`,
        this.sshHint(),
        result.stderr,
      );
    }
    if (
      result.exitCode === 127 &&
      /spawn \S*ssh\S* ENOENT/.test(result.stderr)
    ) {
      throw new SshConnectionError(
        "The ssh client was not found on PATH.",
        "Install OpenSSH (the `ssh` command) and retry.",
      );
    }
    if (result.exitCode === 255) {
      throw new SshConnectionError(
        `Could not connect to ${this.host} over SSH without a prompt.`,
        this.sshHint(),
        result.stderr,
      );
    }
    return result;
  }

  /**
   * Kill every ssh call in flight (Ctrl-C): each settles at once and its
   * `exec` throws. Calls started afterwards run normally (the cleanup).
   */
  abortAll(): void {
    for (const c of this.inflight) c.abort();
  }

  /** The remote asm version, or a {@link SyncError} when asm is missing. */
  async asmVersion(): Promise<string> {
    const res = await this.exec(shellCommand(["asm", "--version"]), 5);
    if (res.exitCode === 127 || res.exitCode === 126) {
      throw new SyncError(
        `asm is not installed on ${this.host} (or not on the PATH of a non-interactive SSH session).`,
        `Install it there, then retry: ssh ${this.host} '${REMOTE_INSTALL_COMMAND}'`,
        res.stderr,
      );
    }
    if (res.exitCode !== 0) {
      throw new SyncError(
        `"asm --version" failed on ${this.host} (exit ${res.exitCode}).`,
        undefined,
        res.stderr,
      );
    }
    const m = /asm v?(\d+\.\d+\.\d+[0-9A-Za-z.+-]*)/.exec(res.stdout);
    return m ? m[1] : "unknown";
  }

  /** The remote global inventory with digests (`asm export --digest`). */
  async inventory(remoteVersion: string): Promise<ExportManifest> {
    const tooOld = () =>
      new SyncError(
        `asm ${remoteVersion} on ${this.host} is too old for asm sync (it needs "asm export --digest").`,
        `Upgrade it there, then retry: ssh ${this.host} '${REMOTE_INSTALL_COMMAND}'`,
      );
    const res = await this.exec(
      shellCommand(["asm", "export", "-s", "global", "--digest", "--no-color"]),
      120,
      undefined,
      MAX_INVENTORY_BYTES,
    );
    if (res.exitCode === 2 && /--digest/.test(res.stderr)) throw tooOld();
    if (res.exitCode !== 0) {
      throw new SyncError(
        `"asm export" failed on ${this.host} (exit ${res.exitCode}).`,
        undefined,
        res.stderr,
      );
    }
    let data: unknown;
    try {
      data = JSON.parse(res.stdout);
    } catch {
      throw new SyncError(
        `"asm export" on ${this.host} did not print JSON.`,
        undefined,
        res.stdout,
      );
    }
    const validation = validateManifest(data);
    if (!validation.valid) {
      throw new SyncError(
        `"asm export" on ${this.host} printed an invalid inventory: ${validation.errors.slice(0, 3).join("; ")}`,
      );
    }
    const manifest = data as ExportManifest;
    if (manifest.digest !== DIGEST_SCHEME) throw tooOld();
    const fieldError = inventoryFieldError(manifest.skills);
    if (fieldError) {
      throw new SyncError(
        `"asm export" on ${this.host} printed an invalid inventory: ${fieldError}`,
      );
    }
    return manifest;
  }

  /**
   * Create the private temp folder `${TMPDIR:-/tmp}/asm-sync.<suffix>` on the
   * remote (mode 0700; `mkdir` fails if it exists, so nothing is reused) and
   * return its path. The name is chosen here, so an interrupt during the
   * call can still remove it ({@link removeTempBySuffix}). A folder whose
   * path holds anything but `A-Za-z0-9._/-` (a `TMPDIR` with a space, say)
   * or is relative is removed there at once and refused, so none is left.
   */
  async makeTempDir(suffix: string = newTempSuffix()): Promise<string> {
    if (!TEMP_SUFFIX.test(suffix)) {
      throw new SyncError(`Invalid temp folder suffix "${suffix}".`);
    }
    // A fixed POSIX sh script; the suffix is its $1, never script text.
    const res = await this.exec(
      shellCommand(["sh", "-c", MKTEMP_SCRIPT, "sh", suffix]),
      20,
    );
    const dir = res.stdout.trim().split("\n").pop() ?? "";
    if (
      res.exitCode !== 0 ||
      !/^\/[A-Za-z0-9._/-]+\/asm-sync\.[A-Za-z0-9]+$/.test(dir) ||
      !dir.endsWith(`/asm-sync.${suffix}`)
    ) {
      throw new SyncError(
        `Could not create a temp folder on ${this.host}.`,
        undefined,
        res.stderr || res.stdout,
      );
    }
    return dir;
  }

  /** Remove `${TMPDIR:-/tmp}/asm-sync.<suffix>` (an interrupted mkdir). */
  async removeTempBySuffix(suffix: string): Promise<boolean> {
    if (!TEMP_SUFFIX.test(suffix)) return false;
    try {
      const res = await this.exec(
        shellCommand([
          "sh",
          "-c",
          'rm -rf -- "${TMPDIR:-/tmp}/asm-sync.$1"',
          "sh",
          suffix,
        ]),
        30,
      );
      return res.exitCode === 0;
    } catch {
      return false;
    }
  }

  /** Unpack `archive` into the new folder `dir` on the remote. */
  async upload(dir: string, archive: Uint8Array): Promise<void> {
    // `dir` is the script's $1, never part of the script text.
    const res = await this.exec(
      shellCommand([
        "sh",
        "-c",
        'mkdir -- "$1" && tar -xf - -C "$1"',
        "sh",
        dir,
      ]),
      120,
      archive,
    );
    if (res.exitCode !== 0) {
      throw new Error(
        `copy to ${this.host} failed (exit ${res.exitCode})${res.stderr ? `: ${tailText(res.stderr, 2)}` : ""}`,
      );
    }
  }

  /** Remove `dir` (a {@link makeTempDir} result) on the remote. */
  async removeDir(dir: string): Promise<boolean> {
    try {
      const res = await this.exec(shellCommand(["rm", "-rf", "--", dir]), 30);
      return res.exitCode === 0;
    } catch {
      return false;
    }
  }

  /**
   * `asm install <source> -p <provider> -s global --name <dirName> -y --json`
   * on the remote, so its security audit runs and its lockfile records the
   * source. Resolves to null on success, else the failure reason. Success
   * needs exit 0 and a report of this skill installed: an object (alone or
   * in an array) whose `success` is not false and whose `name` is the
   * folder or skill name, or whose `path` ends in the folder. A remote asm
   * from before #1027 exits 0 with `[]` when the one skill failed, so an
   * empty array, `{}`, `[null]` or no JSON is a failure.
   */
  async install(
    source: string,
    skill: ExportedSkill,
    force: boolean,
  ): Promise<string | null> {
    const words = [
      "asm",
      "install",
      source,
      "-p",
      skill.provider,
      "-s",
      "global",
      "--name",
      skill.dirName,
      "-y",
      "--json",
      "--no-color",
    ];
    if (force) words.push("--force");
    const res = await this.exec(shellCommand(words), 600);
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(res.stdout);
    } catch {
      // Not JSON: no report of an installed skill.
    }
    const reported =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as { success?: unknown; error?: unknown })
        : null;
    const reports: unknown[] = Array.isArray(parsed)
      ? parsed
      : reported
        ? [reported]
        : [];
    const installed = reports.some((r) => acknowledges(r, skill));
    if (res.exitCode === 0 && installed) return null;
    // Since #1027 a failed skill is `{ success: false, error, failed }`:
    // `failed` holds the cause, `error` only the count and the name.
    const failed = (reported as { failed?: unknown } | null)?.failed;
    const cause = (Array.isArray(failed) ? failed : [])
      .map((f) => (f as { error?: unknown } | null)?.error)
      .find((e): e is string => typeof e === "string" && e !== "");
    if (cause) return cause;
    if (reported && typeof reported.error === "string" && reported.error) {
      return reported.error;
    }
    return (
      (res.signal ? `ssh was stopped by ${res.signal}` : "") ||
      tailText(res.stderr, 1).trim() ||
      (res.exitCode !== 0
        ? `remote asm install exited ${res.exitCode}`
        : "remote asm install reported no installed skill")
    );
  }
}

/**
 * Makes the temp folder `asm-sync.$1` ($1 is the suffix asm chose), refuses
 * (after removing it) one whose path a later step could not take, and
 * prints the path. No value is substituted into the script text. The `.`
 * after `tr` is a sentinel: `$(…)` strips trailing newlines, so without it
 * a `TMPDIR` whose only odd character is a newline would pass (#975 M3).
 * The check stays `tr`, not a `case` class: `[!…]` needs a `!`, which
 * shellQuote refuses (csh expands it even inside single quotes), so the
 * test is `= . ||`, never `!=`.
 */
const MKTEMP_SCRIPT =
  'umask 077 && d="${TMPDIR:-/tmp}/asm-sync.$1" && mkdir -- "$d" || exit 1; ' +
  'case "$d" in /*) bad=$(printf %s "$d" | LC_ALL=C tr -d "A-Za-z0-9._/-"; echo .) ;; *) bad=relative ;; esac; ' +
  '[ "$bad" = . ] || { rm -rf -- "$d"; echo "unusable temp folder path: $d" >&2; exit 3; }; ' +
  'echo "$d"';

/** True when `report` (one `asm install --json` entry) installed `skill`. */
function acknowledges(report: unknown, skill: ExportedSkill): boolean {
  if (!report || typeof report !== "object" || Array.isArray(report)) {
    return false;
  }
  const r = report as { success?: unknown; name?: unknown; path?: unknown };
  if (r.success === false) return false;
  if (r.name === skill.dirName || r.name === skill.name) return true;
  return (
    typeof r.path === "string" &&
    r.path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() === skill.dirName
  );
}

/**
 * Why the inventory's skills cannot be compared (a field asm sync reads has
 * the wrong type), or null.
 */
export function inventoryFieldError(skills: readonly unknown[]): string | null {
  const optionalString = (v: unknown) =>
    v === undefined || v === null || typeof v === "string";
  for (let i = 0; i < skills.length; i++) {
    const s = skills[i] as Record<string, unknown>;
    if (!optionalString(s.version)) {
      return `skills[${i}]: 'version' must be a string.`;
    }
    if (!optionalString(s.digest)) {
      return `skills[${i}]: 'digest' must be a string or null.`;
    }
    if (!optionalString(s.modified)) {
      return `skills[${i}]: 'modified' must be a string or null.`;
    }
    if (typeof s.path !== "string") {
      return `skills[${i}]: 'path' must be a string.`;
    }
  }
  return null;
}

/**
 * Entries whose remote side changed since the comparison, by `fresh` (the
 * remote inventory read again just before installing), each with the
 * reason to skip it: a skill installed there since, or one whose version,
 * digest or edit time differs from the one compared. Installing them would
 * replace (`--force`) a revision the user never saw.
 */
export function changedOnRemote(
  entries: readonly SyncEntry[],
  fresh: readonly ExportedSkill[],
  host: string,
): Map<SyncEntry, string> {
  const now = new Map<string, ExportedSkill>();
  for (const s of fresh) {
    if (s.scope === "global" && !now.has(skillKey(s))) now.set(skillKey(s), s);
  }
  const changed = new Map<SyncEntry, string>();
  for (const e of entries) {
    const current = now.get(e.key) ?? null;
    if (current === null) continue;
    if (e.remote === null) {
      changed.set(
        e,
        `installed on ${host} since the comparison; run asm sync again`,
      );
    } else if (
      (current.digest ?? null) !== (e.remote.digest ?? null) ||
      (current.version ?? "") !== (e.remote.version ?? "") ||
      (current.modified ?? null) !== (e.remote.modified ?? null)
    ) {
      changed.set(
        e,
        `changed on ${host} since the comparison; run asm sync again`,
      );
    }
  }
  return changed;
}

// ─── Push ────────────────────────────────────────────────────────────────────

export type SyncStatus = "installed" | "skipped" | "failed" | "dry-run";

export interface SyncResult {
  key: string;
  name: string;
  provider: string;
  status: SyncStatus;
  /** How it was (or would be) installed; null for a skipped skill. */
  method: "github" | "copy" | null;
  /** The `asm install` source for `github`; absent for copies. */
  source?: string;
  reason?: string;
}

/**
 * Shared with an interrupt handler: `pushSkills` records the remote temp
 * folder as soon as it exists and starts no further skill once `stop` is
 * set, so a Ctrl-C handler can remove the folder and exit.
 */
export interface PushControl {
  stop?: boolean;
  /** The temp folder's name suffix, set before the folder is made. */
  tempSuffix?: string;
  tempDir?: string | null;
}

/**
 * Re-check the remote inventory before installing a skill (#979). When
 * `initial` is provided (the pre-push inventory already read before the
 * first skill), it is reused until a remote upload or install runs, so the
 * first skill does not duplicate that `asm export` call and consecutive
 * skips share one read.
 */
export interface PushRecheck {
  /** Host label for skip reasons (matches the comparison). */
  host: string;
  /** Remote asm version for `remote.inventory()` error messages. */
  remoteVersion: string;
  /** Remote skills already read right before `pushSkills` started. */
  initial?: readonly ExportedSkill[];
}

/** The only temp-folder suffix makeTempDir and removeTempBySuffix take. */
const TEMP_SUFFIX = /^[0-9a-f]{16}$/;

/** A random temp-folder suffix: 16 hex digits ({@link TEMP_SUFFIX}). */
export function newTempSuffix(): string {
  return randomBytes(8).toString("hex");
}

export interface PushOutcome {
  results: SyncResult[];
  /** The remote temp folder for copies; null when none was made. */
  tempDir: string | null;
  /** Whether {@link tempDir} was removed; null when none was made. */
  tempDirRemoved: boolean | null;
  /** The connection failure that stopped the run; later skills are failed. */
  aborted: SshConnectionError | null;
}

/**
 * Install each entry on the remote, in order, and report per skill. Copies
 * go to one temp folder that is removed at the end, whatever happened. A
 * connection failure stops the run: that skill and every later one are
 * reported failed with its message. `onProgress` sees each result as it
 * lands.
 */
export async function pushSkills(
  remote: SshRemote,
  entries: readonly SyncEntry[],
  lock: LockFile,
  onProgress: (result: SyncResult) => void = () => {},
  control: PushControl = {},
  recheck?: PushRecheck,
): Promise<PushOutcome> {
  const results: SyncResult[] = [];
  let tempDir: string | null = null;
  let tempDirError: string | null = null;
  let aborted: SshConnectionError | null = null;
  let tempDirRemoved: boolean | null = null;
  let copies = 0;
  // Latest remote inventory; cleared whenever a remote upload or install
  // starts so every later skill re-checks before replacing anything (#979).
  let freshRemote: readonly ExportedSkill[] | null = recheck?.initial ?? null;
  const done = (r: SyncResult) => {
    results.push(r);
    onProgress(r);
  };
  try {
    for (const entry of entries) {
      const skill = entry.local!;
      const plan = planInstall(skill, lock);
      const base = {
        key: entry.key,
        name: entry.name,
        provider: entry.provider,
        method: plan.method,
        ...(plan.method === "github" ? { source: plan.source } : {}),
      };
      // Interrupted first: a Ctrl-C also aborts the call in flight, and the
      // skills after it were never started, not failed.
      if (control.stop) {
        done({ ...base, status: "skipped", reason: "interrupted" });
        continue;
      }
      if (aborted) {
        done({ ...base, status: "failed", reason: aborted.message });
        continue;
      }
      // A skill already on the remote is replaced: the user picked it.
      const force = entry.remote !== null;
      try {
        // Refuse a name the remote shell cannot take (a backslash, a `!`, a
        // control character) before anything runs for this skill.
        shellCommand([skill.provider, skill.dirName]);
        if (recheck) {
          if (freshRemote === null) {
            freshRemote = (await remote.inventory(recheck.remoteVersion))
              .skills;
            if (control.stop) {
              done({ ...base, status: "skipped", reason: "interrupted" });
              continue;
            }
          }
          const drift = changedOnRemote([entry], freshRemote, recheck.host).get(
            entry,
          );
          if (drift) {
            done({
              key: entry.key,
              name: entry.name,
              provider: entry.provider,
              status: "skipped",
              method: null,
              reason: drift,
            });
            continue;
          }
        }
        let target: string;
        if (plan.method === "github") {
          target = plan.source;
        } else {
          // Refused or unreadable folders fail here, before the remote is touched.
          const archive = await buildSkillArchive(skill.path);
          // A Ctrl-C during the build: start no ssh call for this skill.
          if (control.stop) {
            done({ ...base, status: "skipped", reason: "interrupted" });
            continue;
          }
          if (tempDir === null && tempDirError === null) {
            const suffix = newTempSuffix();
            try {
              control.tempSuffix = suffix;
              tempDir = await remote.makeTempDir(suffix);
              control.tempDir = tempDir;
            } catch (err) {
              if (err instanceof SshConnectionError) throw err;
              // The script removes a folder it refuses, but asm can still
              // refuse one the script accepted (an odd path it printed), so
              // remove it by its name too; the Ctrl-C handler owns cleanup
              // once stop is set.
              if (!control.stop) {
                await remote.removeTempBySuffix(suffix);
              }
              control.tempSuffix = undefined;
              tempDirError = err instanceof Error ? err.message : String(err);
            }
          }
          if (tempDir === null) {
            throw new Error(tempDirError ?? "no temp folder on the remote");
          }
          copies++;
          target = `${tempDir}/${copies}`;
          freshRemote = null;
          await remote.upload(target, archive);
        }
        if (control.stop) {
          done({ ...base, status: "skipped", reason: "interrupted" });
          continue;
        }
        freshRemote = null;
        const reason = await remote.install(target, skill, force);
        done(
          reason === null
            ? { ...base, status: "installed" }
            : { ...base, status: "failed", reason },
        );
      } catch (err) {
        // The call a Ctrl-C aborted: interrupted, like the skills after it,
        // not failed.
        if (err instanceof SshConnectionError && control.stop) {
          done({ ...base, status: "skipped", reason: "interrupted" });
          continue;
        }
        if (err instanceof SshConnectionError) aborted = err;
        done({
          ...base,
          status: "failed",
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } finally {
    // Runs even when a result callback throws, so the folder never stays.
    // After a Ctrl-C the interrupt handler owns the cleanup: a second `rm`
    // here would start after its abort and could outlive asm.
    if (tempDir !== null && !control.stop) {
      tempDirRemoved = await remote.removeDir(tempDir);
    }
  }
  return { results, tempDir, tempDirRemoved, aborted };
}
