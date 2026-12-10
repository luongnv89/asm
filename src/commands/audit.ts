import { loadConfig, getLibrarySkillsDir } from "../config";
import { scanAllSkills, scanDanglingLinks } from "../scanner";
import { realpath as fsRealpath, stat as fsStat } from "fs/promises";
import { basename, dirname, join, relative, resolve } from "path";
import {
  buildRemovalPlan,
  executeRemoval,
  findRemovalRefusals,
} from "../uninstaller";
import { formatJSON, ansi, shortenPath } from "../formatter";
import {
  parseSource,
  parseLocalSource,
  isLocalPath,
  assertNoParentSegments,
  assertPathInsideRoot,
  checkGitAvailable,
  cloneToTemp,
  cleanupTemp,
  resolveSubpath,
} from "../installer";
import { resolveEvalInput } from "../evaluator-batch";
import { externalLink, isPathInside, readBoundedTextFile } from "../utils/fs";
import { parseFrontmatter } from "../utils/frontmatter";
import type { SecurityAuditReport, SkillInfo } from "../utils/types";
import { computeResidencyAudit, formatResidencyReport } from "../residency";
import {
  detectDuplicates,
  sortInstancesForKeep,
  skillContentFingerprint,
  ensureSkillMdContent,
  formatAuditReport,
  formatAuditReportJSON,
} from "../auditor";
import {
  auditSkillSecurity,
  formatSecurityReport,
  formatSecurityReportJSON,
} from "../security-auditor";
import {
  formatMachineOutput,
  formatMachineError,
  ErrorCodes,
} from "../utils/machine";
import {
  detectSemanticOverlaps,
  formatOverlapReport,
  formatOverlapReportJSON,
} from "../installed-overlap";
import { errorMessage } from "../utils/errors";

import { formatAuditMachineData, error } from "./shared";
import type { ParsedArgs } from "../cli";
import { stringifyForOutput, stripControlBytes } from "../utils/control-chars";

function printAuditHelp() {
  console.log(`${ansi.bold("Usage:")} asm audit [subcommand] [options]

Detect duplicate skills or run security audits on installed, local, or remote skills.

${ansi.bold("Subcommands:")}
  duplicates             Find duplicate skills (default)
  overlap                Find installed skills that do the same job under different names
  security <name|path|source>
                         Run security audit on an installed skill, a local
                         skill or collection folder, or a GitHub source
  residency              Rank installed skills that do not earn their resident context

${ansi.bold("Security target resolution:")}
  github:… or https://github.com/…  GitHub source, cloned to a temp dir
  ./x, ../x, /abs/x, ~/x            Local folder, read without installing or
                                    running it. A folder with no SKILL.md is
                                    a collection: each child skill is audited
  a/b (has / or \\) that exists      Local folder, as above
  anything else                     Installed skill name (honours --scope);
                                    a bare name never means a local folder

  Every security audit (local folder, installed name, --all, GitHub source)
  never opens, reads or walks anything outside the skill folder; for a
  GitHub source the boundary is the temporary checkout. A symlink in it
  that points outside, dangles or loops is a critical finding that was NOT
  read; because the content was not read, it raises the verdict to
  WARNING, not DANGEROUS. Review those targets by hand. A target that is
  itself a symlink (a linked install, e.g. "asm link") is followed and its
  real path is shown. Finding installed skills (as "asm list" does) never
  reads a SKILL.md that links outside its folder: such a skill is listed
  under its folder name with a warning.

${ansi.bold("Options:")}
  --json             Output as JSON
  --machine          Output in stable machine-readable v1 envelope format
  -y, --yes          Auto-remove duplicates, keeping one instance per group
  -f, --force        With -y: remove even diverged (content-differing) copies
  -s, --scope <s>    Filter: global, project, or both (default: both)
  --no-color         Disable ANSI colors
  -V, --verbose      Show debug output

${ansi.bold("Examples:")}
  asm audit                                    ${ansi.dim("Find duplicates")}
  asm audit -y                                 ${ansi.dim("Auto-remove duplicates")}
  asm audit --json                             ${ansi.dim("Output as JSON")}
  asm audit overlap                            ${ansi.dim("Find same-job skills under different names")}
  asm audit overlap --json                     ${ansi.dim("Overlap report as JSON")}
  asm audit residency                          ${ansi.dim("Rank demotion candidates")}
  asm audit residency --json                   ${ansi.dim("Residency report as JSON")}
  asm audit security code-review               ${ansi.dim("Audit an installed skill")}
  asm audit security ./my-skill                ${ansi.dim("Audit a local skill folder before installing")}
  asm audit security ./skills/                 ${ansi.dim("Audit every skill in a local collection")}
  asm audit security github:user/repo          ${ansi.dim("Audit a remote skill before installing")}
  asm audit security --all                     ${ansi.dim("Audit all installed skills")}
  asm audit security code-review --json        ${ansi.dim("Output audit as JSON")}
  asm audit security code-review --machine     ${ansi.dim("Machine-readable v1 envelope output")}
  asm audit security https://github.com/user/skills/tree/main/skills/agent-config
                                               ${ansi.dim("Audit a skill from a subfolder URL")}`);
}

