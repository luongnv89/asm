/**
 * Skill detail and multi-instance inspect renderers.
 * Split from formatter.ts (issue #455).
 */

import type { SkillInfo } from "./utils/types";
import { countFiles } from "./scanner";
import { formatTokenCount } from "./utils/token-count";
import {
  formatDeprecation,
  formatInvocability,
  readDeprecation,
} from "./utils/frontmatter";
import {
  ansi,
  useColor,
  providerBadge,
  colorProvider,
  colorEffort,
  formatAllowedTools,
  toolRiskWarning,
  shortenPath,
  wordWrap,
} from "./formatter-core";
import { stripControlBytesDeep } from "./utils/control-chars";

// ─── Detail formatter ───────────────────────────────────────────────────────

export async function formatSkillDetail(skill: SkillInfo): Promise<string> {
  // Count on the real path, then render only control-stripped strings (#830).
  // Count files, sort eval summaries and judge tool risk on the originals;
  // only the rendered strings are stripped (#830).
  const fileCount = skill.fileCount ?? (await countFiles(skill.path));
  const evalSummaries = stripControlBytesDeep(getEvalSummaries(skill));
  const toolWarning = toolRiskWarning(skill.allowedTools ?? []);
  const deprecation = formatDeprecation(readDeprecation(skill));
  skill = stripControlBytesDeep(skill);
  const lines: string[] = [];
  const label = (key: string, value: string) =>
    `${useColor() ? ansi.bold(key + ":") : key + ":"} ${value}`;

  lines.push(label("Name", skill.name));
  lines.push(label("Version", skill.version));
  if (deprecation) {
    lines.push(
      label("Status", useColor() ? ansi.yellow(deprecation) : deprecation),
    );
  }
  lines.push(label("Creator", skill.creator || "\u2014"));
  lines.push(label("License", skill.license || "\u2014"));
  if (skill.compatibility) {
    lines.push(label("Compatibility", skill.compatibility));
  }
  if (skill.effort) {
    lines.push(label("Effort", colorEffort(skill.effort)));
  }
  lines.push(
    label(
      "Invocable",
      formatInvocability(skill.modelInvocable, skill.userInvocable),
    ),
  );
  if (skill.tags?.length) {
    lines.push(label("Tags", skill.tags.join(", ")));
  }
  lines.push(label("Tool", skill.providerLabel));
  lines.push(label("Scope", skill.scope));
  lines.push(label("Location", skill.location));
  lines.push(label("Path", shortenPath(skill.path)));
  lines.push(label("Type", skill.isSymlink ? "symlink" : "directory"));
  if (skill.isSymlink && skill.symlinkTarget) {
    lines.push(label("Symlink Target", skill.symlinkTarget));
  }
  lines.push(label("File Count", String(fileCount)));
  if (typeof skill.tokenCount === "number") {
    lines.push(label("Est. Tokens", formatTokenCount(skill.tokenCount)));
  }
  if (skill.description) {
    lines.push("");
    lines.push(label("Description", skill.description));
  }

  if (skill.allowedTools && skill.allowedTools.length > 0) {
    lines.push("");
    lines.push(useColor() ? ansi.bold("Allowed Tools:") : "Allowed Tools:");
    lines.push(`  ${formatAllowedTools(skill.allowedTools)}`);
    if (toolWarning) {
      lines.push(
        `  ${useColor() ? ansi.yellow("\u26A0") : "!"} ${toolWarning}`,
      );
    }
  }

  // Eval summary section — fulfills issue #187 acceptance criteria.
  // Show empty state explicitly when not available so it never reads as
  // "broken or missing".
  lines.push("");
  lines.push(useColor() ? ansi.bold("Eval Score:") : "Eval Score:");
  if (evalSummaries.length > 0) {
    const multipleProviders = evalSummaries.length > 1;
    for (const ev of evalSummaries) {
      const overallColored = colorEvalScore(ev.overallScore);
      const providerLabel = ev.providerId
        ? `${ev.providerId}@${ev.providerVersion ?? "?"}`
        : "quality";
      if (multipleProviders) {
        lines.push(
          `  ${providerLabel}: ${overallColored} / 100  (${ev.grade})`,
        );
      } else {
        lines.push(`  Overall: ${overallColored} / 100  (${ev.grade})`);
      }
      const evVer = ev.evaluatedVersion
        ? ` — version ${ev.evaluatedVersion}`
        : "";
      lines.push(
        `  ${useColor() ? ansi.dim("Evaluated:") : "Evaluated:"} ${ev.evaluatedAt}${evVer}`,
      );
      if (ev.categories.length > 0) {
        if (multipleProviders) {
          lines.push(
            useColor()
              ? ansi.dim(`  Categories (${providerLabel}):`)
              : `  Categories (${providerLabel}):`,
          );
        } else {
          lines.push(useColor() ? ansi.dim("  Categories:") : "  Categories:");
        }
        for (const c of ev.categories) {
          lines.push(`    ${c.name.padEnd(28)} ${c.score}/${c.max}`);
        }
      }
    }
  } else {
    lines.push(
      useColor()
        ? ansi.dim(
            "  Not available — run `asm eval " +
              skill.path +
              "` to generate one.",
          )
        : "  Not available — run `asm eval " +
            skill.path +
            "` to generate one.",
    );
  }

  if (skill.warnings && skill.warnings.length > 0) {
    lines.push("");
    lines.push(useColor() ? ansi.bold("Warnings:") : "Warnings:");
    for (const w of skill.warnings) {
      lines.push(
        `  ${useColor() ? ansi.yellow("!") : "!"} [${w.category}] ${w.message}`,
      );
    }
  }

  return lines.join("\n");
}

