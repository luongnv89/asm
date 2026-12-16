// Property test for c90a098 (#326): inspectSkillForInstall returned an
// out-of-scope `crossToolLink`, so inspecting any not-yet-installed skill threw
// "crossToolLink is not defined". Documented by the fix message and by
// SkillInspection.crossToolLink: "When set, the skill exists in another tool"
// (LINK_AVAILABLE is set exactly when checkCrossToolLink finds one).
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "../cli";
import { inspectSkillForInstall } from "../commands/install-inspect";
import { parseLocalSource } from "../installer";
import type { AppConfig, ProviderConfig, SkillInfo } from "../utils/types";

const SEED = 0xc90a098;
const TOOLS = ["claude", "codex", "agents", "pi"] as const;

// What a tool's global skills folder holds under the skill's name.
type Held =
  | "absent"
  | "match"
  | "no-name"
  | "other-name"
  | "no-skill-md"
  | "disabled-match";
const LINKABLE: readonly Held[] = ["match", "no-name"];
// "absent" twice: most tools do not hold the skill.
const HELD: Held[] = [
  "absent",
  "absent",
  "match",
  "no-name",
  "other-name",
  "no-skill-md",
  "disabled-match",
];

const skillMd = (name: string | null, note: string): string =>
  `---\n${name === null ? "" : `name: ${name}\n`}version: 1.0.0\ndescription: ${note}\n---\n# Skill\n\nSay hi.\n`;

async function inspect(
  name: string,
  held: readonly Held[],
  targetIdx: number,
  installedInTarget: boolean,
) {
  const root = await mkdtemp(join(tmpdir(), "asm-prop-326-"));
  try {
    const providers: ProviderConfig[] = TOOLS.map((tool, i) => ({
      name: tool,
      label: `Tool ${tool}`,
      global: join(root, "homes", tool, "skills"),
      project: `.${tool}/skills`,
      enabled: held[i] !== "disabled-match",
    }));
    for (let i = 0; i < providers.length; i++) {
      const provider = providers[i];
      const state = held[i];
      if (state === "absent") continue;
      const dir = join(provider.global, name);
      await mkdir(dir, { recursive: true });
      if (state === "no-skill-md") continue;
      await writeFile(
        join(dir, "SKILL.md"),
        skillMd(
          state === "no-name"
            ? null
            : state === "other-name"
              ? `${name}-other`
              : name,
          "installed copy",
        ),
      );
    }
    const config = {
      version: 1,
      providers,
      customPaths: [],
      preferences: { defaultScope: "both", defaultSort: "name" },
    } as unknown as AppConfig;

    const srcRoot = join(root, "src");
    const skillDir = join(srcRoot, name);
    await mkdir(skillDir, { recursive: true });
    await writeFile(join(skillDir, "SKILL.md"), skillMd(name, "new copy"));

    const target = providers[targetIdx];
    const existing = installedInTarget
      ? [
          {
            name,
            dirName: name,
            version: "1.0.0",
            provider: target.name,
            scope: "global",
            path: join(target.global, name),
          } as unknown as SkillInfo,
        ]
      : [];
    const inspection = await inspectSkillForInstall(
      parseArgs(["node", "asm", "install", skillDir]),
      parseLocalSource(skillDir),
      srcRoot,
      skillDir,
      null,
      config,
      { kind: "provider", provider: target, allProviders: null },
      existing,
      "global",
    );
    return { inspection, providers };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("inspectSkillForInstall cross-tool link (c90a098, #326)", () => {
  it("never throws, and LINK_AVAILABLE holds exactly when another enabled tool has the skill", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[a-z][a-z0-9]{2,8}$/),
        fc.array(fc.constantFrom(...HELD), {
          minLength: TOOLS.length,
          maxLength: TOOLS.length,
        }),
        fc.nat(TOOLS.length - 1),
        fc.boolean(),
        async (name, held, targetIdx, installedInTarget) => {
          const { inspection, providers } = await inspect(
            name,
            held,
            targetIdx,
            installedInTarget,
          );
          const holderIdx = installedInTarget
            ? -1
            : held.findIndex(
                (state, i) => i !== targetIdx && LINKABLE.includes(state),
              );
          const holder = holderIdx === -1 ? null : providers[holderIdx];

          expect(inspection.skillName).toBe(name);
          expect(inspection.metadata.name).toBe(name);
          expect(inspection.installStatus === "LINK_AVAILABLE").toBe(
            inspection.crossToolLink != null,
          );
          expect(inspection.crossToolLink?.existingProvider ?? null).toBe(
            holder?.name ?? null,
          );
          if (holder) {
            expect(inspection.crossToolLink?.existingPath).toBe(
              join(holder.global, name),
            );
          } else if (installedInTarget) {
            expect(inspection.installStatus).toMatch(/^UPDATE: /);
          } else {
            expect(inspection.installStatus).toBe("NEW");
          }
        },
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("inspects a skill installed nowhere as NEW (the reported crash)", async () => {
    const { inspection } = await inspect(
      "fresh-skill",
      ["absent", "absent", "absent", "absent"],
      0,
      false,
    );
    expect(inspection.installStatus).toBe("NEW");
    expect(inspection.crossToolLink).toBeNull();
  });

  it("offers the link when another tool already holds the skill", async () => {
    const { inspection } = await inspect(
      "code-review",
      ["absent", "match", "absent", "absent"],
      0,
      false,
    );
    expect(inspection.installStatus).toBe("LINK_AVAILABLE");
    expect(inspection.crossToolLink?.existingProvider).toBe("codex");
  });
});
