import {
  readdir,
  stat,
  lstat,
  readlink,
  readFile,
  realpath,
} from "fs/promises";
import type { Dirent } from "fs";
import { join, resolve, basename } from "path";
import { homedir } from "os";
import {
  parseFrontmatter,
  resolveVersion,
  resolveAllowedTools,
  resolveSkillDependencies,
  resolveCreator,
  resolveCompatibility,
  resolveDeprecation,
  resolveModelInvocable,
  resolveUserInvocable,
  resolveTags,
} from "./utils/frontmatter";
import { estimateTokenCount } from "./utils/token-count";
import { isPathInside } from "./utils/fs";
import { skillMdOutside, unreadLinkFinding } from "./evaluator-files";
import {
  legacyGlobalDir,
  legacyGlobalTemplate,
  resolveProviderPath,
} from "./config";
import { debug } from "./logger";
import { isSkillDocsFolder } from "./skill-docs-folder";
import type {
  SkillInfo,
  SkillWarning,
  Scope,
  SortBy,
  AppConfig,
  CodexPluginManifest,
  ExternalSymlink,
  DanglingSkillLink,
  ProviderConfig,
} from "./utils/types";

const PLUGIN_MARKETPLACES_DIR = join(
  homedir(),
  ".claude",
  "plugins",
  "marketplaces",
);

const CODEX_PLUGIN_CACHE_DIR = join(homedir(), ".codex", "plugins", "cache");
const CODEX_CONFIG_PATH = join(homedir(), ".codex", "config.toml");
const AGENTS_PLUGINS_MARKETPLACE_PATH = join(
  homedir(),
  ".agents",
  "plugins",
  "marketplace.json",
);

export interface ScanLocation {
  dir: string;
  location: string;
  scope: "global" | "project";
  providerName: string;
  providerLabel: string;
  /** Added to every skill found here (a legacy provider folder, #770). */
  warning?: SkillWarning;
  /**
   * The folder the agent does read. A skill here that is the same real
   * folder as the entry of its name there gets no `warning`: the agent
   * reads it, and `asm doctor` has nothing to move.
   */
  readDir?: string;
}

/** Warning category for a skill in a folder its agent does not read (#770). */
export const LEGACY_PROVIDER_PATH_CATEGORY = "legacy-provider-path";

/** The note on a skill in `provider`'s legacy global folder (#770). */
export function legacyPathWarning(provider: ProviderConfig): SkillWarning {
  return {
    category: LEGACY_PROVIDER_PATH_CATEGORY,
    message:
      `In ${legacyGlobalTemplate(provider)}, which ${provider.label} does not read as its ` +
      `global folder (it reads ${provider.global}). Run asm doctor to see how to move it.`,
  };
}

const SCAN_ENTRY_CONCURRENCY = 16;
// A single stalled scan must not consume every process-wide slot.
const SCAN_ENTRY_PER_SCAN_CONCURRENCY = SCAN_ENTRY_CONCURRENCY - 1;
const pendingScanEntries: Array<() => void> = [];
let pendingScanEntryIndex = 0;
let activeScanEntries = 0;

function drainScanEntries(): void {
  while (
    activeScanEntries < SCAN_ENTRY_CONCURRENCY &&
    pendingScanEntryIndex < pendingScanEntries.length
  ) {
    const start = pendingScanEntries[pendingScanEntryIndex++];
    activeScanEntries++;
    start();
  }

  if (pendingScanEntryIndex === pendingScanEntries.length) {
    pendingScanEntries.length = 0;
    pendingScanEntryIndex = 0;
  } else if (
    pendingScanEntryIndex >= 1024 &&
    pendingScanEntryIndex * 2 >= pendingScanEntries.length
  ) {
    pendingScanEntries.splice(0, pendingScanEntryIndex);
    pendingScanEntryIndex = 0;
  }
}

function withScanEntryLimit<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolveTask, rejectTask) => {
    pendingScanEntries.push(() => {
      const completed = Promise.resolve()
        .then(task)
        .finally(() => {
          activeScanEntries--;
          drainScanEntries();
        });
      void completed.then(resolveTask, rejectTask);
    });
    drainScanEntries();
  });
}

interface ScanEntryBatch {
  entries: readonly unknown[];
  nextIndex: number;
  inFlight: number;
  results: Array<[number, unknown]>;
  task: (entry: unknown, index: number) => Promise<unknown>;
  resolve: (results: unknown[]) => void;
}

export interface ScanEntryScheduler {
  run<T, R>(
    items: readonly T[],
    worker: (item: T, index: number) => Promise<R | undefined>,
  ): Promise<R[]>;
}

