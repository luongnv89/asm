// Property test for 3221a1c (#30): an npm-installed CLI must start with the
// node interpreter, not Bun. The packaged bin may run on hosts that have Node
// but no Bun, so every entry point and built bin target must keep the
// portable `#!/usr/bin/env node` shebang.
import { describe, expect, test } from "vitest";
import fc from "fast-check";
import { existsSync, readdirSync, readFileSync } from "fs";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

const SEED = 3221030;
const NUM_RUNS = 50;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REQUIRED_PREFIX = "#!/usr/bin/env node";

type EntryPoint = {
  label: string;
  path: string;
};

type ParsedShebang = {
  normalized: string;
  validNode: boolean;
  usesBun: boolean;
  interpreter: string | null;
};

function parseShebang(line: string): ParsedShebang {
  const normalized = line.replace(/\r$/, "");
  if (!normalized.startsWith("#!")) {
    return { normalized, validNode: false, usesBun: false, interpreter: null };
  }

  const command = normalized.slice(2).trimStart();
  const firstToken = command.split(/\s+/, 1)[0] ?? "";
  let interpreter: string | null = firstToken;

  if (firstToken === "/usr/bin/env") {
    const args = command.slice(firstToken.length).trimStart().split(/\s+/);
    interpreter = args.find((part) => part.length > 0 && part !== "-S") ?? null;
  }

  const interpreterName = interpreter?.split("/").pop() ?? null;
  return {
    normalized,
    validNode: normalized.startsWith(REQUIRED_PREFIX),
    usesBun: interpreterName === "bun",
    interpreter: interpreterName ?? null,
  };
}

function firstLine(path: string): string {
  return readFileSync(path, "utf8").split("\n", 1)[0] ?? "";
}

function packageBinTargets(): Array<[string, string]> {
  const packageJson = JSON.parse(
    readFileSync(join(ROOT, "package.json"), "utf8"),
  ) as { bin?: string | Record<string, string> };
  if (typeof packageJson.bin === "string") {
    return [["bin", packageJson.bin]];
  }
  return Object.entries(packageJson.bin ?? {});
}

function entryPoints(): EntryPoint[] {
  const entries: EntryPoint[] = [];
  const binDir = join(ROOT, "bin");
  for (const name of readdirSync(binDir)
    .filter((name) => name.endsWith(".ts"))
    .sort()) {
    entries.push({ label: `bin/${name}`, path: join(binDir, name) });
  }

  for (const [name, target] of packageBinTargets()) {
    const path = join(ROOT, target);
    if (existsSync(path)) {
      entries.push({ label: `package bin ${name}`, path });
    }
  }

  const dist = join(ROOT, "dist/agent-skill-manager.js");
  if (existsSync(dist)) {
    entries.push({ label: "dist/agent-skill-manager.js", path: dist });
  }
  return entries;
}

function expectNodeShebang(entry: EntryPoint): void {
  const parsed = parseShebang(firstLine(entry.path));
  expect(
    parsed.validNode,
    `${entry.label} first line must start with ${REQUIRED_PREFIX}`,
  ).toBe(true);
  expect(
    parsed.usesBun,
    `${entry.label} must not use the Bun interpreter`,
  ).toBe(false);
}

describe("npm CLI entry points use the node shebang (3221a1c, #30)", () => {
  test("bin/agent-skill-manager.ts explicitly starts with node", () => {
    expectNodeShebang({
      label: "bin/agent-skill-manager.ts",
      path: join(ROOT, "bin/agent-skill-manager.ts"),
    });
  });

  test("every bin source, package bin target, and existing dist entry uses node", () => {
    const entries = entryPoints();
    expect(entries.length).toBeGreaterThan(0);
    expect(
      entries.some((entry) => entry.label === "bin/agent-skill-manager.ts"),
    ).toBe(true);

    fc.assert(
      fc.property(fc.constantFrom(...entries), (entry) => {
        expectNodeShebang(entry);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  test("shebang parser accepts node with optional carriage return and rejects bun", () => {
    const nodeLine = fc
      .record({
        suffix: fc.constantFrom("", " ", " --experimental-strip-types"),
        carriageReturn: fc.boolean(),
      })
      .map(
        ({ suffix, carriageReturn }) =>
          `${REQUIRED_PREFIX}${suffix}${carriageReturn ? "\r" : ""}`,
      );
    const bunLine = fc.constantFrom(
      "#!/usr/bin/env bun",
      "#!/usr/bin/env bun\r",
      "#!/usr/bin/env -S bun run",
      "#!/opt/homebrew/bin/bun",
      "#!/usr/local/bin/bun",
    );

    fc.assert(
      fc.property(nodeLine, (line) => {
        const parsed = parseShebang(line);
        expect(parsed.validNode).toBe(true);
        expect(parsed.usesBun).toBe(false);
        expect(parsed.interpreter).toBe("node");
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );

    fc.assert(
      fc.property(bunLine, (line) => {
        const parsed = parseShebang(line);
        expect(parsed.validNode).toBe(false);
        expect(parsed.usesBun).toBe(true);
        expect(parsed.interpreter).toBe("bun");
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });
});
