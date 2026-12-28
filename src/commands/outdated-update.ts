import { ansi, formatLicenseCarried, formatLinksDropped } from "../formatter";
import {
  checkOutdated,
  updateSkills,
  rollbackSkill,
  ROLLBACK_NOT_FOUND,
  formatOutdatedTable,
  formatLibraryOutdated,
  formatOutdatedJSON,
  formatUpdateJSON,
} from "../updater";
import {
  formatMachineOutput,
  formatMachineError,
  ErrorCodes,
  redirectConsoleToStderr,
} from "../utils/machine";

import { getLibraryLockPath } from "../config";
import { GitTransport } from "../git-transport";
import { emptyLibraryLock, readLibraryLockFile } from "../library";
import { shellArg } from "../security-auditor";
import type { LibraryLockFile } from "../utils/types";
import { error } from "./shared";
import {
  stringifyForOutput,
  stripControlBytes,
  stripControlBytesDeep,
} from "../utils/control-chars";
import { errorMessage } from "../utils/errors";
import type { ParsedArgs } from "../cli";
import { readDeprecation } from "../utils/frontmatter";
import type { OutdatedSummary, UpdateSummary } from "../updater";

/**
 * `deprecated` / `superseded_by` for a machine row, present only on a
 * deprecated skill (#907) so other rows keep their exact shape.
 */
function deprecationMachineFields(entry: {
  deprecated?: unknown;
  supersededBy?: unknown;
}) {
  const { deprecated, supersededBy } = readDeprecation(entry);
  if (!deprecated) return {};
  return supersededBy
    ? { deprecated, superseded_by: supersededBy }
    : { deprecated };
}

/**
 * The library lock for a command about installed skills: a corrupt or
 * unreadable one never stops the command, and `error` says so (#1117).
 */
async function readLibrary(): Promise<{
  lock: LibraryLockFile;
  error?: string;
}> {
  let corrupt: string | undefined;
  try {
    const path = getLibraryLockPath();
    // Only a read: no `.bak` copy, so an existing backup is never overwritten.
    const lock = await readLibraryLockFile(
      path,
      () => {
        corrupt = `library-lock.json is corrupted, so library skills were not checked: ${path}`;
      },
      { backup: false },
    );
    return { lock, error: corrupt };
  } catch (err) {
    return {
      lock: emptyLibraryLock(),
      error: `library-lock.json could not be read, so library skills were not checked: ${errorMessage(err)}`,
    };
  }
}

function warnLibraryError(message: string | undefined) {
  if (message) {
    console.error(ansi.yellow(`Warning: ${stripControlBytes(message)}`));
  }
}

const needsAttention = (s: OutdatedSummary) =>
  s.outdatedCount > 0 || (s.removedUpstreamCount ?? 0) > 0 || s.errorCount > 0;

/** What an `asm update` run left alone because it is in the library (#1117). */
interface LibraryNotCovered {
  skills: string[];
  /** The requested names that are library skills, as typed. */
  requested: string[];
  /** The command that updates them. */
  command: string;
  message: string;
}

/**
 * The library skills an `asm update` run did not cover: every one when no
 * name was given, else those among `missing`, the names the lock file does
 * not hold. `null` when there is none. No network.
 */
function libraryNotCovered(
  lock: LibraryLockFile,
  missing: string[] | null,
  rollback: boolean,
): LibraryNotCovered | null {
  const all = Object.keys(lock.skills);
  if (missing === null) {
    if (all.length === 0) return null;
    const command = "asm library update --all";
    const subject =
      all.length === 1
        ? "1 library skill is"
        : `${all.length} library skills are`;
    return {
      skills: all,
      requested: [],
      command,
      message: `${subject} not covered by "asm update". Run: ${command}`,
    };
  }
  // The library folder name before the skill name, as `asm library update`
  // looks it up; case-insensitively, as `asm update` does.
  const find = (wanted: string) => {
    const same = (name: unknown) =>
      typeof name === "string" && name.toLowerCase() === wanted.toLowerCase();
    return all.find(same) ?? all.find((key) => same(lock.skills[key]?.name));
  };
  const requested = missing.filter((name) => find(name) !== undefined);
  if (requested.length === 0) return null;
  const skills = [...new Set(requested.map((name) => find(name)!))];
  // `asm library update` takes several names.
  const command = `asm library update ${skills.map(shellArg).join(" ")}`;
  const subject = `${skills.map((name) => `"${name}"`).join(", ")} ${skills.length === 1 ? "is a library skill" : "are library skills"}`;
  return {
    skills,
    requested,
    command,
    message: rollback
      ? `${subject}, which "asm update --rollback" does not cover. To install the latest version, run: ${command}`
      : `${subject}, which "asm update" does not update. Run: ${command}`,
  };
}

