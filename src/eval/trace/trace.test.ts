import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import {
  buildTraceReport,
  detectAdapter,
  gradeTrace,
  parseJsonl,
  readConfinedFile,
  sameSkill,
  skillFromEvalsPath,
  traceTranscript,
  TraceError,
  type TraceEvents,
  type TraceRecord,
} from "./trace";
import { claudeCodeAdapter } from "./claude-code-adapter";

// asm eval trace (#953): reader, Claude Code adapter and grader.

const FIXTURE = join(__dirname, "fixtures", "claude-code-routing.jsonl");
const SKILL_DIR = "/home/fixture/.claude/skills/pdf-tools";

/** Records as a Claude Code transcript would write them. */
function records(...values: Record<string, unknown>[]): TraceRecord[] {
  return values.map((value, i) => ({ line: i + 1, value }));
}

function assistant(
  id: string,
  content: unknown[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: "assistant",
    sessionId: "s",
    message: { id, role: "assistant", content, ...extra },
  };
}

function user(content: unknown, extra: Record<string, unknown> = {}) {
  return {
    type: "user",
    sessionId: "s",
    ...extra,
    message: { role: "user", content },
  };
}

function toolUse(id: string, name: string, input: Record<string, unknown>) {
  return { type: "tool_use", id, name, input };
}

function events(partial: Partial<TraceEvents>): TraceEvents {
  return {
    turns: 0,
    tokens: { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 },
    startedMs: null,
    endedMs: null,
    toolCalls: [],
    skillLoads: [],
    ...partial,
  };
}

describe("traceTranscript on the committed fixture", () => {
  it("reports skills, files read, tool calls, errors, turns, tokens and duration", async () => {
    const { report } = await traceTranscript(FIXTURE);
    expect(report.format).toBe("claude-code");
    // msg_01 is streamed over two lines that repeat its id and usage.
    expect(report.turns).toBe(5);
    expect(report.tokens).toEqual({
      input: 1500,
      output: 200,
      cacheCreation: 50,
      cacheRead: 7600,
    });
    expect(report.durationMs).toBe(95_000);
    expect(report.startedAt).toBe("2026-01-01T10:00:00.000Z");
    expect(report.endedAt).toBe("2026-01-01T10:01:35.000Z");
    // The api-request-blob line's Bash call is not counted.
    expect(report.toolCalls).toEqual({
      total: 4,
      errors: 1,
      byTool: [
        { name: "Read", calls: 2, errors: 0 },
        { name: "Bash", calls: 1, errors: 1 },
        { name: "Skill", calls: 1, errors: 0 },
      ],
    });
    expect(report.skills).toEqual([
      {
        name: "pdf-tools",
        loads: 1,
        dir: SKILL_DIR,
        filesRead: ["references/forms.md"],
      },
    ]);
  });

  it("holds no transcript text: only counts, names and paths", async () => {
    const { report } = await traceTranscript(FIXTURE);
    expect(JSON.stringify(report)).not.toContain("SENTINEL");
  });

  it("--skill keeps only that skill, and lists one that never loaded", async () => {
    expect(
      (await traceTranscript(FIXTURE, "pdf-tools")).report.skills,
    ).toHaveLength(1);
    const { report } = await traceTranscript(FIXTURE, "other-skill");
    expect(report.skills).toEqual([
      { name: "other-skill", loads: 0, dir: null, filesRead: [] },
    ]);
  });
});

