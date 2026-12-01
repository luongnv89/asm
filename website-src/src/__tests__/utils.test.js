import { describe, expect, it } from "vitest";
import {
  skillRelPath,
  supersededByText,
  SUPERSEDED_BY_DISPLAY_MAX,
} from "../lib/utils.js";

describe("skillRelPath (issue #241)", () => {
  it("extracts the in-repo path from a standard installUrl", () => {
    expect(skillRelPath("github:owner/repo:skills/foo")).toBe("skills/foo");
  });

  it("preserves slashes for nested plugin-bundle paths", () => {
    expect(
      skillRelPath(
        "github:sickn33/antigravity-awesome-skills:plugins/antigravity-awesome-skills-claude/skills/00-andruia-consultant",
      ),
    ).toBe(
      "plugins/antigravity-awesome-skills-claude/skills/00-andruia-consultant",
    );
  });

  it("returns empty string when there is no path segment", () => {
    expect(skillRelPath("github:owner/repo")).toBe("");
  });

  it("returns empty string for falsy or non-string input", () => {
    expect(skillRelPath("")).toBe("");
    expect(skillRelPath(null)).toBe("");
    expect(skillRelPath(undefined)).toBe("");
    expect(skillRelPath(123)).toBe("");
  });
});

describe("supersededByText (issue #907)", () => {
  const ESC = String.fromCharCode(27);
  it("returns the replacement of a deprecated skill", () => {
    expect(
      supersededByText({ deprecated: true, supersededBy: "github:a/b:c" }),
    ).toBe("github:a/b:c");
  });

  it("is empty when not deprecated or not a string", () => {
    expect(supersededByText({ supersededBy: "github:a/b:c" })).toBe("");
    expect(supersededByText({ deprecated: true, supersededBy: 42 })).toBe("");
    expect(supersededByText(null)).toBe("");
  });

  it("strips control characters and clips long values", () => {
    const out = supersededByText({
      deprecated: true,
      supersededBy: "github:a/b:" + ESC + "x".repeat(100 * 1024),
    });
    expect(out).not.toContain(ESC);
    expect(out.length).toBe(SUPERSEDED_BY_DISPLAY_MAX);
    expect(out.endsWith("...")).toBe(true);
  });
});
