// Property test for 053557b (#91/#298): disable/enable acts on one canonical
// on-disk source even when the user's tool/scope filter matched only one of
// several provider rows. Grouping must therefore expand a filtered match to
// every scanned sibling sharing that realPath.
import { describe, expect, test } from "vitest";
import fc from "fast-check";
import { groupBySource } from "../commands/shared";
import type { SkillInfo } from "../utils/types";

const SEED = 910298;
const NUM_RUNS = 100;

const providers = ["claude", "codex", "gemini", "agents"] as const;
const scopes = ["global", "project"] as const;

const providerArb = fc.constantFrom(...providers);
const scopeArb = fc.constantFrom(...scopes);
const providerScopeArb = fc.record({
  provider: providerArb,
  scope: scopeArb,
});

function makeSkillInfo(input: {
  provider: string;
  scope: "global" | "project";
  skillName: string;
  realPath: string;
}): SkillInfo {
  const path = `/${input.scope}/${input.provider}/${input.skillName}`;
  return {
    name: input.skillName,
    version: "1.0.0",
    description: "",
    creator: "",
    license: "",
    compatibility: "",
    allowedTools: [],
    dirName: input.skillName,
    path,
    originalPath: path,
    location: `${input.scope}-${input.provider}`,
    scope: input.scope,
    provider: input.provider,
    providerLabel: input.provider,
    isSymlink: input.provider !== "claude",
    symlinkTarget: input.provider === "claude" ? null : input.realPath,
    realPath: input.realPath,
  };
}

function expectGroupedCorrectly(matched: SkillInfo[], pool: SkillInfo[]): void {
  const groups = groupBySource(matched, pool);
  const groupPaths = groups.map((group) => group.realPath);
  expect(new Set(groupPaths).size).toBe(groupPaths.length);

  const poolByRealPath = new Map<string, SkillInfo[]>();
  for (const instance of pool) {
    const siblings = poolByRealPath.get(instance.realPath) ?? [];
    siblings.push(instance);
    poolByRealPath.set(instance.realPath, siblings);
  }

  for (const group of groups) {
    expect(group.siblings).toEqual(poolByRealPath.get(group.realPath));
  }

  for (const instance of matched) {
    expect(groups.some((group) => group.siblings.includes(instance))).toBe(
      true,
    );
  }
}

describe("toggle sibling source grouping (053557b, #91)", () => {
  test("arbitrary filtered subsets expand to every pooled sibling at the same realPath", async () => {
    const sourceArb = fc.record({
      skillToken: fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/),
      sourceToken: fc.stringMatching(/^[a-z0-9]{1,8}$/),
      occupants: fc.uniqueArray(providerScopeArb, {
        minLength: 1,
        maxLength: providers.length * scopes.length,
        selector: (occupant) => `${occupant.provider}:${occupant.scope}`,
      }),
    });
    const topologyArb = fc.record({
      sources: fc.array(sourceArb, { minLength: 1, maxLength: 5 }),
      selectionMode: fc.constantFrom("mask", "single-provider", "all"),
      mask: fc.array(fc.boolean(), { minLength: 24, maxLength: 24 }),
      selectedProvider: providerArb,
    });

    await fc.assert(
      fc.property(topologyArb, (input) => {
        const pool = input.sources.flatMap((source, sourceIndex) =>
          source.occupants.map((occupant) => {
            const skillName = `skill-${source.skillToken}`;
            return makeSkillInfo({
              provider: occupant.provider,
              scope: occupant.scope,
              skillName,
              // The source index makes distinct generated sources canonical
              // copies; occupants within one source model symlinked siblings.
              realPath: `/real/src-${sourceIndex}-${source.sourceToken}/${skillName}`,
            });
          }),
        );

        const matched =
          input.selectionMode === "all"
            ? pool
            : input.selectionMode === "single-provider"
              ? pool.filter(
                  (instance) => instance.provider === input.selectedProvider,
                )
              : pool.filter((_, index) => input.mask[index]);

        expectGroupedCorrectly(matched, pool);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  test("an empty matched set has no groups regardless of the pool", async () => {
    const occupantCountArb = fc.integer({ min: 0, max: 12 });
    await fc.assert(
      fc.property(occupantCountArb, providerArb, (count, provider) => {
        const pool = Array.from({ length: count }, (_, index) =>
          makeSkillInfo({
            provider,
            scope: index % 2 === 0 ? "global" : "project",
            skillName: `skill-${index}`,
            realPath: `/real/${index}`,
          }),
        );
        expect(groupBySource([], pool)).toEqual([]);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  test("explicit #91 repro: filtering to codex still groups the claude sibling", () => {
    const sharedRealPath = "/real/canonical/code-review";
    const claude = makeSkillInfo({
      provider: "claude",
      scope: "global",
      skillName: "code-review",
      realPath: sharedRealPath,
    });
    const codex = makeSkillInfo({
      provider: "codex",
      scope: "global",
      skillName: "code-review",
      realPath: sharedRealPath,
    });
    const pool = [claude, codex];

    const groups = groupBySource([codex], pool);

    expect(groups).toHaveLength(1);
    expect(groups[0].realPath).toBe(sharedRealPath);
    expect(groups[0].siblings).toEqual([claude, codex]);
    expect(groups[0].siblings.map((sibling) => sibling.provider)).toEqual([
      "claude",
      "codex",
    ]);
  });
});
