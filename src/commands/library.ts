import { ansi } from "../formatter";
import { updateLibrarySkills, type LibrarySkillInfo } from "../library";
import {
  listLibrarySkillsForScan,
  loadLibrarySkills,
  type LibrarySkill,
} from "../library-skills";
import {
  effectiveSkillTags,
  loadSkillTagState,
  matchesAllTags,
  parseTagInputs,
} from "../skill-tags";

import { error } from "./shared";
import type { ParsedArgs } from "../cli";
import {
  stringifyForOutput,
  stripControlBytes,
  stripControlBytesDeep,
  stripControlBytesLine,
} from "../utils/control-chars";

/**
 * A `library list` row plus the tags resolved for it.
 *
 * The lock row is passed through as-is, so it may be partial: the scan reader
 * only requires the `name` and `libraryPath` to be non-empty strings, and an
 * entry written by an older or third-party tool can lack `version`, `source`
 * or `skillPath`. Renderers read those defensively; the JSON payload keeps
 * whatever the lock actually holds.
 */
type LibraryListRow = LibrarySkillInfo & { tags: string[] };

function printLibraryHelp() {
  console.log(`${ansi.bold("Usage:")} asm library <subcommand> [options]

Manage centrally installed library skills.

${ansi.bold("Subcommands:")}
  list                 List skills installed in the local library
  update <skill>       Update one local library skill
  update --all         Update all local library skills

${ansi.bold("Options:")}
  --tag <tag[,tag]>   Require every tag; repeatable, list only
  --json              Output as JSON
  -V, --verbose       Show debug output

${ansi.bold("Examples:")}
  asm library list                  ${ansi.dim("List local library skills")}
  asm library list --tag docs       ${ansi.dim("List library skills tagged docs")}
  asm library update brainstorming  ${ansi.dim("Update one local library skill")}
  asm library update --all --json   ${ansi.dim("Update all and output as JSON")}`);
}

/** The local library as the best-effort commands need it. */
export interface LibraryRoster {
  /**
   * Lock rows in name order, `missing` rows included. Entries the scan reader
   * skipped as malformed are absent here; the rows may be partial beyond
   * `name`/`libraryPath` (see {@link loadLibraryRoster}).
   */
  rows: LibrarySkillInfo[];
  /**
   * Skills loaded from those rows: the copies that exist and stay inside the
   * library directory, with frontmatter fields filled in. Malformed, `missing`
   * and out-of-folder rows contribute no entry.
   */
  skills: LibrarySkill[];
}

/**
 * Read the local library's roster for commands that treat it as best effort.
 *
 * The lock is read ONCE: `listLibrarySkillsForScan` yields the rows and
 * `loadLibrarySkills` enriches them without touching the file again. The
 * previous pair of independent reads printed a corrupt-lock warning twice and
 * made read-only commands write `library-lock.json.bak`; the scan reader
 * never backs the file up, so both symptoms are gone.
 *
 * Both stages are best effort and never fail the caller: a broken library
 * must not break `tag add` on installed skills, and `library list` has always
 * degraded to an empty listing. At most ONE warning reaches stderr, because
 * the malformed-entry notice is held until both stages settle — a lock with
 * skipped entries whose enrichment then fails reports the failure (it is the
 * more specific cause) rather than two lines. Stdout stays clean for
 * `--json`/`--machine` payloads.
 */
export async function loadLibraryRoster(): Promise<LibraryRoster> {
  let rows: LibrarySkillInfo[];
  let malformedEntries = false;
  try {
    rows = await listLibrarySkillsForScan(() => {
      malformedEntries = true;
    });
  } catch (err) {
    // The lock itself is unusable: no rows and no enrichment to attempt.
    warnLibraryLockFailure(err);
    return { rows: [], skills: [] };
  }

  let skills: LibrarySkill[];
  let enrichmentFailed = false;
  try {
    skills = await loadLibrarySkills(rows);
  } catch (err) {
    // Enrichment must not hide the rows the lock itself yielded.
    enrichmentFailed = true;
    skills = [];
    warnLibraryLockFailure(err);
  }

  // Deferred so a lock that skips entries AND fails enrichment stays at one
  // line: the failure names the more specific cause.
  if (!enrichmentFailed && malformedEntries) {
    console.error(
      "Warning: library-lock.json has malformed entries; they were skipped.",
    );
  }
  return { rows, skills };
}

