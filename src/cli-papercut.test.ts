import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { join } from "path";
import { mkdir, readFile, rm, writeFile } from "fs/promises";
import { realpathSync } from "fs";
import { homedir } from "os";
import { promisify } from "util";
import { getLockPath, getPapercutsPath } from "./config";
import { PAPERCUT_FIELDS } from "./papercut";
import { runCLI } from "./cli-test-harness";
import * as http from "./utils/http";

// ─── No-network harness: every way out of the process is a counted spy ─────
//
// child_process is mocked (both specifiers) so a promisify(execFile) taken
// at module load is still counted; ./utils/http is asm's HTTP helper.
const cp = vi.hoisted(() => ({
  mocks: null as null | Record<string, ReturnType<typeof vi.fn>>,
}));

async function childProcessMock(
  importOriginal: () => Promise<typeof import("child_process")>,
) {
  const actual = await importOriginal();
  if (!cp.mocks) {
    const custom = promisify.custom;
    const execFile = vi.fn(actual.execFile);
    const exec = vi.fn(actual.exec);
    const execFileAsync = vi.fn(
      (actual.execFile as unknown as Record<symbol, never>)[custom],
    );
    const execAsync = vi.fn(
      (actual.exec as unknown as Record<symbol, never>)[custom],
    );
    Object.defineProperty(execFile, custom, { value: execFileAsync });
    Object.defineProperty(exec, custom, { value: execAsync });
    cp.mocks = {
      spawn: vi.fn(actual.spawn),
      spawnSync: vi.fn(actual.spawnSync),
      execFile,
      execFileAsync,
      execFileSync: vi.fn(actual.execFileSync),
      exec,
      execAsync,
      execSync: vi.fn(actual.execSync),
      fork: vi.fn(actual.fork),
    };
  }
  const { execFileAsync: _a, execAsync: _b, ...exported } = cp.mocks;
  return { ...actual, ...exported, default: { ...actual, ...exported } };
}

vi.mock("child_process", (importOriginal) =>
  childProcessMock(
    importOriginal as () => Promise<typeof import("child_process")>,
  ),
);
vi.mock("node:child_process", (importOriginal) =>
  childProcessMock(
    importOriginal as () => Promise<typeof import("child_process")>,
  ),
);
vi.mock("./utils/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/http")>();
  return { ...actual, fetchWithCache: vi.fn(actual.fetchWithCache) };
});

const SKILL = "issue-909-papercut-fixture";
const skillDir = () => join(homedir(), ".claude", "skills", SKILL);
const store = () => getPapercutsPath();

async function seedInstalledSkill(): Promise<void> {
  await mkdir(skillDir(), { recursive: true });
  await writeFile(
    join(skillDir(), "SKILL.md"),
    `---\nname: ${SKILL}\ndescription: Papercut fixture\nmetadata:\n  version: 1.4.2\n---\nBody\n`,
  );
  // Raw JSON so a "__proto__" key is an own entry, as readLock parses it.
  await writeFile(
    getLockPath(),
    `{"version":1,"skills":{"${SKILL}":{"source":"github:octo/skills#main:skills/x","commitHash":"0123456789abcdef","ref":"main","installedAt":"2026-01-01T00:00:00.000Z","provider":"claude","targetDir":"${skillDir()}"},"__proto__":{"source":"local:${homedir()}/src/proto","commitHash":"feedface","ref":null,"installedAt":"2026-01-01T00:00:00.000Z","provider":"claude"}}}`,
  );
}

const add = (skill: string, ...extra: string[]) =>
  runCLI(
    "papercut",
    "add",
    skill,
    "--tried",
    "ran the skill",
    "--expected",
    "a summary",
    "--happened",
    "it timed out",
    ...extra,
  );

