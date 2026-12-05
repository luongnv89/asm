// Property test for d49ce84 (#822): updateSkills dropped every entry whose
// update check errored (an unreachable source), so the run looked up to date.
// Documented in updateSkills: "Entries whose check errored ... are reported as
// failed, never dropped as if they were up to date (#822)" and by the #822
// case in src/updater.test.ts.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { updateSkills } from "../updater";
import type {
  OutdatedEntry,
  OutdatedStatus,
  OutdatedSummary,
  UpdateResult,
} from "../updater-core";
import type { LockEntry, LockFile } from "../utils/types";

const SEED = 822;
const status = fc.constantFrom<OutdatedStatus>(
  "outdated",
  "removed-upstream",
  "up-to-date",
  "untracked",
  "error",
);
const checkError = fc.option(
  fc.constantFrom(
    "Failed to fetch remote commit",
    "Cannot determine remote URL",
    "",
  ),
  { nil: undefined },
);

function entry(
  name: string,
  entryStatus: OutdatedStatus,
  error: string | undefined,
): OutdatedEntry {
  return {
    name,
    installedCommit: "aaa",
    latestCommit: entryStatus === "error" ? "unknown" : "bbb",
    source: `github:user/${name}`,
    sourceType: "github",
    status: entryStatus,
    ...(entryStatus === "error" && error !== undefined ? { error } : {}),
  };
}

const entries = fc
  .uniqueArray(
    fc.record({
      suffix: fc.stringMatching(/^[a-z0-9]{1,6}$/),
      status,
      error: checkError,
    }),
    { selector: (r) => r.suffix, maxLength: 8 },
  )
  .map((rows) => rows.map((r) => entry(`sk-${r.suffix}`, r.status, r.error)));

function lockEntry(name: string): LockEntry {
  return {
    source: `github:user/${name}`,
    commitHash: "aaa",
    ref: "main",
    installedAt: "2026-01-01T00:00:00.000Z",
    provider: "claude",
    sourceType: "github",
  };
}

function overridesFor(list: OutdatedEntry[]) {
  const skills: Record<string, LockEntry> = {};
  for (const e of list) skills[e.name] = lockEntry(e.name);
  const count = (s: OutdatedStatus) =>
    list.filter((e) => e.status === s).length;
  const summary: OutdatedSummary = {
    entries: list,
    outdatedCount: count("outdated"),
    removedUpstreamCount: count("removed-upstream"),
    upToDateCount: count("up-to-date"),
    untrackedCount: count("untracked"),
    errorCount: count("error"),
  };
  return {
    readLockFn: async (): Promise<LockFile> => ({ version: 1, skills }),
    checkOutdatedFn: async (): Promise<OutdatedSummary> => summary,
    updateSkillFn: async (name: string): Promise<UpdateResult> => updated(name),
  };
}

function updated(name: string): UpdateResult {
  return { name, status: "updated", oldCommit: "aaa", newCommit: "bbb" };
}

function failed(e: OutdatedEntry): UpdateResult {
  return {
    name: e.name,
    status: "failed",
    reason: e.error || "Failed to check for updates",
  };
}

describe("updateSkills reports check errors (d49ce84, #822)", () => {
  it("reports every errored entry as failed, after the updates", async () => {
    await fc.assert(
      fc.asyncProperty(entries, async (list) => {
        const errored = list.filter((e) => e.status === "error");
        const updatable = list.filter(
          (e) => e.status === "outdated" || e.status === "removed-upstream",
        );

        const summary = await updateSkills(null, false, overridesFor(list));

        expect(summary.results).toEqual([
          ...updatable.map((e) => updated(e.name)),
          ...errored.map(failed),
        ]);
        expect(summary.failedCount).toBe(errored.length);
        expect(summary.updatedCount).toBe(updatable.length);
        expect(summary.skippedCount).toBe(0);
      }),
      { seed: SEED },
    );
  });

  it("reports an errored entry asked for by name, in any case", async () => {
    await fc.assert(
      fc.asyncProperty(
        entries,
        checkError,
        fc.nat(8),
        async (others, error, at) => {
          const target = entry("zz-target", "error", error);
          const list = [...others];
          list.splice(at % (others.length + 1), 0, target);

          const summary = await updateSkills(
            ["ZZ-TARGET"],
            false,
            overridesFor(list),
          );

          expect(summary.results).toEqual([failed(target)]);
          expect(summary.failedCount).toBe(1);
          expect(summary.updatedCount).toBe(0);
        },
      ),
      { seed: SEED },
    );
  });

  it("reports the unreachable source from the issue", async () => {
    const list = [
      entry("skill-a", "error", "Failed to fetch remote commit"),
      entry("skill-b", "outdated", undefined),
    ];
    const summary = await updateSkills(null, false, overridesFor(list));
    expect(summary.results).toEqual([
      updated("skill-b"),
      {
        name: "skill-a",
        status: "failed",
        reason: "Failed to fetch remote commit",
      },
    ]);
    expect(summary.failedCount).toBe(1);
  });
});
