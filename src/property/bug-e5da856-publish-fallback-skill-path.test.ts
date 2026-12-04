// Property test for e5da856 (#589): the fallback path of publishSkill (gh
// missing or not authenticated) dropped skill_path for a nested skill, and
// the path was not normalised. Documented by the commit message ("normalized
// nested manifest paths for portability") and src/publisher.test.ts
// ("fallback path preserves skill_path for nested skills").
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { execFileSync } from "child_process";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { publishSkill } from "../publisher";
import type { PublishResult, SecurityAuditReport } from "../utils/types";

const SEED = 589;

const REPORT = {
  scannedAt: "2026-01-01T00:00:00.000Z",
  skillName: "test-skill",
  skillPath: "/tmp/test",
  source: null,
  codeScans: [],
  permissions: [],
  totalFiles: 1,
  totalLines: 10,
  verdict: "safe",
  verdictReason: "No issues found",
} as unknown as SecurityAuditReport;

const fakeAudit = async (): Promise<SecurityAuditReport> => REPORT;

type GhStatus = {
  available: boolean;
  authenticated: boolean;
  login: string | null;
};

// Run git on the scratch repo only: a hook's GIT_DIR must not redirect it.
function git(cwd: string, args: string[]): void {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  execFileSync(
    "git",
    [
      "-c",
      "user.email=test@example.com",
      "-c",
      "user.name=Test",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, env, stdio: "ignore" },
  );
}

function skillMd(name: string, creator: string | undefined): string {
  const lines = [
    "---",
    `name: ${name}`,
    "description: A test skill",
    "version: 1.0.0",
    "license: MIT",
  ];
  if (creator !== undefined) lines.push(`creator: ${creator}`);
  lines.push("---", "", "# Test Skill", "");
  return lines.join("\n");
}

let repo: string;

beforeAll(async () => {
  repo = await mkdtemp(join(tmpdir(), "prop-e5da856-"));
  git(repo, ["init", "-q"]);
  git(repo, [
    "remote",
    "add",
    "origin",
    "https://github.com/testuser/my-skill",
  ]);
  git(repo, ["commit", "-q", "--allow-empty", "-m", "init"]);
});

afterAll(async () => {
  await rm(repo, { recursive: true, force: true });
});

const GH_OK: GhStatus = {
  available: true,
  authenticated: true,
  login: "testuser",
};
const fallbackStatus = fc.constantFrom<GhStatus>(
  { available: false, authenticated: false, login: null },
  { available: true, authenticated: false, login: null },
);
const segments = fc.array(fc.stringMatching(/^[a-z][a-z0-9_-]{0,7}$/), {
  minLength: 1,
  maxLength: 3,
});

function publish(path: string, status: GhStatus): Promise<PublishResult> {
  return publishSkill({
    path,
    dryRun: true,
    force: false,
    yes: true,
    _auditFn: fakeAudit,
    _checkGhCliFn: async () => status,
  });
}

describe("publish skill_path with and without gh (e5da856, #589)", () => {
  it("gives a nested skill the same portable skill_path on both paths", async () => {
    await fc.assert(
      fc.asyncProperty(segments, fallbackStatus, async (segs, status) => {
        const skillDir = join(repo, ...segs);
        try {
          await mkdir(skillDir, { recursive: true });
          await writeFile(
            join(skillDir, "SKILL.md"),
            skillMd("test-skill", "testuser"),
          );
          const withGh = await publish(skillDir, GH_OK);
          const fallback = await publish(skillDir, status);

          expect(withGh.success).toBe(true);
          expect(fallback.success).toBe(true);
          expect(fallback.fallback).toBe(true);
          expect(withGh.manifest?.skill_path).toBe(segs.join("/"));
          expect(fallback.manifest?.skill_path).toBe(
            withGh.manifest?.skill_path,
          );
        } finally {
          await rm(join(repo, segs[0]), { recursive: true, force: true });
        }
      }),
      { seed: SEED, numRuns: 6 },
    );
  });

  it("keeps skills/test-skill, and sets no skill_path at the repo root", async () => {
    const off: GhStatus = {
      available: false,
      authenticated: false,
      login: null,
    };
    const skillDir = join(repo, "skills", "test-skill");
    try {
      await mkdir(skillDir, { recursive: true });
      await writeFile(
        join(skillDir, "SKILL.md"),
        skillMd("test-skill", "testuser"),
      );
      const nested = await publish(skillDir, off);
      expect(nested.success).toBe(true);
      expect(nested.manifest?.skill_path).toBe("skills/test-skill");

      await writeFile(
        join(repo, "SKILL.md"),
        skillMd("test-skill", "testuser"),
      );
      const atRoot = await publish(repo, off);
      expect(atRoot.success).toBe(true);
      expect(atRoot.manifest?.skill_path).toBeUndefined();
      expect((await publish(repo, GH_OK)).manifest?.skill_path).toBeUndefined();
    } finally {
      await rm(join(repo, "skills"), { recursive: true, force: true });
      await rm(join(repo, "SKILL.md"), { force: true });
    }
  });
});