function savedLines(raw: string): Record<string, unknown>[] {
  return raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

beforeEach(async () => {
  await rm(store(), { force: true });
  await rm(getLockPath(), { force: true });
  await rm(skillDir(), { recursive: true, force: true });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(store(), { force: true });
  await rm(getLockPath(), { force: true });
  await rm(skillDir(), { recursive: true, force: true });
});

describe("asm papercut add (#909)", () => {
  test("records an installed skill with its version, commit and source", async () => {
    await seedInstalledSkill();
    const res = await add(SKILL, "--fix", "stream the output", "--json");
    expect(res.exitCode).toBe(0);
    const record = JSON.parse(res.stdout);
    expect(record).toMatchObject({
      v: 1,
      skill: SKILL,
      version: "1.4.2",
      commit: "0123456789abcdef",
      source: "github:octo/skills#main:skills/x",
      tried: "ran the skill",
      expected: "a summary",
      happened: "it timed out",
      fix: "stream the output",
    });
    expect(record.id).toMatch(/^[0-9a-f]{8}$/);
    expect(savedLines(await readFile(store(), "utf-8"))).toEqual([record]);
  });

  test("records an unknown skill with null version, commit and source", async () => {
    const res = await add("not-installed-anywhere");
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("Recorded papercut");
    expect(res.stdout).toContain("not installed or not tracked");
    const [saved] = savedLines(await readFile(store(), "utf-8"));
    expect(saved).toMatchObject({
      skill: "not-installed-anywhere",
      version: null,
      commit: null,
      source: null,
      fix: null,
    });
  });

  test("looks up a __proto__ skill name as a lock entry, not the prototype", async () => {
    await seedInstalledSkill();
    const res = await add("__proto__", "--json");
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(res.stdout)).toMatchObject({
      skill: "__proto__",
      commit: "feedface",
      source: "local:~/src/proto",
    });
    const ctor = await add("constructor", "--json");
    expect(ctor.exitCode).toBe(0);
    expect(JSON.parse(ctor.stdout)).toMatchObject({
      commit: null,
      source: null,
    });
  });

  test("saves no absolute home path and no key beyond the schema", async () => {
    await seedInstalledSkill();
    const home = homedir();
    const res = await runCLI(
      "papercut",
      "add",
      SKILL,
      "--tried",
      `opened ${home}/work/a.ts`,
      "--expected",
      `${realpathSync(home)}/out to exist`,
      "--happened",
      "/Users/someone/else/b failed",
      "--fix",
      "C:\\Users\\Someone\\c",
    );
    expect(res.exitCode).toBe(0);
    const raw = await readFile(store(), "utf-8");
    expect(raw).not.toContain(home);
    expect(raw).not.toContain(realpathSync(home));
    expect(raw).not.toContain("/Users/someone");
    expect(raw).not.toContain("Someone");
    const [saved] = savedLines(raw);
    expect(Object.keys(saved)).toEqual([...PAPERCUT_FIELDS]);
    expect(saved.tried).toBe("opened ~/work/a.ts");
    expect(saved.expected).toBe("~/out to exist");
  });

  test("rejects missing fields and missing flag values with exit 2", async () => {
    const noHappened = await runCLI(
      "papercut",
      "add",
      SKILL,
      "--tried",
      "t",
      "--expected",
      "e",
    );
    expect(noHappened.exitCode).toBe(2);
    expect(noHappened.stderr).toContain("Missing --happened");

    const noSkill = await runCLI("papercut", "add");
    expect(noSkill.exitCode).toBe(2);
    expect(noSkill.stderr).toContain("Missing a skill name");

    const flagAsValue = await runCLI(
      "papercut",
      "add",
      SKILL,
      "--tried",
      "--json",
    );
    expect(flagAsValue.exitCode).toBe(2);
    expect(flagAsValue.stderr).toContain('Missing value for "--tried".');

    const endOfArgv = await runCLI("papercut", "add", SKILL, "--fix");
    expect(endOfArgv.exitCode).toBe(2);
    expect(endOfArgv.stderr).toContain('Missing value for "--fix".');

    await expect(readFile(store(), "utf-8")).rejects.toThrow();
  });

  test("blank text is missing for required fields and null for --fix", async () => {
    const blank = await runCLI(
      "papercut",
      "add",
      SKILL,
      "--tried",
      "   ",
      "--expected",
      "e",
      "--happened",
      "h",
    );
    expect(blank.exitCode).toBe(2);
    expect(blank.stderr).toContain("Missing --tried");

    const res = await add(SKILL, "--fix", "  ", "--json");
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(res.stdout).fix).toBeNull();
  });

  test("an installed skill that declares no version saves version null", async () => {
    await seedInstalledSkill();
    await writeFile(
      join(skillDir(), "SKILL.md"),
      `---\nname: ${SKILL}\ndescription: No version\n---\nBody\n`,
    );
    const res = await add(SKILL, "--json");
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(res.stdout)).toMatchObject({
      version: null,
      commit: "0123456789abcdef",
    });
  });

  test("rejects flags of another papercut action", async () => {
    const bySkill = await add(SKILL, "--by-skill");
    expect(bySkill.exitCode).toBe(2);
    expect(bySkill.stderr).toContain(
      '--by-skill applies only to "asm papercut list".',
    );

    const tried = await runCLI("papercut", "list", "--tried", "t");
    expect(tried.exitCode).toBe(2);
    expect(tried.stderr).toContain(
      '--tried applies only to "asm papercut add".',
    );

    const action = await runCLI("papercut", "post", SKILL);
    expect(action.exitCode).toBe(2);
    expect(action.stderr).toContain("Missing or invalid action");
  });
});

