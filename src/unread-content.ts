/**
 * The one rule for content a scan of a skill did not read (#1125), shared by
 * `asm audit security` (and every command that acts on its verdict) and the
 * `asm install` / `asm get` previews.
 */

import { clipText, stripControlBytes } from "./utils/control-chars";
import {
  MAX_FILE_SIZE,
  readFilesRecursive,
  type FileContent,
  type ReadFilesRecursiveOptions,
} from "./utils/fs";
import type { MediaFile, SecurityVerdict, UnreadContent } from "./utils/types";

export interface SkillContent {
  /** Files read as text. */
  files: FileContent[];
  /** Everything found and not read, sorted by path. */
  unread: UnreadContent[];
  /** Recognised media and documents, not scanned, sorted by path. */
  media: MediaFile[];
}

/** Read a skill's files and account for everything that was not read. */
export async function readSkillContent(
  dir: string,
  options: Omit<ReadFilesRecursiveOptions, "account" | "onUnreadFile"> = {},
): Promise<SkillContent> {
  const unread: UnreadContent[] = [];
  const media: MediaFile[] = [];
  const files = await readFilesRecursive(dir, {
    ...options,
    account: {
      unread: (entry) => unread.push(entry),
      media: (file) => media.push(file),
    },
  });
  const byPath = (a: { path: string }, b: { path: string }) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  return { files, unread: unread.sort(byPath), media: media.sort(byPath) };
}

/**
 * Paths of files whose text no scan saw, without the skipped folders. Media
 * that was only listed is among them: a manifest that names such a file names
 * one that is there and was not read.
 */
export function unreadFilePaths({
  files,
  unread,
  media,
}: SkillContent): string[] {
  const scanned = new Set(files.map((f) => f.relPath));
  return [...unread.filter((u) => u.reason !== "skipped-folder"), ...media]
    .map((e) => e.path)
    .filter((path) => !scanned.has(path));
}

export function formatSize(bytes: number): string {
  const units: Array<[string, number]> = [
    ["GB", 1024 ** 3],
    ["MB", 1024 ** 2],
  ];
  for (const [unit, value] of units) {
    if (bytes >= value) return `${(bytes / value).toFixed(1)} ${unit}`;
  }
  return `${bytes.toLocaleString("en-US")} byte${bytes === 1 ? "" : "s"}`;
}

/** Why `entry` was not read, with its size or file count; holds no path. */
export function describeUnread(entry: UnreadContent): string {
  const size = entry.size === undefined ? "" : `${formatSize(entry.size)}, `;
  switch (entry.reason) {
    case "skipped-folder": {
      const n = entry.fileCount ?? 0;
      const count = `${n.toLocaleString("en-US")} file${n === 1 ? "" : "s"}`;
      const prefix =
        entry.fileCountPartial === "limit"
          ? "more than "
          : entry.fileCountPartial === "unreadable"
            ? "at least "
            : "";
      return `folder, ${prefix}${count}`;
    }
    case "over-size-limit":
      return `${size}over the ${MAX_FILE_SIZE / 1024} KB limit`;
    case "binary":
      return `${size}not recognised as plain text or a known media format${entry.scannedAsText ? ", scanned only as text" : ""}`;
    case "special-file":
      return "FIFO, socket or device";
    case "unreadable":
      return `${size}could not be read`;
  }
}

/** Paths named in a one-line reason before "and N more". */
const REASON_SHOWN = 3;

/** `path (why)` for the first few entries, stripped and clipped to print. */
export function summarizeUnread(unread: UnreadContent[]): string[] {
  const shown = unread
    .slice(0, REASON_SHOWN)
    .map(
      (u) =>
        `${clipText(stripControlBytes(u.path), 80)} (${describeUnread(u)})`,
    );
  const hidden = unread.length - shown.length;
  return hidden > 0
    ? [...shown, `and ${hidden.toLocaleString("en-US")} more`]
    : shown;
}

/**
 * Raise a verdict to at least `warning` when part of the skill was not read:
 * an audit never calls content `safe` or `caution` that it did not look at.
 */
export function applyUnreadContent(
  verdict: SecurityVerdict,
  reason: string,
  unread: UnreadContent[],
): { verdict: SecurityVerdict; reason: string } {
  if (unread.length === 0) return { verdict, reason };
  const unreadReason = `Part of this skill was NOT read: ${summarizeUnread(unread).join(", ")}. Review it by hand.`;
  if (verdict === "warning" || verdict === "dangerous")
    return { verdict, reason: `${reason} ${unreadReason}` };
  // Raised: the base reason's reassurance no longer holds.
  const base = reason
    .replace(/\s?Generally acceptable but worth reviewing\.$/, "")
    .trim();
  return {
    verdict: "warning",
    reason: verdict === "safe" ? unreadReason : `${unreadReason} ${base}`,
  };
}
