// Property test for 821361a (#105): the gh-unavailable / unauthenticated
// fallback of publishSkill returned success:true without validating the
// manifest. Documented by buildFallbackResult ("Generates and validates the
// manifest before returning") and the commit message ("Add validateManifest()
// call in fallback paths before returning").
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { execFileSync } from "child_process";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { publishSkill } from "../publisher";
import { validateManifest } from "../registry";
import type { PublishResult, SecurityAuditReport } from "../utils/types";

const SEED = 105;
// The registry's documented name and author patterns (src/registry.ts).
const NAME_OK = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
const AUTHOR_OK = /^[a-zA-Z0-9_-]+$/;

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
  repo = await mkdtemp(join(tmpdir(), "prop-821361a-"));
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

const name = fc.oneof(
  fc.stringMatching(/^[a-z0-9]([a-z0-9-]{0,10}[a-z0-9])?$/),
  fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9_!.-]{0,10}$/),
);
const creator = fc.option(
  fc.constantFrom("testuser", "Some_User-1", "bad user", "user@example"),
  { nil: undefined },
);
const gh = fc.constantFrom<GhStatus>(
  { available: false, authenticated: false, login: null },
  { available: true, authenticated: false, login: null },
);

async function publishFallback(
  skillName: string,
  skillCreator: string | undefined,
  status: GhStatus,
): Promise<PublishResult> {
  await writeFile(join(repo, "SKILL.md"), skillMd(skillName, skillCreator));
  return publishSkill({
    path: repo,
    dryRun: true,
    force: false,
    yes: true,
    _auditFn: fakeAudit,
    _checkGhCliFn: async () => status,
  });
}

describe("publish fallback validates its manifest (821361a, #105)", () => {
  it("succeeds exactly when the manifest passes validateManifest", async () => {
    await fc.assert(
      fc.asyncProperty(name, creator, gh, async (n, c, status) => {
        const result = await publishFallback(n, c, status);
        expect(result.manifest).not.toBeNull();
        expect(result.manifest?.name).toBe(n);
        const errors = validateManifest(result.manifest);
        expect(result.success).toBe(errors.length === 0);
        expect(result.success).toBe(
          NAME_OK.test(n) && AUTHOR_OK.test(c ?? "unknown"),
        );
        expect(result.prUrl).toBeNull();
        if (result.success) {
          expect(result.error).toBeNull();
          expect(result.fallback).toBe(true);
          expect(result.fallbackReason).toBe(
            status.available ? "gh CLI not authenticated" : "gh CLI not found",
          );
        } else {
          expect(result.error).toContain("Manifest validation failed");
        }
      }),
      { seed: SEED, numRuns: 10 },
    );
  });

  it("rejects a name outside the registry pattern, keeps a valid one", async () => {
    const off: GhStatus = {
      available: false,
      authenticated: false,
      login: null,
    };
    const bad = await publishFallback("My_Skill!", "testuser", off);
    expect(bad.success).toBe(false);
    expect(bad.error).toContain("Manifest validation failed");
    expect(bad.error).toContain("name");

    const good = await publishFallback("test-skill", "testuser", off);
    expect(good.success).toBe(true);
    expect(validateManifest(good.manifest)).toEqual([]);
  });
});
