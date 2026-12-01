import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { mkdir, readFile, rm, writeFile } from "fs/promises";
import { realpathSync } from "fs";
import { dirname } from "path";
import { getPapercutsPath } from "./config";
import {
  PAPERCUT_CLIP_MARKER,
  PAPERCUT_FIELDS,
  PAPERCUT_SKILL_MAX,
  PAPERCUT_TEXT_MAX,
  appendPapercut,
  buildPapercut,
  groupPapercutsBySkill,
  normalizePapercutSkill,
  papercutRepo,
  parsePapercut,
  readPapercuts,
  renderPapercutDraft,
  scrubPaths,
} from "./papercut";
import type { PapercutInput, PapercutRecord } from "./papercut";

const input = (over: Partial<PapercutInput> = {}): PapercutInput => ({
  skill: "code-review",
  version: null,
  commit: null,
  source: null,
  tried: "t",
  expected: "e",
  happened: "h",
  fix: null,
  ...over,
});

describe("scrubPaths (#909)", () => {
  const home = process.env.HOME!;

  test("replaces the current home with ~ at a path boundary", () => {
    expect(scrubPaths(`opened ${home}/proj/a.ts and ${home}`)).toBe(
      "opened ~/proj/a.ts and ~",
    );
    expect(scrubPaths(`see ${home}.`)).toBe("see ~.");
  });

  test("replaces the real path of the home too", () => {
    const real = realpathSync(home);
    expect(scrubPaths(`${real}/x`)).toBe("~/x");
  });

  test("replaces the current home glued to a flag or inside a longer path", () => {
    expect(scrubPaths(`-I${home}/include`)).toBe("-I~/include");
    expect(scrubPaths(`/mnt/c${home}/x`)).toBe("/mnt/c~/x");
    expect(scrubPaths(`https://host.example${home}/x`)).toBe(
      `https://host.example${home}/x`,
    );
  });

  test("does not treat a longer sibling name as the home", () => {
    expect(scrubPaths(`${home}-other/x`)).toBe(`${home}-other/x`);
  });

  test("replaces other user homes on macOS, Linux and Windows", () => {
    expect(scrubPaths("/Users/alice/a /home/bob/b")).toBe("~/a ~/b");
    expect(scrubPaths("C:\\Users\\Eve\\x and c:/users/eve/y")).toBe(
      "~\\x and ~/y",
    );
    expect(scrubPaths("file:///Users/alice/a")).toBe("file://~/a");
    expect(scrubPaths("local:/home/carol/skills/s")).toBe("local:~/skills/s");
  });

  test("keeps URLs, words with slashes and non-home absolute paths", () => {
    const text =
      "https://github.com/home/y and/or https://host/Users/x /tmp/a /opt/b";
    expect(scrubPaths(text)).toBe(text);
  });
});

describe("scrubPaths around URLs and on long input (#939)", () => {
  test("replaces a home that follows a URL in the same text", () => {
    expect(
      scrubPaths('{"repo":"https://github.com/o/r","cwd":"/root/proj"}', [
        "/root",
      ]),
    ).toBe('{"repo":"https://github.com/o/r","cwd":"~/proj"}');
    const homes = ["/var/home/me"];
    expect(scrubPaths("see https://x.y/z,/var/home/me/a", homes)).toBe(
      "see https://x.y/z,~/a",
    );
    expect(scrubPaths("https://x.y/é /var/home/me/a", homes)).toBe(
      "https://x.y/é ~/a",
    );
    expect(scrubPaths("'https://x.y/z'/var/home/me/a", homes)).toBe(
      "'https://x.y/z'~/a",
    );
    expect(scrubPaths("<https://x.y/z>/var/home/me/a", homes)).toBe(
      "<https://x.y/z>~/a",
    );
    expect(scrubPaths("`https://x.y/z`/var/home/me/a", homes)).toBe(
      "`https://x.y/z`~/a",
    );
  });

  test("keeps a home in a URL path and needs a letter in the scheme", () => {
    const homes = ["/root"];
    expect(scrubPaths("ftp://h/root/x /root/y", homes)).toBe(
      "ftp://h/root/x ~/y",
    );
    expect(scrubPaths("1://a://h/root/x", homes)).toBe("1://a://h/root/x");
    expect(scrubPaths("1://h/root/x", homes)).toBe("1://h~/x");
  });

  test("replaces a home that starts right after :// (no host before it)", () => {
    expect(scrubPaths("x://D:\\work\\me\\a", ["D:\\work\\me"])).toBe(
      "x://~\\a",
    );
  });

  test("scrubs 1 MB whitespace-free values in well under a second", () => {
    const home = process.env.HOME!;
    const size = 1_000_000;
    const cases = [
      `${home}/x`.repeat(Math.ceil(size / (home.length + 2))),
      `a://b"${home}/x"`.repeat(Math.ceil(size / (home.length + 9))),
      "a".repeat(size) + `://h,${home}`,
    ];
    for (const text of cases) {
      const started = performance.now();
      const out = scrubPaths(text);
      expect(performance.now() - started).toBeLessThan(500);
      expect(out).not.toContain(home);
    }
    const started = performance.now();
    const record = buildPapercut(input({ tried: cases[0] }));
    expect(performance.now() - started).toBeLessThan(500);
    expect(JSON.stringify(record)).not.toContain(home);
  });

  test("replaces only up to the space in another user's spaced home", () => {
    expect(scrubPaths("/Users/John Smith/x", ["/nope"])).toBe("~ Smith/x");
    expect(scrubPaths("/Users/John Smith/x", ["/Users/John Smith"])).toBe(
      "~/x",
    );
  });
});

