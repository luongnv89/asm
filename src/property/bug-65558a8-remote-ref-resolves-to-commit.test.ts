// Property test for 65558a8 (#368): getLatestRemoteCommit returned the tag
// object's OID for an annotated tag, not the commit it names, and resolved a
// name that is both a branch and a tag unpredictably. Documented by the
// comment in getLatestRemoteCommit (src/updater-core.ts: "Ask for the peeled
// form too so annotated tags resolve to commits") and by the #368 tests in
// src/updater.test.ts ("resolves an annotated tag to its commit OID",
// "prefers a short branch ref over an ambiguous annotated tag").
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { execFile } from "child_process";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";
import { getLatestRemoteCommit } from "../updater-core";

const SEED = 368;

const exec = promisify(execFile);
async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "tag.gpgsign=false",
      ...args,
    ],
    { cwd, env: { ...process.env, GIT_DEFAULT_HASH: "sha1" } },
  );
  return stdout.trim();
}

const BRANCHES = ["main", "dev", "shared", "release/1.0"];
const ANNOTATED = ["v1", "v2.0.0", "shared", "rel/annotated"];
const LIGHTWEIGHT = ["lw", "v0-light"];
const MISSING = ["nope", "v9", "refs/heads/nope", "refs/tags/nope"];

describe("getLatestRemoteCommit resolves every ref to a commit (65558a8, #368)", () => {
  let base: string;
  let bare: string;
  let url: string;

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-prop-65558a8-"));
    const work = join(base, "work");
    bare = join(base, "repo.git");
    await mkdir(work, { recursive: true });
    await git(base, "init", "-q", "-b", "main", work);
    let n = 0;
    const commit = async (): Promise<string> => {
      await writeFile(join(work, "file.txt"), "commit " + String(n++) + "\n");
      await git(work, "add", "-A");
      await git(work, "commit", "-q", "-m", "c" + String(n));
      return git(work, "rev-parse", "HEAD");
    };
    const root = await commit();
    // Each tag names its own commit; every branch then moves past them, so
    // no branch tip, tag object and tagged commit share an OID.
    for (const tag of ANNOTATED) {
      await commit();
      await git(work, "tag", "-a", "-m", "annotated " + tag, tag);
    }
    for (const tag of LIGHTWEIGHT) {
      await commit();
      await git(work, "tag", tag);
    }
    for (const branch of BRANCHES) {
      await git(work, "checkout", "-q", "-B", branch, root);
      await commit();
    }
    await git(work, "checkout", "-q", "main");
    await git(base, "clone", "-q", "--bare", work, bare);
    url = "file://" + bare;
  });
  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  /** The commit git itself resolves a fully qualified ref to, or null. */
  async function commitOf(fullRef: string): Promise<string | null> {
    try {
      return await git(bare, "rev-parse", "--verify", fullRef + "^{commit}");
    } catch {
      return null;
    }
  }

  /** The documented resolution: HEAD, a full ref, else branch before tag. */
  async function expected(ref: string | null): Promise<string | null> {
    if (ref === null || ref === "HEAD") return commitOf("HEAD");
    if (ref.startsWith("refs/")) return commitOf(ref);
    return (
      (await commitOf("refs/heads/" + ref)) ??
      (await commitOf("refs/tags/" + ref))
    );
  }

  const ref = fc.oneof(
    fc.constantFrom<string | null>(null, "HEAD"),
    fc.constantFrom(...BRANCHES),
    fc.constantFrom(...ANNOTATED),
    fc.constantFrom(...LIGHTWEIGHT),
    fc.constantFrom(...BRANCHES).map((b) => "refs/heads/" + b),
    fc.constantFrom(...ANNOTATED, ...LIGHTWEIGHT).map((t) => "refs/tags/" + t),
    fc.constantFrom(...MISSING),
  );

  it("returns the commit git resolves the ref to, never a tag object", async () => {
    await fc.assert(
      fc.asyncProperty(ref, async (name) => {
        const got = await getLatestRemoteCommit(url, name);
        expect(got).toBe(await expected(name));
        if (got !== null) {
          expect(await git(bare, "cat-file", "-t", got)).toBe("commit");
        }
      }),
      { seed: SEED, numRuns: 40 },
    );
  });

  it("an annotated tag resolves to its commit, and a branch wins over a tag of the same name", async () => {
    const tagObject = await git(bare, "rev-parse", "refs/tags/v1");
    const tagged = await git(bare, "rev-parse", "refs/tags/v1^{commit}");
    expect(tagObject).not.toBe(tagged);
    expect(await getLatestRemoteCommit(url, "v1")).toBe(tagged);

    const branch = await git(bare, "rev-parse", "refs/heads/shared");
    const sharedTag = await git(bare, "rev-parse", "refs/tags/shared^{commit}");
    expect(branch).not.toBe(sharedTag);
    expect(await getLatestRemoteCommit(url, "shared")).toBe(branch);
    expect(await getLatestRemoteCommit(url, "refs/tags/shared")).toBe(
      sharedTag,
    );
  });
});
