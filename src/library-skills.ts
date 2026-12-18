/**
 * Library skills as SkillInfo — the shared loader behind library tag coverage.
 *
 * `scanAllSkills` only walks provider directories (see src/scanner.ts), so a
 * skill that lives solely in the ASM library (`<config>/library/skills`) is
 * invisible to `asm list`, `asm tag add`, and every tag aggregation. This
 * module reads the library lock file and each library copy's SKILL.md and
 * returns them as `SkillInfo` rows so those commands can treat library
 * skills exactly like installed ones.
 *
 * Deliberately not built on `buildGhostSkills` (src/ghost-skills.ts):
 *  - ghosts carry no tags — the whole point of this loader is tags;
 *  - ghosts return `[]` for scope "both", which is the default scope;
 *  - ghosts are a TUI display concept ("skill exists but is not installed"),
 *    not a data source for tag accounting.
 *
 * Keying: the tag state is keyed by `realPath` (see `skillTagKey`), and an
 * *activated* library skill is symlinked into the provider directory, so its
 * scanned `realPath` resolves to the same canonical directory as the library
 * copy. Both rows therefore share one tag record — an activated library skill
 * and its library copy are one skill, not two.
 *
 * Read-only callers (`asm tag add/remove/list`, `asm library list`) get the
 * lock rows from {@link listLibrarySkillsForScan} and pass them here, so the
 * lock is read once and no read path ever writes a `.bak` (#767).
 */
import { join } from "path";
import { getLibrarySkillsDir } from "./config";
import {
  canonicalContainedLibraryPath,
  listLibrarySkillsForScan,
  type LibrarySkillInfo,
} from "./library-core";
import { readSkillMd, SkillMdOutsideLinkError } from "./evaluator-files";
import { cacheSkillMdContent, skillMdOutsideWarning } from "./scanner";
import {
  parseFrontmatter,
  resolveAllowedTools,
  resolveCreator,
  resolveModelInvocable,
  resolveSkillDependencies,
  resolveTags,
  resolveUserInvocable,
} from "./utils/frontmatter";
import { estimateTokenCount } from "./utils/token-count";
import type { SkillInfo, SkillWarning } from "./utils/types";

/**
 * A skill that exists in the ASM library.
 *
 * `path` is the library directory as recorded in the lock file; `realPath`
 * carries the canonical (symlink-resolved) directory so library rows can be
 * keyed with `skillTagKey` and grouped with installed rows by that directory.
 */
export type LibrarySkill = SkillInfo;

/**
 * Re-exported for the scan-side callers that pair it with
 * {@link loadLibrarySkills}: read the lock rows once, then load from them.
 */
export { listLibrarySkillsForScan };
export type { LibrarySkillInfo };

/** The `SkillInfo` fields a library copy's SKILL.md contributes. */
type SkillMdFields = Pick<
  SkillInfo,
  | "name"
  | "version"
  | "description"
  | "creator"
  | "license"
  | "compatibility"
  | "allowedTools"
  | "tags"
  | "dependencies"
  | "modelInvocable"
  | "userInvocable"
  | "effort"
>;

/**
 * Load every library skill that still exists on disk.
 *
 * With `entries` (the rows {@link listLibrarySkillsForScan} returned) the
 * lock file is not read again — the scan-side caller already read it once.
 * Without it the lock is read here, so the legacy call sites keep working.
 *
 * Safe by construction, for lock rows and caller-supplied rows alike:
 *  - `missing` rows are skipped (there is no SKILL.md to read and nothing to
 *    tag);
 *  - the recorded `libraryPath` is resolved once by
 *    `canonicalContainedLibraryPath`, which is both the containment check and
 *    the real directory the read is anchored on: resolving it again after a
 *    separate check would reopen the check-then-use gap (#767). A row whose
 *    path does not resolve inside `getLibrarySkillsDir()` is skipped;
 *  - SKILL.md is read only through `readSkillMd`, which refuses (without
 *    opening) a link that leaves the skill folder, refuses a non-regular file
 *    (a FIFO cannot block the reader), and bounds the read like the scanner;
 *  - an unreadable or non-regular SKILL.md keeps the row on lock metadata
 *    with blank display fields, as before; a refused outside link keeps the
 *    row with a `skill-md-outside-folder` warning, never its content.
 *
 * Content that *was* read safely is cached (`_skillMdContent`, `tokenCount`)
 * exactly as the scanner does, so downstream readers such as the health check
 * reuse it instead of re-opening the file (#769). That includes a SKILL.md
 * whose frontmatter the parser rejects: the readable text is still cached, so
 * health can report the real `invalid-yaml` warning. Anything else (absent,
 * refused, unreadable, non-regular) is left uncached; `checkHealth` knows
 * library rows are never raw-opened, so a FIFO cannot block a later check.
 * Rows stay in the lock's name order.
 *
 * `fileCount` is deliberately left unset: a full directory walk per library
 * skill would be paid by every `tag add`/`tag list`, which never displays one.
 * A caller that renders a library row counts from `realPath` — the canonical
 * directory resolved here — rather than from `path`, which is the lock's
 * retargetable alias.
 */
