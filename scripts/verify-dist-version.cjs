/**
 * prepack guard (#883): refuse to pack or publish a dist/ whose built CLI
 * reports a version other than package.json's.
 *
 * agent-skill-manager 2.24.0 shipped a dist/ built before the version bump, so
 * `asm --version` printed v2.23.0. npm runs `prepack` for both `npm pack` and
 * `npm publish` (after `prepublishOnly`'s build), before any tarball is
 * written, so a stale dist/ now stops the pack with both versions named.
 *
 * The check runs the built CLI's own `--version` (no network, HOME and
 * ASM_CONFIG_DIR pointed at a throwaway dir) rather than grepping the minified
 * bundle, so it verifies exactly what users will see.
 */
const { dirname, join, resolve } = require("node:path");
const { existsSync, mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { spawnSync } = require("node:child_process");

const ENTRY = "dist/agent-skill-manager.js";
const CLI_TIMEOUT_MS = 30_000;

/** Parse `asm v<version> (<commit>)` from the CLI's `--version` output. */
function parseVersionOutput(stdout) {
  const m = /^asm v(\S+) \(([^)\s]*)\)\s*$/m.exec(stdout);
  return m ? { version: m[1], commit: m[2] } : null;
}

/**
 * The stderr line that explains a crash. Node prints the throw site and its
 * source line before the error, so take the line after the `^` caret, else
 * the first line that starts with an error name (`TypeError: …`, `error: …`),
 * else the last non-empty line that is not Node's `Node.js vNN` trailer. The
 * name match is anchored: the echoed source line (`throw new Error(…)`, or a
 * whole minified bundle line) often contains "Error" mid-line.
 */
function crashDetail(stderr) {
  const lines = (stderr || "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  // Node's uncaught report puts the thrown value on the line after the caret,
  // whatever its name (`AsmFatal: …`, a thrown string, a DOMException).
  const caret = lines.findIndex((l) => /^\^+$/.test(l));
  if (caret >= 0 && lines[caret + 1]) return lines[caret + 1];
  return (
    lines.find((l) => /^\w*error\b/i.test(l)) ||
    lines.filter((l) => !/^Node\.js v\d/.test(l)).at(-1) ||
    ""
  );
}

/** Run the built CLI's `--version` in a sandbox; return its parsed output. */
function readBuiltVersion(root, { timeoutMs = CLI_TIMEOUT_MS } = {}) {
  const entry = join(root, ENTRY);
  if (!existsSync(entry)) {
    return { error: `${ENTRY} is missing` };
  }
  const sandbox = mkdtempSync(join(tmpdir(), "asm-prepack-"));
  try {
    const res = spawnSync(process.execPath, [entry, "--version"], {
      cwd: sandbox,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: timeoutMs,
      env: {
        ...process.env,
        HOME: sandbox,
        USERPROFILE: sandbox,
        ASM_CONFIG_DIR: join(sandbox, "config"),
      },
    });
    if (res.error || res.status !== 0) {
      const why = res.error
        ? res.error.message
        : `exit ${res.status}${res.signal ? `, ${res.signal}` : ""}`;
      const detail = crashDetail(res.stderr);
      return {
        error: `\`node ${ENTRY} --version\` failed (${why})${detail ? `: ${detail}` : ""}`,
      };
    }
    const parsed = parseVersionOutput(res.stdout || "");
    if (!parsed) {
      const first = (res.stdout || "").trim().split("\n")[0];
      return {
        error: `\`node ${ENTRY} --version\` printed no "asm v<version> (<commit>)" line (got: ${JSON.stringify(first)})`,
      };
    }
    return parsed;
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

/**
 * Compare the built CLI's version with package.json's. Returns
 * `{ ok, expected, actual?, commit?, message }`. `opts.timeoutMs` bounds the
 * CLI run (default CLI_TIMEOUT_MS).
 */
function verifyDistVersion(root, opts) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const expected = pkg.version;
  const built = readBuiltVersion(root, opts);
  if (built.error) {
    return {
      ok: false,
      expected,
      message: `prepack: cannot verify dist/ against package.json ${expected}: ${built.error}. Run "npm run build", then pack or publish again.`,
    };
  }
  if (built.version !== expected) {
    return {
      ok: false,
      expected,
      actual: built.version,
      commit: built.commit,
      message: `prepack: stale dist/ — the built CLI reports v${built.version} (${built.commit}) but package.json is ${expected}. Run "npm run build", then pack or publish again.`,
    };
  }
  return {
    ok: true,
    expected,
    actual: built.version,
    commit: built.commit,
    message: `prepack: dist/ reports v${built.version} (${built.commit}), matching package.json`,
  };
}

/**
 * The package root: npm sets npm_package_json for lifecycle scripts; a direct
 * `node scripts/verify-dist-version.cjs` falls back to this file's repo root.
 */
function packageRoot(env = process.env) {
  return env.npm_package_json
    ? dirname(env.npm_package_json)
    : resolve(__dirname, "..");
}

/** CLI entry. Writes to stderr only, so `npm pack --json` stdout stays JSON. */
function main(root = packageRoot()) {
  const result = verifyDistVersion(root);
  process.stderr.write(result.message + "\n");
  return result.ok ? 0 : 1;
}

module.exports = {
  ENTRY,
  CLI_TIMEOUT_MS,
  crashDetail,
  parseVersionOutput,
  readBuiltVersion,
  verifyDistVersion,
  packageRoot,
  main,
};

if (require.main === module) {
  process.exit(main());
}