export async function cmdAudit(args: ParsedArgs) {
  if (args.flags.help) {
    printAuditHelp();
    return;
  }

  const startTime = performance.now();
  const sub = args.subcommand ?? "duplicates";

  if (sub === "security") {
    await cmdAuditSecurity(args, startTime);
    return;
  }

  if (sub === "residency") {
    await cmdAuditResidency(args, startTime);
    return;
  }

  if (sub === "overlap") {
    await cmdAuditOverlap(args, startTime);
    return;
  }

  if (sub !== "duplicates") {
    error(
      `Unknown audit subcommand: "${sub}". Use: duplicates, overlap, security, residency`,
    );
    process.exit(2);
  }

  const config = await loadConfig();
  // Always scan all providers regardless of --scope
  const [allSkills, danglingLinks] = await Promise.all([
    scanAllSkills(config, "both"),
    scanDanglingLinks(config, "both"),
  ]);
  // Fingerprinting (#562) needs SKILL.md content; the scanner usually caches
  // it, but reconstructed rows (e.g. disabled skills) may lack it.
  await Promise.all(allSkills.map(ensureSkillMdContent));
  const report = detectDuplicates(allSkills);
  if (danglingLinks.length > 0) {
    report.danglingLinks = danglingLinks;
  }

  if (args.flags.machine) {
    const data = {
      duplicate_groups: report.duplicateGroups.map((g) => ({
        name: g.key,
        reason: g.reason,
        ...(g.contentClass ? { contentClass: g.contentClass } : {}),
        count: g.instances.length,
        instances: g.instances.map((i) => ({
          path: i.path,
          scope: i.scope,
          provider: i.provider,
        })),
      })),
      total_duplicates: report.duplicateGroups.length,
      totalDuplicateInstances: report.totalDuplicateInstances,
      ...(danglingLinks.length > 0
        ? {
            dangling_links: danglingLinks.map((d) => ({
              name: d.dirName,
              path: d.path,
              scope: d.scope,
              provider: d.provider,
              target: d.symlinkTarget,
            })),
          }
        : {}),
    };
    console.log(formatMachineOutput("audit duplicates", data, startTime));
    return;
  }

  if (args.flags.json) {
    console.log(formatAuditReportJSON(report));
    return;
  }

  console.log(formatAuditReport(report));

  if (args.flags.yes && report.duplicateGroups.length > 0) {
    // Auto-remove all but the first (recommended keep) instance per group.
    // Safety guard (#563): an instance is only removed when its content
    // fingerprint matches the kept copy; diverged or unverifiable copies
    // are skipped unless --force is given.
    console.error(ansi.bold("\nAuto-removing duplicates..."));
    let removed = 0;
    let skipped = 0;
    // A copy reached through a link is never removed, --force or not (#1021).
    let refused = 0;
    for (const group of report.duplicateGroups) {
      const sorted = sortInstancesForKeep(group.instances);
      const kept = sorted[0];
      const keptFingerprint = skillContentFingerprint(kept);
      for (let i = 1; i < sorted.length; i++) {
        const skill = sorted[i];
        const fingerprint = skillContentFingerprint(skill);
        const identical =
          keptFingerprint !== null &&
          fingerprint !== null &&
          keptFingerprint === fingerprint;
        if (!identical && !args.flags.force) {
          skipped++;
          const why =
            keptFingerprint === null || fingerprint === null
              ? "contents could not be verified"
              : "contents differ from the kept copy";
          console.error(
            ansi.yellow(
              stripControlBytes(
                `  Skipping ${shortenPath(skill.path)} — ${why}. ` +
                  `Kept ${shortenPath(kept.path)}. ` +
                  `Re-run with --force to remove it anyway.`,
              ),
            ),
          );
          continue;
        }
        const plan = buildRemovalPlan(skill, config);
        const refusals = await findRemovalRefusals(plan);
        if (refusals.length > 0) {
          skipped++;
          refused++;
          for (const r of refusals)
            console.error(
              ansi.yellow(`  Skipping ${stripControlBytes(r.reason)}`),
            );
          continue;
        }
        const log = await executeRemoval(plan, kept.path);
        for (const entry of log) {
          console.error(stripControlBytes(entry));
        }
        removed++;
      }
    }
    if (skipped > 0) {
      const why =
        refused === skipped
          ? "reached through a link"
          : refused > 0
            ? "content differs, could not be verified, or reached through a link"
            : "content differs or could not be verified";
      console.error(
        ansi.yellow(
          `\n${skipped} duplicate cop${skipped === 1 ? "y" : "ies"} skipped (${why}).`,
        ),
      );
    }
    console.error(
      ansi.green(
        `\nDone. Removed ${removed} duplicate cop${removed === 1 ? "y" : "ies"}.`,
      ),
    );
    // A removal the user asked for that asm refused is not a success.
    if (refused > 0) process.exitCode = 1;
  }
}

