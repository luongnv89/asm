/** @vitest-environment jsdom */
import { describe, expect, it, beforeAll, afterEach, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { HashRouter } from "react-router-dom";
import ChangelogPage from "../pages/ChangelogPage.jsx";
import DocsPage from "../pages/DocsPage.jsx";
import baseline from "./fixtures/content-baseline.json";

/**
 * fixtures/content-baseline.json was recorded from `main` before the docs and
 * changelog prose moved out of JSX (#1053). It is an expectation, not a
 * snapshot: change it by hand, together with the content it pins.
 */
function extractContent(container) {
  return {
    text: container.textContent.replace(/\s+/g, " ").trim(),
    links: [...container.querySelectorAll("a")].map((a) => ({
      href: a.getAttribute("href"),
      text: a.textContent,
      target: a.getAttribute("target"),
      rel: a.getAttribute("rel"),
    })),
    // Left raw: these entries are what pins the line breaks of <pre> blocks.
    code: [...container.querySelectorAll("code")].map((c) => c.textContent),
  };
}

function renderChangelog() {
  return render(<ChangelogPage />);
}

function renderDocs() {
  return render(
    <HashRouter
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
    >
      <DocsPage />
    </HashRouter>,
  );
}

describe("docs and changelog content parity with main", () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
    if (typeof IntersectionObserver === "undefined") {
      globalThis.IntersectionObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
  });

  afterEach(() => {
    cleanup();
  });

  it("renders the changelog text, links and inline code recorded from main", () => {
    const { container } = renderChangelog();
    expect(extractContent(container)).toEqual(baseline.changelog);
  });

  it("renders the docs text, links and inline code recorded from main", () => {
    const { container } = renderDocs();
    expect(extractContent(container)).toEqual(baseline.docs);
  });
});
