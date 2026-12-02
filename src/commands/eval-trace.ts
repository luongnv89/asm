import { ansi } from "../formatter";
import { error } from "./shared";
import type { ParsedArgs } from "../cli";
import {
  clipText,
  stringifyForOutput,
  stripControlBytesLine,
} from "../utils/control-chars";
import { errorMessage } from "../utils/errors";
import { MAX_FILE_SIZE } from "../utils/fs";
import { findEvalCase, type EvalCaseLookup } from "../evaluator-evals";
import {
  TRACE_MAX_BYTES,
  TraceError,
  gradeTrace,
  readConfinedFile,
  skillFromEvalsPath,
  traceTranscript,
  type TraceConstraint,
  type TraceGrade,
  type TraceReport,
} from "../eval/trace/trace";

/** Characters of a name or path the human report prints. */
const MAX_SHOWN = 200;

function printEvalTraceHelp() {
  console.log(`${ansi.bold("Usage:")} asm eval trace <transcript.jsonl> [options]

Report what one agent run did, from its local transcript: the skills it
loaded, the files it read inside each skill's folder, tool calls and tool
errors, turns, tokens and duration. Claude Code transcripts
(~/.claude/projects/<dir>/<session>.jsonl) are read today.

With --case, grade the run against one eval case's expected_loads: the skill
that should load (or, for a negative-trigger case, must not), the files it
should read, and the command fragments (avoid) that mark a workaround. Each
constraint is its own PASS/FAIL line; there is no overall score.

Only counts, tool names, skill names and file paths are printed, never
prompts, tool output, file contents or commands. Only the files named are
read (the transcript up to ${TRACE_MAX_BYTES / (1024 * 1024)} MiB, the eval file up to
${MAX_FILE_SIZE / 1024} KiB), and never through a symlink that leaves their folder. Nothing is
written and nothing goes over the network.

${ansi.bold("Arguments:")}
  transcript.jsonl      The agent's session transcript

${ansi.bold("Options:")}
  --skill <name>        Report only this skill; for a --case whose
                        expected_loads.skill is null or absent, the skill the
                        case is about (default: the eval file's skill_name,
                        else the folder that holds evals/)
  --case <file#id>      Grade against case <id> of an evals.json
  --json                Output the report as JSON
  --no-color            Disable ANSI colors

${ansi.bold("Exit codes:")}
  0  Report printed (a failed constraint is advisory and does not change it)
  1  The transcript or eval file could not be read, or is malformed or of
     an unknown format (no report is printed)
  2  Invalid arguments

A skill folder named "trace" is evaluated with: asm eval ./trace

${ansi.bold("Examples:")}
  asm eval trace ~/.claude/projects/my-app/0b7c.jsonl
  asm eval trace session.jsonl --skill pdf-tools --json
  asm eval trace session.jsonl --case skills/pdf-tools/evals/evals.json#3`);
}

/** A name or path from a transcript or eval file, safe to print on one line. */
function shown(text: string): string {
  return clipText(stripControlBytesLine(text), MAX_SHOWN, "…");
}