export function createScanEntryScheduler(): ScanEntryScheduler {
  const batches: ScanEntryBatch[] = [];
  let active = 0;
  let cursor = 0;

  const drain = (): void => {
    while (active < SCAN_ENTRY_PER_SCAN_CONCURRENCY) {
      let batch: ScanEntryBatch | undefined;

      for (let checked = 0; checked < batches.length; checked++) {
        const candidate = batches[cursor];
        cursor = (cursor + 1) % batches.length;
        if (candidate.nextIndex < candidate.entries.length) {
          batch = candidate;
          break;
        }
      }

      if (!batch) return;

      const index = batch.nextIndex++;
      const entry = batch.entries[index];
      batch.inFlight++;
      active++;

      void withScanEntryLimit(() => batch.task(entry, index))
        .then(
          (result) => {
            if (result !== undefined) batch.results.push([index, result]);
          },
          () => undefined,
        )
        .finally(() => {
          active--;
          batch.inFlight--;

          if (
            batch.nextIndex === batch.entries.length &&
            batch.inFlight === 0
          ) {
            const batchIndex = batches.indexOf(batch);
            batches.splice(batchIndex, 1);
            if (batches.length === 0) {
              cursor = 0;
            } else {
              if (batchIndex < cursor) cursor--;
              cursor %= batches.length;
            }

            batch.results.sort(([a], [b]) => a - b);
            batch.resolve(batch.results.map(([, skill]) => skill));
          }

          drain();
        });
    }
  };

  return {
    run<T, R>(
      items: readonly T[],
      worker: (item: T, index: number) => Promise<R | undefined>,
    ): Promise<R[]> {
      if (items.length === 0) return Promise.resolve([]);

      return new Promise<R[]>((resolveResults) => {
        batches.push({
          entries: items as readonly unknown[],
          nextIndex: 0,
          inFlight: 0,
          results: [],
          task: worker as (entry: unknown, index: number) => Promise<unknown>,
          resolve: resolveResults as (results: unknown[]) => void,
        });
        drain();
      });
    },
  };
}

function buildScanLocations(config: AppConfig, scope: Scope): ScanLocation[] {
  const locations: ScanLocation[] = [];

  for (const provider of config.providers) {
    if (!provider.enabled) {
      debug(`scan: skipping disabled provider "${provider.name}"`);
      continue;
    }

    if (scope === "global" || scope === "both") {
      const dir = resolveProviderPath(provider.global);
      debug(`scan: adding location ${dir} (${provider.label}, global)`);
      locations.push({
        dir,
        location: `global-${provider.name}`,
        scope: "global",
        providerName: provider.name,
        providerLabel: provider.label,
      });
      const legacy = legacyGlobalDir(provider);
      if (legacy) {
        debug(`scan: adding legacy location ${legacy} (${provider.label})`);
        locations.push({
          dir: legacy,
          location: `global-${provider.name}-legacy`,
          scope: "global",
          providerName: provider.name,
          providerLabel: provider.label,
          warning: legacyPathWarning(provider),
          readDir: dir,
        });
      }
    }

    if (scope === "project" || scope === "both") {
      const dir = resolveProviderPath(provider.project);
      debug(`scan: adding location ${dir} (${provider.label}, project)`);
      locations.push({
        dir,
        location: `project-${provider.name}`,
        scope: "project",
        providerName: provider.name,
        providerLabel: provider.label,
      });
    }
  }

  for (const custom of config.customPaths) {
    if (scope === custom.scope || scope === "both") {
      const dir = resolveProviderPath(custom.path);
      debug(
        `scan: adding custom location ${dir} (${custom.label}, ${custom.scope})`,
      );
      locations.push({
        dir,
        location: `${custom.scope}-custom`,
        scope: custom.scope,
        providerName: "custom",
        providerLabel: custom.label,
      });
    }
  }

  return locations;
}

async function realDir(dir: string): Promise<string> {
  try {
    return await realpath(dir);
  } catch {
    return resolve(dir);
  }
}

/**
 * True when `projectDir` has the same real path as one of `globalDirs`.
 * From `$HOME` (or through a symlink) `./.claude/skills` is the same directory
 * as `~/.claude/skills`; that directory is a global install, not a project one
 * (#806). Callers pass the same provider's global dir (or, for a custom project
 * path, the global custom paths), so a project dir that links to another
 * provider's global dir still counts as a project install.
 */
export async function isProjectAliasOfGlobal(
  projectDir: string,
  globalDirs: readonly string[],
): Promise<boolean> {
  if (globalDirs.length === 0) return false;
  const [projectReal, ...globalReal] = await Promise.all(
    [projectDir, ...globalDirs].map(realDir),
  );
  return globalReal.includes(projectReal);
}

/**
 * Drop project locations that alias their own provider's global location
 * (custom project paths: a global custom path), so that directory is scanned
 * once, as global. Checked for every scope, so `-s project` agrees with
 * `-s both`. A legacy global location (#770) that is the provider's global
 * folder under another name is dropped too; a project location that is the
 * legacy folder (`.pi/skills` from `$HOME`) is scanned once, as legacy.
 */
async function dropProjectAliasesOfGlobal(
  config: AppConfig,
  locations: ScanLocation[],
): Promise<ScanLocation[]> {
  if (!locations.some((loc) => loc.scope === "project" || loc.warning))
    return locations;

  const providerGlobal = new Map(
    config.providers.map((p) => [
      p.name,
      [resolveProviderPath(p.global), legacyGlobalDir(p)].filter(
        (d): d is string => d !== null,
      ),
    ]),
  );
  const customGlobal = config.customPaths
    .filter((custom) => custom.scope === "global")
    .map((custom) => resolveProviderPath(custom.path));

  const keep = await Promise.all(
    locations.map(async (loc) => {
      if (loc.warning) {
        const current = providerGlobal.get(loc.providerName)?.[0];
        if (!current || !(await isProjectAliasOfGlobal(loc.dir, [current])))
          return true;
        debug(`scan: skipping ${loc.dir} (${loc.location}) — same as global`);
        return false;
      }
      if (loc.scope !== "project") return true;
      const own = providerGlobal.get(loc.providerName);
      const globalDirs =
        loc.location === "project-custom" ? customGlobal : (own ?? []);
      if (!(await isProjectAliasOfGlobal(loc.dir, globalDirs))) return true;
      debug(`scan: skipping ${loc.dir} (${loc.location}) — same as global`);
      return false;
    }),
  );
  return locations.filter((_, index) => keep[index]);
}

