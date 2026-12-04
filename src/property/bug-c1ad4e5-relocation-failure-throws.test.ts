// Property test for c1ad4e5 (#282): a failed real-folder relocation was only
// logged, so uninstall went on to repoint symlinks at an empty toPath and to
// remove the source. Documented by the commit message and the "Relocation is
// load-bearing" comment in executeRemoval (src/uninstaller.ts): it throws with
// the partial log attached and runs no repoint or removal step.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  writeFile,
} from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { executeRemoval } from "../uninstaller";
import { createDirSymlink } from "../utils/fs";
import type { RelocationInfo, RemovalPlan } from "../utils/types";

const SEED = 282;

/** Every file and link under dir: path -> content or link target. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string): Promise<void> => {
    for (const name of (await readdir(join(dir, rel))).sort()) {
      const path = rel ? rel + "/" + name : name;
      const stats = await lstat(join(dir, path));
      if (stats.isSymbolicLink()) {
        out[path] = "link:" + (await readlink(join(dir, path)));
      } else if (stats.isDirectory()) {
        await walk(path);
      } else {
        out[path] = await readFile(join(dir, path), "utf-8");
      }
    }
  };
  await walk("");
  return out;
}

interface Scenario {
  /** Why the relocation cannot happen. */
  failure: "source-missing" | "target-parent-is-a-file";
  /** Other providers whose symlinks would be repointed after a relocation. */
  repoints: number;
  ruleFiles: number;
  bodies: string[];
}
const scenario = fc.record({
  failure: fc.constantFrom<Scenario["failure"]>(
    "source-missing",
    "target-parent-is-a-file",
  ),
  repoints: fc.nat({ max: 3 }),
  ruleFiles: fc.nat({ max: 2 }),
  bodies: fc.array(fc.stringMatching(/^[a-z0-9 ]{0,30}$/), { maxLength: 4 }),
});

const AGENTS_MD = [
  "# Agents",
  "",
  "<!-- agent-skill-manager: my-skill -->",
  "Block for my-skill",
  "<!-- /agent-skill-manager: my-skill -->",
  "",
].join("\n");

async function check(base: string, s: Scenario): Promise<void> {
  const realDir = join(base, "claude", "skills", "my-skill");
  await mkdir(realDir, { recursive: true });
  await writeFile(join(realDir, "SKILL.md"), "source content");
  for (const [i, body] of s.bodies.entries()) {
    await writeFile(join(realDir, "file-" + String(i) + ".md"), body);
  }

  let fromPath: string;
  let toPath: string;
  if (s.failure === "source-missing") {
    // rename fails: nothing exists at fromPath.
    fromPath = join(base, "does", "not", "exist");
    toPath = join(base, "codex", "skills", "my-skill");
    await mkdir(dirname(toPath), { recursive: true });
    await createDirSymlink(realDir, toPath);
  } else {
    // The kept provider's skills dir cannot be created: its parent is a file.
    fromPath = realDir;
    await writeFile(join(base, "codex"), "not a directory");
    toPath = join(base, "codex", "skills", "my-skill");
  }

  const repointPaths: string[] = [];
  for (let i = 0; i < s.repoints; i++) {
    const link = join(base, "provider-" + String(i), "skills", "my-skill");
    await mkdir(dirname(link), { recursive: true });
    await createDirSymlink(realDir, link);
    repointPaths.push(link);
  }
  const ruleFiles: string[] = [];
  for (let i = 0; i < s.ruleFiles; i++) {
    const rule = join(base, "rules", "my-skill-" + String(i) + ".mdc");
    await mkdir(dirname(rule), { recursive: true });
    await writeFile(rule, "rule " + String(i));
    ruleFiles.push(rule);
  }
  const agentsMd = join(base, "AGENTS.md");
  await writeFile(agentsMd, AGENTS_MD);

  const before = await snapshot(realDir);
  const linksBefore = await Promise.all(repointPaths.map((p) => readlink(p)));

  const plan: RemovalPlan = {
    directories: [{ path: realDir, isSymlink: false }],
    ruleFiles,
    agentsBlocks: [{ file: agentsMd, skillName: "my-skill" }],
  };
  const relocation: RelocationInfo = {
    needed: true,
    fromProvider: "claude",
    fromPath,
    toProvider: "codex",
    toPath,
    repointPaths,
  };

  let thrown: unknown;
  try {
    await executeRemoval(plan, undefined, relocation);
  } catch (err) {
    thrown = err;
  }

  // It throws, and the partial log says what failed and nothing else ran.
  expect(thrown).toBeInstanceOf(Error);
  const failure = thrown as Error & { log?: string[] };
  expect(failure.message.startsWith("Failed to relocate real folder")).toBe(
    true,
  );
  const log = failure.log ?? [];
  expect(log.length).toBeGreaterThan(0);
  expect(log[log.length - 1]).toBe(failure.message);
  expect(
    log.filter((l) =>
      /^(Repointed symlink|Removed |Created symlink|Cleaned AGENTS\.md)/.test(
        l,
      ),
    ),
  ).toEqual([]);

  // The source folder, the surviving symlinks, the rule files and AGENTS.md
  // are all as they were.
  expect(await snapshot(realDir)).toEqual(before);
  for (const [i, link] of repointPaths.entries()) {
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readlink(link)).toBe(linksBefore[i]);
  }
  for (const [i, rule] of ruleFiles.entries()) {
    expect(await readFile(rule, "utf-8")).toBe("rule " + String(i));
  }
  expect(await readFile(agentsMd, "utf-8")).toBe(AGENTS_MD);
}

describe("a failed relocation throws and runs no later step (c1ad4e5, #282)", () => {
  let base: string;
  let run = 0;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-prop-c1ad4e5-"));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("rejects with the log and leaves every later target untouched", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (s: Scenario) => {
        const dir = join(base, "run-" + String(run++));
        await mkdir(dir, { recursive: true });
        await check(dir, s);
      }),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("throws for the reported failing rename", async () => {
    const dir = join(base, "reported");
    await mkdir(dir, { recursive: true });
    await check(dir, {
      failure: "source-missing",
      repoints: 0,
      ruleFiles: 0,
      bodies: [],
    });
  });
});
