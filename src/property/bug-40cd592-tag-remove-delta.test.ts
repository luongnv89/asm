// Property test for 40cd592 (#706, PR #705): "asm tag remove" printed the
// tags left after the removal next to "Removed tags from", as if they were
// the ones removed. Documented by TagUpdateResult.applied ("Tags this call
// actually added/removed (diff of before vs after)") and the formatter test
// "remove shows the removed tags and the remaining set".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { formatTagUpdates } from "../formatter";
import type { TagUpdateResult } from "../formatter";

const SEED = 706;
const tag = fc.stringMatching(/^[a-z][a-z0-9_-]{0,7}$/);
const skillName = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/);
// The tags before the call, and which of them the call removed.
const removal = fc
  .tuple(
    skillName,
    fc.uniqueArray(tag, { maxLength: 8 }),
    fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
  )
  .map(([name, before, drop]: [string, string[], boolean[]]) => {
    const applied = before.filter((_t, i) => drop[i]);
    const tags = before.filter((_t, i) => !drop[i]);
    const result: TagUpdateResult = {
      name,
      path: `/skills/${name}`,
      tags,
      applied,
      changed: applied.length > 0,
    };
    return result;
  });

const list = (tags: string[]): string =>
  tags.length > 0 ? tags.join(", ") : "(none)";

describe("formatTagUpdates remove output (40cd592, #706)", () => {
  it("prints the removed tags after the name and the remaining ones after 'now:'", () => {
    fc.assert(
      fc.property(
        fc.array(removal, { minLength: 1, maxLength: 4 }),
        (results: TagUpdateResult[]) => {
          const lines = formatTagUpdates("remove", results).split("\n");
          expect(lines).toHaveLength(results.length);
          results.forEach((result: TagUpdateResult, i: number) => {
            expect(lines[i].startsWith("Removed tags from ")).toBe(true);
            expect(lines[i]).toContain(result.name);
            expect(
              lines[i].endsWith(
                result.changed
                  ? `: ${list(result.applied)} — now: ${list(result.tags)}`
                  : ": (none) (unchanged)",
              ),
            ).toBe(true);
          });
        },
      ),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("prints the added tags, not the whole set, after an add", () => {
    fc.assert(
      fc.property(removal, (r: TagUpdateResult) => {
        // Read the same split the other way: `applied` was added to `tags`.
        const added: TagUpdateResult = {
          ...r,
          tags: [...r.tags, ...r.applied],
        };
        const line = formatTagUpdates("add", [added]);
        expect(line.startsWith("Added tags to ")).toBe(true);
        expect(
          line.endsWith(
            added.changed ? `: ${list(added.applied)}` : ": (none) (unchanged)",
          ),
        ).toBe(true);
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("shows the issue's removal: e2e removed, testing left", () => {
    const line = formatTagUpdates("remove", [
      {
        name: "s",
        path: "/s",
        tags: ["testing"],
        applied: ["e2e"],
        changed: true,
      },
    ]);
    expect(line.endsWith(": e2e — now: testing")).toBe(true);
    expect(line).not.toContain(": testing —");
  });
});
