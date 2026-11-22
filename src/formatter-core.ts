/**
 * Formatter core — colors, tables, list/search formatters, and JSON output.
 * Split from formatter.ts (issue #455). Skill detail/inspect rendering lives
 * in `formatter-detail.ts`.
 */

import type {
  CarriedLicense,
  DependencyAcquireResult,
  DroppedLink,
  SkippedProvider,
  DependencyReleaseResult,
  DependencyStaleCleanupResult,
  GetBorrowCleanupResult,
  GetPathResult,
  GetResult,
} from "./utils/types";
import { formatTokenCount } from "./utils/token-count";
import { ansi } from "./formatter-colors";
import type { TagInventory } from "./tag-inventory";
import {
  clipText,
  stringifyForOutput,
  stripControlBytes,
  stripControlBytesDeep,
} from "./utils/control-chars";

// ─── Licence carried into an install (#1014) ─────────────────────────────────

/**
 * One line naming the licence file an install or update carried in, or with
 * `pending`, the one the install preview says it will carry.
 */
export function formatLicenseCarried(
  carried: CarriedLicense,
  options: { pending?: boolean } = {},
): string {
  const verb = options.pending ? "will be carried" : "carried";
  return `${stripControlBytes(carried.file)} ${verb} from the source repository (${stripControlBytes(carried.from)})`;
}

/**
 * One line naming the links left out of an installed copy because they point
 * out of the skill (#1019): the first three as `path -> target`, then a
 * count. With `pending`, what the install preview says it will leave out.
 */
export function formatLinksDropped(
  links: DroppedLink[],
  options: { pending?: boolean } = {},
): string {
  const shown = links
    .slice(0, 3)
    .map(
      (l) =>
        `${clipText(stripControlBytes(l.path), 80, "…")} -> ${clipText(stripControlBytes(l.target), 80, "…")}`,
    )
    .join(", ");
  const more = links.length > 3 ? ` and ${links.length - 3} more` : "";
  const verb = options.pending ? "will not be installed" : "not installed";
  return `${shown}${more} (${links.length === 1 ? "it leads" : "they lead"} out of the skill; ${verb})`;
}

/**
 * One line naming a `-p all` provider left alone because its folder is the
 * source, or holds it (#1019), or a link there already leads to it (#1021).
 */
export function formatProviderSkipped(skipped: SkippedProvider): string {
  const path = stripControlBytes(skipped.path);
  const what =
    skipped.via === "followed"
      ? skipped.relation === "same"
        ? `${path} already links to the source`
        : skipped.relation === "source-inside-target"
          ? `${path} links to a folder that holds the source`
          : `${path} links into the source`
      : skipped.relation === "same"
        ? `${path} is the source itself (its folder links to the source)`
        : skipped.relation === "source-inside-target"
          ? `${path} holds the source (its folder links to it)`
          : `${path} is inside the source`;
  return `Skipped ${stripControlBytes(skipped.label)}: ${what}; nothing was linked there.`;
}

// ─── Tag editing ─────────────────────────────────────────────────────────────

export interface TagUpdateResult {
  name: string;
  path: string;
  tags: string[];
  /** Tags this call actually added/removed (diff of before vs after). */
  applied: string[];
  changed: boolean;
}

export function formatTagUpdates(
  action: "add" | "remove",
  results: TagUpdateResult[],
): string {
  const verb = action === "add" ? "Added tags to" : "Removed tags from";
  return stripControlBytesDeep(results) // render only (#830)
    .map((result) => {
      const applied =
        result.applied.length > 0 ? result.applied.join(", ") : "(none)";
      const remaining =
        action === "remove" && result.changed
          ? ` — now: ${result.tags.length > 0 ? result.tags.join(", ") : "(none)"}`
          : "";
      const suffix = result.changed ? "" : " (unchanged)";
      return `${verb} ${ansi.bold(result.name)}: ${applied}${remaining}${suffix}`;
    })
    .join("\n");
}

// ─── Tag list ───────────────────────────────────────────────────────────────

/**
 * Render `asm tag list` as a human-readable table.
 *
 * The column set is fixed per the settled design: the default view always
 * shows TAG/ALL/ACTIVATED/LIBRARY_ONLY/MISSING, while `--activated` (or any
 * scope/provider filter) collapses it to TAG/ACTIVATED because the other
 * classes are not counted in that mode. The MISSING footnote prints only when
 * missing records exist — it explains a column that is otherwise all zeroes.
 */
