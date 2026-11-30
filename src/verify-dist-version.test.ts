import { describe, test, expect, beforeEach, afterEach } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join, resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import { spawnSync } from "child_process";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO, "scripts/verify-dist-version.cjs");

type Result = {
  ok: boolean;
  expected: string;
  actual?: string;
  commit?: string;
  message: string;
};

const guard = createRequire(import.meta.url)(SCRIPT) as {
  ENTRY: string;
  parseVersionOutput: (s: string) => { version: string; commit: string } | null;
  verifyDistVersion: (root: string, opts?: { timeoutMs?: number }) => Result;
  crashDetail: (stderr: string) => string;
  packageRoot: (env: Record<string, string | undefined>) => string;
};

let root: string;

/** A fixture package whose dist/ CLI runs `body` for `--version`. */
function writePackage(pkgVersion: string, cliBody?: string) {
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "asm-prepack-fixture",
      version: pkgVersion,
      files: ["dist/"],
      scripts: { prepack: `node ${JSON.stringify(SCRIPT)}` },
    }),
  );
  if (cliBody !== undefined) {
    mkdirSync(join(root, "dist"), { recursive: true });
    writeFileSync(join(root, guard.ENTRY), cliBody);
  }
}

const cliPrinting = (line: string) =>
  `#!/usr/bin/env node\nconsole.log(${JSON.stringify(line)});\n`;

function tarballs() {
  return readdirSync(root).filter((f) => f.endsWith(".tgz"));
}

/**
 * `npm pack` in the fixture. The fixture writes its own one-line `.npmrc`,
 * `ignore-scripts=true` (the repo's setting), and inherited npm_* vars (an `npx vitest` parent sets
 * npm_config_ignore_scripts) are dropped so only the fixture's config applies.
 */
function npmPack(...args: string[]) {
  writeFileSync(join(root, ".npmrc"), "ignore-scripts=true\n");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k)),
  );
  const argv = ["pack", "--no-update-notifier", "--pack-destination", root];
  return spawnSync("npm", [...argv, ...args], {
    cwd: root,
    env,
    encoding: "utf8",
    timeout: 60_000,
    shell: process.platform === "win32",
  });
}

const RUN_SCRIPTS = "--ignore-scripts=false";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "asm-verify-dist-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("parseVersionOutput", () => {
  test("reads version and commit from `asm --version`", () => {
    expect(guard.parseVersionOutput("asm v2.24.0 (10d9bac)\n")).toEqual({
      version: "2.24.0",
      commit: "10d9bac",
    });
  });

  test("ignores trailing shadowing notes on later lines", () => {
    expect(
      guard.parseVersionOutput("asm v1.2.3 (unknown)\n  path: /x/asm\n"),
    ).toEqual({ version: "1.2.3", commit: "unknown" });
  });

  test("returns null without an `asm v<version> (<commit>)` line", () => {
    expect(guard.parseVersionOutput("2.24.0\n")).toBeNull();
    expect(guard.parseVersionOutput("")).toBeNull();
  });
});

