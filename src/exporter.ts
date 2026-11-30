import { createHash } from "crypto";
import { readFile } from "fs/promises";
import type { SkillInfo, ExportManifest, ExportedSkill } from "./utils/types";
import { collectFiles, latestMtimeMs } from "./importer";

/**
 * The `digest` scheme `asm export --digest` writes (#919): SHA-256 over the
 * sorted relative paths of a skill's files and each file's own SHA-256, on
 * the same file walk `asm import` compares (`.git` skipped, symlinks
 * followed). Two folders have the same digest exactly when `asm import`
 * would call them identical. A new scheme gets a new name.
 */
export const DIGEST_SCHEME = "sha256-tree-v1";

export function buildManifest(skills: SkillInfo[]): ExportManifest {
  // Skills discovered via plugin-marketplace scanning live inside editor-managed
  // plugin directories and are not installable via `asm import` — their lifecycle
  // is owned by the host editor's plugin manager. Exclude them from the manifest.
  const exportedSkills: ExportedSkill[] = skills
    .filter((s) => s.provider !== "plugin")
    .map((s) => ({
      name: s.name,
      version: s.version,
      dirName: s.dirName,
      provider: s.provider,
      scope: s.scope,
      path: s.path,
      isSymlink: s.isSymlink,
      symlinkTarget: s.symlinkTarget,
      effort: s.effort,
    }));

  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    skills: exportedSkills,
  };
}

/**
 * The {@link DIGEST_SCHEME} digest of the skill folder `dir`, or null when
 * any part of it cannot be read (a null never equals another digest).
 */
export async function skillTreeDigest(dir: string): Promise<string | null> {
  try {
    const files = await collectFiles(dir);
    const tree = createHash("sha256");
    for (const rel of [...files.keys()].sort()) {
      const data = await readFile(files.get(rel)!);
      const fileHash = createHash("sha256").update(data).digest("hex");
      tree.update(`${rel}\0${fileHash}\n`);
    }
    return tree.digest("hex");
  } catch {
    return null;
  }
}

/**
 * `manifest` with `digest` and `modified` (latest file mtime, as
 * `asm import` reports it) on every skill, and the manifest's `digest`
 * field naming the scheme. `asm export --digest` and `asm sync` compare
 * machines on these.
 */
export async function addContentDigests(
  manifest: ExportManifest,
): Promise<ExportManifest> {
  const skills = await Promise.all(
    manifest.skills.map(async (skill) => {
      const [digest, mtimeMs] = await Promise.all([
        skillTreeDigest(skill.path),
        latestMtimeMs(skill.path),
      ]);
      return {
        ...skill,
        digest,
        modified: mtimeMs > 0 ? new Date(mtimeMs).toISOString() : null,
      };
    }),
  );
  return { ...manifest, digest: DIGEST_SCHEME, skills };
}