export function formatTagList(inventory: TagInventory): string {
  const { tags, activatedOnly } = inventory;
  if (tags.length === 0) {
    // In activated-only mode the other classes were never counted, so "no
    // tags yet" would be wrong when library-only skills are in fact tagged.
    return ansi.dim(
      activatedOnly
        ? "No tags on activated skills. Run `asm tag list` to include library-only skills."
        : "No tags yet. Add one with: asm tag add <skill> <tag>",
    );
  }

  const header = activatedOnly
    ? ["TAG", "ACTIVATED"]
    : ["TAG", "ALL", "ACTIVATED", "LIBRARY_ONLY", "MISSING"];

  const cells = tags.map((row) =>
    activatedOnly
      ? [row.tag, String(row.activated)]
      : [
          row.tag,
          String(row.all),
          String(row.activated),
          String(row.libraryOnly),
          String(row.missing),
        ],
  );

  const tagW = Math.max(header[0].length, ...cells.map((row) => row[0].length));
  // Numeric columns are right-aligned under their header labels.
  const widths = header
    .slice(1)
    .map((label, col) =>
      Math.max(label.length, ...cells.map((row) => row[col + 1].length)),
    );

  const renderRow = (row: string[]) =>
    [
      row[0].padEnd(tagW),
      ...row.slice(1).map((value, col) => value.padStart(widths[col])),
    ].join("  ");

  const plural = (count: number, one: string, many = `${one}s`) =>
    `${count} ${count === 1 ? one : many}`;
  const summary =
    `${plural(inventory.tagCount, "tag")} · ` +
    `${plural(inventory.tagSkillPairCount, "tag-skill pair")} · ` +
    `${plural(inventory.taggedSkillCount.all, "tagged skill")}, ` +
    `${inventory.untaggedSkillCount.all} untagged`;

  const parts = [
    ansi.dim(summary),
    "",
    ansi.bold(renderRow(header)),
    ...cells.map((row) => renderRow(row)),
  ];

  if (inventory.missingRecordCount > 0) {
    parts.push(
      "",
      ansi.dim(
        "MISSING counts tag records whose skill directory no longer exists; they are not included in ALL.",
      ),
    );
  }

  return parts.join("\n");
}

// ─── Reference-tier output ─────────────────────────────────────────────────

export function formatGetProvenance(result: GetResult | GetPathResult): string {
  result = stripControlBytesDeep(result); // render only (#830)
  const lines = [
    `  ${ansi.bold(result.name)}  ${ansi.dim(formatTokenCount(result.tokenCount))}`,
    `  ${ansi.dim("source:")} ${result.source}${result.commit ? ` @ ${result.commit.slice(0, 7)}` : ""} ${ansi.dim(`(${result.tier})`)}`,
  ];
  if (result.security) {
    const { risk, warnings, categories } = result.security;
    const label =
      risk === "high"
        ? ansi.red("[!] High Risk")
        : risk === "medium"
          ? ansi.yellow("[~] Medium Risk")
          : ansi.green("[ok] Safe");
    const detail = warnings
      ? ansi.dim(
          ` (${warnings} warning${warnings === 1 ? "" : "s"}: ${categories.join(", ")})`,
        )
      : "";
    lines.push(`  ${ansi.dim("security:")} ${label}${detail}`);
  }
  lines.push(
    `  ${ansi.dim("residency:")} ${ansi.dim("path" in result ? "none — borrowed copy is not installed" : "none — nothing was installed")}`,
  );
  if ("path" in result) {
    lines.push(
      `  ${ansi.dim("borrow:")} full copy retained until explicit cleanup`,
    );
    // Do not interpolate a filesystem path into pasteable shell syntax. Config
    // roots may contain quotes, $ or backticks; structured output provides argv.
    lines.push(
      `  ${ansi.dim("cleanup:")} run asm cleanup with the exact path printed to stdout.`,
    );
  }
  return lines.join("\n") + "\n\n";
}

export function formatGetPath(result: GetPathResult): string {
  return result.path + "\n";
}

