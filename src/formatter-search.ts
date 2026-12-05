import type { SkillInfo, SortBy } from "./utils/types";
import { useColor, ansi, colorEffort, providerBadge } from "./formatter-colors";
import { groupSkills, shortenPath } from "./formatter-table";
import { formatDeprecation, readDeprecation } from "./utils/frontmatter";
import {
  stripControlBytes,
  stripControlBytesDeep,
  stripControlBytesLine,
} from "./utils/control-chars";
// Split from formatter-core.ts (issue #677).

// ─── Search result formatter ────────────────────────────────────────────────

function highlightMatch(text: string, query: string): string {
  if (!useColor() || !query) return text;
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return text;
  const before = text.slice(0, idx);
  const match = text.slice(idx, idx + query.length);
  const after = text.slice(idx + query.length);
  return `${before}${ansi.bold(ansi.yellow(match))}${after}`;
}

export function formatSearchResults(
  skills: SkillInfo[],
  query: string,
  sortBy?: SortBy,
): string {
  if (skills.length === 0) {
    return `No skills matching "${stripControlBytes(query)}". Try ${ansi.bold("asm list")} to see all skills.`;
  }

  // Group on the original strings, then strip each display row (#830).
  const grouped = stripControlBytesDeep(
    groupSkills(skills, sortBy),
    stripControlBytesLine,
  );
  const lines: string[] = [];

  // Summary header
  lines.push(
    ansi.dim(
      `Found ${skills.length} result${skills.length === 1 ? "" : "s"} (${grouped.length} unique) matching "${stripControlBytes(query)}"`,
    ) + "\n",
  );

  // Calculate column widths
  const nameW = Math.max(4, ...grouped.map((g) => g.name.length));
  const versionW = Math.max(7, ...grouped.map((g) => g.version.length));
  const creatorW = Math.max(
    7,
    ...grouped.map((g) => Math.min((g.creator || "\u2014").length, 15)),
  );
  const effortW = Math.max(
    6,
    ...grouped.map((g) => (g.effort || "\u2014").length),
  );

  const providerStrs = grouped.map((g) =>
    g.providers.map((p) => providerBadge(p.provider, p.label)).join(" "),
  );
  const providerPlain = grouped.map((g) =>
    g.providers.map((p) => `[${p.label}]`).join(" "),
  );
  const providerW = Math.max(9, ...providerPlain.map((s) => s.length));

  const scopeW = 7;
  const typeW = 9;

  const pad = (s: string, w: number) => s.padEnd(w);

  // Header
  const invokeW = 6;
  const header = `${pad("Name", nameW)}  ${pad("Version", versionW)}  ${pad("Creator", creatorW)}  ${pad("Effort", effortW)}  ${pad("Invoke", invokeW)}  ${pad("Tools", providerW)}  ${pad("Scope", scopeW)}  ${pad("Type", typeW)}`;
  lines.push(useColor() ? ansi.bold(header) : header);
  lines.push(
    `${"-".repeat(nameW)}  ${"-".repeat(versionW)}  ${"-".repeat(creatorW)}  ${"-".repeat(effortW)}  ${"-".repeat(invokeW)}  ${"-".repeat(providerW)}  ${"-".repeat(scopeW)}  ${"-".repeat(typeW)}`,
  );

  // Data rows with highlighting
  for (let i = 0; i < grouped.length; i++) {
    const g = grouped[i];
    const nameHighlighted = highlightMatch(g.name, query);
    // Pad based on original name length (without ANSI)
    const namePad = nameW - g.name.length;
    const name = nameHighlighted + " ".repeat(Math.max(0, namePad));
    const version = pad(g.version, versionW);
    const creatorDisplay = (g.creator || "\u2014").slice(0, 15);
    const creator = pad(creatorDisplay, creatorW);
    const effortPlain = g.effort || "\u2014";
    const effortColored = g.effort ? colorEffort(g.effort) : "\u2014";
    const effortPad = effortW - effortPlain.length;
    const effort = effortColored + " ".repeat(Math.max(0, effortPad));
    const provPadding = providerW - providerPlain[i].length;
    const prov = providerStrs[i] + " ".repeat(Math.max(0, provPadding));
    const scope = pad(g.scope, scopeW);
    const type = pad(g.type, typeW);

    const invoke = pad(g.invoke, invokeW);
    lines.push(
      `${name}  ${version}  ${creator}  ${effort}  ${invoke}  ${prov}  ${scope}  ${type}`,
    );
  }

  return lines.join("\n");
}