function printOutdatedHelp() {
  console.log(`${ansi.bold("Usage:")} asm outdated [options]

Show which installed skills, and skills in the asm library, have newer
versions available. Library skills are listed apart, each marked "library":
"asm update" does not update them, "asm library update <name>" (or --all) does.

GitHub-sourced skills also show their metadata.version (installed → latest)
and count as outdated only when a newer commit changes the skill's own folder.
A skill whose folder has no SKILL.md at the latest commit is listed as
removed-upstream: "asm update" keeps the installed copy of it.
A skill whose latest SKILL.md sets metadata.deprecated: true is marked
"deprecated", with "→ <installUrl>" when metadata.superseded-by names a
replacement; its status and "asm update" are unchanged.

With --json, library skills are in "librarySkills", counted in
"librarySummary"; with --machine, their rows have "library": true.

${ansi.bold("Options:")}
  -t, --transport <mode>  https, ssh, or auto (default: auto): HTTPS, then
                       SSH when HTTPS has no credentials; only https may
                       ask for a GitHub login in the terminal
  --json               Output as JSON
  --machine            Output in stable machine-readable format
  --no-color           Disable ANSI colors
  -V, --verbose        Show debug output

${ansi.bold("Examples:")}
  asm outdated                       ${ansi.dim("Show outdated skills")}
  asm outdated --json                ${ansi.dim("Output as JSON")}
  asm outdated --machine             ${ansi.dim("Machine-readable output")}`);
}

// cmdUpdate repeats three pieces of this command: the last four help options,
// the preamble below (as publish.ts and search.ts do) and the head of the
// catch; its `--json` error tail repeats in cmdDeactivate (activate.ts). Kept
// apart: each is under ten lines and a helper for it is no shorter.
export async function cmdOutdated(args: ParsedArgs) {
  if (args.flags.help) {
    printOutdatedHelp();
    return;
  }

  const restoreConsole = args.flags.machine
    ? redirectConsoleToStderr()
    : undefined;

  const startTime = performance.now();
  // A read-only check never asks for a GitHub login in the terminal: without
  // credentials git fails at once, and `auto` goes on to SSH (#1118). An
  // explicit `-t https`, or the user's own setting, keeps the prompt. A
  // configured askpass program is still called.
  const promptSetting = process.env.GIT_TERMINAL_PROMPT;
  if (args.flags.transport !== "https") {
    process.env.GIT_TERMINAL_PROMPT ??= "0";
  }
  try {
    const { lock: libraryLock, error: libraryError } = await readLibrary();
    const summary = await checkOutdated({
      transport: new GitTransport(args.flags.transport),
      libraryLock,
    });
    summary.libraryError = libraryError;
    const library = summary.library!;
    warnLibraryError(libraryError);

    if (args.flags.machine) {
      restoreConsole?.();
      const row = (e: OutdatedSummary["entries"][number]) => ({
        name: e.name,
        installed_commit: e.installedCommit,
        latest_commit: e.latestCommit,
        source: e.sourceType,
        status: e.status,
        ...deprecationMachineFields(e),
      });
      const data = [
        ...summary.entries.map(row),
        ...library.entries.map((e) => ({
          ...row(e),
          library: true,
          ...(e.pinned ? { pinned: true } : {}),
        })),
      ];
      console.log(
        formatMachineOutput(
          "outdated",
          data,
          startTime,
          libraryError ? [libraryError] : [],
        ),
      );
      return;
    }

    if (args.flags.json) {
      console.log(formatOutdatedJSON(summary));
      return;
    }

    // Human-readable table
    const useColor = !args.flags.noColor && process.stdout.isTTY !== false;
    console.log(formatOutdatedTable(summary, useColor));
    if (library.entries.length > 0) {
      console.log(`\n${formatLibraryOutdated(library, useColor)}`);
    }

    if (needsAttention(summary) || needsAttention(library) || libraryError) {
      process.exitCode = 1;
    }
  } catch (err) {
    const message = errorMessage(err);
    if (args.flags.machine) {
      restoreConsole?.();
      console.log(
        formatMachineError(
          "outdated",
          ErrorCodes.UNKNOWN_ERROR,
          message,
          startTime,
        ),
      );
      process.exit(1);
    }
    error(message);
    process.exit(1);
  } finally {
    if (promptSetting === undefined) delete process.env.GIT_TERMINAL_PROMPT;
  }
}

