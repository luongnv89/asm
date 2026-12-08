import { describe, expect, test } from "vitest";
import { stripNegativeTriggerClause } from "./description";

describe("stripNegativeTriggerClause (issue #998)", () => {
  test("strips trailing Don't use for / Do not use for / Not for / Skip for clauses", () => {
    expect(
      stripNegativeTriggerClause(
        "Create draw.io diagrams. Don't use for presentation slide decks or photo editing.",
      ),
    ).toBe("Create draw.io diagrams.");

    expect(
      stripNegativeTriggerClause(
        "Create diagrams. Don\u2019t use for slide decks.",
      ),
    ).toBe("Create diagrams.");

    expect(
      stripNegativeTriggerClause(
        "Manage databases. Do not use for front-end slide decks.",
      ),
    ).toBe("Manage databases.");

    expect(
      stripNegativeTriggerClause(
        "Populate existing templates. Not for creating presentations from scratch.",
      ),
    ).toBe("Populate existing templates.");

    expect(
      stripNegativeTriggerClause(
        "Stage and push commits. Skip for opening PRs or cutting releases.",
      ),
    ).toBe("Stage and push commits.");

    expect(
      stripNegativeTriggerClause(
        "Build rich components - not for single-file HTML artifacts.",
      ),
    ).toBe("Build rich components");
  });

  test("preserves independent positive sentences after leading or mid-description negative clauses", () => {
    expect(
      stripNegativeTriggerClause(
        "Don't use for slide decks. Creates diagrams.",
      ),
    ).toBe("Creates diagrams.");

    expect(
      stripNegativeTriggerClause(
        "Creates diagrams. Don't use for slide decks. Supports SVG export.",
      ),
    ).toBe("Creates diagrams. Supports SVG export.");

    expect(
      stripNegativeTriggerClause(
        "Creates diagrams. Don't use for slide decks. Not for photo editing. Supports SVG.",
      ),
    ).toBe("Creates diagrams. Supports SVG.");

    expect(
      stripNegativeTriggerClause(
        "Not for 3.x or 4.0 bumps (e.g. patch releases). Covers Maven and Gradle.",
      ),
    ).toBe("Covers Maven and Gradle.");

    expect(
      stripNegativeTriggerClause(
        "Draws charts. Don't use for: - Slide decks. - Photo editing.",
      ),
    ).toBe("Draws charts.");
  });

  test("handles nonbreaking spaces and common abbreviations in negative clauses", () => {
    expect(
      stripNegativeTriggerClause(
        "Creates diagrams. Don't use for slide decks.",
      ),
    ).toBe("Creates diagrams.");

    expect(
      stripNegativeTriggerClause(
        "Creates diagrams.\u00a0Don't use for slide decks.",
      ),
    ).toBe("Creates diagrams.");

    expect(
      stripNegativeTriggerClause(
        "Don't use for slide decks.\u00a0Creates diagrams.",
      ),
    ).toBe("Creates diagrams.");

    expect(
      stripNegativeTriggerClause("Not for Java vs. Kotlin. Creates diagrams."),
    ).toBe("Creates diagrams.");

    expect(
      stripNegativeTriggerClause(
        "Not for JVM tools, e.g. Maven or i.e. Ant. Creates diagrams.",
      ),
    ).toBe("Creates diagrams.");

    expect(
      stripNegativeTriggerClause(
        "Not for slides, etc. or decks. Creates diagrams.",
      ),
    ).toBe("Creates diagrams.");

    expect(
      stripNegativeTriggerClause("Not for slides, etc. Creates diagrams."),
    ).toBe("Creates diagrams.");

    // Uppercase acronyms ("IE.", "VS.") must still terminate sentences.
    expect(stripNegativeTriggerClause("Not for IE. Supports Firefox.")).toBe(
      "Supports Firefox.",
    );
    expect(stripNegativeTriggerClause("Not for VS. Supports Neovim.")).toBe(
      "Supports Neovim.",
    );

    // Lowercase product names after "etc." must preserve the positive sentence.
    expect(
      stripNegativeTriggerClause(
        "Not for slide decks, etc. draw.io diagrams are supported.",
      ),
    ).toBe("draw.io diagrams are supported.");

    // Words ending in an abbreviation suffix ("devs.") must still end sentences.
    expect(stripNegativeTriggerClause("Not for devs. Creates diagrams.")).toBe(
      "Creates diagrams.",
    );
  });

  test("preserves descriptions without clause-boundary negative-trigger markers", () => {
    const desc =
      "Generates professional slide deck images from content. Use when asked to create slides.";
    expect(stripNegativeTriggerClause(desc)).toBe(desc);

    const midSentence =
      'Covers the "TPM is not for DE" rule and Harmony/MNN are NOT for bulk. Use for normalization.';
    expect(stripNegativeTriggerClause(midSentence)).toBe(midSentence);

    const conjunction = "Use for conversion but don't use for CAD";
    expect(stripNegativeTriggerClause(conjunction)).toBe(conjunction);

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
