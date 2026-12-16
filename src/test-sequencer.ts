/**
 * The order vitest starts test files in (wired in vitest.config.ts).
 *
 * vitest starts the files it measured as slowest first, from the durations it
 * cached on the last run. When any file has no cached result (CI, a fresh
 * clone, a new test file) it orders by byte size instead, so a small file that
 * runs for a long time starts last and the whole run waits on it. Starting the
 * files below first keeps the run as long as its slowest file either way.
 *
 * Refresh the list from the profile command in docs/AGENT_ENVIRONMENT.md.
 */

/** Paths from the repo root, with forward slashes. */
export const SLOW_TEST_FILES: readonly string[] = [
  "src/cli-sync-interrupt.test.ts",
  "src/updater.test.ts",
  "src/cli-sync.test.ts",
  "src/cli-update.test.ts",
  "src/installer.test.ts",
  "src/updater-core.test.ts",
];

/**
 * `specs` with the slow files moved to the front. Both groups keep the order
 * they arrived in, and every entry is kept: a path matches only when it equals
 * a listed one, so `src/uninstaller.test.ts` is not `src/installer.test.ts`.
 */
export function orderSlowFirst<T>(
  specs: readonly T[],
  pathOf: (spec: T) => string,
): T[] {
  const isSlow = (spec: T) => SLOW_TEST_FILES.includes(pathOf(spec));
  return [...specs.filter(isSlow), ...specs.filter((spec) => !isSlow(spec))];
}
