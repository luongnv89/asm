// Property test for c8d94f7 (#771, PR #776): the license category capped a
// recognised SPDX licence at 5 when the LICENSE sat at the repo root, and
// scored a private licence (Proprietary, UNLICENSED, ...) 2 as unrecognised.
// Documented by scoreLicense's doc comment (the "Scoring:" table: 10, 8, 5,
// 2, 0) and the "scoreLicense (#771)" tests.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { scoreLicense } from "../evaluator-scorers-policy";

const SEED = 771;
const NO_OWN_FILE = ["SKILL.md", "references"];
const spdx = fc.constantFrom(
  "MIT",
  "MIT-0",
  "Apache-2.0",
  "BSD-3-Clause",
  "ISC",
  "GPL-3.0-only",
  "mit",
  "apache-2.0",
);
const ownFile = fc.constantFrom(
  "LICENSE",
  "LICENSE.md",
  "LICENSE.txt",
  "COPYING",
  "license",
  "License.txt",
);
const inherited = fc
  .tuple(
    fc.integer({ min: 1, max: 4 }),
    fc.constantFrom("LICENSE", "LICENSE.md", "COPYING"),
    fc.constantFrom<"repository" | "collection">("repository", "collection"),
  )
  .map(([up, file, source]: [number, string, "repository" | "collection"]) => ({
    path: `${"../".repeat(up)}${file}`,
    source,
  }));
// Words that are neither SPDX identifiers nor operators in lower case.
const filler = fc
  .array(
    fc.constantFrom(
      "Copyright",
      "2026",
      "Acme",
      "Corp.",
      "confidential",
      "internal",
      "use",
      "only",
    ),
    { maxLength: 4 },
  )
  .map((words: string[]) => words.join(" "));
const privateLicence = fc.oneof(
  fc.constantFrom(
    "Proprietary",
    "proprietary",
    "PROPRIETARY",
    "Proprietary-1.0",
    "UNLICENSED",
    "unlicensed",
    "private",
    "Private",
    "SEE LICENSE IN LICENSE.md",
    "See license in ./terms.txt",
    "see licence in terms.txt",
    "All rights reserved",
  ),
  filler.map((words: string) => `Proprietary ${words}`.trim()),
  filler.map((words: string) => `private ${words}`.trim()),
  fc
    .tuple(
      filler,
      fc.constantFrom("All rights reserved", "ALL RIGHTS RESERVED."),
    )
    .map(([words, notice]: [string, string]) => `${words} ${notice}`.trim()),
);
const lic = (license: string): Record<string, string> => ({ license });

describe("scoreLicense inherited and private licences (c8d94f7, #771)", () => {
  it("gives an inherited LICENSE the same full score as the skill's own", () => {
    fc.assert(
      fc.property(spdx, ownFile, inherited, (id, own, from) => {
        const withOwn = scoreLicense(lic(id), "", ["SKILL.md", own]);
        const withInherited = scoreLicense(lic(id), "", NO_OWN_FILE, from);
        const withNone = scoreLicense(lic(id), "", NO_OWN_FILE);
        expect(withOwn.score).toBe(10);
        expect(withInherited.score).toBe(10);
        expect(withInherited.licenseStatus).toBe("recognised");
        expect(withInherited.findings.join("\n")).not.toMatch(
          /No LICENSE file found/,
        );
        expect(withNone.score).toBe(5);
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("never sends a private licence down the unrecognised path", () => {
    fc.assert(
      fc.property(privateLicence, ownFile, inherited, (id, own, from) => {
        const bare = scoreLicense(lic(id), "", NO_OWN_FILE);
        expect(bare.licenseStatus).toBe("private");
        expect(bare.score).toBe(8);
        expect(bare.suggestions).toEqual([]);
        expect(scoreLicense(lic(id), "", ["SKILL.md", own]).score).toBe(10);
        expect(scoreLicense(lic(id), "", NO_OWN_FILE, from).score).toBe(10);
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("keeps 0 when nothing is declared, whatever is inherited", () => {
    fc.assert(
      fc.property(inherited, (from) => {
        const r = scoreLicense({}, "", NO_OWN_FILE, from);
        expect(r.score).toBe(0);
        expect(r.licenseStatus).toBe("missing");
      }),
      { seed: SEED },
    );
  });

  it("scores the reported skills: MIT under a repo LICENSE, and Proprietary", () => {
    expect(
      scoreLicense(lic("MIT"), "", ["SKILL.md"], {
        path: "../../LICENSE",
        source: "repository",
      }).score,
    ).toBe(10);
    expect(scoreLicense(lic("Proprietary"), "", ["SKILL.md"]).score).toBe(8);
    expect(scoreLicense(lic("Foo-Public-1.0"), "", ["SKILL.md"]).score).toBe(2);
  });
});