describe("verifyDistVersion", () => {
  test("passes when the built CLI reports package.json's version", () => {
    writePackage("2.24.0", cliPrinting("asm v2.24.0 (10d9bac)"));
    const r = guard.verifyDistVersion(root);
    expect(r.ok).toBe(true);
    expect(r.actual).toBe("2.24.0");
    expect(r.commit).toBe("10d9bac");
  });

  test("fails on a stale dist/, naming both versions (#883)", () => {
    writePackage("2.24.0", cliPrinting("asm v2.23.0 (6cb9272)"));
    const r = guard.verifyDistVersion(root);
    expect(r.ok).toBe(false);
    expect(r.actual).toBe("2.23.0");
    expect(r.message).toContain("v2.23.0 (6cb9272)");
    expect(r.message).toContain("package.json is 2.24.0");
    expect(r.message).toContain("npm run build");
  });

  test("fails when dist/ was never built", () => {
    writePackage("2.24.0");
    const r = guard.verifyDistVersion(root);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("dist/agent-skill-manager.js is missing");
    expect(r.message).toContain("2.24.0");
  });

  test("fails when the built CLI exits non-zero", () => {
    writePackage(
      "2.24.0",
      `console.error("boom: broken chunk"); process.exit(3);\n`,
    );
    const r = guard.verifyDistVersion(root);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("exit 3");
    expect(r.message).toContain("boom: broken chunk");
  });

  test("a crashing CLI reports its error line, not Node's throw site", () => {
    // Node prints `<file>:1`, the source line (which here contains "Error"
    // mid-line, as a minified bundle line would), a caret, then the error.
    writePackage(
      "2.24.0",
      `function f() { throw new TypeError("kaboom: bad chunk"); }\nf();\n`,
    );
    const r = guard.verifyDistVersion(root);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("exit 1");
    expect(r.message).toContain(": TypeError: kaboom: bad chunk");
    expect(r.message).not.toContain("agent-skill-manager.js:1");
    expect(r.message).not.toContain("throw new");
  });

  test("a crash with no error-named line reports the last stderr line", () => {
    expect(guard.crashDetail("first\n  second  \n\n")).toBe("second");
    expect(guard.crashDetail("")).toBe("");
    expect(
      guard.crashDetail(
        'file:///x/dist/agent-skill-manager.js:1\nthrow new F("disk full");\n      ^\n\nAsmFatal: disk full\n    at file:///x:1:7\n\nNode.js v24.21.0\n',
      ),
    ).toBe("AsmFatal: disk full");
    expect(
      guard.crashDetail(
        "node:internal/modules/run_main:107\n    triggerUncaughtException(\n    ^\nplain string\n(Use `node --trace-uncaught ...` to show where the exception was thrown)\n\nNode.js v24.21.0\n",
      ),
    ).toBe("plain string");
  });

  test("a CLI that hangs past the timeout fails with the spawn error", () => {
    writePackage("2.24.0", `setTimeout(() => {}, 60_000);\n`);
    const started = Date.now();
    const r = guard.verifyDistVersion(root, { timeoutMs: 300 });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("ETIMEDOUT");
    expect(r.message).toContain("npm run build");
  });

  test("fails when the built CLI prints no version line", () => {
    writePackage("2.24.0", cliPrinting("hello"));
    const r = guard.verifyDistVersion(root);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('got: "hello"');
  });

  test("runs the CLI with HOME, USERPROFILE and ASM_CONFIG_DIR in a throwaway dir", () => {
    writePackage(
      "2.24.0",
      `console.log("asm v2.24.0 (" + require("path").basename(process.env.HOME).slice(0, 12) + ")");\n` +
        `if (!process.env.ASM_CONFIG_DIR.startsWith(process.env.HOME)) process.exit(9);\n` +
        `if (process.env.USERPROFILE !== process.env.HOME) process.exit(8);\n`,
    );
    const r = guard.verifyDistVersion(root);
    expect(r.ok).toBe(true);
    expect(r.commit).toBe("asm-prepack-");
  });
});

describe("repo package.json wiring", () => {
  const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));

  test("prepack runs the guard", () => {
    expect(pkg.scripts.prepack).toBe("node scripts/verify-dist-version.cjs");
  });

  test("publishConfig re-enables scripts so plain `npm publish` runs prepack", () => {
    // The repo .npmrc sets ignore-scripts=true; npm publish flattens
    // publishConfig over its options before packing (lib/commands/publish.js),
    // so prepack still runs on a plain `npm publish`.
    expect(pkg.publishConfig?.["ignore-scripts"]).toBe(false);
  });
});

describe("packageRoot", () => {
  test("uses npm_package_json when npm runs the lifecycle script", () => {
    expect(
      guard.packageRoot({ npm_package_json: join(root, "package.json") }),
    ).toBe(root);
  });

  test("falls back to the repo root for a direct node run", () => {
    expect(guard.packageRoot({})).toBe(REPO);
  });
});

describe("npm pack runs the guard as prepack", () => {
  test("a stale dist/ fails the pack and writes no tarball", () => {
    writePackage("2.24.0", cliPrinting("asm v2.23.0 (6cb9272)"));
    const res = npmPack(RUN_SCRIPTS);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("v2.23.0 (6cb9272)");
    expect(res.stderr).toContain("package.json is 2.24.0");
    expect(tarballs()).toEqual([]);
  });

  test("a stale dist/ fails `npm pack --dry-run` too", () => {
    writePackage("2.24.0", cliPrinting("asm v2.23.0 (6cb9272)"));
    const res = npmPack("--dry-run", RUN_SCRIPTS);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("package.json is 2.24.0");
  });

  test("a matching dist/ packs, and --json stdout stays parseable", () => {
    writePackage("2.24.0", cliPrinting("asm v2.24.0 (10d9bac)"));
    const res = npmPack("--json", RUN_SCRIPTS);
    expect(res.status).toBe(0);
    // No stderr assertion: npm 9 defaults foreground-scripts to false and
    // hides a passing prepack's output. The stale cases prove the guard runs.
    const [entry] = JSON.parse(res.stdout) as Array<{ filename: string }>;
    expect(tarballs()).toEqual([entry.filename]);
  });

  test("the fixture's own .npmrc with ignore-scripts=true skips prepack without the flag", () => {
    // Why CI and docs/DEPLOYMENT.md pass --ignore-scripts=false: without it
    // npm skips prepack (and prepublishOnly), so a stale dist/ packs silently.
    writePackage("2.24.0", cliPrinting("asm v2.23.0 (6cb9272)"));
    const res = npmPack();
    expect(res.status).toBe(0);
    expect(res.stderr).not.toContain("prepack:");
    expect(tarballs()).toHaveLength(1);
  });
});
