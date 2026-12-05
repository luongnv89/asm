// Property test for b93e99e (#115): skillInfoToRef embedded the local install
// path as installUrl, so bundles were not portable. Documented on
// skillInfoToRef: "Consults the lock file to recover the original remote
// source URL ... Falls back to the local path only for symlinked (linked)
// skills or when no lock entry exists" and by src/bundler.test.ts.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { skillInfoToRef } from "../bundler";
import type { LockEntry, LockFile, SkillInfo } from "../utils/types";

const SEED = 0xb93e99e;
const word = fc.stringMatching(/^[a-z0-9]{1,6}$/);
const source = fc
  .tuple(word, word, fc.option(word, { nil: undefined }))
  .map(
    ([owner, repo, ref]) => `github:${owner}/${repo}${ref ? `#${ref}` : ""}`,
  );

function lockEntry(entrySource: string): LockEntry {
  return {
    source: entrySource,
    commitHash: "abc123",
    ref: "main",
    installedAt: "2026-01-01T00:00:00.000Z",
    provider: "claude",
  };
}

function skill(
  name: string,
  dirName: string,
  symlinkTarget: string | null,
): SkillInfo {
  const path = `/home/user/.claude/skills/${dirName}`;
  return {
    name,
    version: "1.0.0",
    description: "A test skill",
    creator: "",
    license: "",
    compatibility: "",
    allowedTools: [],
    dirName,
    path,
    originalPath: path,
    location: "global-claude",
    scope: "global",
    provider: "claude",
    providerLabel: "Claude Code",
    isSymlink: symlinkTarget !== null,
    symlinkTarget,
    realPath: symlinkTarget ?? path,
  };
}

describe("skillInfoToRef install URL (b93e99e)", () => {
  it("uses the lock source for an installed copy, the target for a link, the path otherwise", async () => {
    await fc.assert(
      fc.asyncProperty(
        word,
        word,
        fc.constantFrom("none", "name", "dirName", "both"),
        source,
        source,
        fc.boolean(),
        async (n, d, keyedBy, nameSource, dirSource, linked) => {
          // Distinct prefixes: the name and the folder never share a lock key.
          const name = `sk-${n}`;
          const dirName = `dir-${d}`;
          const target = linked ? `/home/user/dev/${dirName}` : null;
          const info = skill(name, dirName, target);
          const lock: LockFile = { version: 1, skills: {} };
          if (keyedBy === "name" || keyedBy === "both") {
            lock.skills[name] = lockEntry(nameSource);
          }
          if (keyedBy === "dirName" || keyedBy === "both") {
            lock.skills[dirName] = lockEntry(dirSource);
          }

          const ref = await skillInfoToRef(info, lock);

          const expected =
            target !== null
              ? target
              : keyedBy === "none"
                ? info.path
                : keyedBy === "dirName"
                  ? dirSource
                  : nameSource;
          expect(ref.installUrl).toBe(expected);
          expect(ref.name).toBe(name);
          if (target === null && keyedBy !== "none") {
            expect(ref.installUrl.startsWith("github:")).toBe(true);
            expect(ref.installUrl).not.toBe(info.path);
          }
        },
      ),
      { seed: SEED },
    );
  });

  it("uses the lock source for the reported skill", async () => {
    const info = skill("my-skill", "my-skill", null);
    const lock: LockFile = {
      version: 1,
      skills: {
        "my-skill": lockEntry("github:user/repo#main:skills/my-skill"),
      },
    };
    expect((await skillInfoToRef(info, lock)).installUrl).toBe(
      "github:user/repo#main:skills/my-skill",
    );
  });
});