/**
 * Number of regular files in a skill folder — the one definition behind every
 * "File Count" (`asm inspect`, the TUI detail view, `SkillInfo.fileCount`)
 * (#826). Folders, empty or not, add 0.
 *
 * Confined to the skill folder like every scan of a skill's files (#791): a
 * symlink that resolves inside the folder counts as what it points to (a file
 * adds 1, a folder is walked, each real folder once), while a link that leaves
 * the folder, dangles or loops is never followed and adds 0. A skill folder
 * that is itself a symlink is counted at its target. Unreadable paths add 0.
 */
export async function countFiles(dir: string): Promise<number> {
  let root: string;
  try {
    root = await realpath(dir);
  } catch {
    return 0;
  }
  const walked = new Set<string>([root]);

  async function walk(current: string): Promise<number> {
    let entries: Dirent[];
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return 0;
    }
    let count = 0;
    for (const entry of entries) {
      // `current` is always a real path, so a real child folder's path is real.
      let target = join(current, entry.name);
      let kind: "file" | "dir" | "other" = entry.isFile()
        ? "file"
        : entry.isDirectory()
          ? "dir"
          : "other";
      if (entry.isSymbolicLink()) {
        try {
          target = await realpath(target);
          if (!isPathInside(root, target)) continue;
          const s = await stat(target);
          kind = s.isFile() ? "file" : s.isDirectory() ? "dir" : "other";
        } catch {
          continue; // dangling or looping link
        }
      }
      if (kind === "file") {
        count++;
      } else if (kind === "dir" && !walked.has(target)) {
        walked.add(target);
        count += await walk(target);
      }
    }
    return count;
  }

  return walk(root);
}

/**
 * Retain scanned content without exposing it through JSON output.
 * Shared with `auditor.ensureSkillMdContent`, which refills the cache for
 * rows the scanner built without content (e.g. Codex plugin manifests) —
 * the non-enumerable definition here is what keeps `_skillMdContent` out
 * of serialized reports, so writers must go through this helper.
 */
export function cacheSkillMdContent(skill: SkillInfo, content: string): void {
  Object.defineProperty(skill, "_skillMdContent", {
    value: content,
    writable: true,
    configurable: true,
  });
}

/**
 * The `SkillInfo` fields a skill's `SKILL.md` frontmatter defines, in the key
 * order `--json` prints them. Shared by the installed-skill scan and
 * `asm inspect <path>` (#829) so both read a `SKILL.md` the same way.
 * `fallbackName` is the folder name, used when the frontmatter has no name.
 */
export function skillFieldsFromSkillMd(
  content: string,
  fallbackName: string,
): Pick<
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
  | "deprecated"
  | "supersededBy"
> {
  const fm = parseFrontmatter(content);
  return {
    name: fm.name || fallbackName,
    version: resolveVersion(fm),
    description: (fm.description || "").replace(/\s*\n\s*/g, " ").trim(),
    creator: resolveCreator(fm),
    license: (fm.license || "").trim(),
    compatibility: resolveCompatibility(fm),
    allowedTools: resolveAllowedTools(fm),
    tags: resolveTags(fm),
    dependencies: resolveSkillDependencies(fm),
    modelInvocable: resolveModelInvocable(fm),
    userInvocable: resolveUserInvocable(fm),
    effort: fm.effort || fm["metadata.effort"] || undefined,
    ...resolveDeprecation(fm),
  };
}

/** Warning category of a skill whose SKILL.md resolves outside its folder (#795). */
export const SKILL_MD_OUTSIDE_CATEGORY = "skill-md-outside-folder";

/**
 * The warning a skill row carries when its SKILL.md is a link that leaves the
 * skill folder: the link and its target, never anything read from it (#795).
 */
export function skillMdOutsideWarning(link: ExternalSymlink): SkillWarning {
  return {
    category: SKILL_MD_OUTSIDE_CATEGORY,
    message: `${unreadLinkFinding(link)}. asm reads nothing outside the skill folder.`,
  };
}

/**
 * Read `dir`'s SKILL.md only when it resolves inside the folder's real path,
 * so a linked skill folder (`asm link`) and an in-folder link keep working.
 * Returns the refused link, without opening it, when it leaves the folder
 * (#795), and null when there is no readable SKILL.md.
 */
async function readSkillMdInFolder(
  dir: string,
): Promise<{ content: string } | { outside: ExternalSymlink } | null> {
  const skillMdPath = join(dir, "SKILL.md");
  const outside = await skillMdOutside(skillMdPath);
  if (outside) return { outside };
  try {
    return { content: await readFile(skillMdPath, "utf-8") };
  } catch {
    return null;
  }
}

