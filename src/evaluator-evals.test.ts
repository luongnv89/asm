import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "fs/promises";
import { spawnSync } from "child_process";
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

  it("names the location used, what was not read, and all three when none exists (#980)", () => {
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
        searched: [
          "evals/evals.json",
          "../s-docs/evals/evals.json",
          "../../meta/s/evals/evals.json",
        ],
      }),
    ).toBe(
      "no eval cases found (looked for evals/evals.json, then ../s-docs/evals/evals.json, then ../../meta/s/evals/evals.json)",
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
  const SEARCHED = ["evals/evals.json", DOCS_SHOWN, META_SHOWN];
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

  it("takes the first location that exists: skill, then docs, then meta", async () => {
    await put("evals/evals.json", ids(1), foo);
    await put(DOCS, ids(2), repo);
    await put(META, ids(3), repo);
    expect((await lookup()).evalCases).toMatchObject({
      location: "skill",
      count: 1,
    });
    await rm(join(foo, "evals"), { recursive: true });
    expect((await lookup()).evalCases).toMatchObject({
      location: "docs",
      count: 2,
    });
    await rm(join(repo, "skills", "foo-docs"), { recursive: true });
    expect((await lookup()).evalCases).toMatchObject({
      location: "meta",
      count: 3,
    });
  });

  it("names all three files when none exists", async () => {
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

  it("passes over a docs folder without evals, or a file where a folder belongs", async () => {
    await put("skills/foo-docs/README.md", "# docs\n", repo);
    await put("meta/foo", "not a folder", repo);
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
      ["meta", "meta", "../../meta is a link", META_SHOWN],
      ["meta", "meta/foo", "../../meta/foo is a link", META_SHOWN],
      ["meta", "meta/foo/evals", "../../meta/foo/evals is a link", META_SHOWN],
      ["meta", META, "it is a link", META_SHOWN],
    ];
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
      "a link to the skill's parent never reaches a planted meta",
      async () => {
        // <repo>/skills/foo-docs -> <repo>/meta/foo: still a link, not read.
        await put(META, ids(1), repo);
        await symlink(
          join(repo, "meta", "foo"),
          join(repo, "skills", "foo-docs"),
        );
        expect((await lookup()).evalCases).toMatchObject({
          location: "docs",
          unreadable: true,
          notRead: "../foo-docs is a link",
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
    // The clone is the skill folder itself: both locations are above it.
    expect((await lookup(foo)).evalCases).toMatchObject({
      count: 0,
      searched: SEARCHED,
    });
    // The clone is <repo>/skills: the docs folder is inside, meta is not.
    expect((await lookup(join(repo, "skills"))).evalCases).toMatchObject({
      location: "docs",
      count: 1,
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

  posixOnly(
    "finds the docs folder of a linked skill beside its real folder",
    async () => {
      // An `asm link` install: <base>/installed/foo -> <repo>/skills/foo.
      await put(DOCS, ids(1), repo);
      await mkdir(join(base, "installed"));
      await symlink(foo, join(base, "installed", "foo"));
      const linked = join(base, "installed", "foo");
      const { evalCases } = await evalCasesReport(
        await listSkillFiles(linked),
        {
          skillDir: linked,
        },
      );
      expect(evalCases).toMatchObject({ location: "docs", count: 1 });
    },
  );
});
