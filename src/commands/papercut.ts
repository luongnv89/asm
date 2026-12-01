import { loadConfig, getPapercutsPath } from "../config";
import { ansi, formatJSON } from "../formatter";
import { shortenPath } from "../formatter-table";
import { scanAllSkills } from "../scanner";
import { readLock } from "../utils/lock";
import { formatMachineOutput } from "../utils/machine";
import { VERSION } from "../utils/version";
import { clipText, stripControlBytesLine } from "../utils/control-chars";
import {
  appendPapercut,
  buildPapercut,
  groupPapercutsBySkill,
  normalizePapercutSkill,
  readPapercuts,
  renderPapercutDraft,
} from "../papercut";
import type { PapercutRecord } from "../papercut";
import type { ParsedArgs } from "../cli";
import { error } from "./shared";

/** Width a human `list` row is clipped to. */
const LIST_ROW_MAX = 120;

function printPapercutHelp(): void {
  console.log(`${ansi.bold("Usage:")} asm papercut add <skill> --tried <text> --expected <text> --happened <text> [--fix <text>]
       asm papercut list [--by-skill]
       asm papercut draft <skill>

Record friction with a skill locally and draft an issue for its owner.
Reports are appended to ${shortenPath(getPapercutsPath())}. Home paths
are replaced with ~ before saving. Nothing is sent anywhere: draft only
prints Markdown for you to paste into an issue yourself.

${ansi.bold("Options:")}
  --tried <text>       What you (or the agent) tried (add, required)
  --expected <text>    What you expected to happen (add, required)
  --happened <text>    What happened instead (add, required)
  --fix <text>         What would fix it (add, optional)
  --by-skill           Group and count reports by skill (list)
  --json               Output as JSON
  --machine            Output a stable machine-readable v1 envelope

${ansi.bold("Examples:")}
  asm papercut add code-review --tried "review a 2k-line diff" --expected "a summary" --happened "it timed out"
  asm papercut list --by-skill
  asm papercut draft code-review`);
}

function emit(
  args: ParsedArgs,
  data: unknown,
  startedAt: number,
  human: string,
) {
  if (args.flags.machine) {
    console.log(formatMachineOutput("papercut", data, startedAt));
  } else if (args.flags.json) {
    console.log(formatJSON(data));
  } else {
    console.log(human);
  }
}

/** Rejects flags that belong to another papercut subcommand; true if any. */
function rejectForeignFlags(args: ParsedArgs, action: string): boolean {
  const { tried, expected, happened, papercutFix, bySkill } = args.flags;
  const addOnly: [string, boolean][] = [
    ["--tried", tried !== null],
    ["--expected", expected !== null],
    ["--happened", happened !== null],
    ["--fix", papercutFix !== null],
  ];
  if (action !== "add") {
    const given = addOnly.find(([, set]) => set);
    if (given) {
      error(`${given[0]} applies only to "asm papercut add".`);
      process.exitCode = 2;
      return true;
    }
  }
  if (action !== "list" && bySkill) {
    error('--by-skill applies only to "asm papercut list".');
    process.exitCode = 2;
    return true;
  }
  return false;
}

function rowLine(record: PapercutRecord, withSkill: boolean): string {
  const date = record.ts.slice(0, 10);
  const parts = [record.id, date];
  if (withSkill) parts.push(record.skill);
  const head = parts.join("  ");
  return clipText(
    stripControlBytesLine(`${head}  ${record.happened}`),
    LIST_ROW_MAX,
  );
}

async function installedVersion(name: string): Promise<string | null> {
  const config = await loadConfig();
  const skills = await scanAllSkills(config, "both");
  const match = skills.find(
    (skill) => skill.name === name || skill.dirName === name,
  );
  // The scanner reports "0.0.0" when a skill declares no version.
  if (!match || !match.version || match.version === "0.0.0") return null;
  return match.version;
}

