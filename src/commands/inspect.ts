import { loadConfig } from "../config";
import { scanAllSkills } from "../scanner";
import { loadLibrarySkills, partitionLibrarySkills } from "../library-skills";
import { formatSkillInspect, formatJSON, ansi } from "../formatter";
import { applySkillTagState, loadSkillTagState } from "../skill-tags";
import type { GetResult } from "../utils/types";

import { stripControlBytes } from "../utils/control-chars";
import { error, enrichWithHealth } from "./shared";
import type { ParsedArgs } from "../cli";
import {
  cmdInspectPath,
  isInspectPathArg,
  isInspectPathFallback,
} from "./inspect-path";

function printInspectHelp() {
  console.log(`${ansi.bold("Usage:")} asm inspect <skill-name|path> [options]

Show detailed information for a skill. The <skill-name> is the directory name.
Shows version, description, file count, and all provider installations.
Without --scope, includes library-only skills too.

${ansi.bold("Options:")}
  -s, --scope <s>    Search provider installations only: global, project, or both
  --json             Output as JSON object
  --no-color         Disable ANSI colors
  -V, --verbose      Show debug output

${ansi.bold("Examples:")}
  asm inspect code-review           ${ansi.dim("Show details for code-review")}
  asm inspect code-review --json    ${ansi.dim("Output as JSON")}
  asm inspect code-review -s global ${ansi.dim("Global installations only")}
  asm inspect ./my-skill            ${ansi.dim("A skill folder that is not installed")}

${ansi.bold("Name or path:")}
  The argument is a path when it contains "/" (./x, ../x, /abs/x, skills/x)
  or is "." or "..". A name starting with "." (.x) is a path only when ./.x
  is a folder whose SKILL.md is a readable file inside it (a SKILL.md that
  is a link counts only when its final target is inside the folder);
  otherwise it is the installed skill .x, and if no skill .x is installed
  but ./.x exists, the path error is shown.
  Anything else is an installed skill name, even when a folder of that name
  exists here (use ./name for the folder). A path must be a folder holding a
  SKILL.md. It is read like asm eval reads it: nothing outside the folder is
  opened. Installation fields (tool, scope, location) show "not installed"
  (empty, or null for scope, in --json). --scope applies to names only;
  --machine prints the v1 envelope for a path.`);
}

export async function cmdInspect(args: ParsedArgs) {
  if (args.flags.help) {
    printInspectHelp();
    return;
  }

  const skillName = args.subcommand;
  if (!skillName) {
    error("Missing required argument: <skill-name>");
    console.error(`Run "asm inspect --help" for usage.`);
    process.exit(2);
  }

  if (isInspectPathArg(skillName)) {
    await cmdInspectPath(args, skillName);
    return;
  }

  const config = await loadConfig();
  const allSkills = await scanAllSkills(config, args.flags.scope);
  const scannedMatches = allSkills.filter((s) => s.dirName === skillName);
  let matches = scannedMatches;
  let textMatches = matches;

  if (!args.flags.scopeExplicit) {
    // The library is a fallback, not a dependency: a scanned match must work
    // even when the lock is unreadable, and `--json` never uses a library row
    // when a provider installation matched, so it never reads the lock at all.
    const needsLibrary = scannedMatches.length === 0 || !args.flags.json;
    if (needsLibrary) {
      try {
        const library = await loadLibrarySkills();
        const libraryMatch = library.find((s) => s.dirName === skillName);
        if (scannedMatches.length === 0) {
          const { libraryOnly } = partitionLibrarySkills(
            library,
            new Set(allSkills.map((s) => s.realPath)),
          );
          matches = libraryOnly.filter((s) => s.dirName === skillName);
          textMatches = matches;
        } else if (libraryMatch) {
          // The library copy supplies text context without changing scanned JSON.
          textMatches = [...scannedMatches, libraryMatch];
        }
      } catch (err) {
        if (scannedMatches.length === 0) {
          // A dot-named argument may still be a folder in cwd: the path
          // fallback (#832) outranks a library we could not read.
          if (isInspectPathFallback(skillName)) {
            await cmdInspectPath(args, skillName);
            return;
          }
          // Library-only fallback: a broken lock means the skill cannot be
          // resolved, so say so instead of reporting a misleading "not found".
          const message = err instanceof Error ? err.message : String(err);
          error(`Cannot read the library: ${message}`);
          console.error(
            ansi.dim(
              `Skill "${stripControlBytes(skillName)}" is not installed in any provider. Fix the library lock or run ${ansi.bold("asm library list")}.`,
            ),
          );
          process.exit(1);
        }
        // Text output for an installed skill only loses the Library section.
        // Stderr stays clean: the installation itself is fine.
      }
    }
  }

  if (matches.length === 0) {
    if (isInspectPathFallback(skillName)) {
      await cmdInspectPath(args, skillName);
      return;
    }
    error(`Skill "${skillName}" not found.`);
    console.error(
      ansi.dim(
        `Try ${ansi.bold("asm list")}${args.flags.scopeExplicit ? "" : ` or ${ansi.bold("asm library list")}`} to see all skills or ${ansi.bold(`asm search "${stripControlBytes(skillName)}"`)} to search.`,
      ),
    );
    process.exit(1);
  }

  // The library row only ever adds text context (#769): `--json` is the
  // scanned match set, text is the scanned rows plus the library twin.
  const outputMatches = args.flags.json ? matches : textMatches;
  await enrichWithHealth(outputMatches);
  applySkillTagState(outputMatches, await loadSkillTagState());

  console.log(
    args.flags.json
      ? formatJSON(
          outputMatches.length === 1 ? outputMatches[0] : outputMatches,
        )
      : await formatSkillInspect(outputMatches),
  );
}

// ─── Get: zero-residency reference tier (issue #422) ────────────────────────
//
// `asm get` is deliberately the install path minus the write: it resolves a
// skill through the same ladder `asm install` uses, prints the SKILL.md body
// to stdout, and touches no provider directory and no library. The body is
// paid for once, at the point of use, instead of sitting resident in every
// system prompt.

/** Resolution outcome plus the cleanup hook for any temp clone it created. */
export interface GetResolution {
  result: GetResult;
  cleanup: (() => Promise<void>) | null;
  /** Directory the body was read from — still on disk until `cleanup` runs. */
  dir: string;
  /** The temp clone root for a remote source: the audit's boundary (#791). */
  boundary?: string;
  /** GitHub coordinates, when the body came from a remote source. */
  owner?: string;
  repo?: string;
}

/** A name that resolves to more than one skill — never guessed, always listed. */
export class AmbiguousGetError extends Error {
  candidates: string[];
  constructor(message: string, candidates: string[]) {
    super(message);
    this.name = "AmbiguousGetError";
    this.candidates = candidates;
  }
}

/** Human-readable risk label, matching the `asm install` preview wording. */
