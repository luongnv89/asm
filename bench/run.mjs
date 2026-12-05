#!/usr/bin/env node
// End-to-end benchmark for the built CLI (dist/agent-skill-manager.js).
//
//   npm run build && node bench/run.mjs [--root <repo>] [--runs 10] [--warmup 2]
//                         [--scenario <name>] [--golden <dir>] [--json <file>]
//
// Inputs are frozen: the fixture home is generated from a fixed seed, and the
// bundled index under data/skill-index/ is read as committed. Each run spawns
// the CLI the way a user would and times the whole process.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const root = resolve(
  opt("root", join(dirname(fileURLToPath(import.meta.url)), "..")),
);
const runs = Number(opt("runs", 10));
const warmup = Number(opt("warmup", 2));
const only = opt("scenario", null);
const goldenDir = opt("golden", null);
const jsonOut = opt("json", null);

const SEED = 20261204;
const PROVIDERS = [".claude", ".codex", ".gemini", ".agents"];
const SKILLS_PER_PROVIDER = 150;
const WORDS =
  "audit batch cache deploy export format graph hook index join kernel lint merge notify parse query render sync trace verify".split(
    " ",
  );

/** mulberry32: a small deterministic PRNG, so the fixture never changes. */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function skillMd(rand, name, paragraphs) {
  const pick = () => WORDS[Math.floor(rand() * WORDS.length)];
  const sentence = () =>
    Array.from({ length: 12 }, pick)
      .join(" ")
      .replace(/^./, (c) => c.toUpperCase()) + ".";
  const body = Array.from(
    { length: paragraphs },
    (_, i) => `## Step ${i + 1}\n\n${sentence()} ${sentence()}\n`,
  ).join("\n");
  return [
    "---",
    `name: ${name}`,
    `description: Use when you need to ${pick()} and ${pick()} a ${pick()}. Don't use for ${pick()} work.`,
    `version: ${1 + Math.floor(rand() * 3)}.${Math.floor(rand() * 10)}.0`,
    "license: MIT",
    "---",
    `# ${name}`,
    "",
    body,
  ].join("\n");
}

function makeFixture(home) {
  rmSync(home, { recursive: true, force: true });
  const rand = prng(SEED);
  for (const provider of PROVIDERS) {
    for (let i = 0; i < SKILLS_PER_PROVIDER; i++) {
      // Every third skill shares its name across providers, so audit has
      // duplicate groups to find.
      const name =
        i % 3 === 0
          ? `shared-${WORDS[i % WORDS.length]}-${i}`
          : `${provider.slice(1)}-${WORDS[i % WORDS.length]}-${i}`;
      const dir = join(home, provider, "skills", name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "SKILL.md"), skillMd(rand, name, 6));
    }
  }
  const big = join(home, "eval-target", "bench-eval-skill");
  mkdirSync(join(big, "references"), { recursive: true });
  mkdirSync(join(big, "scripts"), { recursive: true });
  writeFileSync(join(big, "SKILL.md"), skillMd(rand, "bench-eval-skill", 60));
  for (let i = 0; i < 20; i++) {
    writeFileSync(
      join(big, "references", `ref-${i}.md`),
      skillMd(rand, `ref-${i}`, 40),
    );
    writeFileSync(
      join(big, "scripts", `tool_${i}.py`),
      `import sys\n\n\ndef main():\n    print("tool ${i}", sys.argv)\n\n\nif __name__ == "__main__":\n    main()\n`,
    );
  }
  mkdirSync(join(home, "proj"), { recursive: true });
}

function treeDigest(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : 1,
    )) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile())
        out.push(
          `${createHash("sha256").update(readFileSync(p)).digest("hex")}  ${relative(dir, p)}`,
        );
    }
  };
  try {
    statSync(dir);
    walk(dir);
  } catch {
    // nothing written
  }
  return out.join("\n") + "\n";
}

// The fixture path is fixed so that paths printed by the CLI are stable.
const home = join(tmpdir(), "asm-bench-home");
const stage = join(tmpdir(), "asm-bench-stage");
const evalTarget = join(home, "eval-target", "bench-eval-skill");
const SCENARIOS = {
  // The command most users run first: scan every provider and print it.
  list: ["list", "--json"],
  // Installed + bundled-index search, the main discovery path.
  search: ["search", "deploy", "--json"],
  // Duplicate detection across providers.
  audit: ["audit", "--json"],
  // Static evaluation of one larger skill (SKILL.md, 20 references, 20 scripts).
  eval: ["eval", evalTarget, "--json"],
  // Search of the bundled catalog only.
  "index-search": ["index", "search", "pdf", "--json"],
};

// Run from a staged copy so both sides of a comparison read the CLI and the
// index from the same local disk location.
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
for (const part of ["dist", "data", "package.json"])
  cpSync(join(root, part), join(stage, part), { recursive: true });
const entry = join(stage, "dist", "agent-skill-manager.js");

makeFixture(home);
const env = {
  PATH: process.env.PATH,
  HOME: home,
  USERPROFILE: home,
  ASM_CONFIG_DIR: join(home, ".config", "agent-skill-manager"),
  NO_COLOR: "1",
  CI: "true",
};
const once = (argv) => {
  const t0 = process.hrtime.bigint();
  const res = spawnSync(process.execPath, [entry, ...argv], {
    cwd: join(home, "proj"),
    env,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  return { ms: Number(process.hrtime.bigint() - t0) / 1e6, res };
};

const report = { root, node: process.version, runs, warmup, scenarios: {} };
for (const [name, argv] of Object.entries(SCENARIOS)) {
  if (only && only !== name) continue;
  if (goldenDir) {
    const { res } = once(argv);
    const dir = join(goldenDir, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "stdout"), res.stdout ?? "");
    writeFileSync(join(dir, "stderr"), res.stderr ?? "");
    writeFileSync(join(dir, "exit"), `${res.status}\n`);
    writeFileSync(join(dir, "written"), treeDigest(env.ASM_CONFIG_DIR));
    continue;
  }
  for (let i = 0; i < warmup; i++) once(argv);
  const times = [];
  for (let i = 0; i < runs; i++) {
    const { ms, res } = once(argv);
    if (res.status !== 0)
      throw new Error(`${name} exited ${res.status}: ${res.stderr}`);
    times.push(ms);
  }
  const sorted = [...times].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median =
    sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  report.scenarios[name] = {
    median,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    times,
  };
  console.log(
    `${name.padEnd(13)} median ${median.toFixed(1)} ms  min ${sorted[0].toFixed(1)}  max ${sorted[sorted.length - 1].toFixed(1)}  (n=${runs})`,
  );
}
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2) + "\n");
