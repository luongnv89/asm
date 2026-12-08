import { describe, it, expect } from "vitest";
import fc from "fast-check";
import {
  scoreStructure,
  scoreDescription,
  scorePromptEngineering,
  scoreContextEfficiency,
  bodyLengthPoints,
  bodyLineCount,
  BODY_WORDS_MAX,
  BODY_WORDS_ZERO,
  ROOT_README_SUGGESTION,
} from "./evaluator-scorers";
import {
  COMPLETE_FM,
  STRUCTURED_BODY,
  RICH_BODY,
  EFFICIENT_BODY,
} from "./evaluator-test-fixtures";
describe("scoreStructure", () => {
  it("awards the full 10 points for complete frontmatter and a structured body", () => {
    const result = scoreStructure(
      COMPLETE_FM,
      STRUCTURED_BODY,
      "name: code-review",
    );
    expect(result.id).toBe("structure");
    expect(result.name).toBe("Structure & completeness");
    expect(result.max).toBe(10);
    expect(result.score).toBe(10);
    expect(result.suggestions).toEqual([]);
  });

  it("deducts the license point and names the missing field", () => {
    const { license: _license, ...noLicense } = COMPLETE_FM;
    const result = scoreStructure(noLicense, STRUCTURED_BODY, "name: x");
    expect(result.score).toBe(9);
    expect(result.findings).toContain("Missing `license`.");
    expect(
      result.suggestions.some((s) =>
        s.includes("Add a `license` field (e.g. `license: MIT`)"),
      ),
    ).toBe(true);
  });

  it("reports a short, heading-free body", () => {
    const result = scoreStructure(COMPLETE_FM, "hi", "name: x");
    expect(result.score).toBe(8);
    expect(
      result.findings.some((f) => /Body content is too short/.test(f)),
    ).toBe(true);
    expect(result.findings).toContain("Body has no markdown headings.");
    expect(
      result.suggestions.some((s) => s.includes("Add section headings")),
    ).toBe(true);
  });

  it("suggests adding frontmatter when the block is absent", () => {
    const result = scoreStructure({}, STRUCTURED_BODY, null);
    expect(result.findings).toContain("SKILL.md has no YAML frontmatter.");
    expect(
      result.suggestions.some((s) =>
        s.includes("Add a YAML frontmatter block delimited by `---`"),
      ),
    ).toBe(true);
  });

  it("matches a root README case-insensitively without changing the score", () => {
    const withReadme = scoreStructure(COMPLETE_FM, STRUCTURED_BODY, "name: x", [
      "SKILL.md",
      "ReadMe.md",
    ]);
    const withoutReadme = scoreStructure(
      COMPLETE_FM,
      STRUCTURED_BODY,
      "name: x",
      ["SKILL.md"],
    );
    expect(withReadme.score).toBe(withoutReadme.score);
    expect(
      withReadme.findings.some((f) =>
        f.includes("`ReadMe.md` found at skill root"),
      ),
    ).toBe(true);
    expect(withReadme.suggestions.some((s) => s.includes("Relocate"))).toBe(
      true,
    );
  });

  // #980: human docs belong in `<name>-docs/`, outside the skill folder.
  it("points a root README to <name>-docs/README.md, outside the skill", () => {
    const result = scoreStructure(COMPLETE_FM, STRUCTURED_BODY, "name: x", [
      "SKILL.md",
      "README.md",
    ]);
    expect(result.findings).toContain(
      "`README.md` found at skill root; move it out of the skill folder (e.g., `<name>-docs/README.md` beside it).",
    );
    expect(result.suggestions).toContain(ROOT_README_SUGGESTION);
    expect(ROOT_README_SUGGESTION).toContain("`<name>-docs/README.md`");
    expect(ROOT_README_SUGGESTION).not.toContain("`docs/README.md`");
  });

  it("does not penalise an existing docs/README.md inside the skill", () => {
    const withDocs = scoreStructure(COMPLETE_FM, STRUCTURED_BODY, "name: x", [
      "SKILL.md",
      "docs",
    ]);
    const bare = scoreStructure(COMPLETE_FM, STRUCTURED_BODY, "name: x", [
      "SKILL.md",
    ]);
    expect(withDocs.score).toBe(bare.score);
    expect(withDocs.findings.some((f) => /README/i.test(f))).toBe(false);
    expect(withDocs.suggestions).not.toContain(ROOT_README_SUGGESTION);
  });
});

