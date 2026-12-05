// Property test for 168c82c: a ref that is a full 40-hex commit SHA was passed
// to "git clone --branch", which accepts only branch and tag names, so every
// install pinned to a commit failed. Documented by the commit message and the
// comment in cloneWithUrl ("Commit SHAs (40-char hex) cannot be used with
// --branch; clone default branch then checkout the specific commit").
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { execFileSync } from "child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { cloneToTemp } from "../installer";
import type { ParsedSource } from "../utils/types";

const SEED = 0x168c82c;
const COMMITS = 3;

let base = "";
let repo = "";
let gitWorks = false;
const shas: string[] = [];

function git(args: string[], cwd: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

beforeAll(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-168c82c-")));
  repo = join(base, "repo");
  await mkdir(repo, { recursive: true });
  try {
    git(["init", "-q"], repo);
    for (let i = 0; i < COMMITS; i++) {
      await writeFile(join(repo, "SKILL.md"), "version " + i + "\n");
      git(["add", "-A"], repo);
      git(
        [
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@t",
          "-c",
          "commit.gpgsign=false",
          "commit",
          "-qm",
          "commit " + i,
        ],
        repo,
      );
      shas.push(git(["rev-parse", "HEAD"], repo));
    }
    gitWorks = true;
  } catch {
    gitWorks = false;
  }
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

function source(ref: string | null): ParsedSource {
  return {
    owner: "fake",
    repo: "repo",
    ref,
    subpath: null,
    cloneUrl: "file://" + repo,
    sshCloneUrl: "file://" + repo,
  };
}

/** Clone at ref and return [HEAD, content of SKILL.md]; the clone is removed. */
async function cloneAt(ref: string | null): Promise<[string, string]> {
  const dir = await cloneToTemp(source(ref), "https");
  try {
    return [
      git(["rev-parse", "HEAD"], dir),
      await readFile(join(dir, "SKILL.md"), "utf-8"),
    ];
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("cloneToTemp with a commit SHA ref (168c82c)", () => {
  it("checks out exactly the pinned commit, for any commit and either hex case", async () => {
    if (process.platform === "win32" || !gitWorks) return;
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: COMMITS - 1 }),
        fc.boolean(),
        async (index, upper) => {
          const sha = shas[index];
          expect(sha).toMatch(/^[0-9a-f]{40}$/);
          const [head, content] = await cloneAt(
            upper ? sha.toUpperCase() : sha,
          );
          expect(head).toBe(sha);
          expect(content).toBe("version " + index + "\n");
        },
      ),
      { seed: SEED, numRuns: 5 },
    );
  });

  it("clones the first commit by its SHA, and the latest with no ref", async () => {
    if (process.platform === "win32" || !gitWorks) return;
    expect(await cloneAt(shas[0])).toEqual([shas[0], "version 0\n"]);
    expect(await cloneAt(null)).toEqual([
      shas[COMMITS - 1],
      "version " + (COMMITS - 1) + "\n",
    ]);
  });
});