describe("asm papercut list (#909)", () => {
  test("an empty store prints a friendly line, or [] in JSON", async () => {
    const human = await runCLI("papercut", "list");
    expect(human.exitCode).toBe(0);
    expect(human.stdout).toBe("No papercuts recorded yet.");
    const json = await runCLI("papercut", "list", "--json");
    expect(JSON.parse(json.stdout)).toEqual([]);
    const grouped = await runCLI("papercut", "list", "--by-skill", "--json");
    expect(JSON.parse(grouped.stdout)).toEqual([]);
  });

  test("lists installed and unknown skills newest first", async () => {
    await seedInstalledSkill();
    await add(SKILL);
    await add("unknown-skill");
    const json = await runCLI("papercut", "list", "--json");
    expect(json.exitCode).toBe(0);
    expect(
      JSON.parse(json.stdout).map((r: { skill: string }) => r.skill),
    ).toEqual(["unknown-skill", SKILL]);
    const human = await runCLI("papercut", "list");
    expect(human.stdout).toMatch(/^2 papercuts \(newest first\):/);
    const lines = human.stdout.split("\n");
    expect(lines[1]).toContain("unknown-skill  it timed out");
    expect(lines[2]).toContain(`${SKILL}  it timed out`);
  });

  test("--by-skill groups and counts per skill", async () => {
    await seedInstalledSkill();
    await add("unknown-skill");
    await add(SKILL);
    await add(SKILL);
    const json = await runCLI("papercut", "list", "--by-skill", "--json");
    const groups = JSON.parse(json.stdout);
    expect(
      groups.map((g: { skill: string; count: number }) => [g.skill, g.count]),
    ).toEqual([
      [SKILL, 2],
      ["unknown-skill", 1],
    ]);
    expect(groups[0].papercuts).toHaveLength(2);

    const human = await runCLI("papercut", "list", "--by-skill");
    expect(human.stdout).toContain(`${SKILL} (2)`);
    expect(human.stdout).toContain("unknown-skill (1)");

    const machine = await runCLI("papercut", "list", "--by-skill", "--machine");
    const envelope = JSON.parse(machine.stdout);
    expect(envelope).toMatchObject({
      version: 1,
      command: "papercut",
      status: "ok",
    });
    expect(envelope.data[0]).toMatchObject({ skill: SKILL, count: 2 });
  });
});

