import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  writeFile,
  readFile,
} from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { bar } from "./stats-index";
import { ansi } from "./formatter";
import { shortenPath } from "./formatter-table";
import { clipText, stripControlBytesDeep } from "./utils/control-chars";
import { parseFrontmatter } from "./utils/frontmatter";
import {
  clearDisabled,
  emptyState,
  isDisabled,
  saveSkillState,
  setDisabled,
} from "./skill-state";
import { writeTextFileAtomically } from "./utils/atomic-file";
import { validateManifest } from "./registry";
import { compareSemver } from "./scanner";
import { checkThresholds } from "./eval-threshold";
import { scorePII } from "./evaluator-pii-lint";
import { runWithConcurrency } from "./evaluator-batch";
import { estimateTokenCount } from "./utils/token-count";
import type { EvaluationReport } from "./evaluator-types";

vi.mock("./utils/atomic-file", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/atomic-file")>();
  return {
    ...actual,
    writeTextFileAtomically: vi.fn(actual.writeTextFileAtomically),
  };
});

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "asm-inv-fixes-"));
  vi.mocked(writeTextFileAtomically).mockClear();
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

function withoutAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;]*m/g, "");
}

function thresholdReport(overall: number, categoryScore: number) {
  return {
    skillPath: "/x",
    skillMdPath: "/x/SKILL.md",
    evaluatedAt: "2026-01-01T00:00:00.000Z",
    overallScore: overall,
    grade: "F",
    topSuggestions: [],
    frontmatter: {},
    categories: [
      {
        id: "quality",
        name: "Quality",
        score: categoryScore,
        max: 10,
        findings: [],
        suggestions: [],
      },
    ],
  } satisfies EvaluationReport;
}

async function runPiiFixture(content: string) {
  const dir = join(tempDir, `pii-${Math.random().toString(36).slice(2)}`);
  await mkdir(dir, { recursive: true });
  const fullPath = join(dir, "SKILL.md");
  await writeFile(fullPath, content, "utf-8");
  const size = (await stat(fullPath)).size;
  return scorePII(dir, {
    files: [{ fullPath, relPath: "SKILL.md", name: "SKILL.md", size }],
    externalSymlinks: [],
  });
}

function validManifest(published_at: string) {
  return {
    name: "skill",
    author: "author",
    description: "description",
    repository: "https://github.com/owner/repo",
    commit: "0".repeat(40),
    security_verdict: "pass" as const,
    published_at,
  };
}