function printUpdateHelp() {
  console.log(`${ansi.bold("Usage:")} asm update [name...] [options]

Update outdated skills to their latest version with security re-audit.
Skills in the asm library are not covered: use "asm library update <name>"
or "asm library update --all".

${ansi.bold("Arguments:")}
  name          Specific skill(s) to update (default: all outdated)

${ansi.bold("Options:")}
  --rollback           Reinstall the commit the last update replaced (one skill;
                       same security audit and hold as an update)
  -t, --transport <mode>  https, ssh, or auto (default: auto): HTTPS, then
                       SSH when HTTPS has no credentials
  -y, --yes            Skip confirmation prompts
  --json               Output as JSON
  --machine            Output in stable machine-readable format
  --no-color           Disable ANSI colors
  -V, --verbose        Show debug output

${ansi.bold("Examples:")}
  asm update                         ${ansi.dim("Update all outdated skills")}
  asm update code-review             ${ansi.dim("Update a specific skill")}
  asm update code-review --rollback  ${ansi.dim("Return to the previous commit")}
  asm update --yes                   ${ansi.dim("Skip confirmation prompts")}
  asm update --json                  ${ansi.dim("Output as JSON")}`);
}

export async function cmdUpdate(args: ParsedArgs) {
  if (args.flags.help) {
    printUpdateHelp();
    return;
  }

  const restoreConsole = args.flags.machine
    ? redirectConsoleToStderr()
    : undefined;

  const startTime = performance.now();
  // Collect skill names from subcommand and positional args
  const names: string[] = [];
  if (args.subcommand) names.push(args.subcommand);
  names.push(...args.positional);

  const rollback = args.flags.rollback;
  if (rollback && names.length !== 1) {
    const message =
      "--rollback takes exactly one skill name: asm update <name> --rollback";
    if (args.flags.machine) {
      restoreConsole?.();
      console.log(
        formatMachineError(
          "update",
          ErrorCodes.INVALID_ARGUMENT,
          message,
          startTime,
        ),
      );
      process.exit(2);
    }
    error(message);
    process.exit(2);
  }

  try {
    let summary: UpdateSummary;
    const transport = new GitTransport(args.flags.transport);
    if (rollback) {
      const result = await rollbackSkill(
        names[0],
        args.flags.yes,
        undefined,
        transport,
      );
      summary = {
        results: [result],
        updatedCount: result.status === "updated" ? 1 : 0,
        skippedCount: result.status === "skipped" ? 1 : 0,
        failedCount: result.status === "failed" ? 1 : 0,
      };
    } else {
      summary = await updateSkills(
        names.length > 0 ? names : null,
        args.flags.yes,
        undefined,
        transport,
      );
    }

    // Names the lock file does not hold; null when every skill was asked for.
    const missing = rollback
      ? summary.results
          .filter((r) => r.reason === ROLLBACK_NOT_FOUND)
          .map((r) => r.name)
      : names.length > 0
        ? (summary.warnings ?? [])
        : null;
    const library = missing?.length === 0 ? null : await readLibrary();
    const notCovered =
      library && libraryNotCovered(library.lock, missing, rollback);
    warnLibraryError(library?.error);

    if (args.flags.machine) {
      restoreConsole?.();
      const data = summary.results.map((r) => ({
        name: r.name,
        status: r.status,
        reason: r.reason || null,
        old_commit: r.oldCommit || null,
        new_commit: r.newCommit || null,
        security_verdict: r.securityVerdict || null,
        security_reasons: r.securityReasons ?? null,
        license_carried: r.licenseCarried ?? null,
        license_not_carried: r.licenseNotCarried ?? null,
        links_dropped: r.linksDropped ?? null,
        warning: r.warning ?? null,
      }));
      const warnings = [notCovered?.message, library?.error].filter(
        (w): w is string => !!w,
      );
      console.log(formatMachineOutput("update", data, startTime, warnings));
      if (summary.failedCount > 0) process.exitCode = 1;
      return;
    }

    if (args.flags.json) {
      console.log(
        formatUpdateJSON(summary, {
          ...(notCovered
            ? {
                libraryNotCovered: {
                  skills: notCovered.skills,
                  command: notCovered.command,
                },
              }
            : {}),
          ...(library?.error ? { libraryError: library.error } : {}),
        }),
      );
      if (summary.failedCount > 0) process.exitCode = 1;
      return;
    }

    // Human-readable output: author names and reasons, control bytes
    // stripped (#830).
    summary = stripControlBytesDeep(summary);

    // Warn that scope detection is not yet supported
    if (summary.results.length > 0) {
      console.error(
        ansi.yellow(
          "Note: project-scoped skill detection is not yet supported. All updates target the global skill path.",
        ),
      );
    }

    // Warn about skills not found in the lock file
    const inLibrary = notCovered?.requested ?? [];
    if (summary.warnings && summary.warnings.length > 0) {
      for (const w of summary.warnings) {
        if (inLibrary.includes(w)) continue;
        console.error(
          ansi.yellow(`Warning: skill "${w}" not found in lock file — skipped`),
        );
      }
    }

    // Names: beside the not-found warnings. No names: the last line, so
    // "All skills are up to date." is never the whole answer (#1117).
    const notice = notCovered && stripControlBytes(notCovered.message);
    if (notice && missing) console.error(ansi.yellow(notice));
    const noteUncovered = () => {
      if (notice && !missing) console.log(notice);
    };

    if (summary.results.length === 0) {
      // Not said when every name given was a library skill: none was checked.
      if (names.length === 0 || inLibrary.length < names.length) {
        console.log("All skills are up to date.");
      }
      noteUncovered();
      return;
    }

    for (const result of summary.results) {
      switch (result.status) {
        case "updated":
          console.log(
            `${ansi.green("✓")} ${result.name} ${ansi.dim(result.oldCommit || "")} → ${result.newCommit || ""}${rollback ? " (rolled back)" : ""}`,
          );
          if (result.licenseCarried) {
            console.log(
              `  ${ansi.dim(formatLicenseCarried(result.licenseCarried))}`,
            );
          }
          if (result.linksDropped) {
            console.log(
              `  ${ansi.dim(`Links dropped: ${formatLinksDropped(result.linksDropped)}`)}`,
            );
          }
          if (result.warning) {
            console.error(`  ${ansi.yellow("warning:")} ${result.warning}`);
          }
          if (result.securityVerdict === "warning") {
            const why = result.securityReasons?.length
              ? ` (${result.securityReasons.join(", ")})`
              : "";
            console.error(
              ansi.yellow(
                `  ⚠ Security audit returned warning for ${result.name}${why} — updated because --yes was supplied`,
              ),
            );
          }
          break;
        case "skipped":
          console.log(
            `${ansi.yellow("○")} ${result.name} ${ansi.dim(result.reason || "skipped")}`,
          );
          break;
        case "failed":
          console.log(
            `${ansi.red("✗")} ${result.name} ${ansi.dim(result.reason || "failed")}`,
          );
          break;
      }
    }

    console.log("");
    const parts: string[] = [];
    if (summary.updatedCount > 0)
      parts.push(ansi.green(`${summary.updatedCount} updated`));
    if (summary.skippedCount > 0)
      parts.push(ansi.yellow(`${summary.skippedCount} skipped`));
    if (summary.failedCount > 0)
      parts.push(ansi.red(`${summary.failedCount} failed`));
    console.log(parts.join(", "));
    noteUncovered();

    if (summary.failedCount > 0) {
      process.exitCode = 1;
    }
  } catch (err) {
    const message = errorMessage(err);
    if (args.flags.machine) {
      restoreConsole?.();
      console.log(
        formatMachineError(
          "update",
          ErrorCodes.UNKNOWN_ERROR,
          message,
          startTime,
        ),
      );
      process.exit(1);
    }
    if (args.flags.json) {
      console.log(stringifyForOutput({ error: message }, null, 2));
      process.exit(1);
    }
    error(message);
    process.exit(1);
  }
}

// ─── Main CLI dispatcher ────────────────────────────────────────────────────
