// Property test pinning checkHealth's "invalid-yaml" warning to the YAML
// parser itself: for any frontmatter block, the warning is present exactly
// when `yaml`'s parse() throws on that block, and carries that error's
// message. health.ts documents the check as "SKILL.md has invalid YAML
// frontmatter: <parser message>"; this guards any shortcut taken before the
// parser runs.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { parse as parseYaml } from "yaml";
import { checkHealth } from "../health";
import type { SkillInfo } from "../utils/types";

const SEED = 20261215;

function skillWith(content: string): SkillInfo {
  return {
    name: "s",
    version: "1.0.0",
    description: "A skill.",
    creator: "",
    license: "",
    compatibility: "",
    allowedTools: [],
    dirName: "s",
    path: "/nonexistent/s",
    originalPath: "/nonexistent/s",
    location: "global",
    scope: "global",
    provider: "claude",
    providerLabel: "Claude",
    isSymlink: false,
    symlinkTarget: null,
    realPath: "/nonexistent/s",
    fileCount: 1,
    _skillMdContent: content,
  } as SkillInfo;
}

/** What the parser says about a frontmatter block: null, or its message. */
function oracle(raw: string): string | null {
  try {
    parseYaml(raw);
    return null;
  } catch (err) {
    return (err instanceof Error ? err.message : String(err)) || "invalid YAML";
  }
}

async function yamlWarning(raw: string): Promise<string | null> {
  const warnings = await checkHealth(skillWith(`---\n${raw}\n---\n# body\n`));
  const w = warnings.find((x) => x.category === "invalid-yaml");
  return w ? w.message : null;
}

// Keys and values that look plain, including the words YAML resolves to the
// same value under different spellings (null/Null, true/True) and so collide
// as duplicate keys.
const key = fc.oneof(
  fc.constantFrom(
    "name",
    "description",
    "version",
    "license",
    "null",
    "Null",
    "NULL",
    "true",
    "True",
    "TRUE",
    "false",
    "False",
    "yes",
    "on",
    "a",
    "A",
  ),
  fc.stringMatching(/^[A-Za-z][A-Za-z0-9_-]{0,6}$/),
  fc.stringMatching(/^[A-Za-z0-9_.~<-]{1,4}$/),
);
const plainValue = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 .,'()/_-]{0,24}$/);
const trickyValue = fc.oneof(
  fc.constantFrom(
    "",
    "a: b",
    "a #b",
    "[1, 2",
    "{a: 1",
    '"open',
    "'open",
    "*alias",
    "&anchor x",
    "- item",
    "| ",
    "> ",
    "@at",
    "`tick",
    "%pct",
    "x\r",
    "tab\there",
    "é",
    "1e400",
    "0x1F",
    ".inf",
    "~",
    "?",
    "a:",
    "a :",
  ),
  fc.stringMatching(/^[ -~]{0,12}$/),
);
const line = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.tuple(key, plainValue).map(([k, v]) => `${k}: ${v}`),
  },
  {
    weight: 2,
    arbitrary: fc.tuple(key, trickyValue).map(([k, v]) => `${k}: ${v}`),
  },
  {
    weight: 1,
    arbitrary: fc.constantFrom(
      "",
      "  indented: x",
      "- seq",
      "key without colon",
      ": novalue",
      "a:b",
      "# comment",
      "k:  two spaces",
      "k: v ",
      "...",
      "\tk: v",
    ),
  },
);
const frontmatter = fc
  .array(line, { minLength: 0, maxLength: 6 })
  .filter((ls) => ls.every((l) => l.trim() !== "---"))
  .map((ls) => ls.join("\n"));

describe("checkHealth's invalid-yaml warning agrees with the YAML parser", () => {
  it("warns exactly when parse() throws, with the parser's message", async () => {
    await fc.assert(
      fc.asyncProperty(frontmatter, async (raw) => {
        const expected = oracle(raw);
        expect(await yamlWarning(raw)).toBe(
          expected === null
            ? null
            : `SKILL.md has invalid YAML frontmatter: ${expected}`,
        );
      }),
      { seed: SEED, numRuns: 1000 },
    );
  });

  it("agrees with the parser on both sides of its 1,024-character key limit", async () => {
    const atLimit = "a".repeat(1024) + ": x";
    const overLimit = "a".repeat(1025) + ": x";
    expect(oracle(atLimit)).toBe(null);
    expect(await yamlWarning(atLimit)).toBe(null);
    expect(oracle(overLimit)).not.toBe(null);
    expect(await yamlWarning(overLimit)).toBe(
      `SKILL.md has invalid YAML frontmatter: ${oracle(overLimit)}`,
    );
  });

  it("keeps the documented cases: plain pairs are valid, duplicate and same-valued keys are not", async () => {
    expect(
      await yamlWarning(
        "name: x\ndescription: Use when a. Don't use for b.\nversion: 1.2.0",
      ),
    ).toBe(null);
    expect(await yamlWarning("name: x\nname: y")).toContain(
      "invalid YAML frontmatter",
    );
    expect(await yamlWarning("null: a\nNull: b")).toBe(
      oracle("null: a\nNull: b") === null
        ? null
        : `SKILL.md has invalid YAML frontmatter: ${oracle("null: a\nNull: b")}`,
    );
    expect(await yamlWarning("name: [unclosed")).toContain(
      "invalid YAML frontmatter",
    );
  });
});
