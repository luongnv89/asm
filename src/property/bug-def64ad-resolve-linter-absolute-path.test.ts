// Property test for def64ad (#890, PR #893): asm eval started its linters by
// bare name, so an empty, "." or relative PATH entry could run a file the
// skill ships. Documented by resolveLinter's doc comment: "Only absolute PATH
// entries are searched ... the first executable regular file wins; when no
// entry holds one, the first regular file found is returned".
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { delimiter, dirname, isAbsolute, join, relative } from "path";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import fc from "fast-check";
import { resolveLinter } from "../evaluator-pii-lint";

const SEED = 890;
const CMD = "asm-prop-890-linter";

type Entry =
  | "execA"
  | "execB"
  | "plain"
  | "folder"
  | "empty"
  | "missing"
  | "blank"
  | "dot"
  | "dotdot"
  | "relBin"
  | "relExec";

const entry = fc.constantFrom<Entry>(
  "execA",
  "execB",
  "plain",
  "folder",
  "empty",
  "missing",
  "blank",
  "dot",
  "dotdot",
  "relBin",
  "relExec",
);

describe("resolveLinter searches absolute PATH entries only (def64ad, #890)", () => {
  let base: string;
  let dirs: Record<Entry, string>;

  beforeAll(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-890-")));
    const at = (name: string): string => join(base, name);
    for (const name of ["execA", "execB", "plain", "empty", "relExec"]) {
      await mkdir(at(name));
    }
    for (const name of ["execA", "execB", "relExec"]) {
      await writeFile(join(at(name), CMD), "#!/bin/sh\nexit 0\n");
      await chmod(join(at(name), CMD), 0o755);
    }
    await writeFile(join(at("plain"), CMD), "#!/bin/sh\nexit 0\n");
    await chmod(join(at("plain"), CMD), 0o644);
    // A directory named like the linter is not the linter.
    await mkdir(join(at("folder"), CMD), { recursive: true });
    dirs = {
      execA: at("execA"),
      execB: at("execB"),
      plain: at("plain"),
      folder: at("folder"),
      empty: at("empty"),
      missing: at("missing"),
      blank: "",
      dot: ".",
      dotdot: "..",
      relBin: "bin",
      // A relative entry that really holds an executable of that name.
      relExec: relative(process.cwd(), at("relExec")),
    };
  });

  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** execvp's choice among the absolute entries, as the doc comment states. */
  function model(entries: Entry[]): string | null {
    const absolute = entries.filter((e) => isAbsolute(dirs[e]));
    const executable = absolute.find((e) => e === "execA" || e === "execB");
    if (executable) return join(dirs[executable], CMD);
    return absolute.includes("plain") ? join(dirs.plain, CMD) : null;
  }

  it("returns the first executable file of an absolute entry, else the first file, else null", async () => {
    if (process.platform === "win32") return;
    await fc.assert(
      fc.asyncProperty(
        fc.array(entry, { maxLength: 8 }),
        async (entries: Entry[]) => {
          vi.stubEnv("PATH", entries.map((e) => dirs[e]).join(delimiter));
          const found = await resolveLinter(CMD);
          expect(found).toBe(model(entries));
          if (found !== null) {
            expect(isAbsolute(found)).toBe(true);
            expect(
              entries.map((e) => dirs[e]).filter((d) => isAbsolute(d)),
            ).toContain(dirname(found));
          }
        },
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("never resolves through the reported empty, '.' and relative entries", async () => {
    if (process.platform === "win32") return;
    expect(isAbsolute(dirs.relExec)).toBe(false);
    for (const path of [
      "",
      ".",
      `.${delimiter}`,
      dirs.relExec,
      [".", "", "..", "bin", dirs.relExec].join(delimiter),
    ]) {
      vi.stubEnv("PATH", path);
      expect(await resolveLinter(CMD)).toBeNull();
    }
    vi.stubEnv("PATH", [".", dirs.relExec, dirs.execB].join(delimiter));
    expect(await resolveLinter(CMD)).toBe(join(dirs.execB, CMD));
    vi.stubEnv("PATH", [dirs.plain, dirs.folder, dirs.execA].join(delimiter));
    expect(await resolveLinter(CMD)).toBe(join(dirs.execA, CMD));
    vi.stubEnv("PATH", [dirs.relExec, dirs.plain].join(delimiter));
    expect(await resolveLinter(CMD)).toBe(join(dirs.plain, CMD));
  });
});
