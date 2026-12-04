/**
 * @vitest-environment jsdom
 * Property test for a5866af (#931, PR #944): the "basic checks failed" row of
 * the install box reused the passing tooltip, so a failing skill said it
 * passed. Documented in lib/utils.js ("verified: false also covers skills
 * never checked, so it must not claim a pass") and skill-buy-box.test.jsx.
 */
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import SkillBuyBox from "../components/SkillBuyBox.jsx";
import { BASIC_CHECKS_TITLE } from "../lib/utils.js";

const SEED = 931;
const PASS_LABEL = String.fromCharCode(0x2713) + " basic checks";
const FAIL_LABEL = "basic checks failed";

const skill = fc.record({
  // verified is false when a skill failed and absent when never checked.
  verified: fc.constantFrom(true, false, undefined),
  name: fc.stringMatching(/^[a-z]{3,10}-skill$/),
  license: fc.constantFrom("MIT", "Apache-2.0", ""),
  hasTools: fc.boolean(),
  tokenCount: fc.option(fc.integer({ min: 1, max: 50000 }), { nil: undefined }),
  stars: fc.option(fc.integer({ min: 0, max: 90000 }), { nil: undefined }),
  evalSummary: fc.option(
    fc.record({
      overallScore: fc.integer({ min: 0, max: 100 }),
      grade: fc.constantFrom("A", "B", "C", "D", "F"),
    }),
    { nil: undefined },
  ),
});
const toSkill = (s) => ({
  id: "test/repo::skills/" + s.name + "::" + s.name,
  description: "A test skill for unit testing",
  owner: "test",
  repo: "repo",
  installUrl: "github:test/repo:skills/" + s.name,
  ...s,
});

/**
 * SkillBuyBox uses no hooks, so calling it returns its element tree. Collect
 * every element in it that carries a tooltip, as { title, label }.
 */
function tooltips(node, found = []) {
  if (Array.isArray(node)) {
    for (const child of node) tooltips(child, found);
  } else if (node && typeof node === "object" && node.props) {
    if (typeof node.props.title === "string") {
      found.push({ title: node.props.title, label: node.props.children });
    }
    tooltips(node.props.children, found);
  }
  return found;
}

describe("install box basic checks tooltip (a5866af, #931)", () => {
  it("claims a pass only when the skill is verified", () => {
    fc.assert(
      fc.property(skill, (s) => {
        const found = tooltips(SkillBuyBox({ skill: toSkill(s) }));
        expect(found).toHaveLength(1);
        const [{ title, label }] = found;
        const verified = s.verified === true;
        expect(label).toBe(verified ? PASS_LABEL : FAIL_LABEL);
        expect(/passed/i.test(title)).toBe(verified);
        if (verified) expect(title).toBe(BASIC_CHECKS_TITLE);
      }),
      { seed: SEED },
    );
  });

  it("does not say a failed or never-checked skill passed", () => {
    for (const verified of [false, undefined]) {
      const found = tooltips(
        SkillBuyBox({
          skill: toSkill({ name: "test-skill", license: "MIT", verified }),
        }),
      );
      expect(found.map((t) => t.label)).toEqual([FAIL_LABEL]);
      expect(found[0].title).not.toMatch(/passed/i);
    }
  });
});
