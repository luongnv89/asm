/**
 * How `asm outdated`, `asm update` and `asm library update` reach the
 * repository a lock entry names (#1118): the URLs built from its source, and
 * the `-t/--transport` rule `asm install` uses (`withTransport`), remembered
 * per repository for one run.
 */
import {
  BothTransportsError,
  parseSource,
  withTransport,
  type ExecError,
} from "./installer-core";
import type { TransportMode } from "./utils/types";

export interface RemoteUrls {
  /** The HTTPS URL, or the `file://` source itself. */
  https: string;
  /** `null` for a `file://` source, which has no other transport. */
  ssh: string | null;
}

/**
 * The clone URLs of a lock entry's source. The owner and repo of a `github:`
 * source go through `parseSource`, as `asm install` does: a hand-edited lock
 * value never reaches git as an option or as another host. `null` when the
 * source is not a remote one or does not pass.
 */
export function sourceToRemoteUrls(source: string): RemoteUrls | null {
  // file:// URLs: tests and local bare-repo sources.
  if (source.startsWith("file://")) return { https: source, ssh: null };
  if (!source.startsWith("github:")) return null;
  try {
    // The ref and path of a `#ref:path` fragment are no part of the URL.
    const { cloneUrl, sshCloneUrl } = parseSource(source.split("#")[0]);
    return { https: cloneUrl, ssh: sshCloneUrl };
  } catch {
    return null;
  }
}

/** First line of a git failure: its stderr when present, else the message. */
export function gitFailure(err: unknown): string {
  const stderr = (err as { stderr?: unknown })?.stderr;
  const text =
    typeof stderr === "string" && stderr.trim()
      ? stderr
      : err instanceof Error
        ? err.message
        : String(err);
  return text.trim().split("\n")[0] || "unknown error";
}

/** ` (HTTPS: …; SSH: …)` when both transports failed, else an empty string. */
export function bothTransportsNote(err: unknown): string {
  return err instanceof BothTransportsError
    ? ` (HTTPS: ${gitFailure(err.httpsError)}; SSH: ${gitFailure(err.sshError)})`
    : "";
}

/**
 * The transport of one command run. Share one instance between its steps: a
 * repository whose HTTPS attempt failed on authentication is then reached
 * over SSH only. Nothing is written to disk.
 */
export class GitTransport {
  private readonly httpsAuthErrors = new Map<string, ExecError>();
  /** The first HTTPS attempt per repository; settles once its outcome is known. */
  private readonly firstAttempts = new Map<string, Promise<void>>();

  constructor(readonly mode: TransportMode = "auto") {}

  /** Call `fn` with the URL to use, and again with the SSH one if the rule says so. */
  async run<T>(urls: RemoteUrls, fn: (url: string) => Promise<T>): Promise<T> {
    const { https, ssh } = urls;
    if (ssh === null) return fn(https);
    if (this.mode !== "auto")
      return withTransport({ https, ssh }, this.mode, fn);

    const key = https.toLowerCase();
    let settle = () => {};
    const first = this.firstAttempts.get(key);
    // Concurrent steps wait for the first one, so a private repository gets
    // one HTTPS attempt however many skills it supplies.
    if (first) await first;
    else
      this.firstAttempts.set(
        key,
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
      );
    try {
      return await withTransport({ https, ssh }, "auto", fn, {
        authError: this.httpsAuthErrors.get(key),
        onAuthError: (err) => {
          this.httpsAuthErrors.set(key, err);
          settle();
        },
      });
    } finally {
      settle();
    }
  }

  /** The URL a next step should use, from what `run` learned so far. */
  urlFor({ https, ssh }: RemoteUrls): string {
    const useSsh =
      this.mode === "ssh" ||
      (this.mode === "auto" && this.httpsAuthErrors.has(https.toLowerCase()));
    return useSsh && ssh !== null ? ssh : https;
  }
}