describe("buildPapercut (#909)", () => {
  test("holds exactly the documented keys", () => {
    const record = buildPapercut(input({ fix: "f" }));
    expect(Object.keys(record)).toEqual([...PAPERCUT_FIELDS]);
    expect(record.v).toBe(1);
    expect(record.id).toMatch(/^[0-9a-f]{8}$/);
    expect(new Date(record.ts).toISOString()).toBe(record.ts);
  });

  test("scrubs home paths from every text field and the source", () => {
    const home = process.env.HOME!;
    const record = buildPapercut(
      input({
        tried: `ran ${home}/a`,
        expected: "/Users/alice/b",
        happened: `${home}/c failed`,
        fix: `edit ${home}/d`,
        source: `local:${home}/skills/x`,
      }),
    );
    const saved = JSON.stringify(record);
    expect(saved).not.toContain(home);
    expect(saved).not.toContain("/Users/alice");
    expect(record.source).toBe("local:~/skills/x");
    expect(record.happened).toBe("~/c failed");
  });

  test("scrubs a home path that crosses the length bound before clipping", () => {
    const home = process.env.HOME!;
    // Raw text is over the bound; scrubbed, it fits, so nothing is cut.
    const lead = "x".repeat(PAPERCUT_TEXT_MAX - 12);
    const record = buildPapercut(input({ tried: `${lead} ${home}/secret` }));
    expect(record.tried).toBe(`${lead} ~/secret`);
  });

  test("bounds text fields and the skill name with a marker", () => {
    const record = buildPapercut(
      input({ skill: "s".repeat(500), happened: "h".repeat(10_000) }),
    );
    expect(record.happened.length).toBe(PAPERCUT_TEXT_MAX);
    expect(record.happened.endsWith(PAPERCUT_CLIP_MARKER)).toBe(true);
    expect(record.skill.length).toBe(PAPERCUT_SKILL_MAX);
  });

  test("does not split a surrogate pair at the bound", () => {
    const text =
      "a".repeat(PAPERCUT_TEXT_MAX - PAPERCUT_CLIP_MARKER.length - 1) +
      "😀".repeat(10);
    const record = buildPapercut(input({ tried: text }));
    expect(record.tried).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    expect(record.tried.endsWith(PAPERCUT_CLIP_MARKER)).toBe(true);
  });
});

describe("parsePapercut (#909)", () => {
  const valid = {
    v: 1,
    id: "abcd1234",
    ts: "2026-12-01T00:00:00.000Z",
    skill: "s",
    version: null,
    commit: null,
    source: null,
    tried: "t",
    expected: "e",
    happened: "h",
    fix: null,
  };

  test("drops keys beyond the schema", () => {
    const record = parsePapercut({ ...valid, cwd: "/Users/x", hostname: "h" });
    expect(record).not.toBeNull();
    expect(Object.keys(record!)).toEqual([...PAPERCUT_FIELDS]);
  });

  test("rejects a wrong version, missing field or wrong type", () => {
    expect(parsePapercut(valid)).not.toBeNull();
    expect(parsePapercut({ ...valid, v: 2 })).toBeNull();
    expect(parsePapercut({ ...valid, tried: undefined })).toBeNull();
    expect(parsePapercut({ ...valid, fix: 3 })).toBeNull();
    expect(parsePapercut({ ...valid, skill: "" })).toBeNull();
    expect(parsePapercut([valid])).toBeNull();
    expect(parsePapercut(null)).toBeNull();
  });

  test("bounds oversized values from a hand-edited line", () => {
    const record = parsePapercut({ ...valid, happened: "h".repeat(9000) });
    expect(record!.happened.length).toBe(PAPERCUT_TEXT_MAX);
  });
});