describe("asm papercut draft (#909)", () => {
  test("prints a Markdown body for an installed skill and only prints", async () => {
    await seedInstalledSkill();
    await add(SKILL, "--fix", "stream the output");
    const before = await readFile(store());
    const res = await runCLI("papercut", "draft", SKILL);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain(`Title: Papercuts: ${SKILL} (1 report)`);
    expect(res.stdout).toContain("## Environment");
    expect(res.stdout).toContain("- Version: `1.4.2`");
    expect(res.stdout).toContain("- Commit: `0123456789abcdef`");
    expect(res.stdout).toContain("**What would fix it**");
    expect(res.stdout).toContain("```text\nit timed out\n```");
    expect(res.stderr).toContain("https://github.com/octo/skills/issues/new");
    expect(res.stderr).toContain("asm posted nothing");
    expect(await readFile(store())).toEqual(before);
  });

  test("drafts for an unknown skill in human and JSON output", async () => {
    await add("unknown-skill");
    const human = await runCLI("papercut", "draft", "unknown-skill");
    expect(human.exitCode).toBe(0);
    expect(human.stdout).toContain("- Source: unknown");
    expect(human.stderr).toBe("");

    const json = await runCLI("papercut", "draft", "unknown-skill", "--json");
    expect(json.exitCode).toBe(0);
    const draft = JSON.parse(json.stdout);
    expect(Object.keys(draft)).toEqual(["skill", "repo", "title", "body"]);
    expect(draft).toMatchObject({
      skill: "unknown-skill",
      repo: null,
      title: "Papercuts: unknown-skill (1 report)",
    });
    expect(draft.body).toContain("## Report 1");
  });

  test("a skill with no papercuts exits 1; a missing name exits 2", async () => {
    await add("other");
    const none = await runCLI("papercut", "draft", "nothing-here");
    expect(none.exitCode).toBe(1);
    expect(none.stderr).toContain('No papercuts recorded for "nothing-here"');
    const missing = await runCLI("papercut", "draft");
    expect(missing.exitCode).toBe(2);
  });
});

describe("asm papercut never leaves the machine (#909)", () => {
  test("add, list and draft make no network call and spawn nothing", async () => {
    await seedInstalledSkill();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("network call in a papercut command"));
    for (const mock of Object.values(cp.mocks!)) mock.mockClear();
    vi.mocked(http.fetchWithCache).mockClear();

    const runs = [
      await add(SKILL, "--fix", "f"),
      await add("unknown-skill", "--json"),
      await runCLI("papercut", "list"),
      await runCLI("papercut", "list", "--by-skill", "--json"),
      await runCLI("papercut", "draft", SKILL),
      await runCLI("papercut", "draft", "unknown-skill", "--machine"),
    ];
    expect(runs.map((r) => r.exitCode)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(http.fetchWithCache).not.toHaveBeenCalled();
    for (const [name, mock] of Object.entries(cp.mocks!)) {
      expect(mock, name).not.toHaveBeenCalled();
    }
  });
});

describe("asm papercut output bounds and escaping (#909)", () => {
  const ESC = "\x1b";
  const nasty = `${ESC}[31mred${ESC}]0;title\x07\x7f\x9b\u202eevil`;
  // eslint-disable-next-line no-control-regex
  const RAW = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202e]/;

  test("control bytes never reach human or JSON output; huge values are bounded", async () => {
    const huge = "h".repeat(50_000);
    const res = await runCLI(
      "papercut",
      "add",
      `skill${ESC}[2J`,
      "--tried",
      nasty,
      "--expected",
      "line one\nline two\ttabbed",
      "--happened",
      huge,
    );
    expect(res.exitCode).toBe(0);
    expect(res.stdout).not.toMatch(RAW);

    const [saved] = savedLines(await readFile(store(), "utf-8"));
    expect((saved.happened as string).length).toBe(2000);

    const list = await runCLI("papercut", "list");
    expect(list.stdout).not.toMatch(RAW);
    expect(list.stdout).not.toContain("\t");
    for (const line of list.stdout.split("\n").slice(1)) {
      expect(line.length).toBeLessThanOrEqual(122);
    }

    const json = await runCLI("papercut", "list", "--json");
    expect(json.stdout).not.toMatch(/[\x7f-\x9f\u202e]/);
    expect(JSON.parse(json.stdout)[0].tried).toBe(nasty);

    const draft = await runCLI("papercut", "draft", `skill${ESC}[2J`);
    expect(draft.exitCode).toBe(0);
    expect(draft.stdout).not.toMatch(RAW);
    expect(draft.stdout).toContain("line one\nline two\ttabbed");
    expect(draft.stdout).not.toContain("h".repeat(2000));
  });
});
