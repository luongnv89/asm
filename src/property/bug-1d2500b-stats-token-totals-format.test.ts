// Property test for 1d2500b (#421, #424): the repo and author stats reports
// printed token totals through formatHumanSize ("1.2 KB" for 1234 tokens),
// the index report printed a bare number, and million-token totals read
// "~1934k tokens". The commit message states the rule ("All now use
// formatTokenCount with the ~ prefix (#188)"; "formatTokenCount gains an M
// tier"), as does the formatTokenCount docstring.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  formatAuthorStatsReport,
  formatIndexStatsReport,
  formatRepoStatsReport,
} from "../stats";
import { formatTokenCount } from "../utils/token-count";

const SEED = 421;

const ANSI = new RegExp(String.fromCharCode(27) + "\\[[0-9;]*m", "g");
const plain = (text: string): string => text.replace(ANSI, "");

/** The value printed after `label` on its own line of a report. */
function valueOf(report: string, label: string): string {
  const line = plain(report)
    .split("\n")
    .find((l) => l.trim().startsWith(label));
  expect(line).toBeDefined();
  return (line as string).trim().slice(label.length).trim();
}

// Token totals across the tiers: units, thousands, millions.
const tokens = fc.oneof(
  fc.nat(999),
  fc.integer({ min: 1000, max: 999_499 }),
  fc.integer({ min: 1_000_000, max: 500_000_000 }),
);
const categories = fc.dictionary(
  fc.constantFrom("ai-agents", "testing", "docs", "other"),
  fc.integer({ min: 1, max: 50 }),
  { maxKeys: 3 },
);

/** A token count reads "~<number>[k|M] tokens" and is close to `n`. */
function expectTokenText(text: string, n: number): void {
  expect(text).toBe(formatTokenCount(n));
  const m = /^~(\d+(?:\.\d)?)([kM]?) tokens$/.exec(text);
  expect(m).not.toBeNull();
  const [, digits, unit] = m as RegExpExecArray;
  const scale = unit === "M" ? 1_000_000 : unit === "k" ? 1000 : 1;
  // Never a byte size, and a million or more is counted in millions.
  expect(text).not.toMatch(/\b[KMG]?B\b/);
  expect(unit).toBe(n >= 1_000_000 ? "M" : n >= 1000 ? "k" : "");
  // The printed figure is the count, to the precision of its unit.
  const tolerance =
    unit === "" ? 0 : digits.includes(".") ? scale * 0.05 : scale * 0.5;
  expect(Math.abs(Number(digits) * scale - n)).toBeLessThanOrEqual(
    tolerance + 1e-6,
  );
}

describe("stats reports print token totals as token counts (1d2500b, #421)", () => {
  it("repo, author and index reports show ~N tokens, never a byte size or a bare number", () => {
    fc.assert(
      fc.property(tokens, categories, fc.nat(200), (n, cats, skills) => {
        const repo = formatRepoStatsReport({
          owner: "owner",
          repo: "repo",
          repoUrl: "https://github.com/owner/repo",
          skillCount: skills,
          categories: cats,
          verifiedCount: 0,
          totalTokens: n,
        });
        expectTokenText(valueOf(repo, "Tokens:"), n);

        const author = formatAuthorStatsReport({
          owner: "owner",
          totalSkills: skills,
          repos: ["owner/repo"],
          categories: cats,
          verifiedCount: 0,
          totalTokens: n,
          topSkills: [],
        });
        expectTokenText(valueOf(author, "Tokens:"), n);

        const index = formatIndexStatsReport({
          totalRepos: 1,
          totalSkills: skills,
          totalAuthors: 1,
          categoryDistribution: cats,
          verifiedCount: 0,
          totalTokens: n * Math.max(skills, 1),
          avgTokensPerSkill: n,
        });
        expectTokenText(valueOf(index, "Avg Tokens/Skill:"), n);
      }),
      {
        seed: SEED,
        numRuns: 100,
        // The reported figures: 1234 tokens ("1.2 KB") and 1,934,000 ("~1934k").
        examples: [
          [1234, {}, 3],
          [1_934_000, {}, 3],
        ],
      },
    );
  });
});
