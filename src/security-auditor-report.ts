import { ansi } from "./formatter";
import type {
  CodeScanMatch,
  SecurityAuditReport,
  SecurityVerdict,
} from "./utils/types";
import {
  stripControlBytes,
  AGENT_CONFIG_CATEGORY,
} from "./security-auditor-scan";
import {
  clipText,
  stringifyForOutput,
  stripControlBytesDeep,
} from "./utils/control-chars";
import { describeUnread, formatSize, summarizeUnread } from "./unread-content";
// Split from security-auditor.ts (issue #677).

// ─── Report Formatting ──────────────────────────────────────────────────────

// Alias for brevity in formatting functions
const color = ansi;

const BOX_WIDTH = 56;

const CATEGORY_TO_PERM: Record<string, string> = {
  "Shell execution": "shell",
  "Dynamic code execution": "code-execution",
  "Possible dynamic code execution": "code-execution",
  "Network requests": "network",
  "External URLs": "network",
  "File system access": "filesystem",
  "Environment variable access": "environment",
  "Embedded credentials": "credentials",
  "Obfuscation patterns": "obfuscation",
  "Hidden Unicode (Trojan Source)": "obfuscation",
};

const SEVERITY_ORDER: Record<string, number> = {
  critical: 0,
  warning: 1,
  info: 2,
};

function verdictBadge(verdict: SecurityVerdict): string {
  switch (verdict) {
    case "safe":
      return color.bgGreen(" SAFE ");
    case "caution":
      return color.bgCyan(" CAUTION ");
    case "warning":
      return color.bgYellow(" WARNING ");
    case "dangerous":
      return color.bgRed(" DANGEROUS ");
  }
}

function verdictColor(verdict: SecurityVerdict): (s: string) => string {
  switch (verdict) {
    case "safe":
      return color.green;
    case "caution":
      return color.cyan;
    case "warning":
      return color.yellow;
    case "dangerous":
      return color.red;
  }
}

function severityIcon(severity: "critical" | "warning" | "info"): string {
  switch (severity) {
    case "critical":
      return color.red("!!");
    case "warning":
      return color.yellow(" !");
    case "info":
      return color.dim(" i");
  }
}

function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex -- ANSI CSI
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}

function visibleLength(s: string): number {
  return stripAnsi(s).length;
}

/** MCP server and hook findings listed before "... N more" (#886). */
const AGENT_CONFIG_SHOWN = 10;
/** Unread and media entries listed before "... and N more" (#1125). */
const UNREAD_SHOWN = 20;
const MEDIA_SHOWN = 5;
/** Width a server or hook finding is clipped to when printed (#886). */
const AGENT_CONFIG_WIDTH = 140;

/**
 * One finding per line, except in `AGENT_CONFIG_CATEGORY` (#886), where
 * several servers can share a line of one config: keyed by the original
 * match too, so none is collapsed.
 */
function deduplicateMatches(
  matches: CodeScanMatch[],
  byMatch = false,
): CodeScanMatch[] {
  const seen = new Map<string, CodeScanMatch>();
  for (const m of matches) {
    const key = byMatch
      ? JSON.stringify([m.file, m.line, m.match])
      : `${m.file}:${m.line}`;
    const existing = seen.get(key);
    if (
      !existing ||
      SEVERITY_ORDER[m.severity] < SEVERITY_ORDER[existing.severity]
    ) {
      seen.set(key, m);
    }
  }
  return Array.from(seen.values());
}

interface FileGroup {
  file: string;
  entries: Array<{
    line: number;
    match: string;
    severity: CodeScanMatch["severity"];
  }>;
}

function groupMatchesByFile(matches: CodeScanMatch[]): FileGroup[] {
  const map = new Map<string, FileGroup>();
  for (const m of matches) {
    let group = map.get(m.file);
    if (!group) {
      group = { file: m.file, entries: [] };
      map.set(m.file, group);
    }
    group.entries.push({
      line: m.line,
      match: m.match,
      severity: m.severity,
    });
  }
  return Array.from(map.values());
}