describe("parseJsonl", () => {
  it("skips blank lines and a byte-order mark, and keeps line numbers", () => {
    const text = String.fromCharCode(0xfeff) + '{"a":1}\n\n  \n{"b":2}\n';
    expect(parseJsonl(text)).toEqual([
      { line: 1, value: { a: 1 } },
      { line: 4, value: { b: 2 } },
    ]);
  });

  it("refuses a line that is not JSON, naming the line and not its text", () => {
    expect(() => parseJsonl('{"a":1}\n{"SECRET_TEXT\n')).toThrow(
      "malformed transcript: line 2 is not valid JSON",
    );
    try {
      parseJsonl('{"a":1}\n{"SECRET_TEXT\n');
    } catch (err) {
      expect((err as Error).message).not.toContain("SECRET_TEXT");
    }
  });

  it("refuses a line that is JSON but not an object", () => {
    expect(() => parseJsonl('{"a":1}\n[1,2]\n')).toThrow(
      /line 2 is not a JSON object/,
    );
    expect(() => parseJsonl("null\n")).toThrow(/line 1 is not a JSON object/);
  });

  it("refuses an empty transcript", () => {
    expect(() => parseJsonl("")).toThrow(TraceError);
    expect(() => parseJsonl("\n  \n")).toThrow("empty transcript: no records");
  });
});

describe("detectAdapter", () => {
  it("names the formats it knows when none recognises the file", () => {
    expect(() => detectAdapter(records({ hello: "world" }))).toThrow(
      "unknown transcript format: no reader recognises it (known: claude-code)",
    );
  });

  it("needs a user or assistant line with a session id and a message", () => {
    expect(() =>
      detectAdapter(records({ type: "user", message: { content: "x" } })),
    ).toThrow(/unknown transcript format/);
    expect(detectAdapter(records(user("x"))).id).toBe("claude-code");
  });
});

