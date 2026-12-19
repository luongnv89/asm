/**
 * An `ssh` test double for `asm sync` tests (#919): no network, no real SSH.
 *
 * `createSshDouble(root)` writes two POSIX shell scripts:
 * - `<root>/bin/ssh` records its argv (one NUL-separated file per call in
 *   `<root>/ssh-calls/`), then, by `FAKE_SSH_MODE`:
 *   - `ok` (default): drops the options up to `--`, takes the host, and runs
 *     the remote command line through a real `/bin/sh -c`, the way sshd hands
 *     it to the login shell, in `<root>/remote-home` with `<root>/remote-bin`
 *     first on PATH and `TMPDIR=<root>/remote-tmp`;
 *   - `prompt`: prints a password prompt and sleeps (an ssh that would hang);
 *   - `hostkey`: fails like an unknown host key under BatchMode (exit 255),
 *     printing `FAKE_SSH_STDERR` when set.
 * - `<root>/remote-bin/asm` (unless `remoteAsm: "none"`) is a fake remote
 *   asm: it records its argv in `<root>/asm-calls/`, answers `--version`
 *   with `FAKE_ASM_VERSION_OUT`, `export` with the file `FAKE_REMOTE_EXPORT`
 *   (or "Unknown option: --digest" when `FAKE_ASM_OLD` is set), and
 *   `install` with success, recording the files of a local source folder,
 *   (`{"success":true,"name":<folder>,"path":"/remote/<folder>"}`, or
 *   `FAKE_ASM_INSTALL_ACK` verbatim when set),
 *   or with `FAKE_ASM_INSTALL_STDERR` and exit 1 when that is set, or (as
 *   the real asm does when the one skill fails) with a failure line on
 *   stderr, `[]` on stdout and exit 0 when `FAKE_ASM_INSTALL_EMPTY` is set.
 *   Each ssh call also records its pid (`sshPids()`). A remote `mkdir`
 *   wrapper sleeps `FAKE_MKDIR_SLEEP` seconds after creating the temp folder.
 *   `FAKE_ASM_INSTALL_SLEEP=<s>` makes `install` sleep first (a push to
 *   interrupt); `FAKE_ASM_EXPORT_FLOOD=<bytes>` makes `export` print that
 *   many bytes instead of the inventory; `FAKE_REMOTE_EXPORT_NEXT` is
 *   printed by every `export` after the first (a remote that changed);
 *   `FAKE_REMOTE_EXPORT_AFTER_INSTALL` is printed by every `export` after a
 *   successful `install` (a remote that changed mid-push).
 *   `FAKE_REMOTE_TMPDIR` replaces the remote `TMPDIR`.
 *   `remoteAsm: { script }` writes a custom `asm` instead.
 */

import { existsSync } from "fs";
import { chmod, mkdir, readdir, readFile, writeFile } from "fs/promises";
import { join } from "path";

const SSH_SCRIPT = `#!/bin/sh
# ssh test double for asm sync tests: never connects anywhere.
calls="$FAKE_SSH_ROOT/ssh-calls"
n=$(ls "$calls" | grep -c '^[0-9]*$')
printf '%s\\0' "$@" > "$calls/$n"
echo $$ > "$calls/$n.pid"
case "\${FAKE_SSH_MODE:-ok}" in
  prompt)
    printf "%s" "me@devbox's password: " >&2
    sleep 60
    exit 0 ;;
  hostkey)
    printf '%s\\n' "\${FAKE_SSH_STDERR:-Host key verification failed.}" >&2
    exit 255 ;;
esac
while [ $# -gt 0 ]; do
  if [ "$1" = "--" ]; then shift; break; fi
  shift
done
shift # the host
cd "$FAKE_SSH_ROOT/remote-home" || exit 255
PATH="$FAKE_SSH_ROOT/remote-bin:/usr/bin:/bin" TMPDIR="\${FAKE_REMOTE_TMPDIR:-$FAKE_SSH_ROOT/remote-tmp}" exec /bin/sh -c "$*"
`;

const FAKE_ASM_SCRIPT = `#!/bin/sh
# fake remote asm for asm sync tests.
calls="$FAKE_SSH_ROOT/asm-calls"
n=$(ls "$calls" | grep -v files | wc -l | tr -d ' ')
printf '%s\\0' "$@" > "$calls/$n"
case "$1" in
  --version)
    printf '%s\\n' "\${FAKE_ASM_VERSION_OUT:-asm v2.99.0 (fake)}"
    exit 0 ;;
  export)
    if [ -n "$FAKE_ASM_OLD" ]; then
      echo 'Error: Unknown option: --digest' >&2
      exit 2
    fi
    if [ -n "$FAKE_ASM_EXPORT_FLOOD" ]; then
      head -c "$FAKE_ASM_EXPORT_FLOOD" /dev/zero | tr '\\0' x
      exit 0
    fi
    if [ -n "$FAKE_REMOTE_EXPORT_AFTER_INSTALL" ] && [ -f "$FAKE_SSH_ROOT/installed" ]; then
      cat "$FAKE_REMOTE_EXPORT_AFTER_INSTALL"
      exit 0
    fi
    if [ -n "$FAKE_REMOTE_EXPORT_NEXT" ] && [ -f "$FAKE_SSH_ROOT/exported" ]; then
      cat "$FAKE_REMOTE_EXPORT_NEXT"
      exit 0
    fi
    : > "$FAKE_SSH_ROOT/exported"
    cat "$FAKE_REMOTE_EXPORT"
    exit 0 ;;
  install)
    if [ -d "$2" ]; then (cd "$2" && find . -type f | sort) > "$calls/$n.files"; fi
    if [ -n "$FAKE_ASM_INSTALL_SLEEP" ]; then sleep "$FAKE_ASM_INSTALL_SLEEP"; fi
    if [ -n "$FAKE_ASM_INSTALL_STDERR" ]; then
      printf '%s\\n' "$FAKE_ASM_INSTALL_STDERR" >&2
      exit 1
    fi
    if [ -n "$FAKE_ASM_INSTALL_EMPTY" ]; then
      printf '  ✗ %s: copy failed\\n' "$8" >&2
      printf '[]\\n'
      exit 0
    fi
    : > "$FAKE_SSH_ROOT/installed"
    if [ -n "$FAKE_ASM_INSTALL_ACK" ]; then
      printf '%s\\n' "$FAKE_ASM_INSTALL_ACK"
      exit 0
    fi
    esc=$(printf '%s' "$8" | sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g')
    printf '{"success":true,"name":"%s","path":"/remote/%s"}\\n' "$esc" "$esc"
    exit 0 ;;
esac
exit 3
`;

