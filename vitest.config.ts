import { relative } from "path";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { orderSlowFirst } from "./src/test-sequencer.ts";

// vitest's own order, with the known-slow files moved to the front: see
// src/test-sequencer.ts. shard() is inherited.
class SlowFirstSequencer extends BaseSequencer {
  async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    return orderSlowFirst(await super.sort(files), (spec) =>
      relative(spec.project.config.root, spec.moduleId).replace(/\\/g, "/"),
    );
  }
}

export default defineConfig({
  test: {
    globals: false,
    include: [
      "src/**/*.test.{ts,tsx}",
      "tests/**/*.test.{ts,tsx}",
      // React site tests live beside the source under website-src/src
      "website-src/src/**/*.test.{js,jsx}",
    ],
    setupFiles: ["src/test-setup.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    sequence: { sequencer: SlowFirstSequencer },
    // Measurement only (#438) — no thresholds / CI fail gate. Include src/
    // product files so the first number is comparable to M3's target.
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/*.test.{ts,tsx}", "src/**/*.d.ts"],
      reporter: ["text", "text-summary"],
    },
  },
});