/**
 * `asm audit residency` — rank installed skills that are not earning their
 * resident context and pair each with a command that actually works for how
 * it is installed (issue #423).
 *
 * Read-only by construction: this path never removes, deactivates, or
 * disables anything, and it deliberately ignores `--yes` — residency is a
 * user judgement, so demotion only ever happens when the user runs one of the
 * suggested commands themselves.
 */

export async function cmdAuditResidency(args: ParsedArgs, startTime: number) {
  const config = await loadConfig();
  const allSkills = await scanAllSkills(config, args.flags.scope);

  // Resolve the library's real path so symlinked HOMEs still match; a missing
  // library just means no instance qualifies for `asm deactivate`.
  let librarySkillsDir = getLibrarySkillsDir();
  try {
    librarySkillsDir = await fsRealpath(librarySkillsDir);
  } catch {
    // library not created yet — containment check simply never matches
  }

  const report = computeResidencyAudit(allSkills, { librarySkillsDir });

  if (args.flags.machine) {
    console.log(formatMachineOutput("audit residency", report, startTime));
    return;
  }

  if (args.flags.json) {
    console.log(formatJSON(report));
    return;
  }

  console.log(formatResidencyReport(report));
}

/**
 * `asm audit overlap` — surface installed skills that do substantially the
 * same job under different names (issue #566). The exact-match duplicate
 * check above only catches identical names; this compares name+description
 * with boilerplate down-weighted (offline token similarity) and ranks pairs,
 * flagging high-confidence overlaps. Read-only: it reports and never removes.
 */
