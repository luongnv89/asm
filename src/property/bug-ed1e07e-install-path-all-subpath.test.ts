// Property test for ed1e07e (#251, #252): `asm install <src> --path <sub>
// --all` aborted with "No SKILL.md found at path" when the subpath was a
// folder of skills, and duplicate-name detection also counted skills outside
// the subpath. Documented by the commit message and the "install --path/--all
// subpath discovery" tests in src/cli.test.ts: --all on a subpath discovers
// the skills below it, duplicate detection is scoped to that subpath, and a
// bare --all over a source with name collisions still errors.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCliInProcess } from "../cli-test-harness";

const SEED = 251;

const skillMd = (name: string, where: string): string =>
  `---\nname: ${name}\ndescription: A test skill ${where}\nversion: 1.0.0\n---\n# ${name}\n`;

interface Layout {
  /** The folder of skills named by --path: it holds no SKILL.md itself. */
  subpath: string;
  /** Skills below the subpath. */
  names: string[];
  /** Skills of the same names elsewhere in the source. */
  collisions: string[];
  /** Other skills elsewhere in the source. */
  others: string[];
}

interface Outcome {
  exitCode: number;
  output: string;
  /** Installed skill name -> its SKILL.md. */
  installed: Record<string, string>;
}

/** Build the source, run `asm install` on it and read what was installed. */
async function install(layout: Layout, scoped: boolean): Promise<Outcome> {
  const root = await mkdtemp(join(tmpdir(), "asm-prop-ed1e07e-"));
  try {
    const home = join(root, "home");
    const cfg = join(root, "cfg");
    const project = join(root, "project");
    for (const dir of [home, cfg, project])
      await mkdir(dir, { recursive: true });
    const src = join(root, "src");
    const put = async (dir: string, name: string, where: string) => {
      await mkdir(join(src, dir, name), { recursive: true });
      await writeFile(join(src, dir, name, "SKILL.md"), skillMd(name, where));
    };
    for (const name of layout.names) await put(layout.subpath, name, "inside");
    for (const name of [...layout.collisions, ...layout.others])
      await put("elsewhere/skills", name, "outside");

    const res = await runCliInProcess(
      [
        "install",
        src,
        ...(scoped ? ["--path", layout.subpath] : []),
        "--all",
        "-y",
        "-p",
        "claude",
        "--scope",
        "global",
      ],
      { env: { HOME: home, ASM_CONFIG_DIR: cfg }, cwd: project },
    );
    const skillsDir = join(home, ".claude", "skills");
    const installed: Record<string, string> = {};
    for (const name of await readdir(skillsDir).catch(() => [] as string[])) {
      installed[name] = await readFile(
        join(skillsDir, name, "SKILL.md"),
        "utf-8",
      );
    }
    return {
      exitCode: res.exitCode,
      output: res.stdout + "\n" + res.stderr,
      installed,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const skillName = fc.stringMatching(/^pt-[a-z]{3,8}$/);
const layout: fc.Arbitrary<Layout> = fc
  .record({
    subpath: fc.constantFrom("dist/skills", "pkg", "a/b/c"),
    names: fc.uniqueArray(skillName, { minLength: 1, maxLength: 3 }),
    collide: fc.array(fc.boolean(), { minLength: 3, maxLength: 3 }),
    others: fc.uniqueArray(fc.stringMatching(/^xx-[a-z]{3,8}$/), {
      maxLength: 2,
    }),
  })
  .map(({ subpath, names, collide, others }) => ({
    subpath,
    names,
    collisions: names.filter((_, i) => collide[i]),
    others,
  }));

describe("install --path <sub> --all installs the skills below the subpath (ed1e07e, #251 #252)", () => {
  it("installs exactly the subpath's skills, whatever shares their names outside it", async () => {
    await fc.assert(
      fc.asyncProperty(layout, async (l) => {
        const r = await install(l, true);
        expect(r.output).not.toContain("No SKILL.md found at path");
        expect(r.output).not.toContain("Duplicate skill names");
        expect(r.exitCode).toBe(0);
        expect(Object.keys(r.installed).sort()).toEqual([...l.names].sort());
        for (const name of l.names) {
          expect(r.installed[name]).toBe(skillMd(name, "inside"));
        }
      }),
      { seed: SEED, numRuns: 6 },
    );
  });

  it("a bare --all over the same source still refuses the colliding names", async () => {
    await fc.assert(
      fc.asyncProperty(
        layout.filter((l) => l.collisions.length > 0),
        async (l) => {
          const r = await install(l, false);
          expect(r.exitCode).not.toBe(0);
          expect(r.output).toContain("Duplicate skill names");
          for (const name of l.collisions) expect(r.output).toContain(name);
          expect(r.installed).toEqual({});
        },
      ),
      { seed: SEED, numRuns: 3 },
    );
  });

  it("dist/skills/{foo,bar} with a second widget outside: --path dist/skills --all installs the three inside", async () => {
    const r = await install(
      {
        subpath: "dist/skills",
        names: ["foo", "bar", "widget"],
        collisions: ["widget"],
        others: [],
      },
      true,
    );
    expect(r.exitCode).toBe(0);
    expect(Object.keys(r.installed).sort()).toEqual(["bar", "foo", "widget"]);
    expect(r.installed.widget).toBe(skillMd("widget", "inside"));
  });
});
