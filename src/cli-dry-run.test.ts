/**
 * `--dry-run`, and flags that narrow what a command changes, are refused on
 * a state-changing command that would ignore them (#989). Each case runs in
 * its own throwaway HOME and compares a snapshot of everything under it (and
 * the project folder) before and after.
 */
import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { createHash } from "crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  writeFile,
} from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { runCliInProcess } from "./cli-test-harness";

const SKILL_MD = (name: string) =>
  `---\nname: ${name}\ndescription: "${name} test skill. Use when testing."\nmetadata:\n  version: 1.0.0\n---\n# ${name}\n`;

let root: string;
let home: string;
let project: string;
let fresh: string;
let manifest: string;

const asm = (...args: string[]) =>
  runCliInProcess(args, { cwd: project, env: { HOME: home } });

/** Path → type, mode and content hash (or link target) for every entry. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string) => {
    for (const name of (await readdir(join(dir, rel))).sort()) {
      const path = rel ? `${rel}/${name}` : name;
      const s = await lstat(join(dir, path));
      if (s.isSymbolicLink()) {
        out[path] = `link:${await readlink(join(dir, path))}`;
      } else if (s.isDirectory()) {
        out[path] = `dir:${s.mode}`;
        await walk(path);
      } else {
        const hash = createHash("sha256")
          .update(await readFile(join(dir, path)))
          .digest("hex");
        out[path] = `file:${s.mode}:${hash}`;
      }
    }
  };
  await walk("");
  return out;
}

beforeEach(async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 404 })),
  );
  root = await mkdtemp(join(tmpdir(), "asm-989-"));
  home = join(root, "home");
  project = join(root, "project");
  for (const n of ["demo", "fresh"]) {
    await mkdir(join(root, "src", n), { recursive: true });
    await writeFile(join(root, "src", n, "SKILL.md"), SKILL_MD(n));
  }
  await mkdir(project, { recursive: true });
  await mkdir(join(home, ".claude"), { recursive: true });
  fresh = join(root, "src", "fresh");
  manifest = join(root, "manifest.json");
  // One skill really installed, so uninstall, disable, tag … have a target.
  const installed = await asm(
    "install",
    join(root, "src", "demo"),
    "-p",
    "claude",
    "-s",
    "global",
    "-y",
  );
  expect(installed.exitCode, installed.stderr).toBe(0);
  // asm import copies from an installed path: demo, into codex.
  await mkdir(join(home, ".codex"), { recursive: true });
  await writeFile(
    manifest,
    JSON.stringify({
      version: 1,
      exportedAt: new Date().toISOString(),
      skills: [
        {
          name: "demo",
          version: "1.0.0",
          dirName: "demo",
          provider: "codex",
          scope: "global",
          path: join(home, ".claude", "skills", "demo"),
          isSymlink: false,
          symlinkTarget: null,
        },
      ],
    }),
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

// The state-changing commands, each with arguments that change state when
// run without --dry-run (the first block is checked to do so below).
const CHANGES = {
  install: () => ["install", fresh, "-p", "claude", "-s", "global", "-y"],
  uninstall: () => ["uninstall", "demo", "-y"],
  import: () => ["import", manifest, "--yes"],
  link: () => ["link", fresh, "-p", "claude", "-y"],
  init: () => ["init", "brand-new", "-p", "claude"],
  disable: () => ["disable", "demo", "-y"],
  "tag add": () => ["tag", "add", "demo", "alpha"],
  "papercut add": () => [
    "papercut",
    "add",
    "demo",
    "--tried",
    "t",
    "--expected",
    "e",
    "--happened",
    "h",
  ],
} as const;

const OTHERS: Record<string, () => string[]> = {
  update: () => ["update", "-y"],
  enable: () => ["enable", "demo", "-y"],
  activate: () => ["activate", "demo", "-p", "codex", "-y"],
  deactivate: () => ["deactivate", "demo", "-p", "codex", "-y"],
  "tag remove": () => ["tag", "remove", "demo", "alpha"],
  "config reset": () => ["config", "reset", "-y"],
  "bundle install": () => ["bundle", "install", "some-bundle", "-y"],
  "index ingest": () => ["index", "ingest", fresh],
  "library update": () => ["library", "update", "--all"],
  "deps acquire": () => ["deps", "acquire", "demo", "--session", "s1"],
  "deps release": () => ["deps", "release", "--session", "s1"],
  get: () => ["get", "demo", "--path"],
  list: () => ["list"],
};

describe("--dry-run on a command without a dry run is refused (#989)", () => {
  for (const [label, argv] of Object.entries(CHANGES)) {
    test(`asm ${label}: runs for real without --dry-run`, async () => {
      const before = await snapshot(root);
      const res = await asm(...argv());
      expect(res.exitCode, res.stderr).toBe(0);
      expect(await snapshot(root)).not.toEqual(before);
    });
  }

  for (const [label, argv] of [
    ...Object.entries(CHANGES),
    ...Object.entries(OTHERS),
  ]) {
    test(`asm ${label} --dry-run: exit 2, nothing written`, async () => {
      const before = await snapshot(root);
      const res = await asm(...argv(), "--dry-run");
      expect(res.exitCode).toBe(2);
      const command =
        label === "deps acquire" || label === "deps release"
          ? label
          : label.split(" ")[0];
      expect(res.stderr).toContain(`"asm ${command}" has no dry run`);
      expect(res.stdout).toBe("");
      expect(await snapshot(root)).toEqual(before);
    });
  }

  test("deps cleanup --dry-run still classifies without refusing", async () => {
    const res = await asm(
      "deps",
      "cleanup",
      "--stale-before",
      "2000-01-01T00:00:00Z",
      "--dry-run",
      "--json",
    );
    expect(res.stderr).not.toContain("has no dry run");
    expect(res.exitCode).toBe(0);
  });
});

describe("a narrowing flag a state-changing command ignores is refused (#989)", () => {
  const cases: [string, string, () => string[]][] = [
    ["update", "-p/--tool", () => ["update", "-y", "-p", "claude"]],
    ["update", "-s/--scope", () => ["update", "-y", "-s", "global"]],
    ["update", "--name", () => ["update", "-y", "--name", "demo"]],
    ["update", "--path/--skill", () => ["update", "-y", "--skill", "demo"]],
    ["update", "--tag", () => ["update", "-y", "--tag", "alpha"]],
    [
      "import",
      "-p/--tool",
      () => ["import", manifest, "--yes", "-p", "claude"],
    ],
    ["link", "-s/--scope", () => [...CHANGES.link(), "-s", "project"]],
    ["install", "--tag", () => [...CHANGES.install(), "--tag", "alpha"]],
    ["install", "--installed", () => [...CHANGES.install(), "--installed"]],
    ["uninstall", "--name", () => [...CHANGES.uninstall(), "--name", "x"]],
    ["disable", "--tag", () => ["disable", "--all", "-y", "--tag", "alpha"]],
    ["init", "-s/--scope", () => [...CHANGES.init(), "-s", "project"]],
    ["sync", "-p/--tool", () => ["sync", "devbox", "-p", "claude"]],
    ["tag add", "--library", () => [...CHANGES["tag add"](), "--library"]],
    [
      "deps acquire",
      "-p/--tool",
      () => ["deps", "acquire", "demo", "--session", "s1", "-p", "claude"],
    ],
  ];

  for (const [command, flag, argv] of cases) {
    test(`asm ${command} ${flag}: exit 2, nothing written`, async () => {
      const before = await snapshot(root);
      const res = await asm(...argv());
      expect(res.exitCode).toBe(2);
      expect(res.stderr).toContain(
        `${flag} does not apply to "asm ${command}"`,
      );
      expect(await snapshot(root)).toEqual(before);
    });
  }

  test("a command that reads the flag still takes it", async () => {
    const res = await asm(...CHANGES.install(), "--name", "renamed");
    expect(res.exitCode, res.stderr).toBe(0);
    await expect(
      lstat(join(home, ".claude", "skills", "renamed")),
    ).resolves.toBeTruthy();
  });

  test("read-only commands keep ignoring flags they do not read", async () => {
    for (const argv of [
      ["outdated", "-p", "claude", "--json"],
      ["inspect", "demo", "--name", "x", "--json"],
      ["bundle", "list", "--tag", "alpha"],
    ]) {
      const res = await asm(...argv);
      expect(res.stderr, argv.join(" ")).not.toContain("does not apply to");
      expect(res.exitCode, argv.join(" ")).toBe(0);
    }
  });
});
