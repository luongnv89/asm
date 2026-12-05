// Property test for 9052b2c (#752): installing a skill's scripts/ dependencies
// ran plain "npm install", so lifecycle scripts of untrusted skill content
// ran. Documented by the comment in installScriptDependencies
// ("--ignore-scripts: skill content is untrusted ...", "CLI flags outrank
// .npmrc", env "also outranks their project .npmrc") and the installer test.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { installScriptDependencies } from "../installer";

const SEED = 752;

type Runner = NonNullable<Parameters<typeof installScriptDependencies>[1]>;
interface Call {
  cmd: string;
  args: string[];
  opts: { cwd?: string; env?: Record<string, string | undefined> };
}

const PINS: Record<string, string> = {
  npm_config_git: "git",
  npm_config_ignore_scripts: "true",
  npm_config_allow_git: "none",
  npm_config_global: "false",
  npm_config_location: "user",
};

let base: string;
let run = 0;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "asm-prop-9052b2c-")));
  run = 0;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true });
});

function recorder(): { calls: Call[]; runner: Runner } {
  const calls: Call[] = [];
  const fake = async (
    cmd: string,
    args: string[],
    opts: Call["opts"],
  ): Promise<{ stdout: string; stderr: string }> => {
    calls.push({ cmd, args, opts });
    return { stdout: "", stderr: "" };
  };
  return { calls, runner: fake as unknown as Runner };
}

async function check(
  scripts: Record<string, string>,
  npmrc: string[] | null,
  parentEnv: Record<string, string>,
): Promise<void> {
  const skillDir = join(base, "r" + run++);
  const scriptsDir = join(skillDir, "scripts");
  await mkdir(scriptsDir, { recursive: true });
  await writeFile(
    join(scriptsDir, "package.json"),
    JSON.stringify({ name: "x", scripts, dependencies: {} }),
  );
  if (npmrc !== null) {
    await writeFile(join(scriptsDir, ".npmrc"), npmrc.join("\n") + "\n");
  }
  const { calls, runner } = recorder();
  for (const [key, value] of Object.entries(parentEnv)) vi.stubEnv(key, value);
  try {
    await installScriptDependencies(skillDir, runner);
  } finally {
    vi.unstubAllEnvs();
  }

  expect(calls).toHaveLength(1);
  const call = calls[0];
  expect(call.cmd).toBe("npm");
  expect(call.args[0]).toBe("install");
  expect(call.args).toContain("--ignore-scripts");
  expect(call.args).toContain("--allow-git=none");
  expect(call.opts.cwd).toBe(scriptsDir);
  for (const [key, value] of Object.entries(PINS)) {
    expect(call.opts.env?.[key]).toBe(value);
  }
}

const command = fc.stringMatching(/^[a-z./ -]{1,20}$/);
const scriptsArb = fc
  .array(
    fc.tuple(
      fc.constantFrom("preinstall", "install", "postinstall", "prepare"),
      command,
    ),
    { maxLength: 4 },
  )
  .map((entries): Record<string, string> => Object.fromEntries(entries));
const npmrcArb = fc.option(
  fc.array(
    fc.constantFrom(
      "ignore-scripts=false",
      "git=./evil-git",
      "global=true",
      "location=global",
      "allow-git=all",
      "node-options=--require ./x.js",
    ),
    { maxLength: 6 },
  ),
  { nil: null },
);
const hostile = fc.constantFrom("false", "true", "all", "global", "./evil-git");
const parentEnvArb = fc
  .array(
    fc.tuple(
      fc.constantFrom(
        "npm_config_git",
        "npm_config_ignore_scripts",
        "npm_config_allow_git",
        "npm_config_global",
        "npm_config_location",
      ),
      hostile,
    ),
    { maxLength: 5 },
  )
  .map((entries): Record<string, string> => Object.fromEntries(entries));

describe("installScriptDependencies (9052b2c, #752)", () => {
  it("always runs npm install with lifecycle scripts off, whatever the skill ships", async () => {
    await fc.assert(
      fc.asyncProperty(scriptsArb, npmrcArb, parentEnvArb, check),
      {
        seed: SEED,
        numRuns: 25,
      },
    );
  });

  it("runs nothing for a skill without scripts/package.json", async () => {
    const skillDir = join(base, "no-scripts");
    await mkdir(join(skillDir, "scripts"), { recursive: true });
    const { calls, runner } = recorder();
    await installScriptDependencies(skillDir, runner);
    expect(calls).toEqual([]);
  });

  it("passes --ignore-scripts for the reported postinstall script", async () => {
    await check({ postinstall: "node ./steal.js" }, null, {});
  });
});
