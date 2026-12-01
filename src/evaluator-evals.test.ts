import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "fs/promises";
import { dirname, join } from "path";
import { tmpdir } from "os";
import {
  countEvalCases,
  describeEvalCases,
  evalCasesFinding,
} from "./evaluator-evals";
import { listSkillFiles } from "./evaluator-files";

// Eval cases a skill ships in evals/evals.json (#900).

const MARKER = "OUTSIDE-MARKER-900";

let base: string;
let skill: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "asm-test-900-"));
  skill = join(base, "skill");
  await mkdir(skill, { recursive: true });
  await writeFile(join(skill, "SKILL.md"), "# s\n");
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

async function put(rel: string, content: string, root = skill) {
  await mkdir(dirname(join(root, rel)), { recursive: true });
  await writeFile(join(root, rel), content);
}

const count = async () => countEvalCases(await listSkillFiles(skill));

const evals = (cases: unknown[]) =>
  JSON.stringify({ skill_name: "s", evals: cases });

describe("countEvalCases (#900)", () => {
  it("is 0/0 when the folder has no evals/evals.json", async () => {
    expect(await count()).toEqual({ count: 0, negativeTrigger: 0 });
  });

  it("counts every case and the negative-trigger ones; an omitted kind is a case", async () => {
    await put(
      "evals/evals.json",
      evals([
        { id: 1, kind: "happy-path", prompt: "a" },
        { id: 2, prompt: "b" },
        { id: 3, kind: "edge", prompt: "c" },
        { id: 4, kind: "happy-path", prompt: "d" },
        { id: 5, kind: "negative-trigger", prompt: "e" },
      ]),
    );
    expect(await count()).toEqual({ count: 5, negativeTrigger: 1 });
  });

  it("reads a file saved with a UTF-8 byte order mark", async () => {
    await put(
      "evals/evals.json",
      "\uFEFF" + evals([{ id: 1, kind: "negative-trigger" }]),
    );
    expect(await count()).toEqual({ count: 1, negativeTrigger: 1 });
  });

  it.each([
    ["invalid JSON", "{ evals: ["],
    ["no evals key", JSON.stringify({ skill_name: "s" })],
    ["evals not an array", JSON.stringify({ evals: { id: 1 } })],
    ["a top-level array", JSON.stringify([{ id: 1 }])],
    ["a non-object entry", evals([{ id: 1 }, "two", { id: 3 }])],
    ["a null entry", evals([null])],
  ])("reports %s as unreadable, never a partial count", async (_, body) => {
    await put("evals/evals.json", body);
    expect(await count()).toEqual({
      count: 0,
      negativeTrigger: 0,
      unreadable: true,
    });
  });

  it("does not read a file over the 512 KiB cap", async () => {
    const big = evals([{ id: 1, prompt: "x".repeat(600 * 1024) }]);
    await put("evals/evals.json", big);
    expect(await count()).toEqual({
      count: 0,
      negativeTrigger: 0,
      unreadable: true,
    });
  });

  it("does not see evals kept outside the skill folder (meta/<n>/evals)", async () => {
    await put("meta/skill/evals/evals.json", evals([{ id: 1 }]), base);
    await put("evals/evals.json", evals([{ id: 1 }]), base);
    expect(await count()).toEqual({ count: 0, negativeTrigger: 0 });
  });

  it.skipIf(process.platform === "win32")(
    "never follows an evals.json or evals folder that links out",
    async () => {
      await put(
        "outside/evals/evals.json",
        evals([{ id: 1, prompt: MARKER }]),
        base,
      );
      await mkdir(join(skill, "evals"));
      await symlink(
        join(base, "outside", "evals", "evals.json"),
        join(skill, "evals", "evals.json"),
      );
      expect(await count()).toEqual({
        count: 0,
        negativeTrigger: 0,
        unreadable: true,
      });

      await rm(join(skill, "evals"), { recursive: true });
      await symlink(join(base, "outside", "evals"), join(skill, "evals"));
      const linked = await count();
      expect(linked).toEqual({
        count: 0,
        negativeTrigger: 0,
        unreadable: true,
      });
      expect(JSON.stringify(linked)).not.toContain(MARKER);
    },
  );
});

describe("evalCasesFinding (#900)", () => {
  it("says the score is static and that evals outside the folder are not seen", () => {
    expect(evalCasesFinding({ count: 5, negativeTrigger: 1 })).toBe(
      "Static text cues only; 5 eval cases found in evals/evals.json in this folder (1 negative-trigger). The score is not a behavioural test; evals kept outside this skill folder (e.g. meta/<n>/evals) are not seen.",
    );
  });

  it("names each case: none, one, unreadable", () => {
    expect(describeEvalCases({ count: 0, negativeTrigger: 0 })).toBe(
      "no eval cases found in this folder (evals/evals.json)",
    );
    expect(describeEvalCases({ count: 1, negativeTrigger: 0 })).toBe(
      "1 eval case found in evals/evals.json in this folder (0 negative-trigger)",
    );
    expect(
      describeEvalCases({ count: 0, negativeTrigger: 0, unreadable: true }),
    ).toBe("evals/evals.json in this folder is unreadable and was not counted");
  });
});