async function papercutAdd(args: ParsedArgs, startedAt: number) {
  const name = args.positional[0]?.trim() ?? "";
  const { tried, expected, happened, papercutFix } = args.flags;
  const missing = (
    [
      ["--tried", tried],
      ["--expected", expected],
      ["--happened", happened],
    ] as const
  )
    .filter(([, value]) => value === null || value.trim() === "")
    .map(([flag]) => flag);
  if (!name || missing.length > 0) {
    const what = !name ? "a skill name" : missing.join(", ");
    error(
      `Missing ${what}. Usage: asm papercut add <skill> --tried <text> --expected <text> --happened <text> [--fix <text>]`,
    );
    process.exitCode = 2;
    return;
  }

  const lock = await readLock();
  const entry = Object.hasOwn(lock.skills, name) ? lock.skills[name] : null;
  const record = buildPapercut({
    skill: name,
    version: await installedVersion(name),
    commit: entry?.commitHash || null,
    source: entry?.source || null,
    tried: tried as string,
    expected: expected as string,
    happened: happened as string,
    fix: papercutFix !== null && papercutFix.trim() !== "" ? papercutFix : null,
  });
  await appendPapercut(record);

  const known = record.version !== null || record.commit !== null;
  const detail = known
    ? `version ${record.version ?? "unknown"}, commit ${record.commit?.slice(0, 7) ?? "unknown"}`
    : "not installed or not tracked; saved without version/commit";
  emit(
    args,
    record,
    startedAt,
    stripControlBytesLine(
      `Recorded papercut ${record.id} for ${clipText(record.skill, 60)} (${detail}).`,
    ) +
      `\nSaved locally to ${shortenPath(getPapercutsPath())}. Nothing was sent.`,
  );
}

async function papercutList(args: ParsedArgs, startedAt: number) {
  const records = await readPapercuts();
  if (args.flags.bySkill) {
    const groups = groupPapercutsBySkill(records);
    const human =
      groups.length === 0
        ? "No papercuts recorded yet."
        : groups
            .map((group) =>
              [
                ansi.bold(
                  stripControlBytesLine(
                    `${clipText(group.skill, 60)} (${group.count})`,
                  ),
                ),
                ...group.papercuts.map((r) => `  ${rowLine(r, false)}`),
              ].join("\n"),
            )
            .join("\n");
    emit(args, groups, startedAt, human);
    return;
  }
  const human =
    records.length === 0
      ? "No papercuts recorded yet."
      : [
          `${records.length} papercut${records.length === 1 ? "" : "s"} (newest first):`,
          ...records.map((r) => `  ${rowLine(r, true)}`),
        ].join("\n");
  emit(args, records, startedAt, human);
}

async function papercutDraft(args: ParsedArgs, startedAt: number) {
  const name = args.positional[0]?.trim() ?? "";
  if (!name) {
    error("Missing a skill name. Usage: asm papercut draft <skill>");
    process.exitCode = 2;
    return;
  }
  const skill = normalizePapercutSkill(name);
  const records = (await readPapercuts()).filter((r) => r.skill === skill);
  if (records.length === 0) {
    error(
      `No papercuts recorded for "${clipText(skill, 60)}". Add one with "asm papercut add <skill> …", or run "asm papercut list" to see recorded skills.`,
    );
    process.exitCode = 1;
    return;
  }
  const draft = renderPapercutDraft(skill, records, VERSION);
  if (args.flags.machine || args.flags.json) {
    emit(args, draft, startedAt, "");
    return;
  }
  console.log(`Title: ${draft.title}\n`);
  console.log(draft.body);
  if (draft.repo) {
    console.error(
      ansi.dim(
        `Paste this into https://github.com/${draft.repo}/issues/new — asm posted nothing.`,
      ),
    );
  }
}

export async function cmdPapercut(args: ParsedArgs): Promise<void> {
  if (args.flags.help) {
    printPapercutHelp();
    return;
  }
  const action = args.subcommand;
  if (action !== "add" && action !== "list" && action !== "draft") {
    error(
      'Missing or invalid action. Use "papercut add", "papercut list" or "papercut draft".',
    );
    process.exitCode = 2;
    return;
  }
  if (rejectForeignFlags(args, action)) return;

  const startedAt = performance.now();
  if (action === "add") await papercutAdd(args, startedAt);
  else if (action === "list") await papercutList(args, startedAt);
  else await papercutDraft(args, startedAt);
}
