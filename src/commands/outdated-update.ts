import { ansi, formatLicenseCarried, formatLinksDropped } from "../formatter";
import {
  checkOutdated,
  updateSkills,
  rollbackSkill,
  formatOutdatedTable,
  formatOutdatedJSON,
  formatUpdateJSON,
} from "../updater";
import {
  formatMachineOutput,
  formatMachineError,
  ErrorCodes,
  redirectConsoleToStderr,
} from "../utils/machine";

import { error } from "./shared";
import {
  stringifyForOutput,
  stripControlBytesDeep,
} from "../utils/control-chars";
import { errorMessage } from "../utils/errors";
import type { ParsedArgs } from "../cli";
import { readDeprecation } from "../utils/frontmatter";
import type { UpdateSummary } from "../updater";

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

function printOutdatedHelp() {
  console.log(`${ansi.bold("Usage:")} asm outdated [options]

Show which installed skills have newer versions available.

GitHub-sourced skills also show their metadata.version (installed → latest)
and count as outdated only when a newer commit changes the skill's own folder.
A skill whose folder has no SKILL.md at the latest commit is listed as
removed-upstream: "asm update" keeps the installed copy of it.
A skill whose latest SKILL.md sets metadata.deprecated: true is marked
"deprecated", with "→ <installUrl>" when metadata.superseded-by names a
replacement; its status and "asm update" are unchanged.

${ansi.bold("Options:")}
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
  try {
    const summary = await checkOutdated();

    if (args.flags.machine) {
      restoreConsole?.();
      const data = summary.entries.map((e) => ({
        name: e.name,
        installed_commit: e.installedCommit,
        latest_commit: e.latestCommit,
        source: e.sourceType,
        status: e.status,
        ...deprecationMachineFields(e),
      }));
      console.log(formatMachineOutput("outdated", data, startTime));
      return;
    }

    if (args.flags.json) {
      console.log(formatOutdatedJSON(summary));
      return;
    }

    // Human-readable table
    const useColor = !args.flags.noColor && process.stdout.isTTY !== false;
    console.log(formatOutdatedTable(summary, useColor));

    if (
      summary.outdatedCount > 0 ||
      (summary.removedUpstreamCount ?? 0) > 0 ||
      summary.errorCount > 0
    ) {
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
  }
}

function printUpdateHelp() {
  console.log(`${ansi.bold("Usage:")} asm update [name...] [options]

Update outdated skills to their latest version with security re-audit.

${ansi.bold("Arguments:")}
  name          Specific skill(s) to update (default: all outdated)

${ansi.bold("Options:")}
  --rollback           Reinstall the commit the last update replaced (one skill;
                       same security audit and hold as an update)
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
    if (rollback) {
      const result = await rollbackSkill(names[0], args.flags.yes);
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
      );
    }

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
      console.log(formatMachineOutput("update", data, startTime));
      if (summary.failedCount > 0) process.exitCode = 1;
      return;
    }

    if (args.flags.json) {
      console.log(formatUpdateJSON(summary));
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
    if (summary.warnings && summary.warnings.length > 0) {
      for (const w of summary.warnings) {
        console.error(
          ansi.yellow(`Warning: skill "${w}" not found in lock file — skipped`),
        );
      }
    }

    if (summary.results.length === 0) {
      console.log("All skills are up to date.");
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
