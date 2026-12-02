import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "fs/promises";
import { dirname, join } from "path";
import { tmpdir } from "os";
import {
  countEvalCases,
  describeEvalCases,
  describeRouting,
  evalCasesFinding,
  evalCasesReport,
  findEvalCase,
  MAX_EXPECTED_LOAD_WARNINGS,
  MISSING_EXPECTED_LOAD,
} from "./evaluator-evals";
import { listSkillFiles } from "./evaluator-files";

/** Routing counts of a case set with no `expected_loads` (#952). */
const ZERO_ROUTING = { routing: 0, filesCovered: 0, filesTotal: 0 };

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
    expect(await count()).toEqual({
      count: 0,
      negativeTrigger: 0,
      ...ZERO_ROUTING,
    });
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
    expect(await count()).toEqual({
      count: 5,
      negativeTrigger: 1,
      ...ZERO_ROUTING,
    });
  });

  it("reads a file saved with a UTF-8 byte order mark", async () => {
    await put(
      "evals/evals.json",
      "\uFEFF" + evals([{ id: 1, kind: "negative-trigger" }]),
    );
    expect(await count()).toEqual({
      count: 1,
      negativeTrigger: 1,
      ...ZERO_ROUTING,
    });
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
      ...ZERO_ROUTING,
      unreadable: true,
    });
  });

  it("does not read a file over the 512 KiB cap", async () => {
    const big = evals([{ id: 1, prompt: "x".repeat(600 * 1024) }]);
    await put("evals/evals.json", big);
    expect(await count()).toEqual({
      count: 0,
      negativeTrigger: 0,
      ...ZERO_ROUTING,
      unreadable: true,
    });
  });

  it("does not see evals kept outside the skill folder (meta/<n>/evals)", async () => {
    await put("meta/skill/evals/evals.json", evals([{ id: 1 }]), base);
    await put("evals/evals.json", evals([{ id: 1 }]), base);
    expect(await count()).toEqual({
      count: 0,
      negativeTrigger: 0,
      ...ZERO_ROUTING,
    });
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
        ...ZERO_ROUTING,
        unreadable: true,
      });

      await rm(join(skill, "evals"), { recursive: true });
      await symlink(join(base, "outside", "evals"), join(skill, "evals"));
      const linked = await count();
      expect(linked).toEqual({
        count: 0,
        negativeTrigger: 0,
        ...ZERO_ROUTING,
        unreadable: true,
      });
      expect(JSON.stringify(linked)).not.toContain(MARKER);
    },
  );
});

