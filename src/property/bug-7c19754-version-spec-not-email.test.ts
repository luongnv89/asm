// Property test for 7c19754 (#841, PR #865): the PII check reported versioned
// file names such as web@0.4.1.js as email addresses. Documented by
// isVersionSpecMatch's doc comment (two or more numeric parts, or a single
// number with a file extension, is a version; "Digit-led mail domains such
// as user@163.com ... are still reported") and the #841 tests.
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { scorePII } from "../evaluator-pii-lint";

const SEED = 841;
const word = fc.stringMatching(/^[a-z]{1,8}$/);
// Parts of at most two digits: no run long enough for the phone, SSN or
// licence patterns.
const part = fc.integer({ min: 0, max: 99 });
const multiPartVersion = fc
  .tuple(
    fc.array(part, { minLength: 2, maxLength: 4 }),
    fc.constantFrom("", "-beta", "-rc"),
    fc.constantFrom("js", "min.js", "esm.js", "css", "mjs", "wasm"),
  )
  .map(
    ([parts, pre, tail]: [number[], string, string]) =>
      `${parts.join(".")}${pre}.${tail}`,
  );
const singleNumberVersion = fc
  .tuple(part, fc.constantFrom("js", "min.js", "css", "mjs", "json", "map"))
  .map(([n, tail]: [number, string]) => `${n}.${tail}`);
const versionSpec = fc
  .tuple(
    fc.constantFrom("", "https://ui-sdk.dev/", "./vendor/"),
    word,
    fc.oneof(multiPartVersion, singleNumberVersion),
  )
  .map(
    ([prefix, name, version]: [string, string, string]) =>
      `${prefix}${name}@${version}`,
  );
// A real address on a digit-led mail domain: one all-digit run, optional
// letters, then a TLD that is neither a file extension nor reserved.
const digitLedEmail = fc
  .tuple(
    word,
    fc.integer({ min: 1, max: 999 }),
    fc.stringMatching(/^[a-z]{0,5}$/),
    fc.constantFrom("com", "net", "org", "io", "de"),
  )
  .map(
    ([local, digits, letters, tld]: [string, number, string, string]) =>
      `${local}@${digits}${letters}.${tld}`,
  );

describe("scorePII versioned file names (7c19754, #841)", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "asm-prop-841-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  // The body is line 7 of SKILL.md.
  async function emailFindings(body: string): Promise<string[]> {
    await writeFile(
      join(dir, "SKILL.md"),
      `---\nname: pii-841\ndescription: Test skill.\n---\n# Test\n\n${body}\n`,
    );
    const pii = await scorePII(dir);
    return pii.findings.filter((f) => f.startsWith("[email]"));
  }

  it("never reports a version-pinned file name, alone or beside a real address", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(versionSpec, { minLength: 1, maxLength: 3 }),
        digitLedEmail,
        async (specs: string[], email: string) => {
          const pinned = specs.map((s) => `\`${s}\``).join(" and ");
          expect(
            await emailFindings(`Load ${pinned} before rendering.`),
          ).toEqual([]);
          expect(
            await emailFindings(`Pin ${pinned}, then mail ${email}`),
          ).toEqual(["[email] SKILL.md:7 — found 1 match(es)"]);
        },
      ),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("still reports every digit-led mail domain", async () => {
    await fc.assert(
      fc.asyncProperty(digitLedEmail, async (email: string) => {
        expect(await emailFindings(`Contact: ${email}`)).toEqual([
          "[email] SKILL.md:7 — found 1 match(es)",
        ]);
      }),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("scores the issue's reproduction line as clean and keeps user@163.com", async () => {
    expect(
      await emailFindings(
        "Load `https://ui-sdk.dev/web@0.4.1.js` and pin `lib@3.7.1.min.js`.",
      ),
    ).toEqual([]);
    expect((await scorePII(dir)).score).toBe(10);
    for (const email of ["user@163.com", "user@126.net", "ops@1and1.com"]) {
      expect(await emailFindings(`Contact: ${email}`)).toEqual([
        "[email] SKILL.md:7 — found 1 match(es)",
      ]);
      expect((await scorePII(dir)).score).toBe(8);
    }
  });
});
