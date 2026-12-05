// Property test for a8bfc45 (#105): publishSkill encoded the manifest for
// the GitHub Contents API with btoa(), which throws or corrupts non-Latin-1
// text. Documented by the commit message: "Replace btoa() with
// Buffer.from().toString('base64') for non-ASCII safety". gh and git are
// replaced by a fake runCommand; nothing is spawned.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { mkdtemp, realpath, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { publishSkill } from "../publisher";
import type { PublishResult, SecurityAuditReport } from "../utils/types";

const state = vi.hoisted(() => ({
  root: "",
  contents: [] as string[],
}));

vi.mock("../utils/spawn", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils/spawn")>();
  const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: "" });
  return {
    ...actual,
    runCommand: async (argv: string[]) => {
      const line = argv.join(" ");
      if (line === "git rev-parse --git-dir") return ok(".git\n");
      if (line === "git rev-parse HEAD") return ok("a".repeat(40) + "\n");
      if (line === "git rev-parse --show-toplevel")
        return ok(state.root + "\n");
      if (line === "git remote get-url origin")
        return ok("https://github.com/testuser/my-skill\n");
      if (argv[0] !== "gh") return { exitCode: 1, stdout: "", stderr: "" };
      for (const arg of argv) {
        if (arg.startsWith("content=")) {
          state.contents.push(arg.slice("content=".length));
        }
      }
      if (argv[1] === "pr")
        return ok("https://github.com/luongnv89/asm-registry/pull/1\n");
      if (line.includes("git/refs/heads/main"))
        return ok("b".repeat(40) + "\n");
      return ok("");
    },
  };
});

const SEED = 0xa8bfc45;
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

// Latin-1 letters, Greek, CJK and astral emoji: no whitespace, no quotes.
const codePoint = fc.oneof(
  fc.integer({ min: 0xc0, max: 0xff }),
  fc.integer({ min: 0x391, max: 0x3a1 }),
  fc.integer({ min: 0x4e00, max: 0x4fff }),
  fc.integer({ min: 0x1f600, max: 0x1f64f }),
);
const description = fc
  .array(codePoint, { minLength: 1, maxLength: 20 })
  .map((cps) => "Skill " + String.fromCodePoint(...cps));

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "prop-a8bfc45-"));
  state.root = await realpath(dir);
  state.contents = [];
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function publish(desc: string): Promise<PublishResult> {
  state.contents = [];
  await writeFile(
    join(dir, "SKILL.md"),
    [
      "---",
      "name: test-skill",
      `description: ${desc}`,
      "version: 1.0.0",
      "license: MIT",
      "---",
      "",
      "# Test Skill",
      "",
    ].join("\n"),
  );
  return publishSkill({
    path: dir,
    dryRun: false,
    force: false,
    yes: true,
    _auditFn: async (): Promise<SecurityAuditReport> => REPORT,
    _checkGhCliFn: async () => ({
      available: true,
      authenticated: true,
      login: "testuser",
    }),
  });
}

function expectRoundTrip(result: PublishResult, desc: string): void {
  expect(result.error).toBeNull();
  expect(result.success).toBe(true);
  expect(result.manifest?.description).toBe(desc);
  expect(state.contents).toHaveLength(1);
  const decoded = Buffer.from(state.contents[0], "base64").toString("utf-8");
  expect(decoded).toBe(JSON.stringify(result.manifest, null, 2) + "\n");
  expect((JSON.parse(decoded) as { description: string }).description).toBe(
    desc,
  );
}

describe("published manifest content is UTF-8 base64 (a8bfc45, #105)", () => {
  it("decodes back to the manifest for any non-ASCII description", async () => {
    await fc.assert(
      fc.asyncProperty(description, async (desc) => {
        expectRoundTrip(await publish(desc), desc);
      }),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("round trips accented, CJK and emoji text", async () => {
    const desc =
      "R" +
      String.fromCodePoint(0xe9) +
      "sum" +
      String.fromCodePoint(0xe9) +
      " helper " +
      String.fromCodePoint(0x65e5, 0x672c, 0x8a9e, 0x1f600);
    expectRoundTrip(await publish(desc), desc);
  });
});