export function formatGetBorrowCleanup(result: GetBorrowCleanupResult): string {
  switch (result.status) {
    case "removed":
      return `Removed borrowed skill: ${result.path}`;
    case "missing":
      return `Borrow was already missing: ${result.path}`;
    case "not-found":
      return `No registered borrow at this exact path (nothing removed): ${result.path}`;
    case "refused":
      return `Borrow cleanup refused: ${result.errors.join("; ")}`;
  }
}

export function formatCleanupHelp(): string {
  return `${ansi.bold("Usage:")} asm cleanup <borrowed-path> [--json | --machine]

Remove only an exact ASM-owned directory returned by asm get --path.
Original local, installed and library skills are never removed.
Unknown or already cleaned paths are safe no-ops. Ownership mismatches are
refused; unsafe replacements are preserved (possibly in quarantine).
Use the absolute path exactly as returned, not a symlink or parent/child path.`;
}

// ─── Temporary dependency leases ───────────────────────────────────────────

export function formatDependencyDiscovery(result: {
  name: string;
  source: string;
  dependencies: string[];
}): string {
  result = stripControlBytesDeep(result); // render only (#830)
  if (result.dependencies.length === 0) {
    return `${result.name} declares no optional skill dependencies.`;
  }
  return [
    `${ansi.bold(result.name)} optional dependencies (${result.source}):`,
    ...result.dependencies.map((dependency) => `  - ${dependency}`),
  ].join("\n");
}

export function formatDependencyAcquisition(
  result: DependencyAcquireResult,
): string {
  result = stripControlBytesDeep(result); // render only (#830)
  const status = result.owned ? "lease-owned copy" : "pre-existing target";
  return `${ansi.green("✓")} ${result.name} ready at ${result.path} (${status}${result.reused ? ", reused" : ""})`;
}

export function formatDependencyRelease(
  result: DependencyReleaseResult,
): string {
  if (result.alreadyReleased) {
    return `Session ${result.sessionId} was already released.`;
  }
  return [
    `${ansi.green("✓")} released session ${result.sessionId}`,
    `  removed: ${result.removed.length}`,
    `  preserved: ${result.preserved.length}`,
    `  already missing: ${result.missing.length}`,
    `  errors: ${result.errors.length}`,
  ].join("\n");
}

export function formatDependencyStaleCleanup(
  result: DependencyStaleCleanupResult,
): string {
  return [
    `${result.dryRun ? "Classified" : "Cleaned"} dependency leases older than ${result.staleBefore}`,
    `  stale: ${result.stale.length}`,
    `  active: ${result.active.length}`,
    `  cleaned: ${result.cleaned.length}`,
    `  errors: ${result.errors.length}`,
  ].join("\n");
}

// ─── JSON formatter ─────────────────────────────────────────────────────────

export function formatJSON(data: unknown): string {
  return stringifyForOutput(data, null, 2);
}

// Re-exports — public surface preserved after the split (#677).
export {
  colorProvider,
  useColor,
  MEDIUM_RISK_TOOLS,
  HIGH_RISK_TOOLS,
  formatAllowedTools,
  toolRiskWarning,
  colorTool,
  providerBadge,
  ansi,
  colorEffort,
} from "./formatter-colors";
export {
  formatSkillTable,
  formatCompactTable,
  shortenPath,
  formatGroupedTable,
  applyListLimit,
  formatGroupByTable,
  LARGE_LIST_THRESHOLD,
  formatListSummary,
} from "./formatter-table";
export type { GroupByAxis } from "./formatter-table";
export {
  formatAvailableSearchResults,
  wordWrap,
  formatSearchResults,
} from "./formatter-search";
export type { AvailableSkillResult } from "./formatter-search";

// ─── Flags a command would ignore (#989) ─────────────────────────────────────

/** `--dry-run` on a command that has no dry run. */
export function formatNoDryRun(command: string): string {
  return `"asm ${command}" has no dry run, so nothing was changed. --dry-run works only with asm sync, asm publish, asm eval --fix and asm deps cleanup.`;
}

/** A flag that narrows a change, given to a command that would ignore it. */
export function formatIgnoredFlag(flag: string, command: string): string {
  return `${flag} does not apply to "asm ${command}", so nothing was changed. Run it again without ${flag}.`;
}
