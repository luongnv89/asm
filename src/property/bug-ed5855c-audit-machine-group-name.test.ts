// Property test for ed5855c (#137): `asm audit --machine` read g.name, a
// field DuplicateGroup does not have, so every duplicate_groups entry lost its
// name. Documented by the commit message ("Fix DuplicateGroup.name ->
// DuplicateGroup.key in audit duplicates machine output") and by cmdAudit's
// machine block: `name: g.key`.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { runCliInProcess } from "../cli-test-harness";

const SEED = 137;
const dirNames = fc.uniqueArray(
  fc.stringMatching(/^[a-z0-9]{2,8}$/).map((s) => `sk-${s}`),
  { minLength: 1, maxLength: 3 },
);

interface MachineGroup {
  name?: unknown;
  reason?: unknown;
  count?: unknown;
  instances?: unknown[];
}

describe("audit --machine duplicate group names (ed5855c)", () => {
  let base: string;
  let runs = 0;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-prop-audit-"));
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  async function writeSkill(skillsDir: string, dirName: string, body: string) {
    await mkdir(join(skillsDir, dirName), { recursive: true });
    await writeFile(
      join(skillsDir, dirName, "SKILL.md"),
      `---\nname: ${dirName}\nversion: 1.0.0\ndescription: test skill\n---\n${body}\n`,
    );
  }

  /** Install each name globally and in the project, then audit. */
  async function auditGroups(names: string[]): Promise<MachineGroup[]> {
    const root = join(base, `run-${runs++}`);
    const home = join(root, "home");
    const cwd = join(root, "cwd");
    await mkdir(home, { recursive: true });
    await mkdir(cwd, { recursive: true });
    for (const name of names) {
      await writeSkill(join(home, ".claude", "skills"), name, `# ${name}`);
      await writeSkill(join(cwd, ".claude", "skills"), name, `# ${name}`);
    }
    const { stdout, exitCode } = await runCliInProcess(["audit", "--machine"], {
      cwd,
      env: { ...process.env, HOME: home, NO_COLOR: "1" },
    });
    expect(exitCode).toBe(0);
    const envelope = JSON.parse(stdout) as {
      command: string;
      data: { duplicate_groups: MachineGroup[] };
    };
    expect(envelope.command).toBe("audit duplicates");
    return envelope.data.duplicate_groups;
  }

  it("names every duplicate group by its key", async () => {
    await fc.assert(
      fc.asyncProperty(dirNames, async (names) => {
        const groups = await auditGroups(names);
        for (const group of groups) {
          expect(typeof group.name).toBe("string");
          expect(group.name).not.toBe("");
          expect(group.count).toBe(2);
        }
        expect(groups.map((g) => String(g.name)).sort()).toEqual(
          [...names].sort(),
        );
      }),
      { seed: SEED, numRuns: 5 },
    );
  });

  it("names the group for a skill installed globally and in the project", async () => {
    const groups = await auditGroups(["code-review"]);
    expect(groups).toHaveLength(1);
    expect(groups[0].name).toBe("code-review");
    expect(groups[0].reason).toBe("same-dirName");
  });
});
