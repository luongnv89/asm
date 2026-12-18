import { readFile } from "fs/promises";
import { join } from "path";
import { parse as parseYaml } from "yaml";
import type { SkillInfo, SkillWarning } from "./utils/types";
import { errorMessage } from "./utils/errors";
import { skillMdOutside } from "./evaluator-files";
import { SKILL_MD_OUTSIDE_CATEGORY, skillMdOutsideWarning } from "./scanner";
import { disabledFilePath } from "./skill-state";

const HIGH_FILE_COUNT_THRESHOLD = 500;
/** Location of rows loaded from the ASM library (src/library-skills.ts). */
const LIBRARY_LOCATION = "library";

function hasBody(content: string): boolean {
  const lines = content.split("\n");
  let inFrontmatter = false;
  let closedFrontmatter = false;

  for (const line of lines) {
    if (line.trim() === "---") {
      if (!inFrontmatter) {
        inFrontmatter = true;
        continue;
      } else {
        closedFrontmatter = true;
        continue;
      }
    }
    if (closedFrontmatter && line.trim().length > 0) {
      return true;
    }
  }
  return false;
}

function extractRawFrontmatter(content: string): string | null {
  const lines = content.split("\n");
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === "---") {
      if (start === -1) {
        start = i + 1;
      } else {
        return lines.slice(start, i).join("\n");
      }
    }
  }
  return null;
}

function validateYamlFrontmatter(content: string): string | null {
  const raw = extractRawFrontmatter(content);
  if (raw === null) return null;
  try {
    parseYaml(raw);
    return null;
  } catch (err) {
    return errorMessage(err) || "invalid YAML";
  }
}

export async function checkHealth(skill: SkillInfo): Promise<SkillWarning[]> {
  // Library rows were already read by src/library-skills.ts through
  // `readSkillMd`, anchored on the canonical directory it resolved inside the
  // library. Re-deriving it here from `skill.path` would walk back into a
  // retargetable lock value and could raw-open a refused marker — a FIFO
  // would block. So the loader's verdict is reused, never recomputed: a
  // refused link reports its warning, and a marker it could not read leaves
  // the cache undefined, which skips the content checks.
  const isLibraryRow = skill.location === LIBRARY_LOCATION;
  if (isLibraryRow) {
    const outsideWarning = skill.warnings?.find(
      (warning) => warning.category === SKILL_MD_OUTSIDE_CATEGORY,
    );
    if (outsideWarning) return [outsideWarning];
  }

  // A SKILL.md that leaves the skill folder is never read (#795): report it
  // alone, since every other check would describe content asm refused.
  // A disabled skill's marker is the renamed SKILL.md.disabled (#869).
  if (!isLibraryRow && skill._skillMdContent === undefined) {
    const outside =
      (await skillMdOutside(join(skill.path, "SKILL.md"))) ??
      (skill.disabled
        ? await skillMdOutside(disabledFilePath(skill.path))
        : null);
    if (outside) return [skillMdOutsideWarning(outside)];
  }

  const warnings: SkillWarning[] = [];

  if (!skill.description || skill.description.trim() === "") {
    warnings.push({
      category: "missing-description",
      message: "Skill has no description in SKILL.md frontmatter",
    });
  }

  if (!skill.version || skill.version === "0.0.0") {
    warnings.push({
      category: "missing-version",
      message:
        "Skill has no version (or default 0.0.0) in SKILL.md frontmatter",
    });
  }

  // Check SKILL.md content, reusing the scanner's read when available.
  // Library rows never fall back to the disk: an unreadable or refused marker
  // stays uncached on purpose (see src/library-skills.ts).
  let content: string | null = null;
  try {
    if (skill._skillMdContent !== undefined) {
      content = skill._skillMdContent;
    } else if (!isLibraryRow) {
      content = await readFile(join(skill.path, "SKILL.md"), "utf-8");
    }
  } catch {
    // Can't read SKILL.md — skip content checks
  }

  if (content !== null) {
    if (!hasBody(content)) {
      warnings.push({
        category: "empty-body",
        message: "SKILL.md contains only frontmatter with no body content",
      });
    }

    const yamlError = validateYamlFrontmatter(content);
    if (yamlError) {
      warnings.push({
        category: "invalid-yaml",
        message: `SKILL.md has invalid YAML frontmatter: ${yamlError}`,
      });
    }
  }

  const fileCount = skill.fileCount;
  if (fileCount !== undefined && fileCount > HIGH_FILE_COUNT_THRESHOLD) {
    warnings.push({
      category: "high-file-count",
      message: `Skill has ${fileCount} files (threshold: ${HIGH_FILE_COUNT_THRESHOLD})`,
    });
  }

  return warnings;
}
