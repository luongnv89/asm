import { readFile } from "fs/promises";
import { join } from "path";
import { parse as parseYaml } from "yaml";
import type { SkillInfo, SkillWarning } from "./utils/types";
import { errorMessage } from "./utils/errors";
import { skillMdOutside } from "./evaluator-files";
import { skillMdOutsideWarning } from "./scanner";
import { disabledFilePath } from "./skill-state";

const HIGH_FILE_COUNT_THRESHOLD = 500;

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

/**
 * True for a block made only of `key: plain words` lines with distinct keys.
 * Such a block is valid YAML, so the parser need not run to learn that. Keys
 * are compared without case because YAML reads null/Null and true/True as
 * one key. Anything else (quotes, lists, comments, CRLF, non-ASCII, keys over
 * the parser's 1,024-character limit) is left to the parser.
 */
const PLAIN_PAIR =
  /^([A-Za-z][A-Za-z0-9_-]{0,1023}): ([A-Za-z0-9][A-Za-z0-9 .,'()/_-]*)$/;
function isPlainPairsYaml(raw: string): boolean {
  const keys = new Set<string>();
  for (const line of raw.split("\n")) {
    const m = PLAIN_PAIR.exec(line);
    if (!m) return false;
    const key = m[1].toLowerCase();
    if (keys.has(key)) return false;
    keys.add(key);
  }
  return true;
}

function validateYamlFrontmatter(content: string): string | null {
  const raw = extractRawFrontmatter(content);
  if (raw === null) return null;
  if (isPlainPairsYaml(raw)) return null;
  try {
    parseYaml(raw);
    return null;
  } catch (err) {
    return errorMessage(err) || "invalid YAML";
  }
}

export async function checkHealth(skill: SkillInfo): Promise<SkillWarning[]> {
  // A dangling symlink has no target to inspect (#1025): never follow it.
  if (skill.dangling) {
    return [
      {
        category: "dangling-symlink",
        message: skill.symlinkTarget
          ? `Dangling symlink: target does not exist (${skill.symlinkTarget})`
          : "Dangling symlink: target does not exist",
      },
    ];
  }

  // A SKILL.md that leaves the skill folder is never read (#795): report it
  // alone, since every other check would describe content asm refused.
  // A disabled skill's marker is the renamed SKILL.md.disabled (#869).
  if (skill._skillMdContent === undefined) {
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
  try {
    const content =
      skill._skillMdContent !== undefined
        ? skill._skillMdContent
        : await readFile(join(skill.path, "SKILL.md"), "utf-8");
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
  } catch {
    // Can't read SKILL.md — skip content checks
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
