// Property test for 8a00164 (#989): --dry-run, and flags that narrow what a
// command changes, were parsed globally and silently ignored by commands that
// never read them, so the command ran for real. Documented by the gate in
// runCLI ("must not widen the change silently") and src/cli-dry-run.test.ts:
// exit 2, the "nothing was changed" message, and nothing written.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCliInProcess } from "../cli-test-harness";

const SEED = 0x8a00164;

interface Paths {
  fresh: string;
  manifest: string;
}

// Commands without a dry run, keyed by the name the refusal prints, with
// arguments that would change state (or read it) when not refused.
const COMMANDS: Record<string, (p: Paths) => string[]> = {
  install: (p) => ["install", p.fresh, "-p", "claude", "-s", "global", "-y"],
  uninstall: () => ["uninstall", "demo", "-y"],
  update: () => ["update", "-y"],
  import: (p) => ["import", p.manifest, "--yes"],
  link: (p) => ["link", p.fresh, "-p", "claude", "-y"],
  activate: () => ["activate", "demo", "-p", "codex", "-y"],
  deactivate: () => ["deactivate", "demo", "-p", "codex", "-y"],
  disable: () => ["disable", "demo", "-y"],
  enable: () => ["enable", "demo", "-y"],
  init: () => ["init", "brand-new", "-p", "claude"],
  "bundle install": () => ["bundle", "install", "some-bundle", "-y"],
  "index ingest": (p) => ["index", "ingest", p.fresh],
  "tag add": () => ["tag", "add", "demo", "alpha"],
  "tag remove": () => ["tag", "remove", "demo", "alpha"],
  "library update": () => ["library", "update", "--all"],
  "deps acquire": () => ["deps", "acquire", "demo", "--session", "s1"],
  "deps release": () => ["deps", "release", "--session", "s1"],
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
  "config reset": () => ["config", "reset", "-y"],
};

// Read-only commands are refused for --dry-run too (the issue asks for every
// command without one).
const READ_ONLY: Record<string, (p: Paths) => string[]> = {
  get: () => ["get", "demo", "--path"],
  eval: (p) => ["eval", p.fresh],
  list: () => ["list"],
};

type FlagKey =
  | "provider"
  | "scope"
  | "name"
  | "path"
  | "library"
  | "tag"
  | "has"
  | "missing"
  | "installed"
  | "available"
  | "modelInvocable"
  | "userInvocable";

// The narrowing flags: the name the refusal prints and ways to pass each.
const FLAGS: Record<FlagKey, { shown: string; argv: string[][] }> = {
  provider: {
    shown: "-p/--tool",
    argv: [
      ["-p", "claude"],
      ["--tool", "codex"],
      ["--provider", "claude"],
    ],
  },
  scope: {
    shown: "-s/--scope",
    argv: [
      ["-s", "global"],
      ["--scope", "project"],
      ["-s", "local"],
    ],
  },
  name: { shown: "--name", argv: [["--name", "renamed"]] },
  path: {
    shown: "--path/--skill",
    argv: [
      ["--path", "skills/x"],
      ["--skill", "x"],
    ],
  },
  library: { shown: "--library", argv: [["--library"]] },
  tag: { shown: "--tag", argv: [["--tag", "alpha"]] },
  has: { shown: "--has", argv: [["--has", "scripts"]] },
  missing: { shown: "--missing", argv: [["--missing", "license"]] },
  installed: { shown: "--installed", argv: [["--installed"]] },
  available: { shown: "--available", argv: [["--available"]] },
  modelInvocable: { shown: "--model-invocable", argv: [["--model-invocable"]] },
  userInvocable: { shown: "--user-invocable", argv: [["--user-invocable"]] },
};
const FLAG_KEYS = Object.keys(FLAGS) as FlagKey[];