describe("papercut store (#909)", () => {
  const path = () => getPapercutsPath();
  beforeEach(async () => {
    await rm(path(), { force: true });
  });
  afterEach(async () => {
    await rm(path(), { force: true });
  });

  test("appends JSON lines and reads them back newest first", async () => {
    await appendPapercut(buildPapercut(input({ happened: "first" })));
    await appendPapercut(buildPapercut(input({ happened: "second" })));
    const lines = (await readFile(path(), "utf-8")).trim().split("\n");
    expect(lines).toHaveLength(2);
    const records = await readPapercuts();
    expect(records.map((r) => r.happened)).toEqual(["second", "first"]);
  });

  test("skips malformed and invalid lines", async () => {
    await mkdir(dirname(path()), { recursive: true });
    const good = JSON.stringify(buildPapercut(input({ happened: "ok" })));
    await writeFile(path(), `not json\n{"v":1}\n\n${good}\n{"v":1,"id":`);
    const records = await readPapercuts();
    expect(records.map((r) => r.happened)).toEqual(["ok"]);
  });

  test("a missing store reads as empty", async () => {
    expect(await readPapercuts()).toEqual([]);
  });
});

describe("groupPapercutsBySkill (#909)", () => {
  test("counts per skill, most reported first, then by name", () => {
    const records = ["b", "a", "c", "c", "__proto__", "constructor", "c"].map(
      (skill) => buildPapercut(input({ skill })),
    );
    const groups = groupPapercutsBySkill(records);
    expect(groups.map((g) => [g.skill, g.count])).toEqual([
      ["c", 3],
      ["__proto__", 1],
      ["a", 1],
      ["b", 1],
      ["constructor", 1],
    ]);
  });
});

describe("normalizePapercutSkill (#909)", () => {
  test("trims, scrubs and bounds like a saved record", () => {
    expect(normalizePapercutSkill("  s  ")).toBe("s");
    expect(normalizePapercutSkill("x".repeat(300))).toBe(
      buildPapercut(input({ skill: "x".repeat(300) })).skill,
    );
  });
});

describe("papercutRepo (#909)", () => {
  test("names owner/repo of a GitHub source only", () => {
    expect(papercutRepo("github:o/r")).toBe("o/r");
    expect(papercutRepo("github:o/r#main:skills/x")).toBe("o/r");
    expect(papercutRepo("github:o/r:skills/x")).toBe("o/r");
    expect(papercutRepo("local:~/x")).toBeNull();
    expect(papercutRepo("github:o/<script>")).toBeNull();
    expect(papercutRepo("github:../x")).toBeNull();
    expect(papercutRepo(null)).toBeNull();
  });
});

describe("renderPapercutDraft (#909)", () => {
  const record = (over: Partial<PapercutRecord>): PapercutRecord => ({
    ...buildPapercut(input()),
    ...over,
  });

  test("puts user text in a fence longer than any backtick run inside", () => {
    const draft = renderPapercutDraft(
      "s",
      [record({ happened: "a````b\n```\n**bold** @octocat" })],
      "1.0.0",
    );
    expect(draft.body).toContain(
      "`````text\na````b\n```\n**bold** @octocat\n`````",
    );
  });

  test("keeps @mentions and Markdown out of the inline environment values", () => {
    const draft = renderPapercutDraft(
      "s",
      [record({ source: "github:o/r", version: "`1.0`", commit: "@octocat" })],
      "1.0.0",
    );
    expect(draft.body).toContain("- Commit: `@octocat`");
    expect(draft.body).toContain("- Version: `` `1.0` ``");
    expect(draft.repo).toBe("o/r");
  });

  test("strips control bytes and bounds every rendered field", () => {
    const draft = renderPapercutDraft(
      "s\u001b[31m",
      [
        record({
          tried: "line1\u001b]0;pwned\u0007\r\nline2\u202e",
          happened: "h".repeat(9000),
          ts: "\u001b[2J",
        }),
      ],
      "1.0.0",
    );
    expect(draft.body).not.toMatch(
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202e]/,
    );
    // eslint-disable-next-line no-control-regex
    expect(draft.title).not.toMatch(/[\u0000-\u001f]/);
    expect(draft.body).toContain("line1?]0;pwned?\nline2?");
    expect(draft.body).not.toContain("h".repeat(PAPERCUT_TEXT_MAX));
  });
});