describe("Claude Code adapter", () => {
  it("joins tool errors to their calls and ignores a result with no call", () => {
    const e = claudeCodeAdapter.parse(
      records(
        assistant("m1", [toolUse("t1", "Bash", { command: "ls" })]),
        user([
          {
            type: "tool_result",
            tool_use_id: "t1",
            is_error: true,
            content: "x",
          },
          {
            type: "tool_result",
            tool_use_id: "nope",
            is_error: true,
            content: "x",
          },
        ]),
      ),
    );
    expect(e.toolCalls).toEqual([
      { name: "Bash", isError: true, command: "ls" },
    ]);
  });

  it("counts a slash-command skill load from its Base directory marker", () => {
    const e = claudeCodeAdapter.parse(
      records(
        user(
          [
            {
              type: "text",
              text: "Base directory for this skill: /x/skills/commit-helper\n\nbody",
            },
          ],
          { isMeta: true },
        ),
      ),
    );
    expect(e.skillLoads).toEqual([
      { name: "commit-helper", dir: "/x/skills/commit-helper" },
    ]);
  });

  it("ignores the marker outside a meta message, such as in a prompt", () => {
    const e = claudeCodeAdapter.parse(
      records(user("Base directory for this skill: /x/skills/fake")),
    );
    expect(e.skillLoads).toEqual([]);
  });

  it("gives a Skill call the folder its marker names, matched by name", () => {
    const e = claudeCodeAdapter.parse(
      records(
        assistant("m1", [
          toolUse("t1", "Skill", { skill: "idd:issue-resolver" }),
        ]),
        user("Base directory for this skill: /p/skills/issue-resolver", {
          isMeta: true,
        }),
      ),
    );
    expect(e.skillLoads).toEqual([
      { name: "idd:issue-resolver", dir: "/p/skills/issue-resolver" },
    ]);
  });

  it("does not count a Skill call whose result is an error as a load", () => {
    const e = claudeCodeAdapter.parse(
      records(
        assistant("m1", [toolUse("t1", "Skill", { skill: "pdf-tools" })]),
        user([
          {
            type: "tool_result",
            tool_use_id: "t1",
            is_error: true,
            content: "Unknown skill: pdf-tools",
          },
        ]),
      ),
    );
    expect(e.skillLoads).toEqual([]);
    expect(e.toolCalls).toEqual([{ name: "Skill", isError: true }]);
    expect(gradeTrace(e, { skill: null }, "pdf-tools").constraints).toEqual([
      { check: "skill-not-loaded", target: "pdf-tools", passed: true },
    ]);
    expect(
      gradeTrace(e, { skill: "pdf-tools" }, "pdf-tools").constraints[0],
    ).toEqual({ check: "skill-loaded", target: "pdf-tools", passed: false });
  });

  it("keeps a Skill load whose result succeeds, beside one that failed", () => {
    const e = claudeCodeAdapter.parse(
      records(
        assistant("m1", [
          toolUse("t1", "Skill", { skill: "pdf-tools" }),
          toolUse("t2", "Skill", { skill: "pdf-tools" }),
        ]),
        user([
          { type: "tool_result", tool_use_id: "t1", is_error: true },
          { type: "tool_result", tool_use_id: "t2", is_error: false },
        ]),
        user("Base directory for this skill: /x/skills/pdf-tools", {
          isMeta: true,
        }),
      ),
    );
    expect(e.skillLoads).toEqual([
      { name: "pdf-tools", dir: "/x/skills/pdf-tools" },
    ]);
  });

  it("counts an assistant line with no id as its own turn", () => {
    const e = claudeCodeAdapter.parse(
      records(
        { type: "assistant", sessionId: "s", message: { content: [] } },
        { type: "assistant", sessionId: "s", message: { content: [] } },
      ),
    );
    expect(e.turns).toBe(2);
  });

  it("reports no duration without timestamps", async () => {
    const e = claudeCodeAdapter.parse(records(user("x")));
    expect(e.startedMs).toBeNull();
    expect(buildTraceReport("t", "claude-code", e).durationMs).toBeNull();
  });

  const malformedCases: [string, Record<string, unknown>, RegExp][] = [
    [
      "a message that is not an object",
      { type: "user", sessionId: "s", message: "x" },
      /message is not an object/,
    ],
    [
      "content that is neither text nor blocks",
      user(42),
      /neither text nor a list of blocks/,
    ],
    [
      "a block that is not an object",
      user(["x"]),
      /a content block is not an object/,
    ],
    [
      "a tool_use with no name",
      assistant("m", [{ type: "tool_use", id: "t", input: {} }]),
      /no tool name/,
    ],
    [
      "a tool_use input that is not an object",
      assistant("m", [{ type: "tool_use", name: "Bash", input: "ls" }]),
      /input is not an object/,
    ],
    [
      "usage that is not an object",
      assistant("m", [], { usage: 5 }),
      /usage is not an object/,
    ],
    [
      "a token count that is not a number",
      assistant("m", [], { usage: { input_tokens: "9" } }),
      /usage.input_tokens is not a token count/,
    ],
    [
      "a negative token count",
      assistant("m", [], { usage: { output_tokens: -1 } }),
      /usage.output_tokens/,
    ],
    [
      "is_error that is not a boolean",
      user([{ type: "tool_result", tool_use_id: "t", is_error: "yes" }]),
      /is_error is not true or false/,
    ],
    [
      "a timestamp that is not a date",
      user("x", { timestamp: "yesterday" }),
      /timestamp is not a date/,
    ],
    [
      "a timestamp that is not a string",
      user("x", { timestamp: 5 }),
      /timestamp is not a date/,
    ],
  ];
  for (const [what, value, message] of malformedCases) {
    it(`refuses ${what}, naming the line`, () => {
      expect(() => claudeCodeAdapter.parse(records(user("ok"), value))).toThrow(
        new RegExp(`line 2: .*${message.source}`),
      );
    });
  }
});

