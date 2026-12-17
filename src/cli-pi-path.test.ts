import { describe, test, expect } from "vitest";
import { access, mkdir, mkdtemp, rm, symlink, writeFile } from "fs/promises";
import { homedir } from "os";
import { join } from "path";
import { runCliInProcess } from "./cli-test-harness";

// The built-in `pi` provider's global folder is the one pi-coding-agent reads,
// `~/.pi/agent/skills`, not `~/.pi/skills` (#770). Every test runs in a fresh
// home inside the src/test-setup.ts sandbox, never the real home.

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function writeSkill(dir: string, name: string): Promise<void> {
  await mkdir(join(dir, name), { recursive: true });
  await writeFile(
    join(dir, name, "SKILL.md"),
    `---\nname: ${name}\ndescription: test skill\nversion: 1.0.0\n---\n# ${name}\n`,
  );
}

async function writeSavedConfig(home: string, piGlobal: string) {
  const dir = join(home, ".config", "agent-skill-manager");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "config.json"),
    JSON.stringify({
      version: 1,
      providers: [
        {
          name: "pi",
          label: "Pi",
          global: piGlobal,
          project: ".pi/skills",
          enabled: true,
        },
      ],
      customPaths: [],
      preferences: { defaultScope: "both", defaultSort: "name" },
    }),
  );
}