export async function scanDirectory(
  loc: ScanLocation,
  scheduler: ScanEntryScheduler,
): Promise<SkillInfo[]> {
  debug(`scanning: ${loc.dir} (${loc.location})`);

  let entries: Dirent[];
  try {
    entries = await readdir(loc.dir, { withFileTypes: true });
  } catch {
    debug(`scanning: ${loc.dir} — not found, skipping`);
    return [];
  }

  const dirRealPath =
    entries.length > 0
      ? await realpath(loc.dir).catch(() => resolve(loc.dir))
      : resolve(loc.dir);

  const cachedParentSkills = new Set<SkillInfo>();
  const skills = await scheduler.run(entries, async (dirent) => {
    const entry = dirent.name;
    try {
      const entryPath = join(loc.dir, entry);
      const resolvedPath = resolve(entryPath);
      let isSymlink = false;
      let symlinkTarget: string | null = null;
      const fastPath = dirent.isDirectory();

      if (fastPath) {
        // A typed directory needs no probe before the read.
      } else if (
        dirent.isFile() ||
        dirent.isFIFO() ||
        dirent.isSocket() ||
        dirent.isBlockDevice() ||
        dirent.isCharacterDevice()
      ) {
        debug(`  skip: "${entry}" — not a directory`);
        return;
      } else {
        // A symlink or a DT_UNKNOWN entry: list it only when it resolves to
        // a directory.
        try {
          const entryStat = await stat(entryPath);
          if (!entryStat.isDirectory()) {
            debug(`  skip: "${entry}" — not a directory`);
            return;
          }
        } catch {
          debug(`  skip: "${entry}" — stat failed`);
          return;
        }
      }

      const read = await readSkillMdInFolder(entryPath);
      if (!read) {
        debug(`  skip: "${entry}" — no SKILL.md`);
        return;
      }
      if ("outside" in read) {
        debug(`  refuse: "${entry}" — SKILL.md leaves the skill folder`);
      }
      const content = "content" in read ? read.content : "";

      // Link metadata is probed after the read, so a link created or
      // retargeted since readdir (`asm link --force`) is reported with the
      // folder that was read.
      try {
        if ((await lstat(entryPath)).isSymbolicLink()) {
          isSymlink = true;
          symlinkTarget = await readlink(entryPath);
        }
      } catch {
        // not a symlink, or its link text is unreadable
      }

      let resolvedRealPath: string;
      const fromCachedParent = fastPath && !isSymlink;
      if (fromCachedParent) {
        resolvedRealPath = join(dirRealPath, entry);
      } else {
        try {
          resolvedRealPath = await realpath(entryPath);
        } catch {
          resolvedRealPath = resolvedPath;
        }
      }

      const skill: SkillInfo = {
        ...skillFieldsFromSkillMd(content, entry),
        dirName: entry,
        path: resolvedPath,
        originalPath: entryPath,
        location: loc.location,
        scope: loc.scope,
        provider: loc.providerName,
        providerLabel: loc.providerLabel,
        isSymlink,
        symlinkTarget,
        realPath: resolvedRealPath,
      };
      if (fromCachedParent) cachedParentSkills.add(skill);
      if ("outside" in read) {
        // Listed with its folder name and the reason, never with content.
        skill.warnings = [skillMdOutsideWarning(read.outside)];
      } else {
        skill.tokenCount = estimateTokenCount(content);
        cacheSkillMdContent(skill, content);
      }
      if (
        loc.warning &&
        !(
          loc.readDir &&
          (await realpath(join(loc.readDir, entry)).catch(() => null)) ===
            resolvedRealPath
        )
      )
        skill.warnings = [...(skill.warnings ?? []), loc.warning];
      return skill;
    } catch {
      debug(`  skip: "${entry}" — scan failed`);
      return;
    }
  });

  // loc.dir may itself be a link retargeted while the entries were read; the
  // cached parent real path is then stale, so resolve those entries one by one.
  if (cachedParentSkills.size > 0) {
    const nowRealPath = await realpath(loc.dir).catch(() => resolve(loc.dir));
    if (nowRealPath !== dirRealPath) {
      await Promise.all(
        [...cachedParentSkills].map(async (skill) => {
          skill.realPath = await realpath(skill.originalPath).catch(
            () => skill.path,
          );
        }),
      );
    }
  }

  debug(`found ${skills.length} skill(s) in ${loc.dir}`);
  return skills;
}

/**
 * Check whether `entryPath` is a symbolic link whose target does not exist
 * (ENOENT / ENOTDIR) or loops (ELOOP). Never reads or mutates the target
 * (#1025). Returns the link text when dangling, or null otherwise.
 */
export async function probeDanglingLink(
  entryPath: string,
): Promise<{ isDangling: true; target: string | null } | null> {
  let linkStat;
  try {
    linkStat = await lstat(entryPath);
  } catch {
    return null;
  }
  if (!linkStat.isSymbolicLink()) return null;
  try {
    await stat(entryPath);
    return null;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "ELOOP") {
      return null;
    }
  }
  const target = await readlink(entryPath).catch(() => null);
  return { isDangling: true, target };
}