describe("buildTraceReport", () => {
  it("finds a skill's folder from a skills/<name>/ read when no marker names it", () => {
    const report = buildTraceReport(
      "t",
      "claude-code",
      events({
        skillLoads: [{ name: "plugin:pdf-tools", dir: null }],
        toolCalls: [
          { name: "Read", isError: false, filePath: "/a/pdf-tools/notes.md" },
          {
            name: "Read",
            isError: false,
            filePath: "/a/skills/pdf-tools/SKILL.md",
          },
          {
            name: "Read",
            isError: false,
            filePath: "/a/skills/pdf-tools/SKILL.md",
          },
          {
            name: "Read",
            isError: false,
            filePath: "C:\\a\\skills\\pdf-tools\\x.md",
          },
        ],
      }),
    );
    expect(report.skills).toEqual([
      {
        name: "plugin:pdf-tools",
        loads: 1,
        dir: "/a/skills/pdf-tools",
        filesRead: ["SKILL.md"],
      },
    ]);
  });

  it("leaves dir null and files empty when nothing locates the folder", () => {
    const report = buildTraceReport(
      "t",
      "claude-code",
      events({
        skillLoads: [
          { name: "x", dir: null },
          { name: "x", dir: null },
        ],
      }),
    );
    expect(report.skills).toEqual([
      { name: "x", loads: 2, dir: null, filesRead: [] },
    ]);
  });
});

describe("sameSkill", () => {
  it("matches a bare name to a namespaced one, and compares two namespaced whole", () => {
    expect(sameSkill("foo", "idd:foo")).toBe(true);
    expect(sameSkill("idd:foo", "foo")).toBe(true);
    expect(sameSkill("a:foo", "b:foo")).toBe(false);
    expect(sameSkill("foo", "bar")).toBe(false);
  });
});

describe("gradeTrace", () => {
  const run = events({
    skillLoads: [{ name: "pdf-tools", dir: SKILL_DIR }],
    toolCalls: [
      { name: "Skill", isError: false },
      {
        name: "Read",
        isError: false,
        filePath: `${SKILL_DIR}/references/forms.md`,
      },
      { name: "Bash", isError: false, command: "curl -s x && curl -s y" },
      { name: "Bash", isError: false, command: "curl z" },
    ],
  });

  it("gives each constraint its own line and no overall score", () => {
    const grade = gradeTrace(
      run,
      {
        skill: "pdf-tools",
        files: [
          "./references/forms.md",
          "scripts/fill.py",
          "../x.md",
          "/abs.md",
        ],
        avoid: ["curl ", "pip install", "  "],
      },
      "pdf-tools",
    );
    expect(grade.constraints).toEqual([
      { check: "skill-loaded", target: "pdf-tools", passed: true },
      { check: "no-other-skill", target: "pdf-tools", passed: true },
      { check: "file-read", target: "./references/forms.md", passed: true },
      { check: "file-read", target: "scripts/fill.py", passed: false },
      { check: "file-read", target: "../x.md", passed: false },
      { check: "file-read", target: "/abs.md", passed: false },
      { check: "avoid", target: "curl ", passed: false, matches: 2 },
      { check: "avoid", target: "pip install", passed: true, matches: 0 },
    ]);
    expect(grade).toMatchObject({ passed: 4, failed: 4 });
    expect(grade).not.toHaveProperty("score");
  });

  it("fails the right-skill lines when another skill loaded or it did not", () => {
    const other = events({ skillLoads: [{ name: "other", dir: null }] });
    expect(
      gradeTrace(other, { skill: "pdf-tools" }, "pdf-tools").constraints,
    ).toEqual([
      { check: "skill-loaded", target: "pdf-tools", passed: false },
      { check: "no-other-skill", target: "pdf-tools", passed: false },
    ]);
  });

  it("passes a negative-trigger case only when the named skill was not loaded", () => {
    expect(gradeTrace(run, { skill: null }, "pdf-tools").constraints).toEqual([
      { check: "skill-not-loaded", target: "pdf-tools", passed: false },
    ]);
    const clean = events({ skillLoads: [{ name: "other", dir: null }] });
    expect(gradeTrace(clean, { skill: null }, "pdf-tools").constraints).toEqual(
      [{ check: "skill-not-loaded", target: "pdf-tools", passed: true }],
    );
    // A namespaced load of the same skill still counts as loaded.
    const namespaced = events({
      skillLoads: [{ name: "plug:pdf-tools", dir: null }],
    });
    expect(gradeTrace(namespaced, { skill: null }, "pdf-tools").failed).toBe(1);
  });

  it("emits no line for a constraint the case leaves out", () => {
    expect(gradeTrace(run, {}, "pdf-tools").constraints).toEqual([]);
  });
});