export async function cmdAuditOverlap(args: ParsedArgs, startTime: number) {
  const config = await loadConfig();
  const allSkills = await scanAllSkills(config, "both");
  const report = detectSemanticOverlaps(allSkills);

  if (args.flags.machine) {
    const data = {
      compared_skills: report.comparedSkills,
      total_overlaps: report.pairs.length,
      high_confidence_overlaps: report.highConfidenceCount,
      pairs: report.pairs.map((p) => ({
        score: Number(p.score.toFixed(4)),
        high_confidence: p.highConfidence,
        reason: p.reason,
        a: {
          name: p.a.name,
          provider: p.a.provider,
          scope: p.a.scope,
          path: p.a.path,
        },
        b: {
          name: p.b.name,
          provider: p.b.provider,
          scope: p.b.scope,
          path: p.b.path,
        },
      })),
    };
    console.log(formatMachineOutput("audit overlap", data, startTime));
    return;
  }

  if (args.flags.json) {
    console.log(formatOverlapReportJSON(report));
    return;
  }

  console.log(formatOverlapReport(report));
}

export async function cmdAuditSecurity(args: ParsedArgs, startTime: number) {
  const target = args.positional[0];

  if (args.flags.all) {
    await cmdAuditSecurityAll(args, startTime);
  } else if (!target) {
    if (args.flags.machine) {
      console.log(
        formatMachineError(
          "audit security",
          ErrorCodes.INVALID_ARGUMENT,
          "Missing target. Provide a skill name, local folder, GitHub source, or use --all.",
          startTime,
        ),
      );
      process.exit(2);
    }
    error(
      "Missing target. Provide a skill name, local folder, GitHub source, or use --all.\nUsage: asm audit security <name|path|github:owner/repo> [--all]",
    );
    process.exit(2);
  } else if (
    target.startsWith("github:") ||
    target.startsWith("https://github.com/")
  ) {
    await cmdAuditSecuritySource(args, target, startTime);
  } else if (await isLocalAuditTarget(target)) {
    await cmdAuditSecurityLocal(args, target, startTime);
  } else {
    await cmdAuditSecurityInstalled(args, target, startTime);
  }
}

const ACCEPTED_SECURITY_TARGETS =
  'Accepted targets: an installed skill name (see "asm list"), a local skill or collection folder (./path, ../path, /abs/path, ~/path), or a GitHub source (github:owner/repo[#ref][:subpath] or https://github.com/owner/repo[/tree/<ref>/<sub>]).';

/**
 * A security target is a local path when it starts with `./`, `../`, `/`, `~`
 * (or is `.`, `..`, a drive path), or when it contains a path separator and
 * exists. Everything else is an installed-skill name, so a bare name never
 * resolves to a folder in the current directory (#779).
 */
export async function isLocalAuditTarget(target: string): Promise<boolean> {
  if (isLocalPath(target)) return true;
  if (!target.includes("/") && !target.includes("\\")) return false;
  try {
    await fsStat(resolve(target));
    return true;
  } catch {
    return false;
  }
}

/** `owner/repo`-shaped input that probably meant a GitHub source. */
const GITHUB_SHORTHAND_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/;

function printSecurityReports(
  args: ParsedArgs,
  reports: SecurityAuditReport[],
  startTime: number,
) {
  if (args.flags.machine) {
    console.log(
      formatMachineOutput(
        "audit security",
        formatAuditMachineData(reports),
        startTime,
      ),
    );
  } else if (args.flags.json) {
    console.log(stringifyForOutput(reports, null, 2));
  } else {
    for (const report of reports) {
      console.log(formatSecurityReport(report));
    }

    const verdictCounts = { safe: 0, caution: 0, warning: 0, dangerous: 0 };
    for (const r of reports) {
      verdictCounts[r.verdict]++;
    }
    console.log(ansi.bold("\n  Summary:"));
    if (verdictCounts.dangerous > 0)
      console.log(`    ${ansi.red(`${verdictCounts.dangerous} dangerous`)}`);
    if (verdictCounts.warning > 0)
      console.log(`    ${ansi.yellow(`${verdictCounts.warning} warning`)}`);
    if (verdictCounts.caution > 0)
      console.log(`    ${verdictCounts.caution} caution`);
    if (verdictCounts.safe > 0)
      console.log(`    ${ansi.green(`${verdictCounts.safe} safe`)}`);
    console.log("");
  }
}

