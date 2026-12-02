import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { runCLI } from "./cli-test-harness";

// `asm eval trace` CLI (#953), dispatched in-process.

const FIXTURES = join(__dirname, "eval", "trace", "fixtures");
const TRANSCRIPT = join(FIXTURES, "claude-code-routing.jsonl");
const EVALS = join(FIXTURES, "pdf-tools", "evals", "evals.json");

/** Every SENTINEL_ marker in the fixtures is transcript or case text. */
function expectNoTranscriptText(out: { stdout: string; stderr: string }) {
  expect(out.stdout).not.toContain("SENTINEL");
  expect(out.stderr).not.toContain("SENTINEL");
}

let base: string;
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "asm-cli-trace-953-"));
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("asm eval trace: report", () => {
  test("human output lists skills, files read, tools, errors, turns, tokens and duration", async () => {
    const out = await runCLI("eval", "trace", TRANSCRIPT);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain("(claude-code)");
    expect(out.stdout).toContain("Turns:       5 model responses");
    expect(out.stdout).toContain("Duration:    1m 35s");
    expect(out.stdout).toContain(
      "Tokens:      input 1,500 · output 200 · cache write 50 · cache read 7,600",
    );
    expect(out.stdout).toContain("Tool calls:  4, 1 error");
    expect(out.stdout).toMatch(/Bash\s+1 \(1 error\)/);
    expect(out.stdout).toContain("pdf-tools  loaded 1 time");
    expect(out.stdout).toContain(
      "folder: /home/fixture/.claude/skills/pdf-tools",
    );
    expect(out.stdout).toContain("read: references/forms.md");
    expect(out.stdout).not.toContain("README.md");
    expect(out.stdout).not.toContain("Case:");
    expectNoTranscriptText(out);
  });

  test("--json carries the same report", async () => {
    const out = await runCLI("eval", "trace", TRANSCRIPT, "--json");
    expect(out.exitCode).toBe(0);
    const data = JSON.parse(out.stdout);
    expect(data).toMatchObject({
      format: "claude-code",
      turns: 5,
      durationMs: 95000,
      tokens: { input: 1500, output: 200, cacheCreation: 50, cacheRead: 7600 },
      toolCalls: { total: 4, errors: 1 },
      skills: [
        { name: "pdf-tools", loads: 1, filesRead: ["references/forms.md"] },
      ],
    });
    expect(data).not.toHaveProperty("case");
    expectNoTranscriptText(out);
  });

  test("--skill reports only the named skill", async () => {
    const out = await runCLI(
      "eval",
      "trace",
      TRANSCRIPT,
      "--skill",
      "other",
      "--json",
    );
    expect(JSON.parse(out.stdout).skills).toEqual([
      { name: "other", loads: 0, dir: null, filesRead: [] },
    ]);
    const human = await runCLI("eval", "trace", TRANSCRIPT, "--skill", "other");
    expect(human.stdout).toContain("other  not loaded");
    expect(human.stdout).toContain("no file read inside its folder");
  });

  test("a transcript with no skill and no timestamps says so", async () => {
    const file = join(base, "t.jsonl");
    await writeFile(
      file,
      JSON.stringify({
        type: "user",
        sessionId: "s",
        message: { content: "hi" },
      }) + "\n",
    );
    const out = await runCLI("eval", "trace", file);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain("Skills:      none loaded");
    expect(out.stdout).toContain("Duration:    unknown (no timestamps)");
    expect(out.stdout).toContain("Tool calls:  0, 0 errors");
  });

  test("control characters in tool names, skill names and paths are stripped", async () => {
    const file = join(base, "t.jsonl");
    const esc = String.fromCharCode(27);
    const lines = [
      {
        type: "assistant",
        sessionId: "s",
        message: {
          id: "m1",
          content: [
            { type: "tool_use", id: "t1", name: `Ba${esc}[31msh`, input: {} },
            {
              type: "tool_use",
              id: "t2",
              name: "Skill",
              input: { skill: `ev${esc}]0;il` },
            },
            {
              type: "tool_use",
              id: "t3",
              name: "Read",
              input: { file_path: `/x/skills/ev${esc}]0;il/re${esc}[2Jf.md` },
            },
          ],
        },
      },
    ];
    await writeFile(file, lines.map((l) => JSON.stringify(l)).join("\n"));
    const out = await runCLI("eval", "trace", file);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).not.toContain(esc);
    expect(out.stdout).toContain("Ba?[31msh");
    expect(out.stdout).toContain("read: re?[2Jf.md");
    const json = await runCLI("eval", "trace", file, "--json");
    expect(json.stdout).not.toContain(esc);
    expect(
      JSON.parse(json.stdout).toolCalls.byTool.map(
        (t: { name: string }) => t.name,
      ),
    ).toContain(`Ba${esc}[31msh`);
  });

  test("reads nothing but the transcript, writes nothing and calls no network", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const dir = join(base, "run");
    await mkdir(dir);
    const file = join(dir, "t.jsonl");
    await writeFile(file, await readFile(TRANSCRIPT, "utf-8"));
    const before = await readdir(dir);
    const out = await runCLI("eval", "trace", file, "--json");
    expect(out.exitCode).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual(before);
    expect(await readFile(file, "utf-8")).toBe(
      await readFile(TRANSCRIPT, "utf-8"),
    );
  });
});