export interface SshDouble {
  root: string;
  /** Put first on PATH so `ssh` resolves to the double. */
  binDir: string;
  remoteBin: string;
  remoteHome: string;
  remoteTmp: string;
  /** Env for a run: PATH plus the double's root. */
  env(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
  /** argv of every ssh call so far, in order. */
  sshCalls(): Promise<string[][]>;
  /** The pid of each ssh call (the process asm started), in call order. */
  sshPids(): Promise<number[]>;
  /** argv of every remote asm call so far, in order, with source listings. */
  asmCalls(): Promise<{ argv: string[]; files: string[] | null }[]>;
}

async function readCalls(dir: string): Promise<string[]> {
  const names = (await readdir(dir))
    .filter((n) => /^\d+$/.test(n))
    .sort((a, b) => Number(a) - Number(b));
  return names;
}

function splitArgv(raw: string): string[] {
  const parts = raw.split("\0");
  parts.pop(); // trailing terminator
  return parts;
}

export async function createSshDouble(
  root: string,
  opts: { remoteAsm?: "fake" | "none" | { script: string } } = {},
): Promise<SshDouble> {
  const binDir = join(root, "bin");
  const remoteBin = join(root, "remote-bin");
  const remoteHome = join(root, "remote-home");
  const remoteTmp = join(root, "remote-tmp");
  for (const d of [
    binDir,
    remoteBin,
    remoteHome,
    remoteTmp,
    join(root, "ssh-calls"),
    join(root, "asm-calls"),
  ]) {
    await mkdir(d, { recursive: true });
  }
  await writeFile(join(binDir, "ssh"), SSH_SCRIPT);
  await chmod(join(binDir, "ssh"), 0o755);
  // A remote `mkdir` that, with FAKE_MKDIR_SLEEP set, sleeps after making
  // the temp folder itself (not a folder inside it): an interrupt that lands
  // after the folder exists but before its path came back.
  const realMkdir = existsSync("/bin/mkdir") ? "/bin/mkdir" : "/usr/bin/mkdir";
  await writeFile(
    join(remoteBin, "mkdir"),
    `#!/bin/sh
${realMkdir} "$@" || exit $?
case "$*" in
  */asm-sync.*/*) ;;
  *asm-sync.*) [ -n "$FAKE_MKDIR_SLEEP" ] && sleep "$FAKE_MKDIR_SLEEP" ;;
esac
exit 0
`,
  );
  await chmod(join(remoteBin, "mkdir"), 0o755);
  const remoteAsm = opts.remoteAsm ?? "fake";
  if (remoteAsm !== "none") {
    const script = remoteAsm === "fake" ? FAKE_ASM_SCRIPT : remoteAsm.script;
    await writeFile(join(remoteBin, "asm"), script);
    await chmod(join(remoteBin, "asm"), 0o755);
  }
  return {
    root,
    binDir,
    remoteBin,
    remoteHome,
    remoteTmp,
    env(extra = {}) {
      return {
        PATH: `${binDir}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        FAKE_SSH_ROOT: root,
        ...extra,
      };
    },
    async sshPids() {
      const dir = join(root, "ssh-calls");
      const out: number[] = [];
      for (const n of await readCalls(dir)) {
        out.push(Number(await readFile(join(dir, `${n}.pid`), "utf-8")));
      }
      return out;
    },
    async sshCalls() {
      const dir = join(root, "ssh-calls");
      const out: string[][] = [];
      for (const n of await readCalls(dir)) {
        out.push(splitArgv(await readFile(join(dir, n), "utf-8")));
      }
      return out;
    },
    async asmCalls() {
      const dir = join(root, "asm-calls");
      const out: { argv: string[]; files: string[] | null }[] = [];
      for (const n of await readCalls(dir)) {
        let files: string[] | null;
        try {
          files = (await readFile(join(dir, `${n}.files`), "utf-8"))
            .split("\n")
            .filter(Boolean);
        } catch {
          files = null;
        }
        out.push({
          argv: splitArgv(await readFile(join(dir, n), "utf-8")),
          files,
        });
      }
      return out;
    },
  };
}