async function withHome(
  fn: (ctx: {
    home: string;
    run: (...args: string[]) => ReturnType<typeof runCliInProcess>;
    runIn: (
      cwd: string,
      ...args: string[]
    ) => ReturnType<typeof runCliInProcess>;
  }) => Promise<void>,
) {
  const home = await mkdtemp(join(homedir(), "home-770-"));
  const project = join(home, "project");
  await mkdir(project, { recursive: true });
  try {
    await fn({
      home,
      run: (...args) =>
        runCliInProcess(args, { env: { HOME: home }, cwd: project }),
      runIn: (cwd, ...args) =>
        runCliInProcess(args, { env: { HOME: home }, cwd }),
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

type ListRow = {
  name: string;
  scope: string;
  provider: string;
  path: string;
  warnings?: { category: string; message: string }[];
};

describe("Pi global skills path (#770)", () => {
  test("asm list -p pi finds a skill in ~/.pi/agent/skills", async () => {
    await withHome(async ({ home, run }) => {
      await writeSkill(join(home, ".pi", "agent", "skills"), "pi-new");

      const { stdout, exitCode } = await run("list", "-p", "pi", "--json");
      expect(exitCode).toBe(0);
      const rows = JSON.parse(stdout) as ListRow[];
      expect(rows.map((r) => [r.name, r.scope, r.provider])).toEqual([
        ["pi-new", "global", "pi"],
      ]);
      expect(rows[0].path).toBe(join(home, ".pi", "agent", "skills", "pi-new"));
      expect(rows[0].warnings ?? []).toEqual([]);
    });
  });

  test("asm install -p pi writes to ~/.pi/agent/skills", async () => {
    await withHome(async ({ home, run }) => {
      const repo = join(home, "src-repo");
      await mkdir(join(repo, ".git"), { recursive: true });
      await writeSkill(repo, "pi-install");

      const res = await run(
        "install",
        join(repo, "pi-install"),
        "-p",
        "pi",
        "-s",
        "global",
        "--yes",
      );
      expect(res.exitCode).toBe(0);
      expect(
        await exists(
          join(home, ".pi", "agent", "skills", "pi-install", "SKILL.md"),
        ),
      ).toBe(true);
      expect(await exists(join(home, ".pi", "skills", "pi-install"))).toBe(
        false,
      );
    });
  });

  test("a skill in the legacy ~/.pi/skills is listed with a note and can be uninstalled", async () => {
    await withHome(async ({ home, run }) => {
      const legacy = join(home, ".pi", "skills");
      await writeSkill(legacy, "pi-old");

      const json = await run("list", "-p", "pi", "--json");
      expect(json.exitCode).toBe(0);
      const rows = JSON.parse(json.stdout) as ListRow[];
      expect(rows.map((r) => [r.name, r.scope, r.provider])).toEqual([
        ["pi-old", "global", "pi"],
      ]);
      expect(rows[0].warnings?.map((w) => w.category)).toEqual([
        "legacy-provider-path",
      ]);
      expect(rows[0].warnings?.[0].message).toBe(
        "In ~/.pi/skills, which Pi does not read as its global folder " +
          "(it reads ~/.pi/agent/skills). Run asm doctor to see how to move it.",
      );

      const table = await run("list", "-p", "pi");
      expect(table.exitCode).toBe(0);
      expect(table.stdout).toContain("pi-old");
      expect(table.stdout).toContain(
        "1 Pi skill is in ~/.pi/skills, which Pi does not read as its global folder.",
      );
      expect(table.stdout).toContain("asm doctor");

      const un = await run("uninstall", "pi-old", "-p", "pi", "--yes");
      expect(un.exitCode).toBe(0);
      expect(un.stderr).toContain("Pi does not read");
      expect(await exists(join(legacy, "pi-old"))).toBe(false);
    });
  });

  test("a saved config holding the old default ~/.pi/skills reads Pi's folder", async () => {
    await withHome(async ({ home, run }) => {
      await writeSavedConfig(home, "~/.pi/skills");
      await writeSkill(join(home, ".pi", "agent", "skills"), "pi-new");
      await writeSkill(join(home, ".pi", "skills"), "pi-old");

      const { stdout, exitCode } = await run("list", "-p", "pi", "--json");
      expect(exitCode).toBe(0);
      const rows = JSON.parse(stdout) as ListRow[];
      const byName = new Map(rows.map((r) => [r.name, r]));
      expect([...byName.keys()].sort()).toEqual(["pi-new", "pi-old"]);
      expect(byName.get("pi-new")!.warnings ?? []).toEqual([]);
      expect(byName.get("pi-old")!.warnings?.[0].category).toBe(
        "legacy-provider-path",
      );

      const show = await run("config", "show");
      const pi = JSON.parse(show.stdout).providers.find(
        (p: { name: string }) => p.name === "pi",
      );
      expect(pi.global).toBe("~/.pi/agent/skills");
    });
  });

  test("a user override of the pi path is kept", async () => {
    await withHome(async ({ home, run }) => {
      const custom = join(home, "my-pi-skills");
      await writeSavedConfig(home, custom);
      const repo = join(home, "src-repo");
      await mkdir(join(repo, ".git"), { recursive: true });
      await writeSkill(repo, "pi-custom");

      const res = await run(
        "install",
        join(repo, "pi-custom"),
        "-p",
        "pi",
        "-s",
        "global",
        "--yes",
      );
      expect(res.exitCode).toBe(0);
      expect(await exists(join(custom, "pi-custom", "SKILL.md"))).toBe(true);
      expect(await exists(join(home, ".pi", "agent", "skills"))).toBe(false);

      const list = await run("list", "-p", "pi", "--json");
      const rows = JSON.parse(list.stdout) as ListRow[];
      expect(rows.map((r) => r.path)).toEqual([join(custom, "pi-custom")]);

      const show = await run("config", "show");
      const pi = JSON.parse(show.stdout).providers.find(
        (p: { name: string }) => p.name === "pi",
      );
      expect(pi.global).toBe(custom);
    });
  });

  test("from HOME, the legacy folder is listed once, as global", async () => {
    await withHome(async ({ home, runIn }) => {
      await writeSkill(join(home, ".pi", "skills"), "pi-old");

      const { stdout, exitCode } = await runIn(
        home,
        "list",
        "-p",
        "pi",
        "--json",
      );
      expect(exitCode).toBe(0);
      const rows = JSON.parse(stdout) as ListRow[];
      expect(rows.map((r) => [r.name, r.scope])).toEqual([
        ["pi-old", "global"],
      ]);
    });
  });

  test("asm config show prints Pi's real global folder", async () => {
    await withHome(async ({ run }) => {
      const { stdout, exitCode } = await run("config", "show");
      expect(exitCode).toBe(0);
      const pi = JSON.parse(stdout).providers.find(
        (p: { name: string }) => p.name === "pi",
      );
      expect(pi).toMatchObject({
        global: "~/.pi/agent/skills",
        project: ".pi/skills",
      });
    });
  });

  // Review S1: `asm disable` records provider and scope only, so the
  // marker is looked for in the old folder too.
  test("a skill disabled in the legacy folder is listed with the note and can be enabled", async () => {
    await withHome(async ({ home, run }) => {
      const legacy = join(home, ".pi", "skills");
      await writeSkill(legacy, "pi-off");

      const off = await run("disable", "pi-off", "-p", "pi", "--yes");
      expect(off.exitCode).toBe(0);
      expect(await exists(join(legacy, "pi-off", "SKILL.md"))).toBe(false);

      const list = await run("list", "-p", "pi", "--json");
      expect(list.exitCode).toBe(0);
      const rows = JSON.parse(list.stdout) as (ListRow & {
        disabled?: boolean;
      })[];
      expect(
        rows.map((r) => [r.name, r.scope, r.provider, r.disabled]),
      ).toEqual([["pi-off", "global", "pi", true]]);
      expect(rows[0].path).toBe(join(legacy, "pi-off"));
      expect(rows[0].warnings?.map((w) => w.category)).toEqual([
        "legacy-provider-path",
      ]);

      const on = await run("enable", "pi-off", "-p", "pi", "--yes");
      expect(on.exitCode).toBe(0);
      expect(await exists(join(legacy, "pi-off", "SKILL.md"))).toBe(true);
      const after = JSON.parse(
        (await run("list", "-p", "pi", "--json")).stdout,
      ) as (ListRow & { disabled?: boolean })[];
      expect(after.map((r) => [r.name, r.disabled ?? false])).toEqual([
        ["pi-off", false],
      ]);
    });
  });

  // Review N9: `asm disable` renames SKILL.md in both folders, so
  // `asm enable` restores both.
  test("a name in both Pi folders is disabled and enabled in both", async () => {
    await withHome(async ({ home, run }) => {
      const legacy = join(home, ".pi", "skills");
      const current = join(home, ".pi", "agent", "skills");
      await writeSkill(legacy, "dup");
      await writeSkill(current, "dup");
      const files = async () =>
        Promise.all(
          [legacy, current].flatMap((d) =>
            ["SKILL.md", "SKILL.md.disabled"].map((f) =>
              exists(join(d, "dup", f)),
            ),
          ),
        );

      expect((await run("disable", "dup", "-p", "pi", "--yes")).exitCode).toBe(
        0,
      );
      expect(await files()).toEqual([false, true, false, true]);
      const rows = JSON.parse(
        (await run("list", "-p", "pi", "--json")).stdout,
      ) as (ListRow & { disabled?: boolean })[];
      expect(rows.map((r) => [r.path, r.disabled]).sort()).toEqual(
        [
          [join(current, "dup"), true],
          [join(legacy, "dup"), true],
        ].sort(),
      );

      expect((await run("enable", "dup", "-p", "pi", "--yes")).exitCode).toBe(
        0,
      );
      expect(await files()).toEqual([true, false, true, false]);
    });
  });

  test("a skill disabled where the two Pi folders are one folder is one row", async () => {
    await withHome(async ({ home, run }) => {
      const legacy = join(home, ".pi", "skills");
      await writeSkill(legacy, "only-copy");
      await mkdir(join(home, ".pi", "agent"), { recursive: true });
      await symlink(join("..", "skills"), join(home, ".pi", "agent", "skills"));

      expect(
        (await run("disable", "only-copy", "-p", "pi", "--yes")).exitCode,
      ).toBe(0);
      const rows = JSON.parse(
        (await run("list", "-p", "pi", "--json")).stdout,
      ) as (ListRow & { disabled?: boolean })[];
      expect(rows.map((r) => [r.name, r.disabled, r.warnings])).toEqual([
        ["only-copy", true, []],
      ]);

      expect(
        (await run("enable", "only-copy", "-p", "pi", "--yes")).exitCode,
      ).toBe(0);
      expect(await exists(join(legacy, "only-copy", "SKILL.md"))).toBe(true);
    });
  });

  // Review N10: `asm list` sends the user to `asm doctor` only for a skill
  // doctor has something to say about.
  describe("asm list and asm doctor agree on a skill Pi reads through a link", () => {
    const check = async (
      run: (...args: string[]) => ReturnType<typeof runCliInProcess>,
    ) => {
      const json = await run("list", "-p", "pi", "--json");
      expect(json.exitCode).toBe(0);
      const rows = JSON.parse(json.stdout) as ListRow[];
      const text = (await run("list", "-p", "pi")).stdout;
      const doctor = JSON.parse((await run("doctor", "--json")).stdout) as {
        checks: { name: string; status: string }[];
      };
      return {
        rows,
        warned: rows
          .filter((r) =>
            r.warnings?.some((w) => w.category === "legacy-provider-path"),
          )
          .map((r) => r.name),
        text,
        doctor: doctor.checks.find((c) => c.name === "Legacy skill folders")!
          .status,
      };
    };

    test("Pi's entry links to the old folder's skill", async () => {
      await withHome(async ({ home, run }) => {
        const legacy = join(home, ".pi", "skills");
        const current = join(home, ".pi", "agent", "skills");
        await writeSkill(legacy, "one");
        await mkdir(current, { recursive: true });
        await symlink(join("..", "..", "skills", "one"), join(current, "one"));

        const linked = await check(run);
        expect(linked.rows.length).toBeGreaterThan(0);
        expect(linked.warned).toEqual([]);
        expect(linked.text).not.toContain("does not read");
        expect(linked.doctor).toBe("pass");

        // A skill only in the old folder still gets both.
        await writeSkill(legacy, "two");
        const mixed = await check(run);
        expect(mixed.warned).toEqual(["two"]);
        expect(mixed.text).toContain(
          "1 Pi skill is in ~/.pi/skills, which Pi does not read",
        );
        expect(mixed.doctor).toBe("warn");
      });
    });

    test("both names link to a third folder", async () => {
      await withHome(async ({ home, run }) => {
        const legacy = join(home, ".pi", "skills");
        const current = join(home, ".pi", "agent", "skills");
        const third = join(home, "third");
        await writeSkill(third, "one");
        await mkdir(legacy, { recursive: true });
        await mkdir(current, { recursive: true });
        await symlink(join(third, "one"), join(legacy, "one"));
        await symlink(join(third, "one"), join(current, "one"));

        const both = await check(run);
        expect(both.rows.length).toBeGreaterThan(0);
        expect(both.warned).toEqual([]);
        expect(both.text).not.toContain("does not read");
        expect(both.doctor).toBe("pass");
      });
    });
  });

  // Review S2.
  test("asm search --fuzzy finds a skill in the legacy folder", async () => {
    await withHome(async ({ home, run }) => {
      await writeSkill(join(home, ".pi", "skills"), "pi-old-find");
      await writeSkill(join(home, ".pi", "agent", "skills"), "pi-new-find");

      const res = await run("search", "find", "--fuzzy", "--json");
      expect(res.exitCode).toBe(0);
      expect(
        (JSON.parse(res.stdout) as { path: string }[])
          .map((r) => r.path)
          .sort(),
      ).toEqual([
        join(home, ".pi", "agent", "skills", "pi-new-find"),
        join(home, ".pi", "skills", "pi-old-find"),
      ]);
    });
  });

  // Review N1: a legacy location that is Pi's folder under another name is
  // not scanned a second time (src/scanner.ts dropProjectAliasesOfGlobal).
  test.each([
    ["~/.pi/agent/skills -> ../skills", "new-to-old"],
    ["~/.pi/skills -> agent/skills", "old-to-new"],
  ])("with %s a skill is listed once, without the note", async (_t, way) => {
    await withHome(async ({ home, run }) => {
      const legacy = join(home, ".pi", "skills");
      const current = join(home, ".pi", "agent", "skills");
      if (way === "new-to-old") {
        await writeSkill(legacy, "pi-one");
        await mkdir(join(home, ".pi", "agent"), { recursive: true });
        await symlink(join("..", "skills"), current);
      } else {
        await writeSkill(current, "pi-one");
        await symlink(join("agent", "skills"), legacy);
      }

      const list = await run("list", "-p", "pi", "--json");
      expect(list.exitCode).toBe(0);
      const rows = JSON.parse(list.stdout) as ListRow[];
      expect(rows.map((r) => r.path)).toEqual([join(current, "pi-one")]);
      expect(rows[0].warnings ?? []).toEqual([]);

      const fuzzy = await run("search", "pi-one", "--fuzzy", "--json");
      expect(fuzzy.exitCode).toBe(0);
      expect(
        (JSON.parse(fuzzy.stdout) as { path: string }[]).map((r) => r.path),
      ).toEqual([join(current, "pi-one")]);
    });
  });

  // Review N1, N6: `asm doctor --machine` and `--json` print the commands
  // and the notes as two arrays.
  test("asm doctor --machine and --json print commands and notes apart", async () => {
    await withHome(async ({ home, run }) => {
      const legacy = join(home, ".pi", "skills");
      const current = join(home, ".pi", "agent", "skills");
      await writeSkill(legacy, "pi-old");
      await writeSkill(legacy, "pi-both");
      await writeSkill(current, "pi-both");
      const commands = [`mv -n '${join(legacy, "pi-old")}' '${current}/'`];
      const notes = [
        `pi-both: already in ${current}; compare the two, then delete ${join(legacy, "pi-both")}`,
      ];
      type Check = { name: string; commands?: string[]; notes?: string[] };
      const pick = (checks: Check[]) =>
        checks.find((c) => c.name === "Legacy skill folders")!;

      const machine = await run("doctor", "--machine");
      const m = pick(JSON.parse(machine.stdout).data.checks);
      expect(m.commands).toEqual(commands);
      expect(m.notes).toEqual(notes);

      const json = await run("doctor", "--json");
      const j = pick(JSON.parse(json.stdout).checks);
      expect(j.commands).toEqual(commands);
      expect(j.notes).toEqual(notes);
    });
  });
});