describe("invariant counterexample fixes", () => {
  it("CE-001..003: bar clamps invalid inputs instead of throwing RangeError", () => {
    expect(() => bar(2, 1, 20)).not.toThrow();
    expect(() => bar(1, 0, 20)).not.toThrow();
    expect(() => bar(1, 1, -1)).not.toThrow();
    expect(() => bar(NaN, 1, 20)).not.toThrow();
    expect(withoutAnsi(bar(2, 1, 20))).toBe("#".repeat(20));
    expect(withoutAnsi(bar(1, 0, 20))).toBe("-".repeat(20));
    expect(withoutAnsi(bar(1, 1, -1))).toBe("");
  });

  it("CE-001..003: bar preserves valid output byte-for-byte", () => {
    expect(bar(1, 2, 10)).toBe(
      ansi.green("#".repeat(5)) + ansi.dim("-".repeat(5)),
    );
    expect(withoutAnsi(bar(0, 2, 10))).toBe("-".repeat(10));
    expect(withoutAnsi(bar(2, 2, 10))).toBe("#".repeat(10));
  });

  it("CE-004: shortenPath substitutes ~ only at a path boundary", () => {
    const oldHome = process.env.HOME;
    const oldUserProfile = process.env.USERPROFILE;
    process.env.HOME = "/home/al";
    delete process.env.USERPROFILE;
    try {
      expect(shortenPath("/home/alice/x")).toBe("/home/alice/x");
      expect(shortenPath("/home/al")).toBe("~");
      expect(shortenPath("/home/al/x")).toBe("~/x");
      process.env.HOME = "/home/al/";
      expect(shortenPath("/home/al/x")).toBe("~/x");
    } finally {
      if (oldHome === undefined) delete process.env.HOME;
      else process.env.HOME = oldHome;
      if (oldUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = oldUserProfile;
    }
  });

  it("CE-005: clipText always honors max, including oversized markers", () => {
    expect(clipText("abcdefgh", 0)).toBe("");
    expect(clipText("abcdefgh", -2)).toBe("");
    expect(clipText("abcdefgh", 3, ".........")).toBe("...");
    expect(clipText("abcdefgh", 3, ".........").length).toBeLessThanOrEqual(3);
    expect(clipText("abcdefgh", 2, "a😀x")).toBe("a");
    expect(clipText("abcdefgh", 8, "..")).toBe("abcdefgh");
  });

  it("CE-007: stripControlBytesDeep preserves an own __proto__ key safely", () => {
    const input = JSON.parse('{"__proto__":"x"}') as Record<string, unknown>;
    const out = stripControlBytesDeep(input) as Record<string, unknown>;
    expect(Object.keys(out)).toEqual(["__proto__"]);
    expect(Object.hasOwn(out, "__proto__")).toBe(true);
    expect(out.__proto__).toBe("x");
    expect(JSON.stringify(out)).toBe('{"__proto__":"x"}');
  });

  it("CE-006: parseFrontmatter stores prototype-named keys as ordinary own data", () => {
    const out = parseFrontmatter(
      "---\n__proto__: proto value\nconstructor: ctor value\ntoString: string value\n---\nbody\n",
    );
    expect(Object.keys(out)).toEqual(["__proto__", "constructor", "toString"]);
    expect(out.__proto__).toBe("proto value");
    expect(out.constructor).toBe("ctor value");
    expect(out.toString).toBe("string value");
    expect(JSON.parse(JSON.stringify(out))).toEqual(
      JSON.parse(
        '{"__proto__":"proto value","constructor":"ctor value","toString":"string value"}',
      ),
    );
  });

  it("CE-006: parseFrontmatter keeps dependencies and nested values prototype-safe", () => {
    const out = parseFrontmatter(
      "---\ndependencies:\n  - alpha\nparent:\n  child: value\n---\nbody\n",
    );
    expect(JSON.parse(out.dependencies)).toEqual(["alpha"]);
    expect(out["parent.child"]).toBe("value");
  });

  it("CE-008/009: skill state persists constructor and __proto__ keys without pollution", () => {
    for (const dirName of ["constructor", "__proto__", "toString"]) {
      const state = emptyState();
      setDisabled(state, dirName, "claude", "global");
      expect(isDisabled(state, dirName, "claude", "global")).toBe(true);
      const roundtrip = JSON.parse(JSON.stringify(state));
      expect(isDisabled(roundtrip, dirName, "claude", "global")).toBe(true);
      expect(Object.hasOwn(roundtrip.disabled, dirName)).toBe(true);
      clearDisabled(roundtrip, dirName, "claude", "global");
      expect(isDisabled(roundtrip, dirName, "claude", "global")).toBe(false);
    }
    expect(Object.hasOwn(Object.prototype, "claude")).toBe(false);
  });

  it("UNRES-004: saveSkillState writes serialized state through the atomic writer", async () => {
    const state = emptyState();
    setDisabled(state, "__proto__", "claude", "global");
    const path = join(tempDir, "nested", "skill-state.json");
    await saveSkillState(state, path);
    const expected = JSON.stringify(state, null, 2) + "\n";
    expect(vi.mocked(writeTextFileAtomically)).toHaveBeenCalledWith(
      path,
      expected,
    );
    expect(await readFile(path, "utf-8")).toBe(expected);
    const tempSiblings = await readdir(join(tempDir, "nested"));
    expect(tempSiblings).toEqual(["skill-state.json"]);
  });

  it("CE-010: published_at rejects impossible calendar dates and accepts valid ones", () => {
    for (const published_at of [
      "9999-99-99T99:99:99Z",
      "2026-02-30T00:00:00Z",
      "2026-01-01T24:00:00Z",
      "2026-01-01T00:60:00Z",
      "2026-01-01T00:00:60Z",
      "2026-01-01T00:00:00+24:00",
      "2026-01-01T00:00:00+01:60",
    ]) {
      const errors = validateManifest(validManifest(published_at));
      expect(
        errors.some((error) => error.field === "published_at"),
        published_at,
      ).toBe(true);
    }
    expect(validateManifest(validManifest("2026-02-28T23:59:59Z"))).toEqual([]);
    // Years 0-99 are real years, not 1900-1999 (0000 is a leap year, 1900 not).
    expect(validateManifest(validManifest("0099-01-01T00:00:00Z"))).toEqual([]);
    expect(validateManifest(validManifest("0000-02-29T00:00:00Z"))).toEqual([]);
    expect(
      validateManifest(validManifest("2026-02-28T23:59:59+05:30")),
    ).toEqual([]);
  });

  it("CE-011: compareSemver orders the original non-transitive triple", () => {
    expect(compareSemver("0.1", "0.1.a")).toBeLessThan(0);
    expect(compareSemver("0.1.a", "0.1a")).toBeLessThan(0);
    expect(compareSemver("0.1", "0.1a")).toBeLessThan(0);
  });

  it("CE-011: compareSemver ranks a prerelease below its release and newer releases", () => {
    expect(compareSemver("1.0.0-beta", "1.0.0")).toBeLessThan(0);
    expect(compareSemver("1.0.0", "2.0.0")).toBeLessThan(0);
    expect(compareSemver("1.0.0-beta", "2.0.0")).toBeLessThan(0);
    expect(compareSemver("2.0.0", "1.0.0-beta")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0-alpha", "1.0.0-beta")).toBeLessThan(0);
    expect(compareSemver("1.0.0-beta.9", "1.0.0-beta.10")).toBeLessThan(0);
    expect(compareSemver("1.0.0-beta", "1.0.0-beta.1")).toBeLessThan(0);
    expect(compareSemver("1.0.0", "unknown")).toBeLessThan(0);
  });

  it("CE-011: compareSemver is antisymmetric and transitive over bounded strings", () => {
    const versionish = fc.string({
      unit: fc.constantFrom("0", "1", "2", "a", ".", "-", "+"),
      minLength: 1,
      maxLength: 7,
    });
    fc.assert(
      fc.property(versionish, versionish, versionish, (a, b, c) => {
        const ab = Math.sign(compareSemver(a, b));
        const ba = Math.sign(compareSemver(b, a));
        const bc = Math.sign(compareSemver(b, c));
        const ac = Math.sign(compareSemver(a, c));
        expect(ba).toBe(ab === 0 ? 0 : -ab);
        if (ab < 0 && bc < 0) expect(ac).toBeLessThan(0);
      }),
      { seed: 0xce011 },
    );
  });

  it("CE-012: non-finite scores never pass threshold gates", () => {
    const verdict = checkThresholds(thresholdReport(NaN, NaN), {
      minScore: 86,
      minCategory: 8,
    });
    expect(verdict.passed).toBe(false);
    expect(verdict.overallBelowMin).toBe(true);
    expect(verdict.failingCategories).toHaveLength(1);
    expect(
      checkThresholds(thresholdReport(Infinity, 10), {
        minScore: 86,
        minCategory: 8,
      }).passed,
    ).toBe(false);
    expect(
      checkThresholds(thresholdReport(90, Infinity), {
        minScore: 86,
        minCategory: 8,
      }).passed,
    ).toBe(false);
  });

  it("CE-013: a later Markdown horizontal rule does not hide body PII", async () => {
    const result = await runPiiFixture("intro\n---\n123-45-6789\n");
    expect(result.score).toBe(8);
    expect(result.findings.join("\n")).toContain("[ssn] SKILL.md:3");
  });

  it("CE-013: frontmatter still suppresses only the leading metadata block", async () => {
    const result = await runPiiFixture(
      "---\nname: x\nssn: 111-22-3333\n---\nintro\n---\n123-45-6789\n",
    );
    expect(result.score).toBe(8);
    expect(result.findings.join("\n")).toContain("[ssn] SKILL.md:7");
    expect(result.findings.join("\n")).not.toContain("111-22-3333");
    // The frontmatter SSN sits on line 3; findings never carry the value.
    expect(result.findings.join("\n")).not.toContain("[ssn] SKILL.md:3");
  });

  it("CE-014: NaN and non-positive concurrency limits still process every input", async () => {
    for (const limit of [NaN, -Infinity, 0, -2]) {
      let calls = 0;
      const result = await runWithConcurrency([1, 2], limit, async (value) => {
        calls++;
        return value * 2;
      });
      expect(calls).toBe(2);
      expect(result).toEqual([2, 4]);
    }
  });

  it("CE-014: Infinity concurrency processes every input", async () => {
    let calls = 0;
    const result = await runWithConcurrency(
      [1, 2, 3],
      Infinity,
      async (value) => {
        calls++;
        return value * 2;
      },
    );
    expect(calls).toBe(3);
    expect(result).toEqual([2, 4, 6]);
  });

  it("CE-015: whitespace-only input intentionally counts literal spaces", () => {
    expect(estimateTokenCount("")).toBe(0);
    expect(estimateTokenCount(" ")).toBe(1);
    expect(estimateTokenCount("   ")).toBe(3);
    expect(estimateTokenCount("\t\n")).toBe(0);
  });
});