describe("skillFromEvalsPath", () => {
  it("names the folder that holds evals/, and nothing otherwise", () => {
    expect(skillFromEvalsPath("/a/pdf-tools/evals/evals.json")).toBe(
      "pdf-tools",
    );
    expect(skillFromEvalsPath("/a/cases.json")).toBeNull();
  });

  // #980: evals kept outside the skill folder, in both docs layouts.
  describe("the three eval layouts (#980)", () => {
    let base: string;
    beforeEach(async () => {
      base = await mkdtemp(join(tmpdir(), "asm-trace-980-"));
    });
    afterEach(async () => {
      await rm(base, { recursive: true, force: true });
    });

    it("names the skill of <skill>/evals, <name>-docs/evals and meta/<name>/evals", () => {
      expect(skillFromEvalsPath(join(base, "pdf-tools/evals/evals.json"))).toBe(
        "pdf-tools",
      );
      expect(
        skillFromEvalsPath(join(base, "pdf-tools-docs/evals/evals.json")),
      ).toBe("pdf-tools");
      expect(
        skillFromEvalsPath(join(base, "meta/pdf-tools/evals/evals.json")),
      ).toBe("pdf-tools");
    });

    it("keeps a skill named <x>-docs, which holds a SKILL.md", async () => {
      await mkdir(join(base, "api-docs", "evals"), { recursive: true });
      await writeFile(join(base, "api-docs", "SKILL.md"), "# a\n");
      expect(skillFromEvalsPath(join(base, "api-docs/evals/evals.json"))).toBe(
        "api-docs",
      );
      expect(
        skillFromEvalsPath(join(base, "api-docs-docs/evals/evals.json")),
      ).toBe("api-docs");
    });

    it("does not strip a bare -docs folder name to nothing", () => {
      expect(skillFromEvalsPath(join(base, "-docs/evals/evals.json"))).toBe(
        "-docs",
      );
    });
  });
});

describe("readConfinedFile", () => {
  let base: string;
  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-trace-953-"));
    await mkdir(join(base, "in"));
    await writeFile(join(base, "outside.jsonl"), "OUTSIDE_SECRET\n");
    await writeFile(join(base, "in", "t.jsonl"), "abc\n");
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("reads a file, and a link to a file in the same folder", async () => {
    await symlink(join(base, "in", "t.jsonl"), join(base, "in", "link.jsonl"));
    expect(
      await readConfinedFile(join(base, "in", "t.jsonl"), 100, "transcript"),
    ).toBe("abc\n");
    expect(
      await readConfinedFile(join(base, "in", "link.jsonl"), 100, "transcript"),
    ).toBe("abc\n");
  });

  it("never follows a link out of the folder", async () => {
    await symlink(join(base, "outside.jsonl"), join(base, "in", "out.jsonl"));
    await expect(
      readConfinedFile(join(base, "in", "out.jsonl"), 100, "transcript"),
    ).rejects.toThrow(
      /transcript is a link that leaves its folder; it was not read/,
    );
  });

  it("refuses a file over the cap, a folder, and a missing file", async () => {
    await expect(
      readConfinedFile(join(base, "in", "t.jsonl"), 3, "transcript"),
    ).rejects.toThrow(/larger than the 0.0029296875 KiB cap/);
    await expect(
      readConfinedFile(join(base, "in"), 100, "transcript"),
    ).rejects.toThrow(/transcript is not a file/);
    await expect(
      readConfinedFile(join(base, "nope"), 100, "transcript"),
    ).rejects.toThrow(/transcript not found/);
  });

  it("writes nothing", async () => {
    const before = await readFile(join(base, "in", "t.jsonl"), "utf-8");
    await readConfinedFile(join(base, "in", "t.jsonl"), 100, "transcript");
    expect(await readFile(join(base, "in", "t.jsonl"), "utf-8")).toBe(before);
  });
});
