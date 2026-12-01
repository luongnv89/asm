/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import SkillBuyBox from "../components/SkillBuyBox.jsx";
import { BASIC_CHECKS_FAILED_TITLE, BASIC_CHECKS_TITLE } from "../lib/utils.js";

/**
 * Tests for the SkillBuyBox "Checks" row tooltip (issue #931).
 */

const baseSkill = {
  id: "test/repo::skills/test-skill::test-skill",
  name: "test-skill",
  description: "A test skill for unit testing",
  owner: "test",
  repo: "repo",
  installUrl: "github:test/repo:skills/test-skill",
  license: "MIT",
  verified: true,
  hasTools: false,
};

describe("SkillBuyBox — basic checks tooltip (issue #931)", () => {
  afterEach(() => cleanup());

  // verified is false when a skill failed and also when it was never
  // checked (older index entries), so the tooltip must not claim a pass.
  it.each([
    ["failed", false],
    ["never checked", undefined],
  ])("does not say a %s skill passed", (_label, verified) => {
    render(<SkillBuyBox skill={{ ...baseSkill, verified }} />);
    const title = screen
      .getByText("basic checks failed")
      .closest("[title]")
      .getAttribute("title");
    expect(title).not.toMatch(/passed/i);
    expect(title).toBe(BASIC_CHECKS_FAILED_TITLE);
  });

  it("keeps the passing tooltip on a verified skill", () => {
    render(<SkillBuyBox skill={baseSkill} />);
    const title = screen
      .getByText("✓ basic checks")
      .closest("[title]")
      .getAttribute("title");
    expect(title).toBe(BASIC_CHECKS_TITLE);
  });
});