// ─── Fuzzy (located) search result formatter ────────────────────────────────

/** A fuzzy `asm search --fuzzy/--root` hit and where it is installed (#735). */
export interface LocatedSearchResult {
  skill: SkillInfo;
  /** Project directory holding the skill; `null` for a global install. */
  projectRoot: string | null;
  score: number;
}

/**
 * One flat row per install location, in the given (score) order. Unlike
 * `formatSearchResults`, rows are never grouped by skill name: the same
 * skill installed in two projects must show both locations.
 */
export function formatLocatedSearchResults(
  results: LocatedSearchResult[],
): string {
  // Rows keep the given order; each cell is stripped at render (#830).
  const rows = results.map((r) =>
    [
      r.skill.name,
      String(r.score),
      r.skill.providerLabel,
      r.projectRoot ? shortenPath(r.projectRoot) : "global",
      shortenPath(r.skill.path),
    ].map(stripControlBytesLine),
  );
  const headers = ["Name", "Score", "Tool", "Location", "Path"];
  const widths = headers.map((h, col) =>
    Math.max(h.length, ...rows.map((row) => row[col].length)),
  );
  const line = (cells: string[]) =>
    cells
      .map((cell, col) =>
        col === cells.length - 1 ? cell : cell.padEnd(widths[col]),
      )
      .join("  ");

  const header = line(headers);
  const lines = [
    useColor() ? ansi.bold(header) : header,
    widths.map((w) => "-".repeat(w)).join("  "),
    ...rows.map(line),
  ];
  return lines.join("\n");
}

// ─── Available (index) search result formatter ──────────────────────────────

export interface AvailableSkillResult {
  name: string;
  version: string;
  description: string;
  verified?: boolean;
  /** `metadata.deprecated: true` on the indexed skill (#907). */
  deprecated?: boolean;
  supersededBy?: string;
  repoLabel: string;
  installUrl: string;
  invocability?: string;
}

export function formatAvailableSearchResults(
  results: AvailableSkillResult[],
  query: string,
): string {
  // Render-only: no decision below reads these strings (#830). The
  // deprecation label strips and clips its own copy (#907).
  const deprecationTags = results.map((r) => {
    const label = formatDeprecation(readDeprecation(r));
    return label ? ansi.yellow(` [${label}]`) : "";
  });
  results = stripControlBytesDeep(results);
  if (results.length === 0) {
    return "";
  }

  const lines: string[] = [];

  // Summary header with total count
  lines.push(
    ansi.dim(
      `Found ${results.length} available skill${results.length === 1 ? "" : "s"} matching "${stripControlBytes(query)}"`,
    ) + "\n",
  );

  for (const [index, result] of results.entries()) {
    // Install command hint
    lines.push(
      `  ${ansi.dim("To install:")} ${ansi.green(`asm install ${result.installUrl}`)}`,
    );
    // Skill name + version + basic-checks badge + repo
    const verifiedTag = result.verified ? ansi.blue(" [basic checks]") : "";
    const invokeTag = result.invocability
      ? ansi.dim(` [${result.invocability}]`)
      : "";
    lines.push(
      `  ${ansi.cyan(result.name)} ${ansi.dim(`v${result.version}`)}${verifiedTag}${deprecationTags[index]}${invokeTag} ${ansi.dim(`[${result.repoLabel}]`)}`,
    );
    // Description
    for (const dl of wordWrap(result.description, 76)) {
      lines.push(`    ${dl}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

// ─── Word wrap ──────────────────────────────────────────────────────────────

export function wordWrap(text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (current.length + word.length + 1 > maxWidth && current.length > 0) {
      lines.push(current);
      current = word;
    } else {
      current = current ? current + " " + word : word;
    }
  }
  if (current) lines.push(current);
  return lines;
}
