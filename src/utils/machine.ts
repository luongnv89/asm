// ─── Machine Output (v1 envelope) ──────────────────────────────────────────
//
// Stable, versioned JSON envelope for programmatic consumption by AI agents.
// See: https://github.com/luongnv89/asm/issues/109

import { VERSION } from "./version";
import { stringifyForOutput } from "./control-chars";

// ─── Types ──────────────────────────────────────────────────────────────────

export interface MachineEnvelopeMeta {
  timestamp: string;
  asm_version: string;
  duration_ms: number;
}

/**
 * v1 machine envelope. Envelope keys and `meta` stay snake_case (`asm_version`,
 * `duration_ms`). Command `data` objects keep TypeScript camelCase — the same
 * shapes as `--json`. Do not dual-key or rename either side in v1.
 */
export interface MachineOutput<T = unknown> {
  version: 1;
  command: string;
  status: "ok" | "error";
  data?: T;
  error?: { code: string; message: string; details?: unknown };
  /** Notices about what `data` does not cover; absent when there is none. */
  warnings?: string[];
  meta: MachineEnvelopeMeta;
}

// ─── Error Codes ────────────────────────────────────────────────────────────

export const ErrorCodes = {
  SKILL_NOT_FOUND: "SKILL_NOT_FOUND",
  /** `asm eval`: SKILL.md is a link out of its folder, refused unread (#825). */
  SKILL_MD_OUTSIDE_LINK: "SKILL_MD_OUTSIDE_LINK",
  /** `asm inspect <path>`: the folder exists but cannot be read (#829). */
  SKILL_DIR_UNREADABLE: "SKILL_DIR_UNREADABLE",
  /** `asm inspect <path>`: the path exists but is not a folder (#829). */
  SKILL_PATH_NOT_DIR: "SKILL_PATH_NOT_DIR",
  /** `asm inspect <path>`: SKILL.md exists but cannot be read (#829). */
  SKILL_MD_UNREADABLE: "SKILL_MD_UNREADABLE",
  AUDIT_FAILED: "AUDIT_FAILED",
  INSTALL_FAILED: "INSTALL_FAILED",
  PUBLISH_FAILED: "PUBLISH_FAILED",
  NETWORK_ERROR: "NETWORK_ERROR",
  INVALID_ARGUMENT: "INVALID_ARGUMENT",
  UNKNOWN_ERROR: "UNKNOWN_ERROR",
} as const;

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];

// ─── Console Redirect ──────────────────────────────────────────────────────
//
// When --machine is active, console.info must go to stderr so it doesn't
// pollute the JSON envelope on stdout.

/**
 * Redirect `console.log` and `console.info` to stderr. Returns a restore function.
 * Call at the top of any command that supports --machine so human-readable
 * chatter does not pollute the JSON envelope on stdout.
 */
export function redirectConsoleToStderr(): () => void {
  const origLog = console.log;
  const origInfo = console.info;
  const toStderr = (...args: unknown[]) =>
    process.stderr.write(args.map(String).join(" ") + "\n");
  console.log = toStderr;
  console.info = toStderr;
  return () => {
    console.log = origLog;
    console.info = origInfo;
  };
}

// ─── Formatting ─────────────────────────────────────────────────────────────

function buildMeta(startTime: number): MachineEnvelopeMeta {
  return {
    timestamp: new Date().toISOString(),
    asm_version: VERSION,
    duration_ms: Math.round(performance.now() - startTime),
  };
}

/**
 * Format a successful machine-readable v1 envelope.
 *
 * Output is compact JSON when stdout is not a TTY, pretty-printed otherwise.
 */
export function formatMachineOutput<T>(
  command: string,
  data: T,
  startTime: number,
  warnings: string[] = [],
): string {
  const envelope: MachineOutput<T> = {
    version: 1,
    command,
    status: "ok",
    data,
    ...(warnings.length > 0 ? { warnings } : {}),
    meta: buildMeta(startTime),
  };
  const indent = process.stdout.isTTY ? 2 : 0;
  return stringifyForOutput(envelope, null, indent);
}

/**
 * Format an error machine-readable v1 envelope.
 *
 * Output is compact JSON when stdout is not a TTY, pretty-printed otherwise.
 */
export function formatMachineError(
  command: string,
  code: ErrorCode,
  message: string,
  startTime: number,
  details?: unknown,
): string {
  const envelope: MachineOutput = {
    version: 1,
    command,
    status: "error",
    error: { code, message, ...(details !== undefined ? { details } : {}) },
    meta: buildMeta(startTime),
  };
  const indent = process.stdout.isTTY ? 2 : 0;
  return stringifyForOutput(envelope, null, indent);
}
