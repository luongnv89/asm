import { describe, expect, test } from "vitest";
import { stripNegativeTriggerClause } from "./description";

describe("stripNegativeTriggerClause (issue #998)", () => {
  test("strips trailing Don't use for / Do not use for / Not for / Skip for clauses", () => {
    expect(
      stripNegativeTriggerClause(
        "Create draw.io diagrams. Don't use for presentation slide decks or photo editing.",
      ),
    ).toBe("Create draw.io diagrams");

    expect(
      stripNegativeTriggerClause(
        "Create diagrams. Don\u2019t use for slide decks.",
      ),
    ).toBe("Create diagrams");

    expect(
      stripNegativeTriggerClause(
        "Manage databases. Do not use for front-end slide decks.",
      ),
    ).toBe("Manage databases");

    expect(
      stripNegativeTriggerClause(
        "Populate existing templates. Not for creating presentations from scratch.",
      ),
    ).toBe("Populate existing templates");

    expect(
      stripNegativeTriggerClause(
        "Stage and push commits. Skip for opening PRs or cutting releases.",
      ),
    ).toBe("Stage and push commits");

    expect(
      stripNegativeTriggerClause(
        "Build rich components - not for single-file HTML artifacts.",
      ),
    ).toBe("Build rich components");
  });

  test("preserves descriptions without negative-trigger clauses", () => {
    const desc =
      "Generates professional slide deck images from content. Use when asked to create slides.";
    expect(stripNegativeTriggerClause(desc)).toBe(desc);
  });

  test("preserves mid-sentence negations and parenthetical notes", () => {
    const midSentence =
      'Covers the "TPM is not for DE" rule and Harmony/MNN are NOT for bulk. Use for normalization.';
    expect(stripNegativeTriggerClause(midSentence)).toBe(midSentence);

    const parenthetical =
      "Alternative splicing (plate-based; not for 10X), SpliZ, and Sierra. Use for isoform analysis.";
    expect(stripNegativeTriggerClause(parenthetical)).toBe(parenthetical);
  });

  test("runs in linear time on adversarial input", () => {
    const input = "( . not for ".repeat(5000) + "Use for real work.";
    const t0 = performance.now();
    const out = stripNegativeTriggerClause(input);
    const elapsed = performance.now() - t0;
    expect(out).toBe(input);
    expect(elapsed).toBeLessThan(200);
  });
});
