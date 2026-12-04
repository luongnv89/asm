// Property test for d393e1f (#986): repo-wide discovery walked into a skill's
// docs folder (<name>-docs/ beside <name>/, meta/<name>/ beside skills/<name>/
// or extras/<name>/) and listed the fixture skills kept there. Documented by
// the isSkillDocsFolder doc comment in src/skill-docs-folder.ts and by
// "discoverSkills skips a skill's docs folders (#986)" in src/installer.test.ts.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { discoverSkills } from "../installer-core";

const SEED = 986;

type Kind =
  | "skill-with-docs"
  | "skill-with-meta"
  | "extras-with-meta"
  | "docs-is-skill"
  | "orphan-docs"
  | "orphan-meta";

interface Layout {
  /** Every folder that gets a SKILL.md. */
  all: string[];
  /** The folders discovery must list. */
  listed: string[];
}

function layoutOf(name: string, kind: Kind, fixture: string): Layout {
  switch (kind) {
    case "skill-with-docs": {
      const skill = "skills/" + name;
      const fx = "skills/" + name + "-docs/evals/files/" + fixture;
      return { all: [skill, fx], listed: [skill] };
    }
    case "skill-with-meta": {
      const skill = "skills/" + name;
      const fx = "meta/" + name + "/evals/files/" + fixture;
      return { all: [skill, fx], listed: [skill] };
    }
    case "extras-with-meta": {
      const skill = "extras/" + name;
      const fx = "meta/" + name + "/evals/files/" + fixture;
      return { all: [skill, fx], listed: [skill] };
    }
    case "docs-is-skill": {
      // A <name>-docs folder with its own SKILL.md is a skill.
      const both = ["skills/" + name, "skills/" + name + "-docs"];
      return { all: both, listed: both };
    }
    case "orphan-docs": {
      // No sibling <name>/SKILL.md: walked as before.
      const inner = ["skills/" + name + "-docs/" + fixture];
      return { all: inner, listed: inner };
    }
    case "orphan-meta": {
      // No skills/<name> or extras/<name>: walked as before.
      const inner = ["meta/" + name + "/evals/files/" + fixture];
      return { all: inner, listed: inner };
    }
  }
}

const RESERVED = new Set(["meta", "skills", "extras"]);
const name = fc
  .stringMatching(/^[a-z][a-z0-9]{1,6}$/)
  .filter((n: string) => !RESERVED.has(n));
const kind = fc.constantFrom<Kind>(
  "skill-with-docs",
  "skill-with-meta",
  "extras-with-meta",
  "docs-is-skill",
  "orphan-docs",
  "orphan-meta",
);
const item = fc.record({ name, kind, fixture: name });
type Item = { name: string; kind: Kind; fixture: string };

const skillMd = (id: string): string =>
  "---\nname: " + id + "\nversion: 1.0.0\ndescription: d\n---\n# " + id + "\n";

async function build(root: string, items: Item[]): Promise<Layout> {
  const total: Layout = { all: [], listed: [] };
  for (const entry of items) {
    const layout = layoutOf(entry.name, entry.kind, entry.fixture);
    total.all.push(...layout.all);
    total.listed.push(...layout.listed);
  }
  for (const rel of total.all) {
    const dir = join(root, ...rel.split("/"));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), skillMd(rel.replace(/\//g, "-")));
  }
  return total;
}

describe("discovery skips a skill's docs folders (d393e1f, #986)", () => {
  let base: string;
  let run = 0;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-prop-d393e1f-"));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("never lists a SKILL.md under a docs folder owned by an existing skill", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(item, {
          minLength: 1,
          maxLength: 5,
          selector: (i: Item) => i.name,
        }),
        async (items: Item[]) => {
          const root = join(base, "repo-" + String(run++));
          await mkdir(root, { recursive: true });
          const layout = await build(root, items);

          const found = await discoverSkills(root);
          expect(found.map((s) => s.relPath).sort()).toEqual(
            [...layout.listed].sort(),
          );

          // The sweep that must see every SKILL.md still walks docs folders.
          const everything = await discoverSkills(root, 5, undefined, {
            includeDocsFolders: true,
          });
          expect(everything.map((s) => s.relPath).sort()).toEqual(
            [...layout.all].sort(),
          );
        },
      ),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("does not list the reported fixtures", async () => {
    const root = join(base, "reported");
    await build(root, [
      { name: "x", kind: "skill-with-docs", fixture: "fixture" },
      { name: "y", kind: "skill-with-meta", fixture: "f" },
    ]);
    const found = await discoverSkills(root);
    expect(found.map((s) => s.relPath).sort()).toEqual([
      "skills/x",
      "skills/y",
    ]);
  });
});