describe("scoreDescription", () => {
  it("awards the full 10 points for a verb-led description with a trigger", () => {
    const result = scoreDescription(
      {
        description:
          "Review pull request diffs for code smells and style problems before merging.",
      },
      "",
    );
    expect(result.id).toBe("description");
    expect(result.score).toBe(10);
    expect(result.findings).toContain("Description is 12 words.");
    expect(result.findings).toContain("Starts with an action verb.");
    expect(result.findings).toContain("Mentions a trigger or use-case signal.");
  });

  it("short-circuits to 0 when there is no description", () => {
    const result = scoreDescription({}, "");
    expect(result.score).toBe(0);
    expect(result.findings).toEqual(["No description."]);
    expect(result.suggestions).toHaveLength(1);
  });

  it("scores a 6-word, verbless, triggerless description at 2", () => {
    const result = scoreDescription(
      { description: "Skill that handles the odd bits" },
      "",
    );
    expect(result.score).toBe(2);
    expect(result.findings).toContain(
      'Does not start with a recognized action verb (got "skill").',
    );
    expect(result.findings).toContain("No explicit trigger / use-case phrase.");
    expect(
      result.suggestions.some((s) =>
        s.includes("Lengthen the description slightly"),
      ),
    ).toBe(true);
  });

  it("halves the length credit at 41-60 words and drops it past 60", () => {
    const medium = scoreDescription(
      { description: ["Generate", ...Array(44).fill("thing")].join(" ") },
      "",
    );
    expect(medium.score).toBe(5);
    expect(
      medium.suggestions.some((s) => s.includes("Trim the description")),
    ).toBe(true);

    const long = scoreDescription(
      { description: ["Generate", ...Array(70).fill("thing")].join(" ") },
      "",
    );
    expect(long.score).toBe(3);
    expect(
      long.suggestions.some((s) => s.includes("Description is too long")),
    ).toBe(true);
  });
});

describe("scorePromptEngineering", () => {
  it("awards the full 10 points for disclosure cues, lists, examples and imperatives", () => {
    const result = scorePromptEngineering({}, RICH_BODY);
    expect(result.id).toBe("prompt-engineering");
    expect(result.score).toBe(10);
    expect(result.findings).toContain("Uses lists or numbered steps.");
    expect(result.findings).toContain("Includes example code block.");
    expect(
      result.findings.some((f) => /Uses imperative voice \(\d+ cues\)/.test(f)),
    ).toBe(true);
  });

  it("gives partial credit for a single disclosure cue and a single imperative", () => {
    const result = scorePromptEngineering({}, "Overview\n\nRun it.\n");
    expect(result.score).toBe(2);
    expect(
      result.suggestions.some((s) => s.includes("Add clearer section labels")),
    ).toBe(true);
    expect(
      result.suggestions.some((s) => s.includes("Favor imperative voice")),
    ).toBe(true);
    expect(result.findings).toContain("Body is very short (3 words).");
  });

  it("halves the example credit when a code block has no `example` label", () => {
    const body = "# Title\n\n```bash\nls\n```\n";
    const result = scorePromptEngineering({}, body);
    expect(result.score).toBe(1);
    expect(
      result.suggestions.some((s) =>
        s.includes("Back up examples with fenced code blocks"),
      ),
    ).toBe(true);
    expect(result.findings).not.toContain("Includes example code block.");
  });
});