describe("expected_loads routing coverage (#952)", () => {
  const report = async () => evalCasesReport(await listSkillFiles(skill));

  beforeEach(async () => {
    await put("references/a.md", "a");
    await put("references/b.md", "b");
    await put("references/deep/c.md", "c");
    await put("scripts/run.py", "print()");
    await put("assets/LICENSE", "x"); // never cited: not on-demand
    await put("README.md", "r");
  });

  it("counts routing cases and the on-demand files they name", async () => {
    await put(
      "evals/evals.json",
      evals([
        {
          id: 1,
          prompt: "a",
          expected_loads: {
            skill: "s",
            files: ["references/a.md", "./scripts/run.py"],
            avoid: ["curl "],
          },
        },
        {
          id: 2,
          prompt: "b",
          expected_loads: { skill: "s", files: ["references/a.md"] },
        },
        {
          id: 3,
          kind: "negative-trigger",
          prompt: "c",
          expected_loads: { skill: null },
        },
        { id: 4, prompt: "d" },
      ]),
    );
    const { evalCases, warnings } = await report();
    expect(evalCases).toEqual({
      count: 4,
      negativeTrigger: 1,
      routing: 3,
      filesCovered: 2,
      filesTotal: 4,
    });
    expect(warnings).toEqual([]);
    expect(describeRouting(evalCases)).toBe(
      "routing cases: 3 · on-demand files with a routing case: 2 of 4",
    );
  });

  it("names an in-folder file that is not on-demand without counting or warning", async () => {
    await put(
      "evals/evals.json",
      evals([
        {
          id: 1,
          expected_loads: {
            files: ["README.md", "SKILL.md", "assets/LICENSE", "references"],
          },
        },
      ]),
    );
    const { evalCases, warnings } = await report();
    expect(evalCases.filesCovered).toBe(0);
    expect(evalCases.filesTotal).toBe(4);
    expect(warnings).toEqual([]);
  });

  it("reports all routing fields as 0, and no line, without expected_loads", async () => {
    await put("evals/evals.json", evals([{ id: 1 }, { id: 2 }]));
    const { evalCases, warnings } = await report();
    expect(evalCases).toEqual({
      count: 2,
      negativeTrigger: 0,
      ...ZERO_ROUTING,
    });
    expect(warnings).toEqual([]);
    expect(describeRouting(evalCases)).toBeNull();
  });

  it("warns once per path that is missing or points outside the folder", async () => {
    await put(
      "evals/evals.json",
      evals([
        {
          id: 1,
          expected_loads: {
            files: [
              "references/gone.md",
              "/etc/passwd",
              "../outside.md",
              "references/../../x.md",
              "C:\\x.md",
              "references\\..\\..\\y.md",
              ".",
            ],
          },
        },
        { id: 2, expected_loads: { files: ["references/gone.md"] } },
      ]),
    );
    const { evalCases, warnings } = await report();
    expect(evalCases.routing).toBe(2);
    expect(evalCases.filesCovered).toBe(0);
    expect(warnings.every((w) => w.code === MISSING_EXPECTED_LOAD)).toBe(true);
    expect(warnings.every((w) => w.file === "evals/evals.json")).toBe(true);
    const messages = warnings.map((w) => w.message);
    expect(messages).toEqual([
      'evals/evals.json: expected_loads names "references/gone.md", which is not in this folder',
      'evals/evals.json: expected_loads names ".", which is not in this folder',
      'evals/evals.json: expected_loads names "/etc/passwd", which points outside this folder',
      'evals/evals.json: expected_loads names "../outside.md", which points outside this folder',
      'evals/evals.json: expected_loads names "references/../../x.md", which points outside this folder',
      'evals/evals.json: expected_loads names "C:\\x.md", which points outside this folder',
      'evals/evals.json: expected_loads names "references\\..\\..\\y.md", which points outside this folder',
    ]);
  });

  it.skipIf(process.platform === "win32")(
    "treats a path through a link out of the folder as outside, never read",
    async () => {
      await put("outside/refs/x.md", MARKER, base);
      await symlink(join(base, "outside", "refs"), join(skill, "templates"));
      await put(
        "evals/evals.json",
        evals([{ id: 1, expected_loads: { files: ["templates/x.md"] } }]),
      );
      const { evalCases, warnings } = await report();
      expect(evalCases.filesCovered).toBe(0);
      expect(warnings.map((w) => w.message)).toEqual([
        'evals/evals.json: expected_loads names "templates/x.md", which points outside this folder',
      ]);
      expect(JSON.stringify(warnings)).not.toContain(MARKER);
    },
  );

  it("strips control bytes and clips long paths in the warning", async () => {
    await put(
      "evals/evals.json",
      evals([
        {
          id: 1,
          expected_loads: {
            files: [
              "references/\x1b[31mred.md",
              "references/" + "x".repeat(500),
            ],
          },
        },
      ]),
    );
    const { warnings } = await report();
    expect(warnings).toHaveLength(2);
    expect(warnings[0]!.message).not.toContain("\x1b");
    expect(warnings[1]!.message.length).toBeLessThan(220);
    expect(warnings[1]!.message).toContain("…");
  });

  it("never cuts a surrogate pair when it clips a path", async () => {
    const path = "references/" + "x".repeat(108) + "😀tail.md";
    await put(
      "evals/evals.json",
      evals([{ id: 1, expected_loads: { files: [path] } }]),
    );
    const { warnings } = await report();
    expect(warnings[0]!.message).toBe(
      `evals/evals.json: expected_loads names "references/${"x".repeat(108)}…", which is not in this folder`,
    );
  });

  it("warns once for spellings of the same missing path", async () => {
    await put(
      "evals/evals.json",
      evals([
        {
          id: 1,
          expected_loads: {
            files: [
              "references/gone.md",
              "./references/gone.md",
              "references//gone.md",
            ],
          },
        },
      ]),
    );
    const { warnings } = await report();
    expect(warnings.map((w) => w.message)).toEqual([
      'evals/evals.json: expected_loads names "references/gone.md", which is not in this folder',
    ]);
  });

  it("caps the listed warnings and sums the rest", async () => {
    const files = Array.from(
      { length: 5000 },
      (_, i) => `references/no-${i}.md`,
    );
    await put(
      "evals/evals.json",
      evals([{ id: 1, expected_loads: { files } }]),
    );
    const started = Date.now();
    const { evalCases, warnings } = await report();
    expect(Date.now() - started).toBeLessThan(2000);
    expect(evalCases.routing).toBe(1);
    expect(warnings).toHaveLength(MAX_EXPECTED_LOAD_WARNINGS + 1);
    expect(warnings.at(-1)!.message).toBe(
      `evals/evals.json: ${5000 - MAX_EXPECTED_LOAD_WARNINGS} more expected_loads path(s) missing from or outside this folder, not listed`,
    );
  });

  it.each([
    ["expected_loads null", { expected_loads: null }],
    ["expected_loads an array", { expected_loads: ["references/a.md"] }],
    ["expected_loads a string", { expected_loads: "references/a.md" }],
    ["skill a number", { expected_loads: { skill: 1 } }],
    ["files a string", { expected_loads: { files: "references/a.md" } }],
    [
      "files with a non-string",
      { expected_loads: { files: ["references/a.md", 2] } },
    ],
    ["avoid a string", { expected_loads: { avoid: "curl " } }],
    ["avoid with null", { expected_loads: { avoid: [null] } }],
  ])(
    "makes the whole file unreadable for %s, never a partial count",
    async (_, extra) => {
      await put(
        "evals/evals.json",
        evals([
          { id: 1, expected_loads: { files: ["references/gone.md"] } },
          { id: 2, ...extra },
        ]),
      );
      expect(await report()).toEqual({
        evalCases: {
          count: 0,
          negativeTrigger: 0,
          ...ZERO_ROUTING,
          unreadable: true,
        },
        warnings: [],
      });
    },
  );

  it("ignores keys it does not know inside expected_loads", async () => {
    await put(
      "evals/evals.json",
      evals([{ id: 1, expected_loads: { skill: "s", future: { x: 1 } } }]),
    );
    const { evalCases } = await report();
    expect(evalCases.routing).toBe(1);
    expect(evalCases.unreadable).toBeUndefined();
  });
});

