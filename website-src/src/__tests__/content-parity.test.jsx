/** @vitest-environment jsdom */
import { describe, expect, it, beforeAll, afterEach, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { HashRouter } from "react-router-dom";
import ChangelogPage from "../pages/ChangelogPage.jsx";
import DocsPage from "../pages/DocsPage.jsx";
import changelog from "../content/changelog.json";
import docs from "../content/docs.json";
import changelogSource from "../pages/ChangelogPage.jsx?raw";
import docsSource from "../pages/DocsPage.jsx?raw";
import { expectBaseline } from "./content-baseline.js";

/**
 * fixtures/content-baseline.json was recorded from `main` before the docs and
 * changelog prose moved out of JSX (#1053). It is an expectation: after a
 * deliberate content edit, record it with
 * `npm run test:site -- --mode accept-content` and review what changed.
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

// Shorter strings ("asm", "or", "index") also occur in ordinary code.
const MIN_PROSE_LENGTH = 16;
const PROSE_RUN_WORDS = 3;

function squash(text) {
  return text.replace(/\s+/g, " ").trim();
}

/** Every string a content value holds, at any depth, except under skipKeys. */
function collectStrings(value, skipKeys = []) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectStrings(item, skipKeys));
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value)
      .filter(([key]) => !skipKeys.includes(key))
      .flatMap(([, item]) => collectStrings(item, skipKeys));
  }
  return [];
}

/**
 * The runs of three consecutive content words, long enough to be prose, that
 * `source` still holds. Runs, not whole strings, so part of a sentence counts.
 */
function proseFoundIn(source, strings) {
  const flat = squash(source);
  const runs = strings.flatMap((text) => {
    const words = squash(text).split(" ");
    if (words.length <= PROSE_RUN_WORDS) return [words.join(" ")];
    return words
      .slice(PROSE_RUN_WORDS - 1)
      .map((_, i) => words.slice(i, i + PROSE_RUN_WORDS).join(" "));
  });
  return [...new Set(runs)].filter(
    (run) => run.length >= MIN_PROSE_LENGTH && flat.includes(run),
  );
}

/** The labels `source` still holds as JSX text or as a string literal. */
function labelsFoundIn(source, labels) {
  const flat = squash(source);
  return labels
    .map(squash)
    .filter(
      (label) =>
        /\p{L}/u.test(label) &&
        [`>${label}<`, `> ${label} <`, `"${label}"`].some((form) =>
          flat.includes(form),
        ),
    );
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
    expectBaseline("changelog", extractContent(container));
  });

  it("renders the docs text, links and inline code recorded from main", () => {
    const { container } = renderDocs();
    expectBaseline("docs", extractContent(container));
  });

  it("keeps no changelog entry text in ChangelogPage.jsx", () => {
    const versions = changelog.map((entry) => entry.version);
    const strings = collectStrings(changelog);

    expect(versions.length).toBeGreaterThan(0);
    expect(strings.length).toBeGreaterThan(versions.length);
    expect(changelogSource).toContain('from "../content/changelog.json"');
    expect(versions.filter((v) => changelogSource.includes(v))).toEqual([]);
    expect(proseFoundIn(changelogSource, strings)).toEqual([]);
  });

  it("keeps no headings, table labels or prose in DocsPage.jsx", () => {
    const blocks = docs.sections.flatMap((section) => section.blocks);
    const labels = collectStrings([
      docs.title,
      docs.sections.map((section) => section.heading),
      blocks.filter((block) => block.type === "h3").map((block) => block.text),
      blocks.filter((block) => "head" in block).map((block) => block.head),
    ]);
    // Block type names are the one vocabulary the page shares with the JSON.
    const strings = collectStrings(docs, ["type"]);

    expect(labels.length).toBeGreaterThan(0);
    expect(strings.length).toBeGreaterThan(labels.length);
    expect(docsSource).toContain('from "../content/docs.json"');
    expect(labelsFoundIn(docsSource, labels)).toEqual([]);
    expect(proseFoundIn(docsSource, strings)).toEqual([]);
  });

  it("renders a tag outside the known set with the Added class and label", () => {
    const unknown = changelog.flatMap((entry) =>
      entry.sections.flatMap((section, index) =>
        section.tag === "refactored" ? [{ version: entry.version, index }] : [],
      ),
    );
    renderChangelog();

    const tags = unknown.map(({ version, index }) => {
      const entry = document.getElementById(`v-${version.replace(/\./g, "-")}`);
      const tag = entry.querySelectorAll(".cl-section .cl-tag")[index];
      return { className: tag.className, label: tag.textContent };
    });

    expect(unknown.length).toBeGreaterThan(0);
    expect(tags).toEqual(
      unknown.map(() => ({ className: "cl-tag added", label: "Added" })),
    );
  });
});
