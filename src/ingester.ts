import { writeFile, mkdir, unlink, readFile, readdir } from "fs/promises";
import { join } from "path";
import {
  parseSource,
  discoverSkills,
  cloneToTemp,
  cleanupTemp,
  checkGitAvailable,
  assertNoParentSegments,
} from "./installer";
import { getIndexDir } from "./config";
import { loadAllIndices } from "./skill-index";
import { debug } from "./logger";
import { dedupeSkillsByName } from "./skill-dedupe";
import { verifySkill } from "./verifier";
import {
  discoverExplicitRepoBundles,
  inferRepoBundles,
  mergeRepoBundles,
} from "./repo-bundles";
import { estimateTokenCount } from "./utils/token-count";
import { readDeprecation } from "./utils/frontmatter";
import { errorMessage } from "./utils/errors";
import {
  evaluateSkillContent,
  findInheritedLicenseFile,
  runWithConcurrency,
} from "./evaluator";
import { readSkillMd } from "./evaluator-files";
import { getEvalProviders } from "./eval/builtins";
import { runProvider } from "./eval/runner";
import { sortProviderReports, toSkillEvalSummary } from "./eval/summary";
import type {
  RepoIndex,
  IndexedSkill,
  ParsedSource,
  SkillEvalSummary,
} from "./utils/types";

export interface IngestResult {
  success: boolean;
  repoIndex: RepoIndex | null;
  error?: string;
  /**
   * Set only when `excludeSkills` was non-empty: which requested names matched
   * a discovered skill and were left out, and which matched nothing (#837).
   */
  exclusions?: { excluded: string[]; unmatched: string[] };
}

const INGEST_SKILL_CONCURRENCY = 8;

export async function ensureIndexDir(): Promise<string> {
  const indexDir = getIndexDir();
  await mkdir(indexDir, { recursive: true });
  return indexDir;
}

export function buildSkillInstallUrl(
  source: ParsedSource,
  relPath: string,
): string {
  return `github:${source.owner}/${source.repo}${source.ref ? `#${source.ref}` : ""}${relPath ? `:${relPath}` : ""}`;
}

export interface IngestOptions {
  /** Skill names to leave out of the index (curated-index `excludeSkills`). */
  excludeSkills?: string[];
}