describe("scoreContextEfficiency", () => {
  it("awards the full 10 points for a right-sized body that links out", () => {
    const result = scoreContextEfficiency({}, EFFICIENT_BODY);
    expect(result.id).toBe("context-efficiency");
    expect(result.score).toBe(10);
    expect(
      result.findings.some((f) =>
        f.startsWith("References external files or links (reference,"),
      ),
    ).toBe(true);
    expect(result.findings).toContain("No oversized code blocks.");
    expect(result.findings).toContain("Mentions tokens/budget/context window.");
  });

  it("flags code blocks longer than 60 lines", () => {
    const huge =
      "```js\n" + Array(70).fill("const x = 1;").join("\n") + "\n```\n";
    const result = scoreContextEfficiency({}, EFFICIENT_BODY + huge);
    expect(result.findings).toContain("1 code block(s) longer than 60 lines.");
    expect(
      result.suggestions.some((s) => s.includes("Move large code blocks")),
    ).toBe(true);
  });

  it("lists the three load costs when on-demand sizes are given, score unchanged (#902)", () => {
    const fm = { description: "Review diffs. Don't use for docs." };
    const without = scoreContextEfficiency(fm, EFFICIENT_BODY);
    const withCosts = scoreContextEfficiency(fm, EFFICIENT_BODY, {
      files: 3,
      bytes: 4001,
    });
    expect(withCosts.score).toBe(without.score);
    expect(withCosts.suggestions).toEqual(without.suggestions);
    expect(withCosts.findings.slice(0, -1)).toEqual(without.findings);
    const cost = withCosts.findings.at(-1)!;
    expect(cost).toContain("description 33 chars (~9 tokens)");
    expect(cost).toContain(`body ${bodyLineCount(EFFICIENT_BODY)} lines, `);
    expect(cost).toContain(`(~${Math.ceil(EFFICIENT_BODY.length / 4)} tokens)`);
    expect(cost).toContain(
      "on demand 3 file(s) under references/, scripts/, templates/, assets/ (~1001 tokens)",
    );
  });

  it("adds no load-cost finding without on-demand sizes", () => {
    const result = scoreContextEfficiency({}, EFFICIENT_BODY);
    expect(result.findings.some((f) => f.startsWith("Load costs"))).toBe(false);
  });

  it("emits no length feedback for bodies under 60 words", () => {
    const result = scoreContextEfficiency({}, "Quick note only.");
    expect(result.score).toBe(2);
    expect(result.findings).toContain("Body is 3 words.");
    // The <60-word bucket has no branch, so no length suggestion is produced.
    expect(
      result.suggestions.some((s) => s.includes("Expand instructions")),
    ).toBe(false);
    expect(
      result.suggestions.some((s) => s.includes("Offload verbose content")),
    ).toBe(true);
  });
});