export async function loadLibrarySkills(
  entries?: LibrarySkillInfo[],
): Promise<LibrarySkill[]> {
  const lockEntries = entries ?? (await listLibrarySkillsForScan());
  const present = lockEntries.filter((entry) => !entry.missing);
  const skillsDir = getLibrarySkillsDir();

  const skills: LibrarySkill[] = [];
  for (const entry of present) {
    // One resolution for both the check and the read below: `canonicalPath`
    // is the validated real directory, never the lock's retargetable alias.
    const canonicalPath = await canonicalContainedLibraryPath(
      skillsDir,
      entry.libraryPath,
    );
    if (canonicalPath === null) {
      // Out-of-library, gone, or unreadable: never listed as a loaded skill.
      continue;
    }

    const shownSkillMd = join(entry.libraryPath, "SKILL.md");
    // The scan reader only guarantees `name` and `libraryPath`, so a
    // hand-edited or third-party row can carry a missing or non-string
    // `version`. `SkillInfo.version` is a string that sorting, formatting and
    // the health check all consume, so a malformed value falls back to the
    // scanner's own no-frontmatter default instead of leaking `undefined`
    // (which would sort and print as "undefined").
    const lockVersion =
      typeof entry.version === "string" && entry.version.trim() !== ""
        ? entry.version
        : "0.0.0";
    let content: string | null = null;
    let fields: SkillMdFields | null = null;
    let version = lockVersion;
    let outsideLink: SkillWarning[] | undefined;
    try {
      content = await readSkillMd(join(canonicalPath, "SKILL.md"), {
        root: canonicalPath,
        shownAs: shownSkillMd,
      });
    } catch (err) {
      if (err instanceof SkillMdOutsideLinkError) {
        // Listed under its folder name with the reason, never content:
        // mirrors the installed-scan row for the same link (#795).
        outsideLink = [skillMdOutsideWarning(err.link)];
      }
      // Any other error (moved folder, not a regular file, unreadable): keep
      // the row on lock metadata, blank display fields, and leave the content
      // uncached. `checkHealth` never raw-opens a library marker, so an
      // uncacheable one stays unread instead of blocking on a FIFO.
    }

    if (content !== null && content !== "") {
      try {
        // One parse: the field resolvers below are the scanner's own, so the
        // values match a scanned row without reading the frontmatter twice.
        const fm = parseFrontmatter(content);
        version = fm["metadata.version"] || fm.version || lockVersion;
        fields = {
          name: fm.name || entry.name,
          version,
          description: (fm.description || "").replace(/\s*\n\s*/g, " ").trim(),
          creator: resolveCreator(fm),
          license: (fm.license || "").trim(),
          compatibility: (fm.compatibility || "").trim(),
          allowedTools: resolveAllowedTools(fm),
          tags: resolveTags(fm),
          dependencies: resolveSkillDependencies(fm),
          modelInvocable: resolveModelInvocable(fm),
          userInvocable: resolveUserInvocable(fm),
          effort: fm.effort || fm["metadata.effort"] || undefined,
        };
      } catch {
        // Metadata the parser rejects (`invalid dependencies` and friends):
        // keep the row on lock metadata, exactly as the legacy loader did by
        // catching the parse, but keep the readable content cached so the
        // health check can report the real YAML problem (#769).
        fields = null;
        version = lockVersion;
      }
    }

    const metadata: SkillMdFields = fields ?? {
      name: entry.name,
      version,
      description: "",
      creator: "",
      license: "",
      compatibility: "",
      allowedTools: [],
      tags: [],
      dependencies: [],
      modelInvocable: true,
      userInvocable: true,
    };

    const skill: LibrarySkill = {
      ...metadata,
      version,
      dirName: entry.dirName,
      path: entry.libraryPath,
      originalPath: entry.libraryPath,
      location: "library",
      scope: "global",
      provider: "library",
      providerLabel: "Library",
      isSymlink: false,
      symlinkTarget: null,
      // The canonical directory is the tag key, so an activated copy of this
      // skill (symlinked into a provider) collapses onto one record.
      realPath: canonicalPath,
    };
    if (outsideLink) {
      skill.warnings = outsideLink;
    } else if (content !== null) {
      skill.tokenCount = estimateTokenCount(content);
      cacheSkillMdContent(skill, content);
    }
    skills.push(skill);
  }

  return skills;
}

/**
 * Split library skills into the ones a scan already covers and the rest.
 *
 * A library skill that is activated into a provider is visible to
 * `scanAllSkills` under the same canonical path, so it must not be counted
 * twice. `coveredPaths` holds the `realPath` of every already-scanned skill.
 */
export function partitionLibrarySkills(
  library: LibrarySkill[],
  coveredPaths: Set<string>,
): { libraryOnly: LibrarySkill[]; alreadyScanned: LibrarySkill[] } {
  const libraryOnly: LibrarySkill[] = [];
  const alreadyScanned: LibrarySkill[] = [];
  for (const skill of library) {
    if (coveredPaths.has(skill.realPath)) alreadyScanned.push(skill);
    else libraryOnly.push(skill);
  }
  return { libraryOnly, alreadyScanned };
}