describe("asm eval trace --case", () => {
  test("each expected_loads constraint is its own PASS/FAIL line", async () => {
    const out = await runCLI(
      "eval",
      "trace",
      TRANSCRIPT,
      "--case",
      `${EVALS}#1`,
    );
    expect(out.exitCode).toBe(0);
    const lines = out.stdout.split("\n");
    const verdicts = lines
      .filter((l) => /^ {2}(PASS|FAIL) {2}/.test(l))
      .map((l) => l.trim());
    expect(verdicts).toEqual([
      'PASS  skill "pdf-tools" was loaded',
      'PASS  no skill other than "pdf-tools" was loaded',
      "PASS  read references/forms.md",
      "FAIL  read scripts/fill.py",
      'FAIL  no command contained "curl " (1 tool call did)',
      'PASS  no command contained "pip install"',
    ]);
    expect(out.stdout).toContain("(happy-path)");
    expect(out.stdout).toContain("4 passed, 2 failed (advisory");
    expect(out.stdout).toContain(
      "compare tokens, turns and duration on passing runs only",
    );
    expectNoTranscriptText(out);
  });

  test("a negative-trigger case fails when the named skill loaded", async () => {
    const out = await runCLI(
      "eval",
      "trace",
      TRANSCRIPT,
      "--case",
      `${EVALS}#2`,
      "--json",
    );
    expect(out.exitCode).toBe(0);
    expect(JSON.parse(out.stdout).case).toEqual({
      ref: `${EVALS}#2`,
      id: "2",
      kind: "negative-trigger",
      skill: "pdf-tools",
      constraints: [
        { check: "skill-not-loaded", target: "pdf-tools", passed: false },
      ],
      passed: 0,
      failed: 1,
    });
    expectNoTranscriptText(out);
  });

  test("a negative-trigger case passes when the named skill did not load", async () => {
    const out = await runCLI(
      "eval",
      "trace",
      TRANSCRIPT,
      "--case",
      `${EVALS}#2`,
      "--skill",
      "summarizer",
    );
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain('PASS  skill "summarizer" was not loaded');
    expect(out.stdout).toContain("1 passed, 0 failed");
    expect(out.stdout).not.toContain("passing runs only");
  });

  test("the subject falls back to the folder that holds evals/", async () => {
    const dir = join(base, "my-skill", "evals");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "evals.json"),
      JSON.stringify({
        evals: [{ id: "neg", expected_loads: { skill: null } }],
      }),
    );
    const out = await runCLI(
      "eval",
      "trace",
      TRANSCRIPT,
      "--case",
      `${join(dir, "evals.json")}#neg`,
    );
    expect(out.stdout).toContain('PASS  skill "my-skill" was not loaded');
    expect(out.stdout).toContain("(happy-path)");
  });

  test("a case that cannot name its skill is an error, with no report", async () => {
    const file = join(base, "cases.json");
    await writeFile(
      file,
      JSON.stringify({ evals: [{ id: 1, expected_loads: { skill: null } }] }),
    );
    const out = await runCLI(
      "eval",
      "trace",
      TRANSCRIPT,
      "--case",
      `${file}#1`,
    );
    expect(out.exitCode).toBe(1);
    expect(out.stdout).toBe("");
    expect(out.stderr).toContain(
      'cannot tell which skill case "1" is about: pass --skill <name>',
    );
  });

  test("a case with no constraint says so", async () => {
    const file = join(base, "cases.json");
    await writeFile(
      file,
      JSON.stringify({
        skill_name: "s",
        evals: [{ id: 1, expected_loads: {} }],
      }),
    );
    const out = await runCLI(
      "eval",
      "trace",
      TRANSCRIPT,
      "--case",
      `${file}#1`,
    );
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain("expected_loads declares no constraint");
  });

  test("a missing case, a case without expected_loads, or a bad eval file exits 1 with no report", async () => {
    const missing = await runCLI(
      "eval",
      "trace",
      TRANSCRIPT,
      "--case",
      `${EVALS}#99`,
    );
    expect(missing.exitCode).toBe(1);
    expect(missing.stdout).toBe("");
    expect(missing.stderr).toContain('no case with id "99"');
    const none = await runCLI(
      "eval",
      "trace",
      TRANSCRIPT,
      "--case",
      `${EVALS}#3`,
    );
    expect(none.exitCode).toBe(1);
    expect(none.stderr).toContain('case "3" declares no expected_loads');
    const bad = join(base, "bad.json");
    await writeFile(bad, "{nope");
    const badOut = await runCLI(
      "eval",
      "trace",
      TRANSCRIPT,
      "--case",
      `${bad}#1`,
    );
    expect(badOut.exitCode).toBe(1);
    expect(badOut.stdout).toBe("");
    expect(badOut.stderr).toContain("not valid JSON");
  });

  test("an eval file linked out of its folder is not read", async () => {
    await mkdir(join(base, "in"));
    await symlink(EVALS, join(base, "in", "evals.json"));
    const out = await runCLI(
      "eval",
      "trace",
      TRANSCRIPT,
      "--case",
      `${join(base, "in", "evals.json")}#1`,
    );
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain("eval file is a link that leaves its folder");
  });
});