function printSingleSecurityReport(
  args: ParsedArgs,
  report: SecurityAuditReport,
  startTime: number,
) {
  if (args.flags.machine) {
    console.log(
      formatMachineOutput(
        "audit security",
        formatAuditMachineData([report]),
        startTime,
      ),
    );
  } else if (args.flags.json) {
    console.log(formatSecurityReportJSON(report));
  } else {
    console.log(formatSecurityReport(report));
  }
}

function failSecurityTarget(
  args: ParsedArgs,
  message: string,
  startTime: number,
): never {
  if (args.flags.machine) {
    console.log(
      formatMachineError(
        "audit security",
        ErrorCodes.SKILL_NOT_FOUND,
        message,
        startTime,
      ),
    );
    process.exit(1);
  }
  error(message);
  process.exit(1);
}

/**
 * Frontmatter name, read with the bounded reader and only when SKILL.md
 * resolves inside `rootReal`; otherwise `fallback` (the folder name).
 */
async function localSkillName(
  skillDir: string,
  rootReal: string,
  fallback: string = basename(skillDir),
): Promise<string> {
  try {
    const mdReal = await fsRealpath(join(skillDir, "SKILL.md"));
    if (isPathInside(rootReal, mdReal)) {
      const content = await readBoundedTextFile(mdReal, undefined, rootReal);
      const name = content === null ? "" : parseFrontmatter(content).name;
      if (name) return name;
    }
  } catch {
    // unreadable SKILL.md — fall back to the folder name
  }
  return fallback;
}

/**
 * `asm audit security <path>` — audit a local skill folder, or every child
 * skill of a collection folder, without installing it (#779). Resolution of
 * single-vs-collection is `asm eval`'s (`resolveEvalInput`). The folder is only
 * read: nothing in it is installed or executed, and nothing outside it is
 * ever opened, read or walked. Symlinks that resolve outside the audited
 * folder, dangle, or loop are critical findings (verdict at least `warning`)
 * whose targets are not read. A collection child that is a symlink out of
 * the collection is reported under its link name the same way, unread. The
 * target the user named is itself followed when it is a symlink (or sits
 * under one), and the report records the real path as `resolvedPath`.
 */
