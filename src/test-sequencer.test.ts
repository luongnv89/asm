/**
 * Guards the file order wired in vitest.config.ts (src/test-sequencer.ts): a
 * wrong order only costs time, but a dropped entry is a test file that never
 * runs.
 */
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { orderSlowFirst, SLOW_TEST_FILES } from "./test-sequencer";

const order = (paths: string[]) => orderSlowFirst(paths, (path) => path);

describe("slow-first test file order (src/test-sequencer.ts)", () => {
  it("lists only files that exist, so a rename cannot silently disable it", () => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    expect(SLOW_TEST_FILES.length).toBeGreaterThan(0);
    expect(SLOW_TEST_FILES.filter((path) => !existsSync(root + path))).toEqual(
      [],
    );
  });

  it("moves the listed files to the front, in the order they arrived", () => {
    expect(
      order([
        "src/config.test.ts",
        "src/updater.test.ts",
        "src/scanner.test.ts",
        "src/cli-sync-interrupt.test.ts",
        "src/installer.test.ts",
        "tests/e2e/cli.test.ts",
      ]),
    ).toEqual([
      "src/updater.test.ts",
      "src/cli-sync-interrupt.test.ts",
      "src/installer.test.ts",
      "src/config.test.ts",
      "src/scanner.test.ts",
      "tests/e2e/cli.test.ts",
    ]);
  });

  it("does not promote a path that only resembles a listed one", () => {
    const lookAlikes = [
      "src/uninstaller.test.ts",
      "src/installer-race.test.ts",
      "website-src/src/installer.test.ts",
      "/abs/repo/src/updater.test.ts",
      "src\\updater.test.ts",
      "installer.test.ts",
    ];
    expect(order([...lookAlikes, "src/installer.test.ts"])).toEqual([
      "src/installer.test.ts",
      ...lookAlikes,
    ]);
  });

  it("keeps every entry, duplicates included", () => {
    const input = [
      "src/a.test.ts",
      "src/updater.test.ts",
      "src/a.test.ts",
      "src/updater.test.ts",
      "src/b.test.ts",
    ];
    expect(order(input)).toEqual([
      "src/updater.test.ts",
      "src/updater.test.ts",
      "src/a.test.ts",
      "src/a.test.ts",
      "src/b.test.ts",
    ]);
  });

  it("keeps distinct specs that share a path", () => {
    const first = { path: "src/updater.test.ts", pool: "forks" };
    const second = { path: "src/updater.test.ts", pool: "typescript" };
    const other = { path: "src/a.test.ts", pool: "forks" };
    const out = orderSlowFirst([other, first, second], (spec) => spec.path);
    expect(out).toEqual([first, second, other]);
    expect(out[0]).toBe(first);
    expect(out[1]).toBe(second);
  });

  it("returns a list with no listed file unchanged", () => {
    const input = ["src/b.test.ts", "src/a.test.ts", "src/c.test.ts"];
    expect(order(input)).toEqual(input);
  });

  it("returns an empty list for an empty list", () => {
    expect(order([])).toEqual([]);
  });

  it("returns the whole list unchanged when every file is listed", () => {
    const reversed = [...SLOW_TEST_FILES].reverse();
    expect(order(reversed)).toEqual(reversed);
  });
});