export function formatSecurityReport(report: SecurityAuditReport): string {
  // Dedupe and group findings on the original file names, then strip what is
  // rendered (#830). Below the strip, strings are only printed or compared
  // with fixed constants (verdict, severity, category).
  const findingsByCategory = report.codeScans.map((category) => {
    const deduped = deduplicateMatches(
      category.matches,
      category.category === AGENT_CONFIG_CATEGORY,
    );
    return stripControlBytesDeep({
      deduped,
      fileGroups: groupMatchesByFile(deduped),
    });
  });
  report = stripControlBytesDeep(report);
  const lines: string[] = [];

  // ── Zone A: Header Box ──
  const badgeText = verdictBadge(report.verdict);
  const badgePlain = stripAnsi(badgeText);
  const namePart = `  ${color.bold(report.skillName)}`;
  const namePlain = `  ${report.skillName}`;
  const innerWidth = BOX_WIDTH - 4; // minus │ + space on each side
  const gap = Math.max(1, innerWidth - namePlain.length - badgePlain.length);

  lines.push("");
  lines.push(
    color.dim("  +-- ") +
      color.bold("Security Audit") +
      color.dim(" " + "-".repeat(BOX_WIDTH - 19) + "+"),
  );
  lines.push(
    color.dim("  |") + namePart + " ".repeat(gap) + badgeText + color.dim("|"),
  );
  lines.push(
    color.dim("  |") +
      color.dim(
        `  ${formatNumber(report.totalFiles)} files | ${formatNumber(report.totalLines)} lines`,
      ) +
      " ".repeat(
        Math.max(
          1,
          innerWidth -
            `  ${formatNumber(report.totalFiles)} files | ${formatNumber(report.totalLines)} lines`
              .length,
        ),
      ) +
      color.dim("|"),
  );
  lines.push(color.dim("  +" + "-".repeat(BOX_WIDTH - 2) + "+"));
  if (report.resolvedPath) {
    lines.push(
      `  ${color.dim("Resolved:")} ${report.resolvedPath} ${color.dim("(target is a symlink; followed)")}`,
    );
  }

  // ── Source line (compact) ──
  if (report.source) {
    const src = report.source;
    if (src.fetchError) {
      lines.push(
        `  ${color.yellow("!")} Could not fetch profile: ${src.fetchError}`,
      );
    } else {
      const parts: string[] = [];
      parts.push(
        `${src.owner} ${src.isOrganization ? color.cyan("(org)") : color.dim("(user)")}`,
      );
      if (src.publicRepos !== null) {
        const repoCount = src.publicRepos;
        const repoLabel =
          repoCount < 3
            ? color.yellow(`${repoCount} repos`)
            : repoCount < 10
              ? color.cyan(`${repoCount} repos`)
              : color.green(`${repoCount} repos`);
        parts.push(repoLabel);
      }
      if (src.accountAge) {
        parts.push(src.accountAge);
      }
      lines.push(`  ${color.dim("Author:")} ${parts.join(color.dim(" | "))}`);
    }
  }

  lines.push("");

  const symlinks = report.externalSymlinks ?? [];
  const unread = report.unreadContent ?? [];

  // ── Zone B: Threat Summary ──
  if (
    report.codeScans.length === 0 &&
    symlinks.length === 0 &&
    unread.length === 0
  ) {
    lines.push(
      `  ${color.green("*")} ${color.green("No suspicious patterns detected.")}`,
    );
  } else {
    // Verdict reason line
    const vColor = verdictColor(report.verdict);
    const verdictIcon =
      report.verdict === "dangerous" || report.verdict === "warning"
        ? severityIcon("critical")
        : report.verdict === "caution"
          ? severityIcon("warning")
          : severityIcon("info");
    lines.push(`  ${verdictIcon} ${vColor(report.verdictReason)}`);

    // Aggregate counts
    let totalCrit = 0;
    let totalWarn = 0;
    let totalInfo = 0;
    for (const cat of report.codeScans) {
      for (const m of cat.matches) {
        if (m.severity === "critical") totalCrit++;
        else if (m.severity === "warning") totalWarn++;
        else totalInfo++;
      }
    }

    const countParts: string[] = [];
    if (totalCrit > 0) countParts.push(color.red(`${totalCrit} critical`));
    if (totalWarn > 0) countParts.push(color.yellow(`${totalWarn} warning`));
    if (totalInfo > 0) countParts.push(color.dim(`${totalInfo} info`));

    const permTypes = report.permissions.map((p) => p.type);
    const permLabel =
      permTypes.length > 0 ? color.dim(`Perms: ${permTypes.join(", ")}`) : "";

    if (countParts.length > 0 || permLabel) {
      lines.push(`     ${countParts.join(color.dim(" | "))}    ${permLabel}`);
    }
  }

  lines.push("");

  // ── Zone C: Findings ──
  if (report.codeScans.length > 0) {
    lines.push(`  ${color.bold("Findings")}`);
    lines.push(color.dim("  " + "=".repeat(BOX_WIDTH - 2)));

    for (const [index, category] of report.codeScans.entries()) {
      const { deduped: dedupedMatches, fileGroups } = findingsByCategory[index];
      const critCount = dedupedMatches.filter(
        (m) => m.severity === "critical",
      ).length;
      const warnCount = dedupedMatches.filter(
        (m) => m.severity === "warning",
      ).length;
      const infoCount = dedupedMatches.filter(
        (m) => m.severity === "info",
      ).length;

      // Determine category severity icon
      const catIcon =
        critCount > 0
          ? severityIcon("critical")
          : warnCount > 0
            ? severityIcon("warning")
            : severityIcon("info");

      // Counts string
      const counts: string[] = [];
      if (critCount > 0) counts.push(color.red(`${critCount} critical`));
      if (warnCount > 0) counts.push(color.yellow(`${warnCount} warning`));
      if (infoCount > 0) counts.push(color.dim(`${infoCount} info`));

      // Permission label
      const permType = CATEGORY_TO_PERM[category.category];
      const permSuffix = permType ? color.dim(`PERM: ${permType}`) : "";

      const headerLeft = `  ${catIcon} ${color.bold(category.category)} (${counts.join(", ")})`;
      if (permSuffix) {
        const headerLeftPlain = visibleLength(headerLeft);
        const permPlain = visibleLength(permSuffix);
        const headerGap = Math.max(2, BOX_WIDTH - headerLeftPlain - permPlain);
        lines.push(headerLeft + " ".repeat(headerGap) + permSuffix);
      } else {
        lines.push(headerLeft);
      }

      // MCP servers and hooks (#886): every finding names a server or hook
      // and its command line, so each gets its own line, clipped here.
      if (category.category === AGENT_CONFIG_CATEGORY) {
        for (const m of dedupedMatches.slice(0, AGENT_CONFIG_SHOWN)) {
          const text = clipText(m.match, AGENT_CONFIG_WIDTH);
          lines.push(
            `     ${color.dim(`${clipText(m.file, 40)}:${m.line}`)} ${color.dim("--")} ${m.severity === "critical" ? text : color.dim(text)}`,
          );
        }
        if (dedupedMatches.length > AGENT_CONFIG_SHOWN) {
          lines.push(
            `     ${color.dim(`... ${dedupedMatches.length - AGENT_CONFIG_SHOWN} more`)}`,
          );
        }
        lines.push("");
        continue;
      }

      // Matches grouped by file (above, on the originals), rendered compactly

      // Compute max file name length for alignment (capped)
      const maxFileLen = Math.min(
        24,
        Math.max(...fileGroups.map((g) => g.file.length)),
      );

      let shownEntries = 0;
      const maxEntries = 3;

      for (const group of fileGroups) {
        if (shownEntries >= maxEntries) break;

        const fileName = clipText(group.file, 24);
        const paddedFile = color.dim(fileName.padEnd(maxFileLen));

        if (group.entries.length === 1) {
          // Single line from this file — show with match text
          const e = group.entries[0];
          const matchText = clipText(e.match, 50);
          lines.push(
            `     ${paddedFile}  :${e.line} ${color.dim("--")} ${e.severity === "critical" ? matchText : color.dim(matchText)}`,
          );
          shownEntries++;
        } else if (group.entries.length <= 3) {
          // Few lines — show line numbers inline with first match
          const lineNums = group.entries.map((e) => `:${e.line}`).join(", ");
          const firstMatch = clipText(group.entries[0].match, 40);
          lines.push(
            `     ${paddedFile}  ${lineNums} ${color.dim("--")} ${color.dim(firstMatch)}`,
          );
          shownEntries++;
        } else {
          // Many lines — compact with count
          const shown = group.entries.slice(0, 3);
          const lineNums = shown.map((e) => `:${e.line}`).join(", ");
          const remaining = group.entries.length - 3;
          lines.push(
            `     ${paddedFile}  ${lineNums} ${color.dim(`(+${remaining} more)`)}`,
          );
          shownEntries++;
        }
      }

      // Remaining files not shown
      const remainingFiles =
        fileGroups.length - Math.min(fileGroups.length, maxEntries);
      if (remainingFiles > 0) {
        const remainingMatches =
          dedupedMatches.length -
          fileGroups
            .slice(0, maxEntries)
            .reduce((sum, g) => sum + g.entries.length, 0);
        if (remainingMatches > 0) {
          lines.push(
            `     ${color.dim(`... ${remainingMatches} more in ${remainingFiles} file${remainingFiles > 1 ? "s" : ""}`)}`,
          );
        }
      }

      lines.push("");
    }
  }

  // ── Zone C2: Symlinks not read — outside, dangling, looping (#779) ──
  if (symlinks.length > 0) {
    lines.push(
      `  ${severityIcon("critical")} ${color.bold("Symlinks not read")} (${color.red(`${symlinks.length} critical`)})`,
    );
    for (const link of symlinks) {
      const note =
        link.kind === "dangling" || link.kind === "loop"
          ? `${link.kind}, not followed`
          : `${link.kind}, NOT read`;
      lines.push(
        `     ${color.dim(stripControlBytes(link.path))} -> ${link.target ? stripControlBytes(link.target) : color.dim("(unreadable)")} ${color.dim(`(${note})`)}`,
      );
    }
    lines.push(
      `     ${color.dim("Content outside the skill folder is never read. Review these targets by hand.")}`,
    );
    lines.push("");
  }

  // ── Zone C2b: Content not read (#1125) ──
  if (unread.length > 0) {
    lines.push(
      `  ${severityIcon("warning")} ${color.bold("Content not read")} (${color.yellow(formatNumber(unread.length))})`,
    );
    for (const u of unread.slice(0, UNREAD_SHOWN)) {
      lines.push(
        `     ${clipText(u.path, 140)} ${color.dim(`(${describeUnread(u)})`)}`,
      );
    }
    if (unread.length > UNREAD_SHOWN) {
      lines.push(
        `     ${color.dim(`... and ${formatNumber(unread.length - UNREAD_SHOWN)} more (--json lists all)`)}`,
      );
    }
    lines.push(
      `     ${color.dim("The file and line counts above leave this out, except what was scanned as text. Review it by hand.")}`,
    );
    lines.push("");
  }

  // ── Zone C2c: Media and documents, never a finding (#1125) ──
  const media = report.mediaFiles ?? [];
  if (media.length > 0) {
    lines.push(
      `  ${severityIcon("info")} ${color.bold("Media and documents, not checked for hidden content")} (${color.dim(formatNumber(media.length))})`,
    );
    for (const m of media.slice(0, MEDIA_SHOWN)) {
      lines.push(
        `     ${color.dim(`${clipText(m.path, 140)} (${m.format}, ${formatSize(m.size)})`)}`,
      );
    }
    if (media.length > MEDIA_SHOWN) {
      lines.push(
        `     ${color.dim(`... and ${formatNumber(media.length - MEDIA_SHOWN)} more (--json lists all)`)}`,
      );
    }
    lines.push("");
  }

  // ── Zone C3: Hard links (info only, #779) ──
  const hardLinks = report.hardLinks ?? [];
  if (hardLinks.length > 0) {
    lines.push(
      `  ${severityIcon("info")} ${color.bold("Hard links")} (${color.dim(`${hardLinks.length} info`)})`,
    );
    for (const h of hardLinks) {
      lines.push(
        `     ${color.dim(stripControlBytes(h.path))} ${color.dim(`(${h.links} links) -- hard link: content may be shared with a file outside the folder`)}`,
      );
    }
    lines.push("");
  }

  // ── Zone D: Footer ──
  lines.push(color.dim("  " + "=".repeat(BOX_WIDTH - 2)));
  const date = new Date(report.scannedAt);
  const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const sourceUrl =
    report.source && !report.source.fetchError
      ? `github.com/${report.source.owner}`
      : "";
  if (sourceUrl) {
    const footerGap = Math.max(
      2,
      BOX_WIDTH - 2 - dateStr.length - sourceUrl.length,
    );
    lines.push(color.dim(`  ${dateStr}${" ".repeat(footerGap)}${sourceUrl}`));
  } else {
    lines.push(color.dim(`  ${dateStr}`));
  }
  lines.push("");

  return lines.join("\n");
}