/**
 * Color an `asm eval` overall score (0..100) by quality tier.
 *   90+ green, 80+ cyan, 65+ yellow, else red.
 */
export function colorEvalScore(score: number): string {
  const txt = String(score);
  if (!useColor()) return txt;
  if (score >= 90) return ansi.green(txt);
  if (score >= 80) return ansi.cyan(txt);
  if (score >= 65) return ansi.yellow(txt);
  return ansi.red(txt);
}

export function getEvalSummaries(
  skill: SkillInfo,
): NonNullable<SkillInfo["evalSummary"]>[] {
  if (skill.evalSummaries && Object.keys(skill.evalSummaries).length > 0) {
    const summaries = Object.values(skill.evalSummaries) as NonNullable<
      SkillInfo["evalSummary"]
    >[];
    return summaries.sort((a, b) => {
      const aId = a.providerId ?? "quality";
      const bId = b.providerId ?? "quality";
      if (aId === "quality" && bId !== "quality") return -1;
      if (bId === "quality" && aId !== "quality") return 1;
      return aId.localeCompare(bId);
    });
  }
  return skill.evalSummary ? [skill.evalSummary] : [];
}

// ─── Multi-instance detail formatter ────────────────────────────────────────

export async function formatSkillInspect(skills: SkillInfo[]): Promise<string> {
  if (skills.length === 0) return "No skills found.";
  if (skills.length === 1 && skills[0].provider !== "library") {
    return formatSkillDetail(skills[0]);
  }

  // The reference row is the first provider installation, or the library row
  // when nothing is installed. Fields derived from it are computed on the
  // originals — count files, sort eval summaries, judge tool risk, read
  // deprecation — so they keep the real values; only rendered strings are
  // stripped (#830, #833).
  const refSource =
    skills.find((skill) => skill.provider !== "library") ?? skills[0];
  const fileCount =
    refSource.fileCount ??
    (refSource.provider === "library"
      ? await countFiles(refSource.realPath, refSource.realPath)
      : await countFiles(refSource.path));
  const refEvalSummaries = stripControlBytesDeep(getEvalSummaries(refSource));
  const refToolWarning = toolRiskWarning(refSource.allowedTools ?? []);
  const refDeprecation = formatDeprecation(readDeprecation(refSource));

  // Output rows are the stripped copies of the context rows (#830, #833).
  skills = stripControlBytesDeep(skills);
  const installations = skills.filter((skill) => skill.provider !== "library");
  const librarySkill = skills.find((skill) => skill.provider === "library");

  const lines: string[] = [];
  const label = (key: string, value: string) =>
    `${useColor() ? ansi.bold(key + ":") : key + ":"} ${value}`;
  const ref = installations[0] ?? skills[0];

  // ── Header ──
  const title = ref.name;
  lines.push("");
  lines.push(useColor() ? ansi.blueBold(`  ${title}`) : `  ${title}`);
  lines.push(
    useColor()
      ? ansi.dim("  " + "-".repeat(title.length + 2))
      : "  " + "-".repeat(title.length + 2),
  );
  lines.push("");

  // ── Shared info ──
  lines.push(label("  Version", ref.version));
  if (refDeprecation) {
    lines.push(
      label(
        "  Status",
        useColor() ? ansi.yellow(refDeprecation) : refDeprecation,
      ),
    );
  }
  lines.push(label("  Creator", ref.creator || "\u2014"));
  lines.push(label("  License", ref.license || "\u2014"));
  if (ref.compatibility) {
    lines.push(label("  Compatibility", ref.compatibility));
  }
  if (ref.effort) {
    lines.push(label("  Effort", colorEffort(ref.effort)));
  }
  lines.push(
    label(
      "  Invocable",
      formatInvocability(ref.modelInvocable, ref.userInvocable),
    ),
  );
  if (ref.tags?.length) {
    lines.push(label("  Tags", ref.tags.join(", ")));
  }

  lines.push(label("  File Count", String(fileCount)));
  if (typeof ref.tokenCount === "number") {
    lines.push(label("  Est. Tokens", formatTokenCount(ref.tokenCount)));
  }

  // Provider badges
  const badges = installations
    .map((s) => providerBadge(s.provider, s.providerLabel))
    .join(" ");
  lines.push(label("  Installed in", badges));

  // Eval summary block
  lines.push("");
  lines.push(useColor() ? ansi.bold("  Eval Score:") : "  Eval Score:");
  if (refEvalSummaries.length > 0) {
    const multipleProviders = refEvalSummaries.length > 1;
    for (const ev of refEvalSummaries) {
      const overallColored = colorEvalScore(ev.overallScore);
      const providerLabel = ev.providerId
        ? `${ev.providerId}@${ev.providerVersion ?? "?"}`
        : "quality";
      if (multipleProviders) {
        lines.push(
          `    ${providerLabel}: ${overallColored} / 100  (${ev.grade})`,
        );
      } else {
        lines.push(`    Overall: ${overallColored} / 100  (${ev.grade})`);
      }
      const evVer = ev.evaluatedVersion
        ? ` — version ${ev.evaluatedVersion}`
        : "";
      lines.push(
        `    ${useColor() ? ansi.dim("Evaluated:") : "Evaluated:"} ${ev.evaluatedAt}${evVer}`,
      );
      if (ev.categories.length > 0) {
        for (const c of ev.categories) {
          lines.push(`      ${c.name.padEnd(28)} ${c.score}/${c.max}`);
        }
      }
    }
  } else {
    lines.push(
      useColor()
        ? ansi.dim(
            `    Not available — run \`asm eval ${ref.path}\` to generate one.`,
          )
        : `    Not available — run \`asm eval ${ref.path}\` to generate one.`,
    );
  }

  // ── Description ──
  if (ref.description) {
    lines.push("");
    lines.push(useColor() ? ansi.bold("  Description:") : "  Description:");
    const wrapped = wordWrap(ref.description, 72);
    for (const wl of wrapped) {
      lines.push("    " + wl);
    }
  }

  // ── Allowed Tools ──
  if (ref.allowedTools && ref.allowedTools.length > 0) {
    lines.push("");
    lines.push(useColor() ? ansi.bold("  Allowed Tools:") : "  Allowed Tools:");
    lines.push(`    ${formatAllowedTools(ref.allowedTools)}`);
    if (refToolWarning) {
      lines.push(
        `    ${useColor() ? ansi.yellow("\u26A0") : "!"} ${refToolWarning}`,
      );
    }
  }

  // ── Installations ──
  lines.push("");
  const instHeader = `  Installations (${installations.length})`;
  lines.push(useColor() ? ansi.bold(instHeader) : instHeader);

  for (const s of installations) {
    const provider = colorProvider(s.provider, s.providerLabel);
    const type = s.isSymlink ? "symlink" : "directory";
    const scope = ansi.dim(s.scope);

    lines.push(`    ${provider} (${scope}, ${type})`);
    lines.push(`      ${ansi.dim("Path:")} ${shortenPath(s.path)}`);
    if (s.isSymlink && s.symlinkTarget) {
      lines.push(`      ${ansi.dim("Target:")} ${s.symlinkTarget}`);
    }
  }

  // ── Warnings (aggregate) ──
  // The library row is text context for the Library section only. When an
  // installation matches, its copy of any shared SKILL.md warning is the
  // authoritative one; aggregating the library twin too would duplicate it.
  const warningSources = installations.length > 0 ? installations : skills;
  const allWarnings = warningSources.flatMap((s) => {
    if (!s.warnings || s.warnings.length === 0) return [];
    return s.warnings.map((w) => ({ ...w, provider: s.providerLabel }));
  });

  if (allWarnings.length > 0) {
    lines.push("");
    const warnHeader = `  Warnings (${allWarnings.length})`;
    lines.push(useColor() ? ansi.bold(warnHeader) : warnHeader);
    for (const w of allWarnings) {
      const icon = useColor() ? ansi.yellow("!") : "!";
      lines.push(`    ${icon} [${w.category}] ${w.message}`);
    }
  }

  // ── Library ──
  if (librarySkill) {
    lines.push("");
    lines.push(useColor() ? ansi.bold("  Library") : "  Library");
    lines.push(label("    Path", shortenPath(librarySkill.path)));
  }

  lines.push("");
  return lines.join("\n");
}
