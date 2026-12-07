// Property test for a3341fb (#138/#153): install source classification is
// platform-independent. Windows drive and relative backslash forms must be
// recognized as local even when the CLI itself is running on a POSIX host.
import { describe, expect, test } from "vitest";
import fc from "fast-check";
import { isLocalPath } from "../installer-core";

const SEED = 138153;
const NUM_RUNS = 100;

const driveLetterArb = fc.stringMatching(/^[A-Za-z]$/);
const separatorArb = fc.constantFrom("\\", "/");
const segmentArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,15}$/);
const segmentsArb = fc.array(segmentArb, { minLength: 1, maxLength: 4 });
const ownerArb = fc.stringMatching(/^[A-Za-z0-9_-]{1,16}$/);
const repoArb = fc.stringMatching(/^[A-Za-z0-9._-]{1,20}$/);

describe("Windows drive and backslash paths classify as local sources (a3341fb, #138)", () => {
  test("every ASCII drive letter and separator combination is local", async () => {
    await fc.assert(
      fc.property(
        driveLetterArb,
        separatorArb,
        segmentsArb,
        (drive, separator, segments) => {
          const input = `${drive}:${separator}${segments.join(separator)}`;
          expect(isLocalPath(input)).toBe(true);
        },
      ),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  test("relative backslash paths are local for dot, dot-dot, and tilde prefixes", async () => {
    const prefixArb = fc.constantFrom(".\\", "..\\", "~\\");
    await fc.assert(
      fc.property(prefixArb, segmentsArb, (prefix, segments) => {
        expect(isLocalPath(`${prefix}${segments.join("\\")}`)).toBe(true);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  test("remote shorthands and GitHub URLs never classify as local", async () => {
    const remoteArb = fc
      .tuple(ownerArb, repoArb)
      .chain(([owner, repo]) =>
        fc.constantFrom(
          `github:${owner}/${repo}`,
          `gitlab:${owner}/${repo}`,
          `https://github.com/${owner}/${repo}`,
        ),
      );

    await fc.assert(
      fc.property(remoteArb, (input) => {
        expect(isLocalPath(input)).toBe(false);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  test("explicit reproducing Windows and relative backslash paths", () => {
    for (const input of [
      "C:\\Users\\dev\\skills",
      "D:/skills/my-skill",
      ".\\skills",
      "..\\skills",
      "~\\skills",
    ]) {
      expect(isLocalPath(input)).toBe(true);
    }
  });
});