async function scanDanglingDirectory(
  loc: ScanLocation,
  scheduler: ScanEntryScheduler,
): Promise<DanglingSkillLink[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(loc.dir, { withFileTypes: true });
  } catch {
    return [];
  }

  return scheduler.run(entries, async (dirent) => {
    // Fast-skip entries whose dirent type already rules out a symlink.
    if (
      dirent.isDirectory() ||
      dirent.isFile() ||
      dirent.isFIFO() ||
      dirent.isSocket() ||
      dirent.isBlockDevice() ||
      dirent.isCharacterDevice()
    ) {
      return;
    }
    const entryPath = join(loc.dir, dirent.name);
    const probed = await probeDanglingLink(entryPath);
    if (!probed) return;
    return {
      dirName: dirent.name,
      path: resolve(entryPath),
      originalPath: entryPath,
      location: loc.location,
      scope: loc.scope,
      provider: loc.providerName,
      providerLabel: loc.providerLabel,
      symlinkTarget: probed.target,
    };
  });
}

/**
 * Discover dangling symlinks directly inside enabled provider and custom skill
 * folders (#1025). Respects `scope` and drops project aliases of global folders
 * identically to `scanAllSkills`. Never follows links to read or modify targets.
 */
export async function scanDanglingLinks(
  config: AppConfig,
  scope: Scope,
): Promise<DanglingSkillLink[]> {
  const locations = await dropProjectAliasesOfGlobal(
    config,
    buildScanLocations(config, scope),
  );
  const scheduler = createScanEntryScheduler();
  const results = await Promise.all(
    locations.map((loc) => scanDanglingDirectory(loc, scheduler)),
  );
  return results.flat();
}

/**
 * Recursively find all SKILL.md files under a directory, returning their
 * parent directory paths. Handles variable nesting depths used by different
 * plugin marketplaces. A skill's docs folder (`<name>-docs/`, `meta/<name>/`)
 * is not walked, so fixture skills kept there are never listed (#986).
 */
async function findSkillDirs(
  dir: string,
  root: string = dir,
): Promise<string[]> {
  const skillDirs: string[] = [];

  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return skillDirs;
  }

  for (const entry of entries) {
    const entryPath = join(dir, entry);

    let entryStat;
    try {
      entryStat = await lstat(entryPath);
    } catch {
      continue;
    }

    // Skip symlinks to avoid cycles from malformed or malicious marketplaces
    if (entryStat.isSymbolicLink()) continue;

    if (entryStat.isDirectory()) {
      const skillMdPath = join(entryPath, "SKILL.md");
      try {
        await stat(skillMdPath);
        skillDirs.push(entryPath);
      } catch {
        // No SKILL.md here — recurse deeper, unless it is a docs folder.
        if (await isSkillDocsFolder(dir, entry, root)) continue;
        const nested = await findSkillDirs(entryPath, root);
        skillDirs.push(...nested);
      }
    }
  }

  return skillDirs;
}

/**
 * Scan Claude plugin marketplaces under ~/.claude/plugins/marketplaces/.
 *
 * Marketplaces use variable-depth layouts:
 *   - User-installed: {marketplace}/skills/{skill}/SKILL.md
 *   - Official bundled: {marketplace}/plugins/{plugin}/skills/{skill}/SKILL.md
 *
 * Skills are attributed to their marketplace name (the directory directly
 * under ~/.claude/plugins/marketplaces/).
 */
export async function scanPluginMarketplaces(
  baseDir?: string,
): Promise<SkillInfo[]> {
  const marketplacesDir = baseDir ?? PLUGIN_MARKETPLACES_DIR;
  const skills: SkillInfo[] = [];

  debug(`scan: checking plugin marketplaces at ${marketplacesDir}`);

  let marketplaces: string[];
  try {
    marketplaces = await readdir(marketplacesDir);
  } catch {
    debug(`scan: plugin marketplaces dir not found, skipping`);
    return skills;
  }

  for (const marketplace of marketplaces) {
    const marketplacePath = join(marketplacesDir, marketplace);

    let mStat;
    try {
      mStat = await stat(marketplacePath);
    } catch {
      continue;
    }
    if (!mStat.isDirectory()) continue;

    debug(`scan: scanning marketplace "${marketplace}"`);

    const skillDirs = await findSkillDirs(marketplacePath);

    for (const skillDir of skillDirs) {
      const read = await readSkillMdInFolder(skillDir);
      if (!read) continue;
      const content = "content" in read ? read.content : "";

      const fm = parseFrontmatter(content);
      const entry = basename(skillDir);

      // findSkillDirs() skips symlinks, so marketplace skill dirs are always
      // real directories — isSymlink is always false here.
      const resolvedPath = resolve(skillDir);
      let resolvedRealPath: string;
      try {
        resolvedRealPath = await realpath(skillDir);
      } catch {
        resolvedRealPath = resolvedPath;
      }

      const skill: SkillInfo = {
        name: fm.name || entry,
        version: resolveVersion(fm),
        description: (fm.description || "").replace(/\s*\n\s*/g, " ").trim(),
        creator: resolveCreator(fm),
        license: (fm.license || "").trim(),
        compatibility: resolveCompatibility(fm),
        allowedTools: resolveAllowedTools(fm),
        tags: resolveTags(fm),
        dependencies: resolveSkillDependencies(fm),
        modelInvocable: resolveModelInvocable(fm),
        userInvocable: resolveUserInvocable(fm),
        effort: fm.effort || fm["metadata.effort"] || undefined,
        ...resolveDeprecation(fm),
        dirName: entry,
        path: resolvedPath,
        originalPath: skillDir,
        location: `global-plugin-${marketplace}`,
        scope: "global",
        provider: "plugin",
        providerLabel: `Plugin (${marketplace})`,
        isSymlink: false,
        symlinkTarget: null,
        realPath: resolvedRealPath,
        marketplace,
      };
      if ("outside" in read) {
        skill.warnings = [skillMdOutsideWarning(read.outside)];
      } else {
        skill.tokenCount = estimateTokenCount(content);
        cacheSkillMdContent(skill, content);
      }
      skills.push(skill);
    }
  }

  debug(`scan: found ${skills.length} plugin marketplace skill(s)`);
  return skills;
}

