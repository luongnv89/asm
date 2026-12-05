// Property test for 91ba4bc (#890): children inherited relative PATH entries
// that resolve inside cloned repos. Documented by absolutePathEnv: "base with
// PATH cut down to its absolute entries ... The rest of base is passed
// through unchanged". Windows returns base unchanged, so the checks apply
// to every other platform.
import { delimiter, isAbsolute } from "path";
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { absolutePathEnv, NO_PROGRAM_PATH } from "../utils/spawn";

const SEED = 890;
const WINDOWS = process.platform === "win32";
const entry = fc.constantFrom(
  "",
  ".",
  "..",
  "bin",
  "./bin",
  "node_modules/.bin",
  "~/bin",
  "/usr/bin",
  "/bin",
  "/opt/tools/bin",
  "/home/me/.local/bin",
  "/a b/c",
);

describe("absolutePathEnv (91ba4bc, #890)", () => {
  it("keeps exactly the absolute entries, in order, and nothing else changes", () => {
    fc.assert(
      fc.property(
        fc.array(entry, { maxLength: 10 }),
        fc.string(),
        (entries, other) => {
          const base = { PATH: entries.join(delimiter), OTHER: other };
          const env = absolutePathEnv(base);
          expect(env.OTHER).toBe(other);
          if (WINDOWS) {
            expect(env).toBe(base);
            return;
          }
          const kept = entries.filter((e) => isAbsolute(e));
          expect(env.PATH).toBe(
            kept.length > 0 ? kept.join(delimiter) : NO_PROGRAM_PATH,
          );
          for (const e of (env.PATH ?? "").split(delimiter))
            expect(isAbsolute(e)).toBe(true);
        },
      ),
      { seed: SEED },
    );
  });

  it("drops the reported relative entries", () => {
    if (WINDOWS) return;
    expect(absolutePathEnv({ PATH: ".:/usr/bin::bin" }).PATH).toBe("/usr/bin");
    expect(absolutePathEnv({ PATH: ".:bin" }).PATH).toBe(NO_PROGRAM_PATH);
  });
});