/** The one stderr warning for a lock the loader refused to use. */
function warnLibraryLockFailure(err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Warning: ${stripControlBytes(message)}`);
}

/**
 * Lock rows plus each row's effective tags.
 *
 * Tags are the SKILL.md frontmatter tags merged with the local
 * `skill-tags.json` overlay (`effectiveSkillTags`). The overlay is keyed by
 * canonical path, so the lookup uses the `realPath` from `loadLibrarySkills`:
 * an activated library skill is symlinked into a provider directory and its
 * scanned tag record resolves to the same canonical library path.
 *
 * Rows whose library copy is gone (`missing`) are kept — `library list` has
 * always shown them — but expose `tags: []`: there is no SKILL.md to read and
 * no directory to resolve, so an overlay entry cannot be keyed soundly. Such
 * rows therefore never match a `--tag` filter.
 */
async function listLibraryRows(): Promise<LibraryListRow[]> {
  const { rows: lockRows, skills: librarySkills } = await loadLibraryRoster();
  const tagState = await loadSkillTagState();
  const libraryByDir = new Map<string, LibrarySkill>();
  for (const skill of librarySkills) libraryByDir.set(skill.dirName, skill);

  return lockRows.map((row) => {
    const librarySkill = libraryByDir.get(row.dirName);
    const tags = librarySkill
      ? effectiveSkillTags(
          librarySkill.tags,
          tagState.skills[librarySkill.realPath],
        )
      : [];
    return { ...row, tags };
  });
}

export async function cmdLibrary(args: ParsedArgs) {
  if (args.flags.help) {
    printLibraryHelp();
    return;
  }

  if (args.subcommand === "update") {
    await cmdLibraryUpdate(args);
    return;
  }

  if (args.subcommand === "list") {
    const parsedTags = parseTagInputs(args.flags.tagFilters);
    if (parsedTags.invalid.length > 0) {
      error(
        `Invalid tag value(s): ${parsedTags.invalid.map((tag) => JSON.stringify(tag)).join(", ")}.`,
      );
      process.exitCode = 2;
      return;
    }

    let rows = await listLibraryRows();
    if (parsedTags.tags.length > 0) {
      rows = rows.filter((row) => matchesAllTags(row.tags, parsedTags.tags));
    }

    if (args.flags.json) {
      console.log(stringifyForOutput(rows, null, 2));
      return;
    }

    if (rows.length === 0 && parsedTags.tags.length > 0) {
      // A tag filter that matched nothing says nothing about whether the
      // library itself is empty — do not claim the skills are not installed.
      console.log(
        ansi.dim(`No library skills match --tag ${parsedTags.tags.join(",")}.`),
      );
      return;
    }

    printLibraryList(rows);
    return;
  }

  error(
    "Missing or unknown library subcommand. Use: asm library list or asm library update",
  );
  console.error(`Run "asm library --help" for usage.`);
  process.exit(2);
}

/**
 * One table cell: the lock's string when it has one, else `-`.
 *
 * Rows reach this renderer as the lock holds them — the scan reader only
 * guarantees `name` and `libraryPath` — so `version`, `source` and
 * `skillPath` may be absent or of another type. The JSON payload keeps the
 * raw values; only the human table fills the gap.
 */
function libraryCell(value: unknown): string {
  return typeof value === "string" ? value : "-";
}

function printLibraryList(libraryRows: LibraryListRow[]) {
  if (libraryRows.length === 0) {
    console.log(ansi.dim("No skills installed in the local library."));
    return;
  }
  // Table cells from the lock and frontmatter: stripped at render (#830).
  const rows = stripControlBytesDeep(libraryRows, stripControlBytesLine);
  // Normalize to renderable strings up front, so a partial lock row (only
  // name + libraryPath required) cannot crash the width pass or the row
  // formatter on a missing or non-string field.
  const cells = rows.map((row) => ({
    name: libraryCell(row.name),
    version: libraryCell(row.version),
    source: libraryCell(row.source),
    path: libraryCell(row.skillPath),
    status: row.missing ? "missing" : "ok",
  }));

  const widths = {
    name: Math.max("Name".length, ...cells.map((r) => r.name.length)),
    version: Math.max("Version".length, ...cells.map((r) => r.version.length)),
    source: Math.max("Source".length, ...cells.map((r) => r.source.length)),
    path: Math.max("Path".length, ...cells.map((r) => r.path.length)),
    status: "Status".length,
  };
  const formatRow = (
    name: string,
    version: string,
    source: string,
    path: string,
    status: string,
  ) =>
    [
      name.padEnd(widths.name),
      version.padEnd(widths.version),
      source.padEnd(widths.source),
      path.padEnd(widths.path),
      status.padEnd(widths.status),
    ].join("  ");

  const lines = [
    ansi.bold(formatRow("Name", "Version", "Source", "Path", "Status")),
    ...cells.map((row) =>
      formatRow(row.name, row.version, row.source, row.path, row.status),
    ),
  ];
  console.log(lines.join("\n"));
}

function printLibraryUpdateHuman(
  summary: Awaited<ReturnType<typeof updateLibrarySkills>>,
) {
  for (const result of summary.results) {
    // Names, versions and reasons from the lock: stripped at render (#830).
    const name = stripControlBytes(result.name);
    if (result.status === "updated") {
      console.log(
        `${ansi.green("✓")} ${name}: ${stripControlBytes(
          result.oldVersion ?? "unknown",
        )} -> ${stripControlBytes(result.newVersion ?? "unknown")}`,
      );
    } else if (result.status === "skipped") {
      console.log(
        `${ansi.yellow("-")} ${name}: ${stripControlBytes(result.reason ?? "skipped")}`,
      );
    } else {
      console.log(
        `${ansi.red("x")} ${name}: ${stripControlBytes(result.reason ?? "failed")}`,
      );
    }
  }

  console.log(
    `${summary.updatedCount} updated, ${summary.skippedCount} skipped, ${summary.failedCount} failed`,
  );
}

export async function cmdLibraryUpdate(args: ParsedArgs) {
  const names = [...args.positional];

  if (!args.flags.all && names.length === 0) {
    error(
      "Missing skill name. Use: asm library update <skill> or asm library update --all",
    );
    process.exit(2);
  }
  if (args.flags.all && names.length > 0) {
    error(
      "Use either asm library update <skill> or asm library update --all, not both.",
    );
    process.exit(2);
  }

  const summary = await updateLibrarySkills(args.flags.all ? null : names);

  if (args.flags.json) {
    console.log(stringifyForOutput(summary, null, 2));
  } else {
    printLibraryUpdateHuman(summary);
  }

  if (summary.failedCount > 0) {
    process.exit(1);
  }
}