export async function cmdAuditSecurityLocal(
  args: ParsedArgs,
  target: string,
  startTime: number,
) {
  const absPath = parseLocalSource(target).localPath ?? resolve(target);

  let skillDirs: string[];
  let isCollection: boolean;
  let rootReal: string;
  let givenRoot: string;
  try {
    const resolved = await resolveEvalInput(absPath);
    const mdPath = resolved.targets[0]?.skillMdPath;
    if (!resolved.isCollection && mdPath && basename(mdPath) !== "SKILL.md") {
      throw new Error(
        `Not a skill folder: ${absPath}. Pass a skill folder, its SKILL.md, or a collection folder.`,
      );
    }
    isCollection = resolved.isCollection;
    const auditRoot = isCollection ? absPath : dirname(mdPath!);
    givenRoot = resolve(auditRoot);
    rootReal = await fsRealpath(auditRoot);
    skillDirs = isCollection
      ? resolved.targets.map((t) => t.skillPath)
      : [rootReal];
  } catch (err) {
    failSecurityTarget(
      args,
      `${errorMessage(err)}\n${ACCEPTED_SECURITY_TARGETS}`,
      startTime,
    );
  }

  // The target the user named is followed even when it (or a parent) is a
  // symlink, but the report says so (#779).
  const linkedTarget = rootReal !== givenRoot;
  if (linkedTarget) {
    console.error(stripControlBytes(`Auditing ${target} -> ${rootReal}`));
  }

  if (isCollection) {
    console.error(
      `Auditing ${skillDirs.length} local skill${skillDirs.length > 1 ? "s" : ""} in ${stripControlBytes(shortenPath(rootReal))}...\n`,
    );
  }

  const reports: SecurityAuditReport[] = [];
  for (const dir of skillDirs) {
    let real: string;
    try {
      real = await fsRealpath(dir);
    } catch {
      // Gone since the collection was listed (#873): reported unread, as a
      // folder that vanishes mid-walk is, and the scan goes on.
      const name = basename(dir);
      console.error(
        isCollection
          ? `  Scanning ${ansi.bold(stripControlBytes(name))}...`
          : `Auditing local skill: ${ansi.bold(stripControlBytes(name))}...\n`,
      );
      reports.push(
        await auditSkillSecurity(dir, name, undefined, undefined, {
          readFiles: false,
          externalSymlinks: [externalLink(".", "", "dangling")],
        }),
      );
      continue;
    }
    // A collection child that is a symlink out of the collection is never
    // read: it is reported under its link name with the link as a finding.
    const outside = !isPathInside(rootReal, real);
    const name = outside ? basename(dir) : await localSkillName(real, real);
    console.error(
      isCollection
        ? `  Scanning ${ansi.bold(stripControlBytes(name))}...`
        : `Auditing local skill: ${ansi.bold(stripControlBytes(name))}...\n`,
    );
    reports.push(
      await auditSkillSecurity(
        outside ? dir : real,
        name,
        undefined,
        undefined,
        outside
          ? {
              readFiles: false,
              externalSymlinks: [
                externalLink(basename(dir), real, "directory"),
              ],
            }
          : {
              trackSymlinks: true,
              // `real` was checked just above: walk it, never re-resolve
              // it, so a child swapped since is not read (#831).
              anchored: true,
              ...(linkedTarget ? { resolvedPath: real } : {}),
            },
      ),
    );
  }

  if (isCollection) {
    printSecurityReports(args, reports, startTime);
  } else {
    printSingleSecurityReport(args, reports[0], startTime);
  }
}

/**
 * An installed skill's name for the audit (#791): the frontmatter name only
 * when SKILL.md resolves inside the skill's own folder, else its dir name.
 * The scanner's `skill.name` may come from a SKILL.md linked outside it.
 */
function installedSkillName(skill: SkillInfo): Promise<string> {
  return localSkillName(skill.realPath, skill.realPath, skill.dirName);
}

export interface SkillFolderAuditTarget {
  /** The skill folder to audit. */
  dir: string;
  /**
   * A wider folder the audit must not leave — the temp checkout of a remote
   * source. Without it the boundary is `dir`'s real path, and `dir` itself
   * is followed (and recorded as `resolvedPath`) when it is or sits under a
   * link, e.g. an `asm link` or library install.
   */
  boundary?: string;
  /** Report name; default: SKILL.md's name when it is inside the boundary. */
  name?: string;
  /** Name used when SKILL.md is not inside the boundary. */
  fallbackName: string;
  owner?: string;
  repo?: string;
}

/**
 * Confined security audit of one skill folder, shared by every command that
 * audits an installed, library, local or cloned skill (#779, #791): nothing
 * outside the boundary is opened, read, walked or printed. A symlink that
 * leaves it, dangles or loops is a critical finding (verdict at least
 * `warning`) whose target is never read; a `dir` that itself resolves
 * outside `boundary` is reported as such and nothing is read.
 */