// The narrowing flags each state-changing command reads (the audit table of
// #990); every other narrowing flag must be refused.
const READS: Record<string, readonly FlagKey[]> = {
  install: ["provider", "scope", "name", "path", "library"],
  uninstall: ["provider", "scope", "library"],
  update: [],
  import: ["scope"],
  link: ["provider", "name"],
  activate: ["provider", "scope", "name"],
  deactivate: ["provider", "scope", "name"],
  disable: ["provider", "scope"],
  enable: ["provider", "scope"],
  init: ["provider", "path"],
  "bundle install": ["provider", "scope"],
  "index ingest": ["has", "missing", "modelInvocable", "userInvocable"],
  "tag add": ["provider", "scope"],
  "tag remove": ["provider", "scope"],
  "library update": [],
  "deps acquire": ["scope"],
  "deps release": ["scope"],
  "papercut add": [],
  "config reset": [],
};

const ignoredPairs: { label: string; key: FlagKey }[] = Object.keys(
  COMMANDS,
).flatMap((label) =>
  FLAG_KEYS.filter((key) => !READS[label].includes(key)).map((key) => ({
    label,
    key,
  })),
);

let root: string;
let home: string;
let project: string;
let paths: Paths;

const asm = (args: string[]) =>
  runCliInProcess(args, { cwd: project, env: { HOME: home } });

/** Path to type, mode and content hash (or link target) for every entry. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string): Promise<void> => {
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
  root = await mkdtemp(join(tmpdir(), "asm-prop-989-"));
  home = join(root, "home");
  project = join(root, "project");
  const fresh = join(root, "src", "fresh");
  await mkdir(fresh, { recursive: true });
  await writeFile(
    join(fresh, "SKILL.md"),
    '---\nname: fresh\ndescription: "fresh test skill. Use when testing."\nmetadata:\n  version: 1.0.0\n---\n# fresh\n',
  );
  await mkdir(project, { recursive: true });
  await mkdir(join(home, ".claude"), { recursive: true });
  const manifest = join(root, "manifest.json");
  await writeFile(
    manifest,
    JSON.stringify({
      version: 1,
      exportedAt: "2026-01-01T00:00:00.000Z",
      skills: [],
    }),
  );
  paths = { fresh, manifest };
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

describe("flags a command would ignore are refused (8a00164, #989)", () => {
  it("--dry-run on any command without a dry run exits 2 and writes nothing", async () => {
    const before = await snapshot(root);
    const all = { ...COMMANDS, ...READ_ONLY };
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...Object.keys(all)),
        fc.boolean(),
        async (label, atEnd) => {
          const argv = all[label](paths);
          const at = atEnd ? argv.length : label.split(" ").length;
          const res = await asm([
            ...argv.slice(0, at),
            "--dry-run",
            ...argv.slice(at),
          ]);
          expect(res.exitCode).toBe(2);
          expect(res.stderr).toContain(`"asm ${label}" has no dry run`);
          expect(res.stderr).toContain("nothing was changed");
          expect(res.stdout).toBe("");
          expect(await snapshot(root)).toEqual(before);
        },
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("a narrowing flag the command does not read exits 2 and writes nothing", async () => {
    const before = await snapshot(root);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...ignoredPairs),
        fc.nat(),
        async ({ label, key }, pick) => {
          const { shown, argv } = FLAGS[key];
          const res = await asm([
            ...COMMANDS[label](paths),
            ...argv[pick % argv.length],
          ]);
          expect(res.exitCode).toBe(2);
          expect(res.stderr).toContain(
            `${shown} does not apply to "asm ${label}", so nothing was changed`,
          );
          expect(await snapshot(root)).toEqual(before);
        },
      ),
      { seed: SEED, numRuns: 25 },
    );
  });

  it("refuses the reported commands", async () => {
    const before = await snapshot(root);
    const dry = await asm(["uninstall", "demo", "-y", "--dry-run"]);
    expect(dry.exitCode).toBe(2);
    expect(dry.stderr).toContain('"asm uninstall" has no dry run');
    const narrowed = await asm(["update", "-y", "-p", "claude"]);
    expect(narrowed.exitCode).toBe(2);
    expect(narrowed.stderr).toContain(
      '-p/--tool does not apply to "asm update"',
    );
    expect(await snapshot(root)).toEqual(before);
  });
});
