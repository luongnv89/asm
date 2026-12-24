/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// jsdom doesn't ship ResizeObserver; react-window (used by the virtualized
// sidebar) subscribes to one on mount. A no-op stub is sufficient — the
// tests don't measure actual row heights.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { HashRouter } from "react-router-dom";
import MiniSearch from "minisearch";
import App from "../App.jsx";
import { MINISEARCH_OPTIONS } from "../lib/minisearch-options.js";
import { encodeSkillId } from "../lib/utils.js";

/**
 * End-to-end smoke tests for the React app.
 *
 * Updated for the storefront redesign: the catalog renders as a filter
 * rail beside a grid of product cards, and `/skills/:id` swaps the grid
 * for a product page. These tests assert that the grid is visible,
 * selecting a card updates the URL and renders the product page, and
 * filter state survives selection.
 *
 * Updated for the landing page: `/` now renders the marketing landing
 * page and the catalog moved to `/skills`, so the catalog tests below
 * navigate to `/#/skills` before asserting. A separate test covers the
 * root landing page and the legacy `/?cat=` → `/skills` redirect.
 */
const generatedAt = "2026-04-22T00:00:00.000Z";

const catalog = {
  generatedAt,
  totalSkills: 2,
  totalRepos: 1,
  skills: [
    {
      id: "owner/repo::a::hello-world",
      detailPath: "skills/hello.json",
      name: "hello-world",
      description: "A friendly greeting skill.",
      owner: "owner",
      repo: "repo",
      categories: ["demo"],
      installUrl: "github:owner/repo:skills/hello-world",
      license: "MIT",
      version: "1.0.0",
      verified: true,
      tags: ["cli", "testing"],
      hasTools: false,
      tokenCount: 300,
    },
    {
      id: "owner/repo::b::readme-gen",
      detailPath: "skills/readme.json",
      name: "readme-generator",
      description: "Generates great READMEs.",
      owner: "owner",
      repo: "repo",
      categories: ["docs"],
      installUrl: "github:owner/repo:skills/readme-gen",
      license: "MIT",
      version: "0.1.0",
      verified: false,
      tags: ["docs"],
      hasTools: false,
      tokenCount: 500,
    },
  ],
  categories: ["demo", "docs"],
  repos: [{ owner: "owner", repo: "repo", skillCount: 2 }],
  stars: 0,
};

function buildIndexJson() {
  const ms = new MiniSearch(MINISEARCH_OPTIONS);
  ms.addAll(
    catalog.skills.map((s, i) => ({
      id: i,
      name: s.name,
      description: s.description,
      categoriesStr: s.categories.join(" "),
    })),
  );
  const payload = ms.toJSON();
  payload.generatedAt = generatedAt;
  return JSON.stringify(payload);
}

const SKILL_DETAIL = {
  id: "owner/repo::a::hello-world",
  name: "hello-world",
  description: "A friendly greeting skill.",
  owner: "owner",
  repo: "repo",
  categories: ["demo"],
  installUrl: "github:owner/repo:skills/hello-world",
  license: "MIT",
  version: "1.0.0",
  verified: true,
  allowedTools: [],
  tags: ["cli", "testing"],
  tokenCount: 300,
  skillUrl: "https://github.com/owner/repo/blob/main/SKILL.md",
};

const BUNDLES = {
  bundles: [
    {
      version: 1,
      name: "starter",
      description: "A minimal starter bundle.",
      tags: ["demo"],
      skills: [
        {
          id: "owner/repo::a::hello-world",
          name: "hello-world",
          installUrl: "github:owner/repo:skills/hello-world",
          description: "A friendly greeting skill.",
        },
      ],
    },
  ],
};

const FETCH_MAP = {
  "skills.min.json": () => new Response(JSON.stringify(catalog)),
  "search.idx.json": () => new Response(buildIndexJson()),
  "bundles.json": () => new Response(JSON.stringify(BUNDLES)),
  "skills/hello.json": () => new Response(JSON.stringify(SKILL_DETAIL)),
  "repo-stats.json": () => new Response(JSON.stringify({ stats: [] })),
};

