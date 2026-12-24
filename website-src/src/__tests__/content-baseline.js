import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";

const BASELINE_FILE = join(
  dirname(fileURLToPath(import.meta.url)),
  "fixtures/content-baseline.json",
);

const ACCEPT_MODE = "accept-content";
const ACCEPT_HINT =
  `the rendered content differs from fixtures/content-baseline.json. ` +
  `If you meant every change below, record it with: ` +
  `npm run test:site -- --mode ${ACCEPT_MODE}`;

/**
 * Fails unless `rendered` equals what `file` records for `page`. Only a run
 * started with the accept mode records `rendered` instead, so no ordinary or
 * CI run can rewrite its own expectation.
 */
export function expectBaseline(page, rendered, file = BASELINE_FILE) {
  const baseline = JSON.parse(readFileSync(file, "utf8"));
  if (import.meta.env.MODE === ACCEPT_MODE) {
    baseline[page] = rendered;
    writeFileSync(file, `${JSON.stringify(baseline, null, 2)}\n`);
    return;
  }
  expect(rendered, ACCEPT_HINT).toEqual(baseline[page]);
}