/**
 * Parse a subset of TOML key=value lines to extract plugin enabled/disabled state.
 * Only handles simple `key = true/false` and `key = "string"` entries — this is
 * intentionally minimal to avoid a TOML parser dependency.
 */
function parseTomlEnabledMap(toml: string): Map<string, boolean> {
  const result = new Map<string, boolean>();
  let currentPlugin: string | null = null;

  for (const rawLine of toml.split("\n")) {
    const line = rawLine.trim();

    // Section header: [plugins.plugin-name] or [[plugins]]
    const sectionMatch = line.match(/^\[plugins\.([^\]]+)\]$/);
    if (sectionMatch) {
      currentPlugin = sectionMatch[1].trim().replace(/^["']|["']$/g, "");
      continue;
    }
    // Any other section header resets the current plugin context
    if (line.startsWith("[")) {
      currentPlugin = null;
      continue;
    }

    if (currentPlugin && line.startsWith("enabled")) {
      const valMatch = line.match(/^enabled\s*=\s*(true|false)/i);
      if (valMatch) {
        result.set(currentPlugin, valMatch[1].toLowerCase() === "true");
      }
    }
  }

  return result;
}

/**
 * Load the Codex plugin enabled/disabled map from `~/.codex/config.toml`.
 * Returns an empty map if the file doesn't exist or cannot be parsed.
 */
async function loadCodexEnabledMap(
  configPath?: string,
): Promise<Map<string, boolean>> {
  const path = configPath ?? CODEX_CONFIG_PATH;
  try {
    const raw = await readFile(path, "utf-8");
    return parseTomlEnabledMap(raw);
  } catch {
    debug(`codex: config.toml not found at ${path}, skipping enabled check`);
    return new Map();
  }
}

/**
 * Scan the Codex plugin cache at `~/.codex/plugins/cache/` to discover
 * installed Codex plugins.
 *
 * Cache layout:
 *   {marketplace}/{plugin}/{version}/.codex-plugin/plugin.json
 *
 * Each versioned plugin directory containing `.codex-plugin/plugin.json`
 * is registered as a SkillInfo entry. The highest version directory is
 * used when multiple versions are present.
 */
export async function scanCodexPluginCache(
  cacheBaseDir?: string,
  configPath?: string,
): Promise<SkillInfo[]> {
  const cacheDir = cacheBaseDir ?? CODEX_PLUGIN_CACHE_DIR;
  const skills: SkillInfo[] = [];

  debug(`codex: checking plugin cache at ${cacheDir}`);

  let marketplaces: string[];
  try {
    marketplaces = await readdir(cacheDir);
  } catch {
    debug(`codex: plugin cache dir not found, skipping`);
    return skills;
  }

  const enabledMap = await loadCodexEnabledMap(configPath);

  for (const marketplace of marketplaces) {
    const marketplacePath = join(cacheDir, marketplace);

    let mStat;
    try {
      mStat = await stat(marketplacePath);
    } catch {
      continue;
    }
    if (!mStat.isDirectory()) continue;

    let plugins: string[];
    try {
      plugins = await readdir(marketplacePath);
    } catch {
      continue;
    }

    for (const pluginName of plugins) {
      const pluginPath = join(marketplacePath, pluginName);

      let pStat;
      try {
        pStat = await stat(pluginPath);
      } catch {
        continue;
      }
      if (!pStat.isDirectory()) continue;

      // Find all version directories and pick the lexicographically last one
      let versions: string[];
      try {
        versions = await readdir(pluginPath);
      } catch {
        continue;
      }

      const versionDirs = (
        await Promise.all(
          versions.map(async (v) => {
            try {
              const s = await stat(join(pluginPath, v));
              return s.isDirectory() ? v : null;
            } catch {
              return null;
            }
          }),
        )
      ).filter((v): v is string => v !== null);

      if (versionDirs.length === 0) continue;

      // Use the highest semver version
      const selectedVersion = versionDirs.sort(compareSemver).at(-1)!;
      const versionDir = join(pluginPath, selectedVersion);

      const manifestPath = join(versionDir, ".codex-plugin", "plugin.json");
      let manifest: CodexPluginManifest;
      try {
        const raw = await readFile(manifestPath, "utf-8");
        manifest = JSON.parse(raw) as CodexPluginManifest;
      } catch {
        debug(`codex: no valid plugin.json at ${manifestPath}, skipping`);
        continue;
      }

      const resolvedPath = resolve(versionDir);
      let resolvedRealPath: string;
      try {
        resolvedRealPath = await realpath(versionDir);
      } catch {
        resolvedRealPath = resolvedPath;
      }

      const skillName =
        manifest.interface?.displayName || manifest.name || pluginName;
      const version = manifest.version || selectedVersion;
      const description = (manifest.description || "")
        .replace(/\s*\n\s*/g, " ")
        .trim();

      const enabled = enabledMap.has(pluginName)
        ? enabledMap.get(pluginName)!
        : true; // default to enabled if not in config

      skills.push({
        name: skillName,
        version,
        description,
        creator: "",
        license: "",
        compatibility: "",
        allowedTools: [],
        dirName: pluginName,
        path: resolvedPath,
        originalPath: versionDir,
        location: `global-codex-plugin-${marketplace}`,
        scope: "global",
        provider: "codex-plugin",
        providerLabel: `Codex Plugin (${marketplace})`,
        isSymlink: false,
        symlinkTarget: null,
        realPath: resolvedRealPath,
        marketplace,
        codexPlugin: {
          category: manifest.interface?.category,
          hasMcpConfig:
            manifest.mcp != null && Object.keys(manifest.mcp).length > 0,
          pluginName,
          pluginVersion: selectedVersion,
          enabled,
        },
      });
    }
  }

  debug(`codex: found ${skills.length} plugin(s) in cache`);
  return skills;
}

/** Schema for a marketplace.json entry */
interface CodexMarketplaceEntry {
  name: string;
  source?: string;
  version?: string;
  description?: string;
}

/** Schema for a marketplace.json file */
interface CodexMarketplaceFile {
  plugins?: CodexMarketplaceEntry[];
  skills?: CodexMarketplaceEntry[];
}

/**
 * Read Codex marketplace.json files from the user-level and repo-level
 * `.agents/plugins/` paths. These files list available (not necessarily
 * installed) plugins. This function returns the union of entries from all
 * discovered files, deduplicating by name.
 *
 * Note: This is a catalog utility for commands like `asm search` or
 * `asm install` — it is not wired into `scanAllSkills()` because
 * marketplace entries lack filesystem paths required by `SkillInfo`.
 *
 * Paths checked:
 *   - `~/.agents/plugins/marketplace.json`
 *   - `$CWD/.agents/plugins/marketplace.json`
 */
export async function readCodexMarketplaceFiles(
  userMarketplacePath?: string,
  repoMarketplacePath?: string,
): Promise<CodexMarketplaceEntry[]> {
  const userPath = userMarketplacePath ?? AGENTS_PLUGINS_MARKETPLACE_PATH;
  const repoPath =
    repoMarketplacePath ??
    join(process.cwd(), ".agents", "plugins", "marketplace.json");

  const allEntries: CodexMarketplaceEntry[] = [];
  const seenNames = new Set<string>();

  for (const filePath of [userPath, repoPath]) {
    let raw: string;
    try {
      raw = await readFile(filePath, "utf-8");
    } catch {
      debug(`codex: marketplace.json not found at ${filePath}, skipping`);
      continue;
    }

    let data: CodexMarketplaceFile;
    try {
      data = JSON.parse(raw) as CodexMarketplaceFile;
    } catch {
      debug(`codex: invalid JSON in ${filePath}, skipping`);
      continue;
    }

    const entries = [...(data.plugins ?? []), ...(data.skills ?? [])];
    for (const entry of entries) {
      if (entry.name && !seenNames.has(entry.name)) {
        seenNames.add(entry.name);
        allEntries.push(entry);
      }
    }
  }

  debug(`codex: read ${allEntries.length} marketplace entry(ies)`);
  return allEntries;
}

export async function scanAllSkills(
  config: AppConfig,
  scope: Scope,
  pluginBaseDir?: string,
  codexCacheDir?: string,
): Promise<SkillInfo[]> {
  const locations = await dropProjectAliasesOfGlobal(
    config,
    buildScanLocations(config, scope),
  );
  const isGlobal = scope === "global" || scope === "both";
  const scheduler = createScanEntryScheduler();

  const [providerResults, pluginSkills, codexPluginSkills] = await Promise.all([
    Promise.all(
      locations.map((location) => scanDirectory(location, scheduler)),
    ),
    isGlobal
      ? scanPluginMarketplaces(pluginBaseDir)
      : Promise.resolve([] as SkillInfo[]),
    isGlobal
      ? scanCodexPluginCache(codexCacheDir)
      : Promise.resolve([] as SkillInfo[]),
  ]);
  const skills = providerResults.flat();

  // Deduplicate by realPath: provider results win, then Claude plugin results, then Codex plugin results
  const seenRealPaths = new Set(skills.map((s) => s.realPath));
  const seenNames = new Set(skills.map((s) => s.name.toLowerCase()));

  for (const ps of pluginSkills) {
    if (
      !seenRealPaths.has(ps.realPath) &&
      !seenNames.has(ps.name.toLowerCase())
    ) {
      skills.push(ps);
      seenRealPaths.add(ps.realPath);
      seenNames.add(ps.name.toLowerCase());
    }
  }

  for (const cp of codexPluginSkills) {
    // Deduplicate by realPath first, then by name across providers
    if (
      !seenRealPaths.has(cp.realPath) &&
      !seenNames.has(cp.name.toLowerCase())
    ) {
      skills.push(cp);
      seenRealPaths.add(cp.realPath);
      seenNames.add(cp.name.toLowerCase());
    }
  }

  return skills;
}

export function searchSkills(skills: SkillInfo[], query: string): SkillInfo[] {
  if (!query.trim()) return skills;
  const q = query.toLowerCase();
  return skills.filter(
    (s) =>
      s.name.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q) ||
      s.creator.toLowerCase().includes(q) ||
      (s.effort && s.effort.toLowerCase().includes(q)) ||
      s.location.toLowerCase().includes(q) ||
      s.providerLabel.toLowerCase().includes(q),
  );
}

