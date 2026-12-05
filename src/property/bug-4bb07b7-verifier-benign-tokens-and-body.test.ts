// Property test for 4bb07b7 (#76): the base64 pattern flagged any 40+ char
// alphanumeric run (SHAs, UUIDs, paths), and extractBody stopped at a "---"
// inside a frontmatter value. Documented by the commit message and by
// src/verifier.test.ts: "does not false-positive on long alphanumeric strings
// without base64 padding" and "detects actual base64-encoded strings".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { verifySkill } from "../verifier";
import type { DiscoveredSkill } from "../utils/types";

const SEED = 76;
const skill = {
  relPath: "test-skill",
  name: "test-skill",
  description: "A test skill for unit testing",
  version: "1.0.0",
  license: "MIT",
  creator: "tester",
  compatibility: "Claude Code",
  allowedTools: [],
} as unknown as DiscoveredSkill;

const BODY =
  "This is a valid skill with enough body content to pass the minimum threshold.";

// Long tokens with no base64 padding: none of them holds "=".
const hex = fc.stringMatching(/^[0-9a-f]{40,64}$/);
const alnum = fc.stringMatching(/^[A-Za-z0-9]{40,80}$/);
const longPath = fc
  .array(fc.stringMatching(/^[A-Za-z0-9]{8,16}$/), {
    minLength: 5,
    maxLength: 8,
  })
  .map((parts: string[]) => "/" + parts.join("/"));
const url = longPath.map((p: string) => "https://example.com" + p);
const benignLine = fc
  .tuple(
    fc.constantFrom("Commit", "UUID", "Path", "Link", "Digest"),
    fc.constantFrom(": ", " "),
    fc.oneof(hex, alnum, longPath, url),
  )
  .map(([label, sep, token]: [string, string, string]) => label + sep + token);

const document = (lines: string[], body: string): string =>
  [
    "---",
    "name: test-skill",
    "description: A test skill for unit testing",
    "---",
    "",
    "# Test Skill",
    "",
    ...lines,
    "",
    body,
    "",
  ].join("\n");

const words = (min: number, max: number): fc.Arbitrary<string> =>
  fc.stringMatching(new RegExp(`^[a-z]{${min},${max}}$`));

describe("verifySkill false positives and body extraction (4bb07b7, #76)", () => {
  it("never flags long unpadded tokens such as SHAs, UUIDs, paths and URLs", () => {
    fc.assert(
      fc.property(
        fc.array(benignLine, { minLength: 1, maxLength: 6 }),
        (lines: string[]) => {
          const result = verifySkill(skill, document(lines, BODY));
          expect(result.reasons).toEqual([]);
          expect(result.verified).toBe(true);
        },
      ),
      { seed: SEED },
    );
  });

  it("still flags a padded base64 value after an assignment", () => {
    fc.assert(
      fc.property(
        fc
          .uint8Array({ minLength: 31, maxLength: 60 })
          .filter((bytes: Uint8Array) => bytes.length % 3 !== 0),
        (bytes: Uint8Array) => {
          const encoded = Buffer.from(bytes).toString("base64");
          const result = verifySkill(
            skill,
            document([`secret= ${encoded}`], BODY),
          );
          expect(result.verified).toBe(false);
          expect(result.reasons).toContain(
            "malicious pattern detected: obfuscation:base64",
          );
        },
      ),
      { seed: SEED },
    );
  });

  it("measures only the text after the closing delimiter, not after a --- inside a value", () => {
    fc.assert(
      fc.property(
        words(1, 10),
        words(20, 40),
        fc.oneof(words(0, 19), words(20, 40)),
        (before: string, after: string, body: string) => {
          const md = [
            "---",
            "name: test-skill",
            `description: ${before} --- ${after}`,
            "---",
            body,
          ].join("\n");
          const tooShort = verifySkill(skill, md).reasons.some((r: string) =>
            r.includes("body too short"),
          );
          expect(tooShort).toBe(body.length < 20);
        },
      ),
      { seed: SEED },
    );
  });

  it("passes the reported benign document and counts its short body", () => {
    const safe = document(
      [
        "Commit: e28618d99255b508b9f4180388d16b0fec5abcdef1234567890abcdef12345678",
        "Path: /Users/someone/buildspace/luongnv89/some/really/long/path/that/exceeds/forty/chars",
        "UUID: 550e8400e29b41d4a716446655440000abcdef01234567890abcdef0123456789",
      ],
      BODY,
    );
    expect(verifySkill(skill, safe).verified).toBe(true);
    const dashed =
      "---\nname: test\ndescription: one --- two and a long tail of words here\n---\nHi";
    expect(
      verifySkill(skill, dashed).reasons.some((r: string) =>
        r.includes("body too short"),
      ),
    ).toBe(true);
  });
});