describe("graded body length (#1006, #1015)", () => {
  // Earns refs 3 + no big code 2 + token 1 = 6 outside the length part.
  const LINKED =
    "See `references/a.md` and the reference template. Mind the token budget.";
  const BIG_CODE = "```js\n" + Array(70).fill("x").join("\n") + "\n```";
  // Outside-length points: "" → 2, "See it." → 3, LINKED → 6, BIG_CODE → 0.
  const PREFIXES = ["", "See it.", LINKED, BIG_CODE];
  const countWords = (s: string) => s.split(/\s+/).filter(Boolean).length;
  const bodyOf = (words: number, prefix = LINKED): string => {
    const pad = Math.max(0, words - countWords(prefix));
    return `${prefix} ${Array(pad).fill("word").join(" ")}`;
  };
  // Frozen copies of earlier length rules (not imported from the scorer).
  // c1cd7d4 (v2.27.0, before #1007): a flat 2 points from 1,501 to 3,000.
  const c1cd7d4LengthPoints = (w: number): number =>
    w >= 120 && w <= 1500
      ? 4
      : w >= 60 && w < 120
        ? 2
        : w > 1500 && w <= 3000
          ? 2
          : 0;
  // 2887809 (#1007): linear from 4 at 1,500 words to 0 at 3,000.
  const pr1007LengthPoints = (w: number): number =>
    w < 60
      ? 0
      : w < 120
        ? 2
        : w <= 1500
          ? 4
          : w <= 3000
            ? (4 * (3000 - w)) / 1500
            : 0;
  // A score built from the outside-length points and a given length rule.
  const scoreWith = (
    rule: (w: number) => number,
    words: number,
    prefix: string,
  ): number => {
    // 1,000 words earns 4 length points under every rule.
    const outside = scoreContextEfficiency({}, bodyOf(1000, prefix)).score - 4;
    // Bodies shorter than the prefix are the prefix alone.
    const w = Math.max(words, countWords(prefix));
    return Math.min(10, Math.round(outside + rule(w)));
  };

  it.each([
    [1499, 10, "Body is 1,499 words."],
    [1500, 10, "Body is 1,500 words."],
    [
      1501,
      10,
      "Body is 1,501 words (1 over the 1,500 ideal; length score 4.0/4, 0 at 4,500).",
    ],
    [
      2250,
      9,
      "Body is 2,250 words (750 over the 1,500 ideal; length score 3.0/4, 0 at 4,500).",
    ],
    [
      3000,
      8,
      "Body is 3,000 words (1,500 over the 1,500 ideal; length score 2.0/4, 0 at 4,500).",
    ],
    [
      3001,
      8,
      "Body is 3,001 words (1,501 over the 1,500 ideal; length score 2.0/4, 0 at 4,500).",
    ],
    [
      3200,
      8,
      "Body is 3,200 words (1,700 over the 1,500 ideal; length score 1.7/4, 0 at 4,500).",
    ],
    [
      4499,
      6,
      "Body is 4,499 words (2,999 over the 1,500 ideal; length score 0.0/4, 0 at 4,500).",
    ],
    [
      4500,
      6,
      "Body is 4,500 words (3,000 over the 1,500 ideal; length score 0.0/4, 0 at 4,500).",
    ],
    [
      4501,
      6,
      "Body is 4,501 words (3,001 over the 1,500 ideal; length score 0.0/4, 0 at 4,500).",
    ],
  ])("scores a %i-word body %i/10", (words, expected, finding) => {
    const result = scoreContextEfficiency({}, bodyOf(words));
    expect(result.score).toBe(expected);
    expect(result.findings[0]).toBe(finding);
  });

  it("falls linearly from 4 length points at 1,500 words to 0 at 4,500", () => {
    expect(BODY_WORDS_ZERO).toBe(4500);
    expect(BODY_WORDS_MAX).toBe(3000);
    expect(bodyLengthPoints(1500)).toBe(4);
    expect(bodyLengthPoints(1501)).toBeCloseTo((4 * 2999) / 3000, 12);
    expect(bodyLengthPoints(2250)).toBe(3);
    expect(bodyLengthPoints(3000)).toBe(2);
    expect(bodyLengthPoints(3001)).toBeCloseTo((4 * 1499) / 3000, 12);
    expect(bodyLengthPoints(4500)).toBe(0);
    expect(bodyLengthPoints(4501)).toBe(0);
    expect(bodyLengthPoints(119)).toBe(2);
    expect(bodyLengthPoints(59)).toBe(0);
  });

  it("drops one category point at a time across the slope", () => {
    // 6 + L rounds to 9 once L < 3.5 (words > 1,875), to 8 below 2.5, …
    // L hits k + 0.5 exactly at 1,875 / 2,625 / 3,375 / 4,125 and rounds up.
    const at = (w: number) => scoreContextEfficiency({}, bodyOf(w)).score;
    expect([at(1875), at(1876)]).toEqual([10, 9]);
    expect([at(2625), at(2626)]).toEqual([9, 8]);
    expect([at(3375), at(3376)]).toEqual([8, 7]);
    expect([at(4125), at(4126)]).toEqual([7, 6]);
  });

  it("keeps the over-1,500 suggestion on the slope and the over-4,500 one past it", () => {
    const hasSlope = (w: number) =>
      scoreContextEfficiency({}, bodyOf(w)).suggestions.some((s) =>
        s.includes("Consider moving large"),
      );
    const hasOver = (w: number) =>
      scoreContextEfficiency({}, bodyOf(w)).suggestions.some((s) =>
        s.startsWith("Body is over 4,500 words"),
      );
    expect([2250, 3001, 4500].map(hasSlope)).toEqual([true, true, true]);
    expect([2250, 3001, 4500].map(hasOver)).toEqual([false, false, false]);
    expect([hasSlope(4501), hasOver(4501)]).toEqual([false, true]);
    // No context-efficiency text still puts the zero point at 3,000 words.
    for (const w of [1501, 3000, 3001, 4501]) {
      const r = scoreContextEfficiency({}, bodyOf(w));
      expect([...r.findings, ...r.suggestions].join("\n")).not.toMatch(
        /0 at 3,?000|over 3,?000/,
      );
    }
  });

  it("property: from 120 words up, a one-word change moves the category score by at most 1", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 120, max: 8000 }),
        fc.constantFrom(...PREFIXES),
        (words, prefix) => {
          const a = scoreContextEfficiency({}, bodyOf(words, prefix)).score;
          const b = scoreContextEfficiency({}, bodyOf(words + 1, prefix)).score;
          return Math.abs(a - b) <= 1;
        },
      ),
      { numRuns: 500 },
    );
    // And every step across the slope, where the property can bite.
    let prev = scoreContextEfficiency({}, bodyOf(1499)).score;
    for (let w = 1500; w <= 4502; w++) {
      const cur = scoreContextEfficiency({}, bodyOf(w)).score;
      expect(Math.abs(cur - prev)).toBeLessThanOrEqual(1);
      prev = cur;
    }
  });

  it("keeps the short-body steps at 59→60 and 119→120 words as they were (out of #1006's scope)", () => {
    // Under 60 words earns 0, 60–119 earns 2, 120+ earns 4: two 2-point steps
    // that predate #1006, which leaves bodies under 120 words unchanged.
    const at = (w: number) => scoreContextEfficiency({}, bodyOf(w, "")).score;
    expect([at(59), at(60), at(119), at(120)]).toEqual([2, 4, 4, 6]);
    expect([59, 60, 119, 120].map(c1cd7d4LengthPoints)).toEqual([0, 2, 2, 4]);
  });

  it("never gives fewer length points than c1cd7d4, at every length from 0 to 6,000 words", () => {
    for (let w = 0; w <= 6000; w++) {
      const fresh = bodyLengthPoints(w);
      const old = c1cd7d4LengthPoints(w);
      expect(fresh).toBeGreaterThanOrEqual(old);
      // Equal at or under 1,500, at 3,000 and from 4,500; higher between.
      if (w <= 1500 || w === 3000 || w >= 4500) expect(fresh).toBe(old);
      else expect(fresh).toBeGreaterThan(old);
    }
  });

  it("never gives fewer length points than #1007's rule from 1,500 words up", () => {
    for (let w = 1500; w <= 6000; w++) {
      expect(bodyLengthPoints(w)).toBeGreaterThanOrEqual(pr1007LengthPoints(w));
    }
    expect(bodyLengthPoints(3000) - pr1007LengthPoints(3000)).toBe(2);
  });

  it("property: the category score is never below c1cd7d4's, and equal at or under 1,500 and at 3,000 words", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: 0, max: 6000 }),
          fc.integer({ min: 0, max: 1500 }),
          fc.constant(3000),
        ),
        fc.constantFrom(...PREFIXES),
        (words, prefix) => {
          const fresh = scoreContextEfficiency({}, bodyOf(words, prefix)).score;
          const old = scoreWith(c1cd7d4LengthPoints, words, prefix);
          if (fresh < old) return false;
          return words <= 1500 || words === 3000 ? fresh === old : true;
        },
      ),
      { numRuns: 1000 },
    );
    // Exactly the #1015 rule, for every prefix, so nothing inflates the slope.
    const issue1015LengthPoints = (w: number): number =>
      w <= 1500
        ? c1cd7d4LengthPoints(w)
        : w <= 4500
          ? (4 * (4500 - w)) / 3000
          : 0;
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 8000 }),
        fc.constantFrom(...PREFIXES),
        (words, prefix) =>
          scoreContextEfficiency({}, bodyOf(words, prefix)).score ===
          scoreWith(issue1015LengthPoints, words, prefix),
      ),
      { numRuns: 1000 },
    );
    // And never below #1007's rule from 1,500 words up.
    fc.assert(
      fc.property(
        fc.integer({ min: 1500, max: 6000 }),
        fc.constantFrom(...PREFIXES),
        (words, prefix) =>
          scoreContextEfficiency({}, bodyOf(words, prefix)).score >=
          scoreWith(pr1007LengthPoints, words, prefix),
      ),
      { numRuns: 500 },
    );
  });

  it("prompt engineering's length finding uses the same 120–1,500 range; its score does not move", () => {
    const finding = (w: number) =>
      scorePromptEngineering({}, bodyOf(w, "")).findings.at(-1);
    const score = (w: number) =>
      scorePromptEngineering({}, bodyOf(w, "")).score;
    expect(finding(1500)).toBe(
      "Body length within healthy range (1,500 words).",
    );
    expect(finding(120)).toBe("Body length within healthy range (120 words).");
    expect(finding(1526)).toBe(
      "Body is over the healthy range (1,526 words; 26 over the 1,500 ideal).",
    );
    expect(finding(3000)).toBe(
      "Body is over the healthy range (3,000 words; 1,500 over the 1,500 ideal).",
    );
    expect(finding(100)).toBe(
      "Body is short (100 words; the healthy range is 120–1,500).",
    );
    expect(finding(3001)).toBe("Body is very long (3001 words).");
    expect(finding(79)).toBe("Body is very short (79 words).");
    // The length point itself still spans 80..3000 words.
    expect(score(80) - score(79)).toBe(1);
    expect(score(1526)).toBe(score(1500));
    expect(score(3000)).toBe(score(1500));
    expect(score(3000) - score(3001)).toBe(1);
  });
});

describe("bodyLineCount (#902)", () => {
  it("does not count a final newline as another line", () => {
    expect(bodyLineCount("")).toBe(0);
    expect(bodyLineCount("one")).toBe(1);
    expect(bodyLineCount("one\n")).toBe(1);
    expect(bodyLineCount("\none\ntwo\n")).toBe(3);
  });
});