const NUMERIC_CORE_RE = /^\d+(?:\.\d+)*/;

function compareNumericSegment(a: string, b: string): number {
  const digitsA = a.replace(/^0+/, "") || "0";
  const digitsB = b.replace(/^0+/, "") || "0";
  if (digitsA.length !== digitsB.length) {
    return digitsA.length < digitsB.length ? -1 : 1;
  }
  return digitsA < digitsB ? -1 : digitsA > digitsB ? 1 : 0;
}

/** Splits a suffix at its first "+" into [precedence part, build metadata]. */
function splitBuild(rest: string): [string, string] {
  const plus = rest.indexOf("+");
  return plus < 0 ? [rest, ""] : [rest.slice(0, plus), rest.slice(plus)];
}

/** -1 for a "-" prerelease suffix, 0 for none, 1 for any other suffix. */
function suffixClass(rest: string): number {
  if (rest === "") return 0;
  return rest.startsWith("-") ? -1 : 1;
}

const NUMERIC_IDENTIFIER_RE = /^\d+$/;

/**
 * SemVer prerelease precedence: dot-separated identifiers compared in turn,
 * numeric ones numerically and below alphanumeric ones (compared as text);
 * when one list is a prefix of the other, the shorter ranks lower.
 */
function comparePrerelease(a: string, b: string): number {
  const idsA = a.split(".");
  const idsB = b.split(".");
  const len = Math.min(idsA.length, idsB.length);
  for (let i = 0; i < len; i++) {
    const x = idsA[i];
    const y = idsB[i];
    const xNum = NUMERIC_IDENTIFIER_RE.test(x);
    const yNum = NUMERIC_IDENTIFIER_RE.test(y);
    let diff: number;
    if (xNum && yNum) diff = compareNumericSegment(x, y);
    else if (xNum !== yNum) diff = xNum ? -1 : 1;
    else diff = x < y ? -1 : x > y ? 1 : 0;
    if (diff !== 0) return diff;
  }
  return Math.sign(idsA.length - idsB.length);
}