function mockFetch() {
  return vi.fn(async (url) => {
    for (const [suffix, fn] of Object.entries(FETCH_MAP)) {
      if (String(url).endsWith(suffix)) return fn();
    }
    return new Response("not found", { status: 404 });
  });
}

describe("App smoke", () => {
  beforeEach(() => {
    // Reset both pathname AND hash — HashRouter persists its state in the
    // URL hash, so without clearing it a prior test's `/skills/...` hash
    // leaks into the next render and the catalog card links never mount.
    // `vitest.config.ts` has `globals: false` so @testing-library/react's
    // auto-cleanup is NOT registered; call `cleanup()` explicitly in
    // afterEach (below) to unmount the previous test's App tree.
    window.history.replaceState(null, "", "/");
    globalThis.fetch = mockFetch();
    // localStorage sometimes throws in jsdom — stub safely.
    try {
      localStorage.clear();
    } catch {
      /* noop */
    }
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("loads the catalog and renders skills in the sidebar list", async () => {
    window.history.replaceState(null, "", "/#/skills");
    render(
      <HashRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <App />
      </HashRouter>,
    );
    // Both sidebar rows should mount once the catalog hydrates.
    await waitFor(() => {
      expect(screen.getByText("hello-world")).toBeTruthy();
    });
    expect(screen.getByText("readme-generator")).toBeTruthy();
    // The storefront header and the result count should render.
    expect(
      screen.getByRole("heading", { name: "Skills", level: 1 }),
    ).toBeTruthy();
    expect(screen.getByText(/Showing 1–2 of 2 skills/)).toBeTruthy();
  });

  it("filters by multiple tags with URL-persisted AND semantics", async () => {
    window.history.replaceState(null, "", "/#/skills");
    render(
      <HashRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <App />
      </HashRouter>,
    );
    await waitFor(() => expect(screen.getByText("hello-world")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "cli" }));
    expect(screen.getByText("hello-world")).toBeTruthy();
    expect(screen.queryByText("readme-generator")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "testing" }));
    await waitFor(() => {
      const query = window.location.hash.split("?")[1] || "";
      expect(new URLSearchParams(query).get("tag")).toBe("cli,testing");
    });

    fireEvent.click(screen.getByRole("button", { name: "docs" }));
    expect(screen.getByText("No skills match your filters")).toBeTruthy();
  });

  it("keeps a tag chosen while a typed search is still being debounced", async () => {
    // Fake timers put the debounce after the tag click however slow the
    // machine is. The timer SearchBox arms on mount runs the same effect.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      window.history.replaceState(null, "", "/#/skills");
      render(
        <HashRouter>
          <App />
        </HashRouter>,
      );
      // The mocked fetches settle without timers, so loop turns are enough.
      for (let i = 0; i < 100 && !screen.queryByText("hello-world"); i++) {
        await act(() => new Promise((resolve) => setImmediate(resolve)));
      }

      fireEvent.change(
        screen.getByRole("searchbox", { name: "Search skills" }),
        { target: { value: "friendly" } },
      );
      fireEvent.click(screen.getByRole("button", { name: "cli" }));
      act(() => vi.advanceTimersByTime(1000));

      const params = new URLSearchParams(window.location.hash.split("?")[1]);
      expect(params.get("q")).toBe("friendly");
      expect(params.get("tag")).toBe("cli");
    } finally {
      vi.useRealTimers();
    }
  });

  it("parses the search index once and preserves search results", async () => {
    window.history.replaceState(null, "", "/#/skills");
    const indexText = buildIndexJson();
    globalThis.fetch = vi.fn(async (url) => {
      if (String(url).endsWith("search.idx.json")) {
        return new Response(indexText);
      }
      for (const [suffix, fn] of Object.entries(FETCH_MAP)) {
        if (String(url).endsWith(suffix)) return fn();
      }
      return new Response("not found", { status: 404 });
    });
    const parseSpy = vi.spyOn(JSON, "parse");

    render(
      <HashRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <App />
      </HashRouter>,
    );
    await waitFor(() => expect(screen.getByText("hello-world")).toBeTruthy());

    expect(
      parseSpy.mock.calls.filter(([value]) => value === indexText),
    ).toHaveLength(1);

    fireEvent.change(screen.getByRole("searchbox", { name: "Search skills" }), {
      target: { value: "friendly" },
    });
    fireEvent.keyDown(
      screen.getByRole("searchbox", { name: "Search skills" }),
      { key: "Enter" },
    );

    await waitFor(() => {
      expect(screen.getByText("hello-world")).toBeTruthy();
      expect(screen.queryByText("readme-generator")).toBeNull();
    });
  });

  it("reports a catalog and search-index build mismatch", async () => {
    window.history.replaceState(null, "", "/#/skills");
    const mismatchedCatalog = {
      ...catalog,
      generatedAt: "2026-04-23T00:00:00.000Z",
    };
    globalThis.fetch = vi.fn(async (url) => {
      if (String(url).endsWith("skills.min.json")) {
        return new Response(JSON.stringify(mismatchedCatalog));
      }
      for (const [suffix, fn] of Object.entries(FETCH_MAP)) {
        if (String(url).endsWith(suffix)) return fn();
      }
      return new Response("not found", { status: 404 });
    });

    render(
      <HashRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <App />
      </HashRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("Catalog failed to load")).toBeTruthy();
      expect(
        screen.getByText(/Catalog and search index are from different builds/i),
      ).toBeTruthy();
    });
  });

  it("selecting a sidebar row updates the URL and renders detail", async () => {
    window.history.replaceState(null, "", "/#/skills");
    const { container } = render(
      <HashRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <App />
      </HashRouter>,
    );
    await waitFor(() => expect(screen.getByText("hello-world")).toBeTruthy());

    // Sidebar rows expose the skill name via an `aria-current` link.
    const rows = container.querySelectorAll(
      "[aria-label='Skill results'] a[href*='/skills/']",
    );
    expect(rows.length).toBeGreaterThan(0);
    const helloLink = Array.from(rows).find((a) =>
      a.textContent.includes("hello-world"),
    );
    expect(helloLink).toBeTruthy();

    await act(async () => {
      fireEvent.click(helloLink);
    });

    // URL hash should reflect the selected skill.
    await waitFor(() => {
      expect(window.location.hash).toMatch(/\/skills\/[^/]+$|\/skills\/.+/);
    });
    // The lazy-loaded detail renders the SKILL.md link.
    await waitFor(() => {
      expect(screen.getByText(/View SKILL.md on GitHub/i)).toBeTruthy();
    });
    // The product page replaces the grid and offers a way back to it.
    expect(screen.getByRole("link", { name: /Back to results/i })).toBeTruthy();
    expect(container.querySelector("[aria-label='Skill results']")).toBeNull();
    // The buy box carries the add-to-cart CTA.
    expect(
      screen.getByRole("button", { name: /Add hello-world to cart/i }),
    ).toBeTruthy();
  });

  it("preserves filter query params across selection", async () => {
    // A legacy catalog deep link: the catalog used to live at `/`, so a
    // root URL carrying `?cat=` must redirect to `/skills?cat=demo` and
    // keep the filter active. This exercises LegacyCatalogRedirect too.
    window.history.replaceState(null, "", "/#/?cat=demo");
    const { container } = render(
      <HashRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <App />
      </HashRouter>,
    );
    await waitFor(() => expect(screen.getByText("hello-world")).toBeTruthy());

    const helloLink = Array.from(
      container.querySelectorAll(
        "[aria-label='Skill results'] a[href*='/skills/']",
      ),
    ).find((a) => a.textContent.includes("hello-world"));
    expect(helloLink).toBeTruthy();
    // The link must carry the current search so the filter survives.
    expect(helloLink.getAttribute("href")).toContain("cat=demo");

    await act(async () => {
      fireEvent.click(helloLink);
    });

    await waitFor(() => {
      expect(window.location.hash).toContain("cat=demo");
      expect(window.location.hash).toContain("/skills/");
    });
  });

  it("redirects a legacy root link carrying only a facet param to /skills", async () => {
    // Regression: a root deep link carrying only a facet/page filter (here
    // `?source=verified`, no q/cat/repo) is still an old catalog link and
    // must redirect to `/skills` with the query intact — not fall through to
    // the landing page. Guards against LegacyCatalogRedirect's param list
    // drifting out of sync with the params `useCatalogState` reads.
    window.history.replaceState(null, "", "/#/?source=verified");
    render(
      <HashRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <App />
      </HashRouter>,
    );
    // The catalog (sidebar list) renders, not the landing hero.
    await waitFor(() => expect(screen.getByText("hello-world")).toBeTruthy());
    await waitFor(() => {
      expect(window.location.hash).toContain("/skills");
      expect(window.location.hash).toContain("source=verified");
    });
  });

  it("bundles page renders a card grid and a bundle product page", async () => {
    window.history.replaceState(null, "", "/#/bundles");
    const { container } = render(
      <HashRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <App />
      </HashRouter>,
    );
    await waitFor(() => expect(screen.getByText("starter")).toBeTruthy());
    // Storefront header kicker.
    expect(screen.getByText(/Pre-defined bundles/i)).toBeTruthy();

    const starterLink = Array.from(
      container.querySelectorAll(
        "[aria-label='Bundle results'] a[href*='/bundles/']",
      ),
    ).find((a) => a.textContent.includes("starter"));
    expect(starterLink).toBeTruthy();
    await act(async () => {
      fireEvent.click(starterLink);
    });
    await waitFor(() => {
      expect(window.location.hash).toContain("/bundles/starter");
    });
    // Detail pane shows the install command.
    await waitFor(() => {
      expect(screen.getByText(/asm bundle install starter/)).toBeTruthy();
    });
    const skillLink = screen.getByRole("link", { name: "hello-world" });
    expect(skillLink.getAttribute("href")).toBe(
      `#/skills/${encodeSkillId(BUNDLES.bundles[0].skills[0].id)}`,
    );
    expect(skillLink.className).toContain("min-h-11");
    expect(skillLink.className).toContain("min-w-11");
    // Bundle buy box offers "add all" and each row its own add button.
    expect(
      screen.getByRole("button", { name: /Add all 1 skills from starter/i }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Add hello-world to cart/i }),
    ).toBeTruthy();
  });

  it("repo route renders the repo detail page with its skills", async () => {
    window.history.replaceState(null, "", "/#/repos/owner/repo");
    render(
      <HashRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <App />
      </HashRouter>,
    );
    // Header from catalog.repos plus both skills in the repo grid.
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "owner/repo" })).toBeTruthy();
    });
    expect(screen.getByText("hello-world")).toBeTruthy();
    expect(screen.getByText("readme-generator")).toBeTruthy();
    // Skill titles link to the product page.
    const helloLink = screen.getByRole("link", { name: "hello-world" });
    expect(helloLink.getAttribute("href")).toContain(
      `/skills/${encodeSkillId("owner/repo::a::hello-world")}`,
    );
  });

  it("root path renders the marketing landing page, not the catalog", async () => {
    window.history.replaceState(null, "", "/");
    const { container } = render(
      <HashRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <App />
      </HashRouter>,
    );
    // Landing hero headline + a primary CTA into the catalog should mount.
    await waitFor(() => {
      expect(screen.getByText(/manage every AI agent/i)).toBeTruthy();
    });
    const catalogCta = container.querySelector("a[href$='/skills']");
    expect(catalogCta).toBeTruthy();
    for (const name of ["find-me-skills", "skill-creator"]) {
      expect(screen.getByRole("heading", { name })).toBeTruthy();
      expect(
        screen.getByText(`asm install github:luongnv89/asm:skills/${name}`),
      ).toBeTruthy();
      const id = encodeSkillId(`luongnv89/asm::skills/${name}::${name}`);
      expect(container.querySelector(`a[href$='/skills/${id}']`)).toBeTruthy();
    }
    // The catalog sidebar list must NOT be present on the landing page.
    expect(
      container.querySelector(
        "[aria-label='Skill results'] a[href*='/skills/']",
      ),
    ).toBeNull();
  });

  it("docs route renders the CLI documentation", async () => {
    window.history.replaceState(null, "", "/#/docs");
    render(
      <HashRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <App />
      </HashRouter>,
    );
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Documentation" }),
      ).toBeTruthy();
    });
    expect(screen.getByText("asm get <skill>")).toBeTruthy();
  });
});
