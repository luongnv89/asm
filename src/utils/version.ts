import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";
import { absolutePathEnv } from "./spawn";

const __dirname = dirname(fileURLToPath(import.meta.url));

// A build injects its own version (scripts/build.ts). Only source runs read
// package.json: from dist/, "../../package.json" leaves the package, so a
// bundled CLI could report a foreign package's version (#883). A source run
// also honours an ambient __ASM_VERSION__ env var; that is harmless, since
// bundled builds inline it as a literal via `define` and ignore the env.
const injectedVersion = process.env.__ASM_VERSION__;
let _version: string = injectedVersion || "0.0.0";
if (!injectedVersion) {
  try {
    const raw = readFileSync(resolve(__dirname, "../../package.json"), "utf-8");
    const pkg = JSON.parse(raw);
    _version = pkg.version;
  } catch {
    // No package.json two levels up — keep the fallback
  }
}

let _commit: string | undefined;

export const VERSION = _version;

export function getCommitHash(): string {
  if (_commit !== undefined) {
    return _commit;
  }

  const injectedCommit = process.env.__ASM_COMMIT__;
  if (injectedCommit !== undefined) {
    _commit = injectedCommit;
    return _commit;
  }

  _commit = "unknown";
  try {
    const result = spawnSync("git", ["rev-parse", "--short", "HEAD"], {
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 5000,
      env: absolutePathEnv(),
    });
    _commit = result.stdout?.trim() || _commit;
  } catch {
    // Not in a git repo or git not available
  }

  return _commit;
}

export function getVersionString(): string {
  return `v${VERSION} (${getCommitHash()})`;
}