export async function auditSkillFolder(
  t: SkillFolderAuditTarget,
): Promise<SecurityAuditReport> {
  const real = await fsRealpath(t.dir);
  if (t.boundary) {
    const rootReal = await fsRealpath(t.boundary);
    if (!isPathInside(rootReal, real)) {
      const label = relative(resolve(t.boundary), resolve(t.dir)) || ".";
      return auditSkillSecurity(
        t.dir,
        t.name ?? t.fallbackName,
        t.owner,
        t.repo,
        {
          readFiles: false,
          externalSymlinks: [externalLink(label, real, "directory")],
        },
      );
    }
    const name =
      t.name ?? (await localSkillName(real, rootReal, t.fallbackName));
    return auditSkillSecurity(t.dir, name, t.owner, t.repo, {
      trackSymlinks: true,
      boundary: t.boundary,
    });
  }
  const name = t.name ?? (await localSkillName(real, real, t.fallbackName));
  return auditSkillSecurity(real, name, t.owner, t.repo, {
    trackSymlinks: true,
    ...(real !== resolve(t.dir) ? { resolvedPath: real } : {}),
  });
}

/** An installed skill, audited inside its own folder (#791). */
function auditInstalledSkill(
  skill: SkillInfo,
  name: string,
): Promise<SecurityAuditReport> {
  return auditSkillFolder({
    dir: skill.path,
    name,
    fallbackName: skill.dirName,
  });
}

export async function cmdAuditSecurityAll(args: ParsedArgs, startTime: number) {
  const config = await loadConfig();
  const [allSkills, danglingLinks] = await Promise.all([
    scanAllSkills(config, args.flags.scope),
    scanDanglingLinks(config, args.flags.scope),
  ]);

  if (allSkills.length === 0 && danglingLinks.length === 0) {
    if (args.flags.machine) {
      console.log(formatMachineOutput("audit security", [], startTime));
    } else if (args.flags.json) {
      console.log("[]");
    } else {
      console.log("No skills found to audit.");
    }
    return;
  }

  // Deduplicate by realPath to avoid scanning the same skill multiple times
  const seen = new Set<string>();
  const uniqueSkills = allSkills.filter((s) => {
    if (seen.has(s.realPath)) return false;
    seen.add(s.realPath);
    return true;
  });

  const seenDangling = new Set<string>();
  const uniqueDangling = danglingLinks.filter((d) => {
    if (seenDangling.has(d.path)) return false;
    seenDangling.add(d.path);
    return true;
  });

  const totalCount = uniqueSkills.length + uniqueDangling.length;
  console.error(
    `Auditing ${totalCount} skill${totalCount > 1 ? "s" : ""}...\n`,
  );

  const reports = [];
  for (const skill of uniqueSkills) {
    const name = await installedSkillName(skill);
    console.error(`  Scanning ${ansi.bold(stripControlBytes(name))}...`);
    reports.push(await auditInstalledSkill(skill, name));
  }
  for (const link of uniqueDangling) {
    console.error(
      `  Scanning ${ansi.bold(stripControlBytes(link.dirName))} (dangling symlink)...`,
    );
    reports.push(
      await auditSkillSecurity(link.path, link.dirName, undefined, undefined, {
        readFiles: false,
        externalSymlinks: [
          externalLink(".", link.symlinkTarget ?? "", "dangling"),
        ],
      }),
    );
  }

  printSecurityReports(args, reports, startTime);
}