export async function ingestRepo(
  sourceInput: string,
  options: IngestOptions = {},
): Promise<IngestResult> {
  // A missing git (none on an absolute PATH entry, #894) is a reported
  // failure like a bad source, not a fatal error with a stack trace.
  try {
    await checkGitAvailable();
  } catch (err) {
    return { success: false, repoIndex: null, error: errorMessage(err) };
  }

  let source: ParsedSource;
  try {
    source = parseSource(sourceInput);
  } catch (err) {
    return { success: false, repoIndex: null, error: errorMessage(err) };
  }

  if (source.isLocal) {
    return {
      success: false,
      repoIndex: null,
      error:
        "Local paths are not supported for indexing. Use a GitHub source instead.",
    };
  }

  try {
    assertNoParentSegments(source, sourceInput);
  } catch (err) {
    return { success: false, repoIndex: null, error: errorMessage(err) };
  }

  debug(`ingester: cloning ${source.owner}/${source.repo}`);

  let tempDir: string | null = null;
  try {
    tempDir = await cloneToTemp(source);
    debug(`ingester: discovering skills in ${tempDir}`);

    const discovered = await discoverSkills(tempDir);
    debug(`ingester: found ${discovered.length} skills`);

    // Dedupe by directory priority before verification. Issue #265: a
    // higher-priority entry wins even if it would later fail verifySkill —
    // priority is the canonical signal of "the maintainer's intended copy."
    const { kept, decisions } = dedupeSkillsByName(discovered);
    for (const decision of decisions) {
      const droppedPaths = decision.dropped.map((d) => d.relPath).join(", ");
      debug(
        `ingester: dedupe "${decision.name}": kept ${decision.kept.relPath} (${decision.reason}); dropped ${droppedPaths}`,
      );
    }
    if (decisions.length > 0) {
      debug(
        `ingester: deduped ${discovered.length} -> ${kept.length} skills (${decisions.length} name collision${decisions.length === 1 ? "" : "s"})`,
      );
    }

    // Exclude before bundle inference so excluded skills never reach a bundle.
    const excluded = new Set(options.excludeSkills ?? []);
    const deduped = kept.filter((skill) => !excluded.has(skill.name));
    if (deduped.length < kept.length) {
      debug(
        `ingester: excluded ${kept.length - deduped.length} skill(s): ${[...excluded].join(", ")}`,
      );
    }
    let exclusions: IngestResult["exclusions"];
    if (excluded.size > 0) {
      const keptNames = new Set(kept.map((skill) => skill.name));
      exclusions = { excluded: [], unmatched: [] };
      for (const name of excluded) {
        (keptNames.has(name) ? exclusions.excluded : exclusions.unmatched).push(
          name,
        );
      }
    }

    const skillRoot = tempDir;
    const skills = await runWithConcurrency(
      deduped,
      INGEST_SKILL_CONCURRENCY,
      async (skill): Promise<IndexedSkill> => {
        // Read SKILL.md content for verification
        const skillMdPath = join(skillRoot, skill.relPath, "SKILL.md");
        let skillMdContent = "";
        try {
          skillMdContent = await readFile(skillMdPath, "utf-8");
        } catch {
          // If we can't read SKILL.md, the skill won't pass verification
          debug(`ingester: could not read SKILL.md at ${skillMdPath}`);
        }

        const verification = verifySkill(skill, skillMdContent);
        if (!verification.verified) {
          debug(
            `ingester: ${skill.name} not verified: ${verification.reasons.join(", ")}`,
          );
        }

        // Token count: prefer the value populated during discovery; recompute
        // here as a safe fallback when discovery did not set it (e.g., older
        // discovery code paths in tests).
        const tokenCount =
          typeof skill.tokenCount === "number"
            ? skill.tokenCount
            : skillMdContent
              ? estimateTokenCount(skillMdContent)
              : undefined;

        // Eval summary — captured at index time so the website + TUI + CLI
        // inspect surfaces can show "what would I be installing" before the
        // user runs `asm install`. We intentionally drop findings/suggestions
        // from the catalog payload to keep catalog.json small.
        let evalSummary: SkillEvalSummary | undefined;
        let evalSummaries: IndexedSkill["evalSummaries"] | undefined;
        if (skillMdContent) {
          const skillDir = join(skillRoot, skill.relPath);
          let rootEntries: string[] | undefined;
          try {
            rootEntries = await readdir(skillDir);
          } catch {
            rootEntries = undefined;
          }

          try {
            // Read SKILL.md the way `asm eval` does: a SKILL.md that links
            // outside the skill folder throws here and gets no eval (#842).
            const evalContent = await readSkillMd(skillMdPath);
            if (evalContent === null) throw new Error("SKILL.md unreadable");
            const report = await evaluateSkillContent({
              content: evalContent,
              // A label for the naming check; the files are read from
              // skillDir, never relative to the process cwd (#842).
              skillPath: skill.relPath || skill.name,
              skillDir,
              skillMdPath,
              rootEntries,
              // A skill without its own LICENSE inherits the clone root's (#771).
              inheritedLicenseFile: await findInheritedLicenseFile(skillDir),
              // Eval cases outside the skill folder stay inside the clone (#980).
              evalsWithin: skillRoot,
            });
            evalSummary = {
              overallScore: report.overallScore,
              grade: report.grade,
              categories: report.categories.map((c) => ({
                id: c.id,
                name: c.name,
                score: c.score,
                max: c.max,
              })),
              evaluatedAt: report.evaluatedAt,
              evaluatedVersion: skill.version || undefined,
            };
          } catch (err) {
            // Eval is best-effort during indexing — never fail the whole
            // ingest because one skill produced a malformed evaluator result.
            debug(`ingester: eval failed for ${skill.name}: ${err}`);
          }

          try {
            const ctx = {
              skillPath: join(skillRoot, skill.relPath),
              skillMdPath,
              evalsWithin: skillRoot,
            };
            const providerResults = await Promise.all(
              // Advisory providers only report: they never reach the
              // committed index (#901).
              sortProviderReports(
                getEvalProviders().filter((provider) => !provider.advisory),
              ).map(async (provider) => {
                const applicable = await provider.applicable(ctx, {});
                if (!applicable.ok) return null;
                return runProvider(provider, ctx);
              }),
            );
            const summaries = providerResults
              .filter(
                (result): result is NonNullable<typeof result> =>
                  result !== null,
              )
              .map((result) =>
                toSkillEvalSummary(result, skill.version || undefined),
              );
            if (summaries.length > 0) {
              evalSummaries = Object.fromEntries(
                summaries
                  .filter((summary) => summary.providerId)
                  .map((summary) => [summary.providerId!, summary]),
              );
            }
          } catch (err) {
            debug(`ingester: provider eval failed for ${skill.name}: ${err}`);
          }
        }

        return {
          name: skill.name,
          description: skill.description,
          version: skill.version,
          license: skill.license,
          creator: skill.creator,
          compatibility: skill.compatibility,
          allowedTools: skill.allowedTools,
          tags: skill.tags,
          dependencies: skill.dependencies,
          modelInvocable: skill.modelInvocable !== false,
          userInvocable: skill.userInvocable !== false,
          installUrl: buildSkillInstallUrl(source, skill.relPath),
          relPath: skill.relPath,
          verified: verification.verified,
          // Absent unless the author deprecated the skill (#907).
          ...readDeprecation(skill),
          tokenCount,
          evalSummary,
          evalSummaries,
        };
      },
    );

    const repoIndex: RepoIndex = {
      repoUrl: source.cloneUrl,
      owner: source.owner,
      repo: source.repo,
      updatedAt: new Date().toISOString(),
      skillCount: skills.length,
      skills,
    };

    repoIndex.bundles = mergeRepoBundles([
      ...(await discoverExplicitRepoBundles(tempDir, repoIndex)),
      ...inferRepoBundles(repoIndex),
    ]);

    const indexDir = await ensureIndexDir();
    const outputFile = join(indexDir, `${source.owner}_${source.repo}.json`);
    await writeFile(
      outputFile,
      JSON.stringify(repoIndex, null, 2) + "\n",
      "utf-8",
    );
    debug(`ingester: wrote index to ${outputFile}`);

    return exclusions
      ? { success: true, repoIndex, exclusions }
      : { success: true, repoIndex };
  } catch (err) {
    return { success: false, repoIndex: null, error: errorMessage(err) };
  } finally {
    if (tempDir) {
      await cleanupTemp(tempDir);
    }
  }
}

export async function listIndexedRepos(): Promise<
  Array<{
    owner: string;
    repo: string;
    skillCount: number;
    updatedAt: string;
  }>
> {
  const indices = await loadAllIndices();
  return indices
    .map((index) => ({
      owner: index.owner,
      repo: index.repo,
      skillCount: index.skillCount,
      updatedAt: index.updatedAt,
    }))
    .sort((a, b) => b.skillCount - a.skillCount);
}

export async function removeRepoIndex(
  owner: string,
  repo: string,
): Promise<boolean> {
  const indexDir = getIndexDir();
  const filePath = join(indexDir, `${owner}_${repo}.json`);

  try {
    await unlink(filePath);
    return true;
  } catch {
    return false;
  }
}