function count(n: number): string {
  return n.toLocaleString("en-US");
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${count(n)} ${n === 1 ? one : many}`;
}

export function formatDuration(ms: number | null): string {
  if (ms === null) return "unknown (no timestamps)";
  const s = Math.round(ms / 1000);
  if (s < 1) return "under 1s";
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

function constraintText(c: TraceConstraint): string {
  const target = `"${shown(c.target)}"`;
  switch (c.check) {
    case "skill-loaded":
      return `skill ${target} was loaded`;
    case "no-other-skill":
      return `no skill other than ${target} was loaded`;
    case "skill-not-loaded":
      return `skill ${target} was not loaded`;
    case "file-read":
      return `read ${shown(c.target)}`;
    case "avoid":
      return c.passed
        ? `no command contained ${target}`
        : `no command contained ${target} (${plural(c.matches ?? 0, "tool call")} did)`;
  }
}

function formatHuman(
  report: TraceReport,
  found: EvalCaseLookup | null,
  caseRef: string | null,
  grade: TraceGrade | null,
): string {
  const lines: string[] = [];
  lines.push(
    `${ansi.bold("Transcript:")} ${shown(report.transcript)} ${ansi.dim(`(${report.format})`)}`,
  );
  lines.push(`  Turns:       ${plural(report.turns, "model response")}`);
  lines.push(`  Duration:    ${formatDuration(report.durationMs)}`);
  const t = report.tokens;
  lines.push(
    `  Tokens:      input ${count(t.input)} · output ${count(t.output)} · cache write ${count(t.cacheCreation)} · cache read ${count(t.cacheRead)}`,
  );
  lines.push(
    `  Tool calls:  ${count(report.toolCalls.total)}, ${plural(report.toolCalls.errors, "error")}`,
  );
  const width = Math.max(
    0,
    ...report.toolCalls.byTool.map((tool) => shown(tool.name).length),
  );
  for (const tool of report.toolCalls.byTool) {
    const errs = tool.errors > 0 ? ` (${plural(tool.errors, "error")})` : "";
    lines.push(
      `    ${shown(tool.name).padEnd(width)}  ${count(tool.calls)}${errs}`,
    );
  }
  if (report.skills.length === 0) {
    lines.push(`  Skills:      none loaded`);
  } else {
    lines.push(`  Skills:`);
    for (const s of report.skills) {
      const loads =
        s.loads === 0 ? "not loaded" : `loaded ${plural(s.loads, "time")}`;
      lines.push(`    ${shown(s.name)}  ${ansi.dim(loads)}`);
      if (s.dir) lines.push(`      folder: ${shown(s.dir)}`);
      if (s.filesRead.length === 0) {
        lines.push(`      ${ansi.dim("no file read inside its folder")}`);
      }
      for (const f of s.filesRead) lines.push(`      read: ${shown(f)}`);
    }
  }
  if (grade && found && caseRef) {
    lines.push("");
    lines.push(
      `${ansi.bold("Case:")} ${shown(caseRef)} ${ansi.dim(`(${shown(found.kind)})`)}`,
    );
    if (grade.constraints.length === 0) {
      lines.push(`  ${ansi.dim("expected_loads declares no constraint")}`);
    }
    for (const c of grade.constraints) {
      const mark = c.passed ? ansi.green("PASS") : ansi.red("FAIL");
      lines.push(`  ${mark}  ${constraintText(c)}`);
    }
    lines.push(
      ansi.dim(
        `  ${count(grade.passed)} passed, ${count(grade.failed)} failed (advisory: each line stands alone; nothing is scored)`,
      ),
    );
    if (grade.failed > 0) {
      lines.push(
        ansi.dim(
          "  This run failed a constraint: compare tokens, turns and duration on passing runs only.",
        ),
      );
    }
  }
  return lines.join("\n");
}

/** `--case` as `[path, id]`, split at the last `#`. */
function splitCaseRef(ref: string): [string, string] | null {
  const hash = ref.lastIndexOf("#");
  if (hash <= 0 || hash === ref.length - 1) return null;
  return [ref.slice(0, hash), ref.slice(hash + 1)];
}

/** Flags of `asm eval` that mean nothing to `trace`. */
function foreignFlag(args: ParsedArgs): string | null {
  const f = args.flags;
  if (f.fix) return "--fix";
  if (f.dryRun) return "--dry-run";
  if (f.machine) return "--machine";
  if (f.keep) return "--keep";
  if (f.minScore !== null) return "--min-score";
  if (f.minCategory !== null) return "--min-category";
  if (f.concurrency > 0) return "--concurrency";
  return null;
}

export async function cmdEvalTrace(args: ParsedArgs) {
  if (args.flags.help) {
    printEvalTraceHelp();
    return;
  }
  const usage = (msg: string) => {
    error(msg);
    console.error(`Run "asm eval trace --help" for usage.`);
    process.exit(2);
  };
  const [transcript, ...extra] = args.positional;
  if (!transcript)
    return usage("Missing required argument: <transcript.jsonl>");
  if (extra.length > 0) return usage(`Unexpected argument: ${extra[0]}`);
  const foreign = foreignFlag(args);
  if (foreign) return usage(`${foreign} does not apply to asm eval trace.`);
  const caseRef = args.flags.case;
  const split = caseRef === null ? null : splitCaseRef(caseRef);
  if (caseRef !== null && split === null) {
    return usage(`Invalid --case: "${caseRef}". Use --case <evals.json>#<id>.`);
  }

  let output: string;
  try {
    // Everything is read and checked before anything prints: an error
    // leaves no partial report.
    const { report, events } = await traceTranscript(
      transcript,
      args.flags.skill,
    );
    let found: EvalCaseLookup | null = null;
    let grade: TraceGrade | null = null;
    let subject: string | null = null;
    if (split) {
      const [evalsPath, id] = split;
      const content = await readConfinedFile(
        evalsPath,
        MAX_FILE_SIZE,
        "eval file",
      );
      const lookup = findEvalCase(content, id);
      if ("error" in lookup)
        throw new TraceError(`${evalsPath}: ${lookup.error}`);
      found = lookup;
      const named = lookup.expectedLoads.skill;
      subject =
        typeof named === "string"
          ? named
          : (args.flags.skill ??
            lookup.skillName ??
            skillFromEvalsPath(evalsPath));
      if (!subject) {
        throw new TraceError(
          `cannot tell which skill case "${id}" is about: pass --skill <name>`,
        );
      }
      grade = gradeTrace(events, lookup.expectedLoads, subject);
    }
    output = args.flags.json
      ? stringifyForOutput(
          {
            ...report,
            ...(grade && found && caseRef
              ? {
                  case: {
                    ref: caseRef,
                    id: found.id,
                    kind: found.kind,
                    skill: subject,
                    constraints: grade.constraints,
                    passed: grade.passed,
                    failed: grade.failed,
                  },
                }
              : {}),
          },
          null,
          2,
        )
      : formatHuman(report, found, caseRef, grade);
  } catch (err) {
    error(errorMessage(err));
    process.exit(1);
  }
  console.log(output);
}
