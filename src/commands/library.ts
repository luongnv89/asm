import { ansi } from "../formatter";
import { listLibrarySkills, updateLibrarySkills } from "../library";
import { GitTransport } from "../git-transport";

import { error } from "./shared";
import type { ParsedArgs } from "../cli";
import { describeAcceptedAudit } from "../update-gate";
import {
  stringifyForOutput,
  stripControlBytes,
  stripControlBytesDeep,
  stripControlBytesIndented,
  stripControlBytesLine,
} from "../utils/control-chars";

function printLibraryHelp() {
  console.log(`${ansi.bold("Usage:")} asm library <subcommand> [options]

Manage centrally installed library skills.

${ansi.bold("Subcommands:")}
  list                 List skills installed in the local library
  update <skill>       Update one local library skill
  update --all         Update all local library skills

${ansi.bold("Options:")}
  -t, --transport <mode>  (update) https, ssh, or auto (default: auto):
                          HTTPS, then SSH when HTTPS has no credentials
  -y, --yes         (update) Install an update the security audit rates
                    warning or caution; a dangerous one is never installed
  --json            Output as JSON
  -V, --verbose     Show debug output

${ansi.bold("Examples:")}
  asm library list                  ${ansi.dim("List local library skills")}
  asm library update brainstorming  ${ansi.dim("Update one local library skill")}
  asm library update --all --json   ${ansi.dim("Update all and output as JSON")}
  asm library update --all -t ssh   ${ansi.dim("Update all over SSH")}

An update is audited before it is installed, by the rules of "asm update". One
rated warning or caution is skipped unless you pass --yes (--machine implies
it). One rated dangerous, or that cannot be audited, fails (exit 1) and the
library copy is kept.

"asm outdated" shows which library skills have a newer version.`);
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
    const rows = await listLibrarySkills();

    if (args.flags.json) {
      console.log(stringifyForOutput(rows, null, 2));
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

function printLibraryList(
  libraryRows: Awaited<ReturnType<typeof listLibrarySkills>>,
) {
  if (libraryRows.length === 0) {
    console.log(ansi.dim("No skills installed in the local library."));
    return;
  }
  // Table cells from the lock and frontmatter: stripped at render (#830).
  const rows = stripControlBytesDeep(libraryRows, stripControlBytesLine);

  const widths = {
    name: Math.max("Name".length, ...rows.map((r) => r.name.length)),
    version: Math.max("Version".length, ...rows.map((r) => r.version.length)),
    source: Math.max("Source".length, ...rows.map((r) => r.source.length)),
    path: Math.max("Path".length, ...rows.map((r) => r.skillPath.length)),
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
    ...rows.map((row) =>
      formatRow(
        row.name,
        row.version,
        row.source,
        row.skillPath,
        row.missing ? "missing" : "ok",
      ),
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
      const verdict = result.securityVerdict;
      if (verdict === "warning" || verdict === "caution") {
        console.error(
          ansi.yellow(
            stripControlBytes(
              describeAcceptedAudit(name, verdict, result.securityReasons),
            ),
          ),
        );
      }
    } else if (result.status === "skipped") {
      console.log(
        `${ansi.yellow("-")} ${name}: ${stripControlBytes(result.reason ?? "skipped")}`,
      );
    } else {
      // A git error keeps its line breaks (#1118); any other reason is one
      // line and may quote a name from the lock.
      const reason = result.reason ?? "failed";
      const strip = /^(?:Clone|Checkout) failed/.test(reason)
        ? stripControlBytesIndented
        : stripControlBytes;
      console.log(`${ansi.red("x")} ${name}: ${strip(reason)}`);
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

  const summary = await updateLibrarySkills(
    args.flags.all ? null : names,
    {},
    undefined,
    new GitTransport(args.flags.transport),
    args.flags.yes,
  );

  if (args.flags.json) {
    console.log(stringifyForOutput(summary, null, 2));
  } else {
    printLibraryUpdateHuman(summary);
  }

  if (summary.failedCount > 0) {
    process.exit(1);
  }
}