export function formatSecurityReportJSON(report: SecurityAuditReport): string {
  return stringifyForOutput(report, null, 2);
}

// ─── Hold messages (update / publish) ────────────────────────────────────────

/** Links named in a hold message before "and N more". */
const HOLD_LINKS_SHOWN = 3;

/** Quote a path for a copy-pasteable shell command when it needs it. */
export function shellArg(arg: string): string {
  return /^[\w@%+=:,./~-]+$/.test(arg)
    ? arg
    : `'${arg.replace(/'/g, `'\\''`)}'`;
}

export interface SecurityHold {
  /**
   * Why the audit holds the action: each symlink it did not read as
   * `path -> target (kind)` — at most 3, then "and N more" — and, the same
   * way, other content it did not read (#1125); or, when there are no
   * links, the verdict reason, which names that content. Paths and the reason only; never content.
   */
  reasons: string[];
  /**
   * The top code findings as `file:line (category)`, critical first — only
   * when `opts.findings` asks for them (#809). Paths only; never content.
   */
  findings: string[];
  /** One line: verdict, reasons, findings, and the next step. */
  message: string;
}

/** Top `limit` code findings, critical first, as `file:line (category)`. */
function topFindings(
  codeScans: SecurityAuditReport["codeScans"] | undefined,
  limit: number,
): string[] {
  const rank = { critical: 0, warning: 1, info: 2 };
  const ranked = (codeScans ?? [])
    .flatMap((c) => c.matches.map((m) => ({ ...m, category: c.category })))
    .filter((m) => m.severity !== "info")
    .sort((a, b) => rank[a.severity] - rank[b.severity]);
  const shown = ranked
    .slice(0, limit)
    .map((m) => `${stripControlBytes(m.file)}:${m.line} (${m.category})`);
  const hidden = ranked.length - shown.length;
  return hidden > 0 ? [...shown, `and ${hidden} more`] : shown;
}

/**
 * Describe a security verdict that holds `asm update` or `asm publish`
 * (#791): name the reasons and the next step — the full report with
 * `asm audit security <target>`, or the override flag to go ahead.
 */
export function describeSecurityHold(
  report: Partial<
    Pick<
      SecurityAuditReport,
      | "verdict"
      | "verdictReason"
      | "externalSymlinks"
      | "codeScans"
      | "unreadContent"
    >
  >,
  opts: {
    verdict: string;
    prefix: string;
    /** `asm audit security` target; omitted when no command can audit it. */
    auditTarget?: string;
    /** Flag that overrides the hold, e.g. `--yes`. */
    overrideFlag?: string;
    /** Full command that overrides the hold; wins over `overrideFlag`. */
    overrideCommand?: string;
    /** What the override does — or, with neither override, the whole step. */
    action: string;
    /** Name up to this many code findings in the message (#809). */
    findings?: number;
  },
): SecurityHold {
  const links = report.externalSymlinks ?? [];
  // Without links the verdict reason names what was not read (#1125).
  const unread =
    links.length > 0 ? summarizeUnread(report.unreadContent ?? []) : [];
  const linkReasons =
    links.length > 0
      ? [
          ...links
            .slice(0, HOLD_LINKS_SHOWN)
            .map(
              (l) =>
                `${stripControlBytes(l.path)} -> ${stripControlBytes(l.target)} (${l.kind})`,
            ),
          ...(links.length > HOLD_LINKS_SHOWN
            ? [`and ${links.length - HOLD_LINKS_SHOWN} more`]
            : []),
        ]
      : report.verdictReason
        ? [stripControlBytes(report.verdictReason.trim())]
        : [];
  const reasons = [...linkReasons, ...unread];
  const why =
    links.length > 0
      ? ` — ${links.length} symlink${links.length === 1 ? "" : "s"} not read: ${linkReasons.join(", ")}.${unread.length > 0 ? ` Content not read: ${unread.join(", ")}.` : ""}`
      : reasons.length > 0
        ? ` — ${reasons[0].replace(/\.$/, "")}.`
        : ".";
  const findings = opts.findings
    ? topFindings(report.codeScans, opts.findings)
    : [];
  const found = findings.length > 0 ? ` Findings: ${findings.join(", ")}.` : "";
  const override = opts.overrideCommand
    ? `run "${opts.overrideCommand}" to ${opts.action}`
    : opts.overrideFlag
      ? `use ${opts.overrideFlag} to ${opts.action}`
      : opts.action;
  const next =
    opts.auditTarget !== undefined
      ? `Run "asm audit security ${shellArg(opts.auditTarget)}" for the full report, or ${override}.`
      : `${override.charAt(0).toUpperCase()}${override.slice(1)}.`;
  return {
    reasons,
    findings,
    message: `${opts.prefix}: ${opts.verdict}${why}${found} ${next}`,
  };
}