/**
 * Orders versions by a lexicographic key, so it is a strict weak ordering:
 * versions with a leading numeric core before those without, then the core
 * compared numerically ("1.0" == "1.0.0"), then the suffix ("-beta" ranks
 * below the release, any other suffix above it), then the suffix: prerelease
 * identifiers by SemVer precedence, any other suffix as text, and last
 * the "+build" metadata as a deterministic tiebreak.
 */
export function compareSemver(a: string, b: string): number {
  const coreA = NUMERIC_CORE_RE.exec(a)?.[0];
  const coreB = NUMERIC_CORE_RE.exec(b)?.[0];
  if (coreA === undefined || coreB === undefined) {
    if (coreA !== undefined) return -1;
    if (coreB !== undefined) return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  }

  const partsA = coreA.split(".");
  const partsB = coreB.split(".");
  const len = Math.max(partsA.length, partsB.length);

  for (let i = 0; i < len; i++) {
    const diff = compareNumericSegment(partsA[i] ?? "0", partsB[i] ?? "0");
    if (diff !== 0) return diff;
  }

  // "+build" metadata has no precedence; it only breaks ties at the end.
  const [restA, buildA] = splitBuild(a.slice(coreA.length));
  const [restB, buildB] = splitBuild(b.slice(coreB.length));
  const classDiff = suffixClass(restA) - suffixClass(restB);
  if (classDiff !== 0) return classDiff;
  const restDiff =
    suffixClass(restA) < 0
      ? comparePrerelease(restA.slice(1), restB.slice(1))
      : restA < restB
        ? -1
        : restA > restB
          ? 1
          : 0;
  if (restDiff !== 0) return restDiff;
  return buildA < buildB ? -1 : buildA > buildB ? 1 : 0;
}

export function sortSkills(skills: SkillInfo[], by: SortBy): SkillInfo[] {
  const sorted = [...skills];
  switch (by) {
    case "name":
      sorted.sort((a, b) => a.name.localeCompare(b.name));
      break;
    case "version":
      sorted.sort((a, b) => compareSemver(a.version, b.version));
      break;
    case "location":
      sorted.sort((a, b) => a.location.localeCompare(b.location));
      break;
  }
  return sorted;
}
