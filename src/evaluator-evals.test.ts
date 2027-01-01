import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "fs/promises";
import { spawnSync } from "child_process";
import { dirname, join, resolve } from "path";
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
/** A file found in the skill folder itself (#980). */
const IN_SKILL = { location: "skill", file: "evals/evals.json" } as const;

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
  it.each([
    ["a report", true],
    ["  ", false],
    [42, false],
  ])(
    "checks the expected_output text in a parsed case (%j)",
    async (value, expected) => {
      await put(
        "evals/evals.json",
        evals([{ id: 1 }, { id: 2, expected_output: value }]),
      );
      const result = await evalCasesReport(await listSkillFiles(skill));
      expect(result.hasExpectedOutput).toBe(expected);
    },
  );

  it("is 0/0 when the folder has no evals/evals.json", async () => {
    expect(await count()).toEqual({
      count: 0,
      negativeTrigger: 0,
      ...ZERO_ROUTING,
      searched: ["evals/evals.json"],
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
      ...IN_SKILL,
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
      ...IN_SKILL,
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
      ...IN_SKILL,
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
      ...IN_SKILL,
      count: 0,
      negativeTrigger: 0,
      ...ZERO_ROUTING,
      unreadable: true,
      notRead: "it is over 512 KiB",
    });
  });

  it("looks only inside the folder when not told where the skill is", async () => {
    await put("skill-docs/evals/evals.json", evals([{ id: 1 }]), base);
    await put("evals/evals.json", evals([{ id: 1 }]), base);
    expect(await count()).toEqual({
      count: 0,
      negativeTrigger: 0,
      ...ZERO_ROUTING,
      searched: ["evals/evals.json"],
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
        ...IN_SKILL,
        count: 0,
        negativeTrigger: 0,
        ...ZERO_ROUTING,
        unreadable: true,
        notRead: "it is a link out of the folder",
      });

      await rm(join(skill, "evals"), { recursive: true });
      await symlink(join(base, "outside", "evals"), join(skill, "evals"));
      const linked = await count();
      expect(linked).toEqual({
        ...IN_SKILL,
        count: 0,
        negativeTrigger: 0,
        ...ZERO_ROUTING,
        unreadable: true,
        notRead: "it is a link out of the folder",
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
      ...IN_SKILL,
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
      ...IN_SKILL,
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
          ...IN_SKILL,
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
  it("says the score is static and where the cases were found", () => {
    expect(
      evalCasesFinding({
        ...IN_SKILL,
        count: 5,
        negativeTrigger: 1,
        ...ZERO_ROUTING,
      }),
    ).toBe(
      "Static text cues only; 5 eval cases found in evals/evals.json in this folder (1 negative-trigger). The score is not a behavioural test.",
    );
  });

  it("names each case: none, one, unreadable", () => {
    expect(
      describeEvalCases({ count: 0, negativeTrigger: 0, ...ZERO_ROUTING }),
    ).toBe("no eval cases found (looked for evals/evals.json)");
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

  it("names the location used, what was not read, and what was looked at (#980)", () => {
    expect(
      describeEvalCases({
        location: "docs",
        file: "../s-docs/evals/evals.json",
        count: 2,
        negativeTrigger: 1,
        ...ZERO_ROUTING,
      }),
    ).toBe(
      "2 eval cases found in ../s-docs/evals/evals.json in the docs folder (1 negative-trigger)",
    );
    expect(
      describeEvalCases({
        location: "meta",
        file: "../../meta/s/evals/evals.json",
        count: 0,
        negativeTrigger: 0,
        ...ZERO_ROUTING,
      }),
    ).toBe(
      "0 eval cases found in ../../meta/s/evals/evals.json in the meta folder (0 negative-trigger)",
    );
    expect(
      describeEvalCases({
        location: "meta",
        file: "../../meta/s/evals/evals.json",
        count: 0,
        negativeTrigger: 0,
        ...ZERO_ROUTING,
        unreadable: true,
        notRead: "it is a link",
      }),
    ).toBe(
      "../../meta/s/evals/evals.json in the meta folder was not read (it is a link) and was not counted",
    );
    expect(
      describeEvalCases({
        count: 0,
        negativeTrigger: 0,
        ...ZERO_ROUTING,
        searched: ["evals/evals.json", "../s-docs/evals/evals.json"],
      }),
    ).toBe(
      "no eval cases found (looked for evals/evals.json, then ../s-docs/evals/evals.json)",
    );
    // The other outside location's file is named, never read.
    expect(
      describeEvalCases({
        location: "meta",
        file: "../../meta/s/evals/evals.json",
        count: 1,
        negativeTrigger: 0,
        ...ZERO_ROUTING,
        ignored: ["../s-docs/evals/evals.json"],
      }),
    ).toBe(
      "1 eval case found in ../../meta/s/evals/evals.json in the meta folder (0 negative-trigger); ../s-docs/evals/evals.json was not read: it is not this skill's docs folder",
    );
  });
});

// #980: evals kept beside the skill folder, in `<name>-docs/` or `meta/<name>/`.
describe("eval lookup outside the skill folder (#980)", () => {
  // <repo>/skills/foo is the skill; <repo>/skills/foo-docs and
  // <repo>/meta/foo hold its evals; <repo>/elsewhere is outside both.
  let repo: string;
  let foo: string;
  const DOCS = "skills/foo-docs/evals/evals.json";
  const META = "meta/foo/evals/evals.json";
  const DOCS_SHOWN = "../foo-docs/evals/evals.json";
  const META_SHOWN = "../../meta/foo/evals/evals.json";
  // skill-creator's docs folder is meta/foo/ when it is a real folder, else
  // foo-docs/: only that one outside location is looked at.
  const SEARCHED = ["evals/evals.json", DOCS_SHOWN];
  const SEARCHED_META = ["evals/evals.json", META_SHOWN];
  const posixOnly = process.platform === "win32" ? it.skip : it;

  beforeEach(async () => {
    repo = join(base, "repo");
    foo = join(repo, "skills", "foo");
    await put("SKILL.md", "# foo\n", foo);
  });

  const lookup = async (within?: string) =>
    evalCasesReport(await listSkillFiles(foo), {
      skillDir: foo,
      ...(within ? { within } : {}),
    });
  const ids = (n: number) =>
    evals(Array.from({ length: n }, (_, i) => ({ id: i })));

  it("finds evals in the skill folder (location 1)", async () => {
    await put("evals/evals.json", ids(1), foo);
    const { evalCases } = await lookup();
    expect(evalCases).toMatchObject({ ...IN_SKILL, count: 1 });
  });

  it("finds evals in <name>-docs/ beside the skill (location 2)", async () => {
    await put(DOCS, ids(2), repo);
    const { evalCases } = await lookup();
    expect(evalCases).toEqual({
      location: "docs",
      file: DOCS_SHOWN,
      count: 2,
      negativeTrigger: 0,
      ...ZERO_ROUTING,
    });
  });

  it("finds evals in meta/<name>/ beside the parent folder (location 3)", async () => {
    await put(META, ids(3), repo);
    const { evalCases } = await lookup();
    expect(evalCases).toEqual({
      location: "meta",
      file: META_SHOWN,
      count: 3,
      negativeTrigger: 0,
      ...ZERO_ROUTING,
    });
  });

  it("takes the skill folder first, then skill-creator's docs folder: meta/<name>/ when it is a real folder", async () => {
    await put("evals/evals.json", ids(1), foo);
    await put(DOCS, ids(2), repo);
    await put(META, ids(3), repo);
    expect((await lookup()).evalCases).toMatchObject({
      location: "skill",
      count: 1,
    });
    await rm(join(foo, "evals"), { recursive: true });
    // meta/foo/ is a real folder, so it is the docs folder: foo-docs/ is
    // named and never read.
    expect((await lookup()).evalCases).toEqual({
      location: "meta",
      file: META_SHOWN,
      count: 3,
      negativeTrigger: 0,
      ...ZERO_ROUTING,
      ignored: [DOCS_SHOWN],
    });
    await rm(join(repo, "meta", "foo"), { recursive: true });
    expect((await lookup()).evalCases).toEqual({
      location: "docs",
      file: DOCS_SHOWN,
      count: 2,
      negativeTrigger: 0,
      ...ZERO_ROUTING,
    });
  });

  it("never falls through to <name>-docs/ when meta/<name>/ exists without evals", async () => {
    await put(DOCS, evals([{ id: 1, prompt: MARKER }]), repo);
    await mkdir(join(repo, "meta", "foo", "docs"), { recursive: true });
    const { evalCases } = await lookup();
    expect(evalCases).toEqual({
      count: 0,
      negativeTrigger: 0,
      ...ZERO_ROUTING,
      searched: SEARCHED_META,
      ignored: [DOCS_SHOWN],
    });
    expect(JSON.stringify(evalCases)).not.toContain(MARKER);
    expect(describeEvalCases(evalCases)).toBe(
      `no eval cases found (looked for ${SEARCHED_META.join(", then ")}); ${DOCS_SHOWN} was not read: it is not this skill's docs folder`,
    );
  });

  it("names the two files it looked at when none exists", async () => {
    const { evalCases } = await lookup();
    expect(evalCases).toEqual({
      count: 0,
      negativeTrigger: 0,
      ...ZERO_ROUTING,
      searched: SEARCHED,
    });
    expect(describeEvalCases(evalCases)).toBe(
      `no eval cases found (looked for ${SEARCHED.join(", then ")})`,
    );
  });

  // skill-creator asks `git rev-parse --show-toplevel`; asm counts `.git` as
  // a folder holding a regular HEAD, or a gitfile (N5).
  for (const [kind, make] of [
    ["a .git folder holding HEAD", () => put(".git/HEAD", "ref: x\n", foo)],
    ["a .git file (worktree)", () => put(".git", "gitdir: ../x\n", foo)],
  ] as const) {
    it(`reads only the in-folder file of a repository top level: ${kind}`, async () => {
      await put(DOCS, ids(2), repo);
      await put(META, ids(3), repo);
      await make();
      expect((await lookup()).evalCases).toEqual({
        count: 0,
        negativeTrigger: 0,
        ...ZERO_ROUTING,
        searched: ["evals/evals.json"],
      });
    });
  }

  // A stray `.git` is not a repository: the docs folder is still read.
  for (const [kind, make] of [
    ["an empty .git folder", () => mkdir(join(foo, ".git"))],
    [
      "a .git folder whose HEAD is a folder",
      () => mkdir(join(foo, ".git", "HEAD"), { recursive: true }),
    ],
    [
      "a link named .git to a folder holding HEAD",
      async () => {
        await put("HEAD", "ref: x\n", join(base, "elsewhere-git"));
        await symlink(join(base, "elsewhere-git"), join(foo, ".git"));
      },
    ],
  ] as const) {
    posixOnly(
      `does not make the skill a repository top level: ${kind}`,
      async () => {
        await put(DOCS, ids(2), repo);
        await make();
        expect((await lookup()).evalCases).toMatchObject({
          location: "docs",
          count: 2,
        });
      },
    );
  }

  it("passes over a docs folder without evals, or a file where a folder belongs", async () => {
    await put("skills/foo-docs/README.md", "# docs\n", repo);
    await put("meta/foo", "not a folder", repo);
    // meta/foo is not a folder, so foo-docs/ is the docs folder.
    expect((await lookup()).evalCases).toMatchObject({
      count: 0,
      searched: SEARCHED,
    });
    await rm(join(repo, "meta"), { recursive: true });
    await put(META, ids(1), repo);
    expect((await lookup()).evalCases).toMatchObject({
      location: "meta",
      count: 1,
    });
  });

  it("does not widen the walk: the docs folder is not part of the skill's files", async () => {
    await put(DOCS, ids(1), repo);
    const files = await listSkillFiles(foo);
    expect(files.files.map((f) => f.relPath).sort()).toEqual(["SKILL.md"]);
  });

  it("reads a malformed outside file as unreadable, never a partial count", async () => {
    await put(DOCS, evals([{ id: 1 }, null]), repo);
    expect((await lookup()).evalCases).toEqual({
      location: "docs",
      file: DOCS_SHOWN,
      count: 0,
      negativeTrigger: 0,
      ...ZERO_ROUTING,
      unreadable: true,
    });
  });

  it("does not read an oversized outside file", async () => {
    await put(DOCS, evals([{ id: 1, prompt: "x".repeat(600 * 1024) }]), repo);
    expect((await lookup()).evalCases).toMatchObject({
      location: "docs",
      unreadable: true,
      notRead: "it is over 512 KiB",
      count: 0,
    });
  });

  // A link at any folder on the way, or at the file itself, is not followed:
  // the location is reported as not read and later locations are not tried.
  describe("a link at each path component is not followed", () => {
    const cases: [string, string, string, string][] = [
      // [layout, link (repo-relative), what the report names, shown file]
      ["docs", "skills/foo-docs", "../foo-docs is a link", DOCS_SHOWN],
      [
        "docs",
        "skills/foo-docs/evals",
        "../foo-docs/evals is a link",
        DOCS_SHOWN,
      ],
      ["docs", DOCS, "it is a link", DOCS_SHOWN],
      ["meta", "meta/foo/evals", "../../meta/foo/evals is a link", META_SHOWN],
      ["meta", META, "it is a link", META_SHOWN],
    ];
    // A linked meta/ or meta/foo is still the docs folder, as skill-creator's
    // `Path.is_dir()` sees it: it is chosen, reported as a link and not read,
    // and foo-docs/ is named in `ignored` (S1').
    for (const [link, reason] of [
      ["meta", "../../meta is a link"],
      ["meta/foo", "../../meta/foo is a link"],
    ] as const) {
      posixOnly(
        `meta: a linked ${link} is the docs folder, not read`,
        async () => {
          const elsewhere = join(base, "elsewhere");
          await put(META, evals([{ id: 1, prompt: MARKER }]), elsewhere);
          await put(DOCS, ids(2), repo);
          await mkdir(dirname(join(repo, link)), { recursive: true });
          await symlink(join(elsewhere, link), join(repo, link));
          const { evalCases } = await lookup();
          expect(evalCases).toMatchObject({
            location: "meta",
            count: 0,
            unreadable: true,
            notRead: reason,
            ignored: [DOCS_SHOWN],
          });
          expect(JSON.stringify(evalCases)).not.toContain(MARKER);
        },
      );
    }
    for (const [layout, link, reason, shown] of cases) {
      posixOnly(`${layout}: ${link}`, async () => {
        // The real layout lives in <base>/elsewhere; <repo> links into it.
        const full = layout === "docs" ? DOCS : META;
        const elsewhere = join(base, "elsewhere");
        await put(full, evals([{ id: 1, prompt: MARKER }]), elsewhere);
        const parent = dirname(join(repo, link));
        await mkdir(parent, { recursive: true });
        // The levels above the link are real folders in <repo>.
        await symlink(join(elsewhere, link), join(repo, link));
        const { evalCases, warnings } = await lookup();
        expect(evalCases).toEqual({
          location: layout,
          file: shown,
          count: 0,
          negativeTrigger: 0,
          ...ZERO_ROUTING,
          unreadable: true,
          notRead: reason,
        });
        expect(warnings).toEqual([]);
        expect(JSON.stringify(evalCases)).not.toContain(MARKER);
      });
    }

    posixOnly(
      "a link inside the docs folder that stays inside it",
      async () => {
        await put("skills/foo-docs/evals/real.json", ids(1), repo);
        await symlink("real.json", join(repo, DOCS));
        expect((await lookup()).evalCases).toMatchObject({
          location: "docs",
          unreadable: true,
          notRead: "it is a link",
        });
      },
    );

    posixOnly(
      "a docs link to a meta folder that is not the docs folder is never followed",
      async () => {
        // <repo>/skills/foo-docs -> <base>/elsewhere/meta/foo: foo-docs/ is
        // the docs folder (no meta/foo here), and its link is not followed.
        const elsewhere = join(base, "elsewhere");
        await put(META, evals([{ id: 1, prompt: MARKER }]), elsewhere);
        await symlink(
          join(elsewhere, "meta", "foo"),
          join(repo, "skills", "foo-docs"),
        );
        const { evalCases } = await lookup();
        expect(evalCases).toMatchObject({
          location: "docs",
          unreadable: true,
          notRead: "../foo-docs is a link",
        });
        expect(JSON.stringify(evalCases)).not.toContain(MARKER);
      },
    );

    posixOnly(
      "a docs link to the real meta folder: meta/<name>/ is read, the link is not named",
      async () => {
        // <repo>/skills/foo-docs -> <repo>/meta/foo: meta/foo/ is the docs
        // folder and is read by its own path; foo-docs/ is a link, so it is
        // neither followed nor named.
        await put(META, ids(1), repo);
        await symlink(
          join(repo, "meta", "foo"),
          join(repo, "skills", "foo-docs"),
        );
        expect((await lookup()).evalCases).toEqual({
          location: "meta",
          file: META_SHOWN,
          count: 1,
          negativeTrigger: 0,
          ...ZERO_ROUTING,
        });
      },
    );
  });

  posixOnly(
    "never opens a FIFO named evals.json: it returns at once",
    async () => {
      for (const [rel, shown] of [
        [DOCS, DOCS_SHOWN],
        [META, META_SHOWN],
      ] as const) {
        await rm(join(repo, "skills", "foo-docs"), {
          recursive: true,
          force: true,
        });
        await mkdir(dirname(join(repo, rel)), { recursive: true });
        const made = spawnSync("mkfifo", [join(repo, rel)]);
        expect(made.status).toBe(0);
        const started = Date.now();
        const { evalCases } = await lookup();
        expect(Date.now() - started).toBeLessThan(2000);
        expect(evalCases).toMatchObject({
          file: shown,
          unreadable: true,
          notRead: "it is a FIFO, socket or device, not a regular file",
          count: 0,
        });
        await rm(join(repo, rel));
      }
    },
  );

  it("resolves expected_loads paths against the skill folder, not the docs folder", async () => {
    await put("references/a.md", "a", foo);
    await put("skills/foo-docs/references/only-in-docs.md", "d", repo);
    await put(
      DOCS,
      evals([
        {
          id: 1,
          expected_loads: {
            skill: "foo",
            files: ["references/a.md", "references/only-in-docs.md"],
          },
        },
      ]),
      repo,
    );
    const { evalCases, warnings } = await lookup();
    expect(evalCases).toMatchObject({
      location: "docs",
      routing: 1,
      filesCovered: 1,
      filesTotal: 1,
    });
    expect(warnings).toEqual([
      {
        code: MISSING_EXPECTED_LOAD,
        message: `${DOCS_SHOWN}: expected_loads names "references/only-in-docs.md", which is not in this folder`,
        file: DOCS_SHOWN,
      },
    ]);
  });

  it("stays inside `within` (a clone): a skill at its root reads nothing above it", async () => {
    await put(DOCS, ids(1), repo);
    await put(META, ids(2), repo);
    // The clone is the skill folder itself: both locations are above it,
    // so only the in-folder file is looked for.
    expect((await lookup(foo)).evalCases).toEqual({
      count: 0,
      negativeTrigger: 0,
      ...ZERO_ROUTING,
      searched: ["evals/evals.json"],
    });
    // The clone is <repo>/skills: meta is outside it, so it is neither the
    // docs folder nor named; foo-docs/ is inside and read.
    expect((await lookup(join(repo, "skills"))).evalCases).toEqual({
      location: "docs",
      file: DOCS_SHOWN,
      count: 1,
      negativeTrigger: 0,
      ...ZERO_ROUTING,
    });
    await rm(join(repo, "skills", "foo-docs"), { recursive: true });
    expect((await lookup(join(repo, "skills"))).evalCases).toMatchObject({
      count: 0,
      searched: SEARCHED,
    });
    expect((await lookup(repo)).evalCases).toMatchObject({
      location: "meta",
      count: 2,
    });
  });

  it("reads nothing outside when `within` cannot be resolved", async () => {
    await put(DOCS, evals([{ id: 1, prompt: MARKER }]), repo);
    const { evalCases } = await lookup(join(base, "no-such-clone"));
    expect(evalCases).toEqual({
      count: 0,
      negativeTrigger: 0,
      ...ZERO_ROUTING,
      searched: ["evals/evals.json"],
    });
  });

  posixOnly(
    "an in-folder evals.json the walk did not list stops the search unread (FIFO)",
    async () => {
      await put(DOCS, evals([{ id: 1, prompt: MARKER }]), repo);
      await mkdir(join(foo, "evals"));
      expect(
        spawnSync("mkfifo", [join(foo, "evals", "evals.json")]).status,
      ).toBe(0);
      const started = Date.now();
      const { evalCases } = await lookup();
      expect(Date.now() - started).toBeLessThan(2000);
      expect(evalCases).toEqual({
        ...IN_SKILL,
        count: 0,
        negativeTrigger: 0,
        ...ZERO_ROUTING,
        unreadable: true,
        notRead: "it is a FIFO, socket or device, not a regular file",
      });
    },
  );

  posixOnly("strips control bytes from the file it reports", async () => {
    const name = "fo\u001b[31mo";
    const s = join(repo, "skills", name);
    await put("SKILL.md", "# x\n", s);
    await put(`skills/${name}-docs/evals/evals.json`, ids(1), repo);
    const { evalCases } = await evalCasesReport(await listSkillFiles(s), {
      skillDir: s,
    });
    expect(evalCases).toMatchObject({ location: "docs", count: 1 });
    expect(evalCases.file).toBe("../fo?[31mo-docs/evals/evals.json");
    expect(JSON.stringify(evalCases)).not.toContain("\u001b");
  });

  // A linked skill: a path relative to the link would name a file beside
  // the link, not beside the real folder, so the real path is reported.
  describe("a linked skill reports the file by its real path", () => {
    let real: string;
    beforeEach(async () => {
      await put(DOCS, ids(1), repo);
      real = join(await realpath(repo), DOCS);
    });

    posixOnly("an `asm link` install with the same name", async () => {
      // <base>/installed/foo -> <repo>/skills/foo.
      await mkdir(join(base, "installed"));
      await symlink(foo, join(base, "installed", "foo"));
      const linked = join(base, "installed", "foo");
      const { evalCases } = await evalCasesReport(
        await listSkillFiles(linked),
        { skillDir: linked },
      );
      expect(evalCases).toMatchObject({ location: "docs", count: 1 });
      expect(evalCases.file).toBe(real);
    });

    posixOnly("a link named differently from its target", async () => {
      // <base>/agent/skills/bar -> <repo>/skills/foo, and a different
      // <base>/agent/skills/foo-docs/ that `../foo-docs` would name.
      const agent = join(base, "agent", "skills");
      await put("foo-docs/evals/evals.json", ids(7), agent);
      await symlink(foo, join(agent, "bar"));
      const linked = join(agent, "bar");
      for (const lookupArgs of [
        { skillDir: linked },
        // As `asm eval` passes it: the anchored real folder, shown as typed.
        { skillDir: await realpath(foo), anchored: true, shownAs: linked },
      ]) {
        const { evalCases } = await evalCasesReport(
          await listSkillFiles(lookupArgs.skillDir, lookupArgs),
          lookupArgs,
        );
        expect(evalCases).toMatchObject({ location: "docs", count: 1 });
        expect(evalCases.file).toBe(real);
        // Resolved from what the user typed, it is the file that was read.
        expect(resolve(linked, evalCases.file!)).toBe(real);
      }
    });

    posixOnly("strips control bytes from the absolute real path", async () => {
      // The real folder's ancestor holds ESC and U+202E (N6, M22b).
      const odd = join(base, "r\u001b[31m\u202e", "skills", "foo");
      await put("SKILL.md", "# x\n", odd);
      await put("../foo-docs/evals/evals.json", ids(1), odd);
      const linked = join(base, "odd-link");
      await symlink(odd, linked);
      const { evalCases } = await evalCasesReport(
        await listSkillFiles(linked),
        { skillDir: linked },
      );
      expect(evalCases).toMatchObject({ location: "docs", count: 1 });
      expect(evalCases.file).not.toContain("\u001b");
      expect(evalCases.file).not.toContain("\u202e");
      expect(evalCases.file).toContain("r?[31m?");
    });
  });

  it("does not name a folder called evals.json in the other location", async () => {
    // N6, S1d3: `ignored` names a file, never a folder.
    await put(META, ids(1), repo);
    await mkdir(join(repo, DOCS), { recursive: true });
    const { evalCases } = await lookup();
    expect(evalCases).toMatchObject({ location: "meta", count: 1 });
    expect(evalCases).not.toHaveProperty("ignored");
  });
});
