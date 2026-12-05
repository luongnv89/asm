// Property test for e46dfef (#789, closes #787): every scan path read only
// metadata.creator, so a skill declaring metadata.author showed no creator.
// Documented by resolveCreator's doc comment: "the first key that yields one:
// metadata.creator, then metadata.author, then the legacy top-level creator /
// author keys", and by the "resolveCreator (#787)" tests in frontmatter.test.ts.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { resolveCreator } from "../utils/frontmatter";

const SEED = 789;
const KEYS = ["metadata.creator", "metadata.author", "creator", "author"];

// Plain display names: nothing the email or list rules would touch.
const word = fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{0,8}$/);
const name = fc
  .array(word, { minLength: 1, maxLength: 3 })
  .map((words: string[]) => words.join(" "));
const blank = fc.constantFrom("", " ", "   ", "\t");
const email = fc
  .tuple(
    fc.stringMatching(/^[a-z]{1,6}$/),
    fc.stringMatching(/^[a-z]{1,6}$/),
    fc.constantFrom("com", "org", "io"),
  )
  .map(
    ([local, host, tld]: [string, string, string]) => `${local}@${host}.${tld}`,
  );

type Slot = { kind: "absent" | "blank" | "email" | "name"; value: string };
const slot: fc.Arbitrary<Slot> = fc.oneof(
  fc.constant<Slot>({ kind: "absent", value: "" }),
  blank.map((value: string): Slot => ({ kind: "blank", value })),
  email.map((value: string): Slot => ({ kind: "email", value })),
  name.map((value: string): Slot => ({ kind: "name", value })),
);

function frontmatter(slots: Slot[]): Record<string, string> {
  const fm: Record<string, string> = { name: "some-skill" };
  slots.forEach((s: Slot, i: number) => {
    if (s.kind !== "absent") fm[KEYS[i]] = s.value;
  });
  return fm;
}

describe("resolveCreator precedence (e46dfef, #789)", () => {
  it("shows metadata.author when metadata.creator is absent or blank", () => {
    fc.assert(
      fc.property(
        name,
        fc.option(blank, { nil: undefined }),
        (author, creator) => {
          const fm: Record<string, string> = { "metadata.author": author };
          if (creator !== undefined) fm["metadata.creator"] = creator;
          expect(resolveCreator(fm)).toBe(author);
        },
      ),
      { seed: SEED },
    );
  });

  it("keeps metadata.creator when both are present", () => {
    fc.assert(
      fc.property(name, name, (creator, author) => {
        expect(
          resolveCreator({
            "metadata.creator": creator,
            "metadata.author": author,
          }),
        ).toBe(creator);
      }),
      { seed: SEED },
    );
  });

  it("returns the first key, in the documented order, that yields a name", () => {
    fc.assert(
      fc.property(
        fc.tuple(slot, slot, slot, slot),
        (slots: [Slot, Slot, Slot, Slot]) => {
          const first = slots.find((s: Slot) => s.kind === "name");
          expect(resolveCreator(frontmatter(slots))).toBe(
            first ? first.value : "",
          );
        },
      ),
      { seed: SEED, numRuns: 300 },
    );
  });

  it("matches the reported and documented examples", () => {
    expect(resolveCreator({ "metadata.author": "luongnv89" })).toBe(
      "luongnv89",
    );
    expect(
      resolveCreator({
        "metadata.creator": "creator-x",
        "metadata.author": "author-y",
      }),
    ).toBe("creator-x");
    expect(
      resolveCreator({
        "metadata.creator": "a@b.c",
        "metadata.author": "Real Name",
      }),
    ).toBe("Real Name");
    expect(resolveCreator({ name: "x" })).toBe("");
  });
});
