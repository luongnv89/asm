/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { HashRouter } from "react-router-dom";
import InlineContent from "../components/InlineContent.jsx";
import DocsPage from "../pages/DocsPage.jsx";

// DocsPage reads its blocks from this file only, so a typo is planted here.
vi.mock("../content/docs.json", () => ({
  default: {
    title: "Documentation",
    sections: [
      {
        id: "install",
        heading: "Install",
        blocks: [{ type: "paragraph", content: "Install asm." }],
      },
    ],
  },
}));

// Malformed content must stop the page with a message that names the culprit.
// toThrow(new Error(…)) compares the whole message; a string would match a part.
describe("malformed website content", () => {
  beforeEach(() => {
    // React also logs every render error.
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("rejects an unknown inline node", () => {
    expect(() =>
      render(<InlineContent content={["Run ", { cod: "asm list" }]} />),
    ).toThrow(new Error('Unknown inline node: {"cod":"asm list"}'));
  });

  it.each([
    [{ pr: 1053 }, 'No repo to link {"pr":1053} into'],
    [{ issue: 1074 }, 'No repo to link {"issue":1074} into'],
  ])("rejects %j without a repository URL", (node, message) => {
    expect(() => render(<InlineContent content={[node]} />)).toThrow(
      new Error(message),
    );
  });

  it("rejects an unknown docs block type", () => {
    expect(() =>
      render(
        <HashRouter
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <DocsPage />
        </HashRouter>,
      ),
    ).toThrow(new Error("Unknown docs block type: paragraph"));
  });
});