describe("asm eval trace: refusals", () => {
  test("a malformed line exits 1 with a clear message and no partial report", async () => {
    const file = join(base, "t.jsonl");
    const good = (await readFile(TRANSCRIPT, "utf-8")).trimEnd();
    await writeFile(file, `${good}\n{"type":"user","SENTINEL_TORN\n`);
    const out = await runCLI("eval", "trace", file);
    expect(out.exitCode).toBe(1);
    expect(out.stdout).toBe("");
    expect(out.stderr).toContain(
      "malformed transcript: line 15 is not valid JSON",
    );
    expectNoTranscriptText(out);
    const json = await runCLI("eval", "trace", file, "--json");
    expect(json.exitCode).toBe(1);
    expect(json.stdout).toBe("");
  });

  test("a structurally malformed Claude Code line exits 1", async () => {
    const file = join(base, "t.jsonl");
    await writeFile(
      file,
      [
        JSON.stringify({
          type: "user",
          sessionId: "s",
          message: { content: "SENTINEL_PROMPT" },
        }),
        JSON.stringify({
          type: "assistant",
          sessionId: "s",
          message: { content: [{ type: "tool_use", input: {} }] },
        }),
      ].join("\n"),
    );
    const out = await runCLI("eval", "trace", file);
    expect(out.exitCode).toBe(1);
    expect(out.stdout).toBe("");
    expect(out.stderr).toContain(
      "malformed Claude Code transcript: line 2: a tool_use block has no tool name",
    );
    expectNoTranscriptText(out);
  });

  test("an unknown format exits 1", async () => {
    const file = join(base, "t.jsonl");
    await writeFile(file, '{"event":"SENTINEL_OTHER_AGENT"}\n');
    const out = await runCLI("eval", "trace", file);
    expect(out.exitCode).toBe(1);
    expect(out.stdout).toBe("");
    expect(out.stderr).toContain("unknown transcript format");
    expectNoTranscriptText(out);
  });

  test("an empty file, a missing file and a folder exit 1", async () => {
    const empty = join(base, "e.jsonl");
    await writeFile(empty, "");
    expect((await runCLI("eval", "trace", empty)).stderr).toContain(
      "empty transcript",
    );
    const missing = await runCLI("eval", "trace", join(base, "nope.jsonl"));
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toContain("transcript not found");
    expect((await runCLI("eval", "trace", base)).stderr).toContain(
      "transcript is not a file",
    );
  });

  test("a transcript linked out of its folder is never followed", async () => {
    await mkdir(join(base, "in"));
    await symlink(TRANSCRIPT, join(base, "in", "t.jsonl"));
    const out = await runCLI("eval", "trace", join(base, "in", "t.jsonl"));
    expect(out.exitCode).toBe(1);
    expect(out.stdout).toBe("");
    expect(out.stderr).toContain(
      "transcript is a link that leaves its folder; it was not read",
    );
  });

  test("usage errors exit 2", async () => {
    const noFile = await runCLI("eval", "trace");
    expect(noFile.exitCode).toBe(2);
    expect(noFile.stderr).toContain(
      "Missing required argument: <transcript.jsonl>",
    );
    expect((await runCLI("eval", "trace", "a", "b")).stderr).toContain(
      "Unexpected argument: b",
    );
    for (const flags of [
      ["--fix"],
      ["--machine"],
      ["--min-score", "50"],
      ["--concurrency", "2"],
      ["--dry-run"],
      ["--keep"],
      ["--min-category", "5"],
    ]) {
      const out = await runCLI("eval", "trace", TRANSCRIPT, ...flags);
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toContain(
        `${flags[0]} does not apply to asm eval trace`,
      );
    }
    const badCase = await runCLI(
      "eval",
      "trace",
      TRANSCRIPT,
      "--case",
      "evals.json",
    );
    expect(badCase.exitCode).toBe(2);
    expect(badCase.stderr).toContain("Use --case <evals.json>#<id>");
    expect((await runCLI("eval", "trace", TRANSCRIPT, "--case")).exitCode).toBe(
      2,
    );
    expect(
      (await runCLI("eval", "trace", TRANSCRIPT, "--skill")).exitCode,
    ).toBe(2);
  });

  test("--case and --skill outside trace are refused", async () => {
    const out = await runCLI("eval", "./skill", "--case", "x#1");
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain("--case applies only to asm eval trace");
    const skill = await runCLI("eval", "./skill", "--skill", "x");
    expect(skill.exitCode).toBe(2);
    expect(skill.stderr).toContain("--skill applies only to asm eval trace");
  });

  test("--help prints the trace usage", async () => {
    const out = await runCLI("eval", "trace", "--help");
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain("asm eval trace <transcript.jsonl>");
    expect(out.stdout).toContain("--case <file#id>");
    expect(out.stdout).toContain("asm eval ./trace");
  });
});
