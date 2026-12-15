/** @vitest-environment jsdom */
// Property test for 4598f1c (#241, #242): catalog rows for one skill name at
// several install paths of the same repo rendered identically. Documented by
// the commit message ("surface the row's relPath as a muted sub-label only on
// colliding rows. Non-colliding rows are unchanged"), the docstring of
// buildNameCollisionKeys (lib/filter-sort.js) and skill-card.test.jsx.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { HashRouter } from "react-router-dom";
import fc from "fast-check";
import SkillCard from "../components/SkillCard.jsx";
import * as filterSort from "../lib/filter-sort.js";

const SEED = 241;

const slug = fc.stringMatching(/^[a-z][a-z0-9]{1,7}$/);
const relPath = fc
  .tuple(
    fc.constantFrom(
      "skills",
      "plugins/p1/skills",
      "plugins/p2/skills",
      "bundles/x",
    ),
    slug,
  )
  .map(([dir, leaf]) => dir + "/" + leaf);

// Rows of one catalog: a few (owner, repo, name) groups, each at one or more
// distinct install paths. Rows of a group differ only in id and installUrl.
const catalog = fc
  .uniqueArray(
    fc.record({
      owner: slug,
      repo: slug,
      name: slug,
      paths: fc.uniqueArray(relPath, { minLength: 1, maxLength: 3 }),
    }),
    {
      minLength: 1,
      maxLength: 3,
      selector: (g) => g.owner + "/" + g.repo + "::" + g.name,
    },
  )
  .map((groups) =>
    groups.flatMap((g) =>
      g.paths.map((p) => ({
        id: g.owner + "/" + g.repo + "::" + p + "::" + g.name,
        name: g.name,
        description: "Same description for every variant.",
        owner: g.owner,
        repo: g.repo,
        categories: ["general"],
        installUrl: "github:" + g.owner + "/" + g.repo + ":" + p,
        license: "",
        version: "0.0.0",
        verified: true,
        hasTools: false,
        relPath: p,
      })),
    ),
  );

const keyOf = (s) => s.owner + "/" + s.repo + "::" + s.name;

function renderRow(skill, hasNameCollision) {
  const view = render(
    <HashRouter
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
    >
      <SkillCard
        skill={skill}
        index={0}
        searchQuery=""
        searchTerms={null}
        locationSearch=""
        hasNameCollision={hasNameCollision}
      />
    </HashRouter>,
  );
  const shown = {
    text: view.container.textContent,
    label: view.container.querySelector('[title^="Install path: "]'),
  };
  view.unmount();
  return shown;
}

function check(rows) {
  expect(typeof filterSort.buildNameCollisionKeys).toBe("function");
  const keys = filterSort.buildNameCollisionKeys(rows);

  // Oracle: a key collides exactly when more than one row carries it.
  const counts = new Map();
  for (const s of rows) counts.set(keyOf(s), (counts.get(keyOf(s)) ?? 0) + 1);
  expect([...keys].sort()).toEqual(
    [...counts]
      .filter(([, n]) => n > 1)
      .map(([k]) => k)
      .sort(),
  );

  // Rendered the way CatalogPage renders them.
  const shown = rows.map((s) => renderRow(s, keys.has(keyOf(s))));
  for (const [i, s] of rows.entries()) {
    if (counts.get(keyOf(s)) > 1) {
      // A colliding row shows its own install path ...
      expect(shown[i].label?.textContent).toBe(s.relPath);
      // ... so no sibling variant reads the same.
      for (const [j, other] of rows.entries()) {
        if (j !== i && keyOf(other) === keyOf(s)) {
          expect(shown[j].text).not.toBe(shown[i].text);
        }
      }
    } else {
      // A row with a unique name is unchanged: no path label.
      expect(shown[i].label).toBeNull();
    }
  }
}

describe("colliding skill names show their install path (4598f1c, #241)", () => {
  afterEach(() => cleanup());

  it("tells apart every row that shares owner/repo and name", () => {
    fc.assert(
      fc.property(catalog, (rows) => {
        check(rows);
      }),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("tells apart the reported plugin-bundle variants", () => {
    const row = (p) => ({
      id:
        "sickn33/antigravity-awesome-skills::" + p + "::00-andruia-consultant",
      name: "00-andruia-consultant",
      description: "Arquitecto de Soluciones Principal.",
      owner: "sickn33",
      repo: "antigravity-awesome-skills",
      categories: ["general"],
      installUrl: "github:sickn33/antigravity-awesome-skills:" + p,
      license: "",
      version: "0.0.0",
      verified: true,
      hasTools: false,
      relPath: p,
    });
    check([
      row("skills/00-andruia-consultant"),
      row(
        "plugins/antigravity-awesome-skills-claude/skills/00-andruia-consultant",
      ),
      row("plugins/antigravity-awesome-skills/skills/00-andruia-consultant"),
    ]);
  });
});