export async function cmdAuditSecuritySource(
  args: ParsedArgs,
  target: string,
  startTime: number,
) {
  let tempDir: string | null = null;
  try {
    let source = parseSource(target);

    if (source.isLocal) {
      throw new Error(
        "Local paths are not supported for remote security audits. Use: asm audit security <installed-skill-name>",
      );
    }

    assertNoParentSegments(source, target);

    await checkGitAvailable();

    // Resolve ref/subpath for subfolder URLs
    source = await resolveSubpath(source);
    console.error(`Cloning ${target} for audit...`);

    tempDir = await cloneToTemp(source, args.flags.transport);

    // Use subpath if available (from URL like /tree/main/skills/agent-config)
    const { join: joinPath } = await import("path");
    const auditDir = source.subpath
      ? joinPath(tempDir, source.subpath)
      : tempDir;
    try {
      assertPathInsideRoot(tempDir, auditDir, target);
    } catch (guardErr) {
      await cleanupTemp(tempDir);
      tempDir = null;
      throw guardErr;
    }

    // The temp checkout is the boundary (#791): nothing outside it is read,
    // not even SKILL.md. A subfolder that is itself a link out of the
    // checkout is reported unread under its own name.
    const notASkill = new Error(
      "Not a valid skill: SKILL.md not found in repository root",
    );
    const rootReal = await fsRealpath(tempDir);
    const auditReal = await fsRealpath(auditDir).catch(() => {
      throw notASkill;
    });
    const outside = !isPathInside(rootReal, auditReal);
    // stat only (metadata, never opened): validateSkill would read
    // SKILL.md through a link, and block on a FIFO.
    const mdStat = outside
      ? null
      : await fsStat(join(auditDir, "SKILL.md")).catch(() => null);
    if (!outside && !mdStat?.isFile()) throw notASkill;
    const report = await auditSkillFolder({
      dir: auditDir,
      boundary: tempDir,
      fallbackName: basename(auditDir),
      owner: source.owner,
      repo: source.repo,
    });

    if (args.flags.machine) {
      console.log(
        formatMachineOutput(
          "audit security",
          formatAuditMachineData([report]),
          startTime,
        ),
      );
    } else if (args.flags.json) {
      console.log(formatSecurityReportJSON(report));
    } else {
      console.log(formatSecurityReport(report));
    }
  } catch (err) {
    const message = errorMessage(err);
    if (args.flags.machine) {
      console.log(
        formatMachineError(
          "audit security",
          ErrorCodes.AUDIT_FAILED,
          message,
          startTime,
        ),
      );
      process.exit(1);
    }
    error(message);
    process.exit(1);
  } finally {
    if (tempDir) {
      await cleanupTemp(tempDir);
    }
  }
}

export async function cmdAuditSecurityInstalled(
  args: ParsedArgs,
  target: string,
  startTime: number,
) {
  const config = await loadConfig();
  const allSkills = await scanAllSkills(config, args.flags.scope);
  const matches = allSkills.filter((s) => s.dirName === target);

  if (matches.length === 0) {
    const dangling = (await scanDanglingLinks(config, args.flags.scope)).find(
      (d) => d.dirName === target,
    );
    if (dangling) {
      console.error(
        `Auditing installed skill: ${ansi.bold(stripControlBytes(dangling.dirName))} (dangling symlink)...\n`,
      );
      const report = await auditSkillSecurity(
        dangling.path,
        dangling.dirName,
        undefined,
        undefined,
        {
          readFiles: false,
          externalSymlinks: [
            externalLink(".", dangling.symlinkTarget ?? "", "dangling"),
          ],
        },
      );
      printSingleSecurityReport(args, report, startTime);
      return;
    }
    const hint = GITHUB_SHORTHAND_RE.test(target)
      ? ` Did you mean github:${target}?`
      : "";
    failSecurityTarget(
      args,
      `Skill "${target}" not found.${hint}\n${ACCEPTED_SECURITY_TARGETS}`,
      startTime,
    );
  }

  const skill = matches[0];

  if (skill.realPath !== skill.path) {
    console.error(
      stripControlBytes(`Auditing ${skill.path} -> ${skill.realPath}`),
    );
  }
  const name = await installedSkillName(skill);
  console.error(
    `Auditing installed skill: ${ansi.bold(stripControlBytes(name))}...\n`,
  );

  const report = await auditInstalledSkill(skill, name);

  printSingleSecurityReport(args, report, startTime);
}