describe("findEvalCase (#953)", () => {
  const file = (evals: unknown, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ ...extra, evals });

  it("returns one case's expected_loads, kind and the file's skill_name", () => {
    const content = file(
      [
        {
          id: 1,
          expected_loads: {
            skill: "s",
            files: ["references/a.md"],
            avoid: ["curl "],
          },
        },
        {
          id: "neg",
          kind: "negative-trigger",
          expected_loads: { skill: null },
        },
      ],
      { skill_name: "s" },
    );
    expect(findEvalCase(content, "1")).toEqual({
      id: "1",
      kind: "happy-path",
      expectedLoads: {
        skill: "s",
        files: ["references/a.md"],
        avoid: ["curl "],
      },
      skillName: "s",
    });
    expect(findEvalCase(content, "neg")).toMatchObject({
      kind: "negative-trigger",
      expectedLoads: { skill: null },
    });
  });

  it("treats an empty or missing skill_name as none, and reads a BOM", () => {
    const content =
      String.fromCharCode(0xfeff) +
      file([{ id: 1, expected_loads: {} }], { skill_name: "" });
    expect(findEvalCase(content, "1")).toMatchObject({ skillName: null });
  });

  it("refuses what evalCasesReport would call unreadable, never a partial answer", () => {
    expect(findEvalCase("{", "1")).toEqual({ error: "not valid JSON" });
    expect(findEvalCase("[]", "1")).toMatchObject({
      error: expect.stringContaining("not an eval file"),
    });
    expect(findEvalCase(file([1]), "1")).toEqual({
      error: "an entry in evals is not an object",
    });
    // A wrongly typed expected_loads anywhere in the file, not only in the case asked for.
    expect(
      findEvalCase(
        file([
          { id: 1, expected_loads: {} },
          { id: 2, expected_loads: { files: "x" } },
        ]),
        "1",
      ),
    ).toEqual({ error: "a case has a wrongly typed expected_loads" });
  });

  it("names a missing case and a case with nothing to grade", () => {
    const content = file([{ id: 1 }, { id: { nested: 1 } }]);
    expect(findEvalCase(content, "9")).toEqual({
      error: 'no case with id "9"',
    });
    expect(findEvalCase(content, "[object Object]")).toEqual({
      error: 'no case with id "[object Object]"',
    });
    expect(findEvalCase(content, "1")).toEqual({
      error:
        'case "1" declares no expected_loads, so there is nothing to grade',
    });
  });
});

describe("evalCasesFinding (#900)", () => {
  it("says the score is static and that evals outside the folder are not seen", () => {
    expect(
      evalCasesFinding({ count: 5, negativeTrigger: 1, ...ZERO_ROUTING }),
    ).toBe(
      "Static text cues only; 5 eval cases found in evals/evals.json in this folder (1 negative-trigger). The score is not a behavioural test; evals kept outside this skill folder (e.g. meta/<n>/evals) are not seen.",
    );
  });

  it("names each case: none, one, unreadable", () => {
    expect(
      describeEvalCases({ count: 0, negativeTrigger: 0, ...ZERO_ROUTING }),
    ).toBe("no eval cases found in this folder (evals/evals.json)");
    expect(
      describeEvalCases({ count: 1, negativeTrigger: 0, ...ZERO_ROUTING }),
    ).toBe(
      "1 eval case found in evals/evals.json in this folder (0 negative-trigger)",
    );
    expect(
      describeEvalCases({
        count: 0,
        negativeTrigger: 0,
        ...ZERO_ROUTING,
        unreadable: true,
      }),
    ).toBe("evals/evals.json in this folder is unreadable and was not counted");
  });
});
