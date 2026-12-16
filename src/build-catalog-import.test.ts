/**
 * Importing scripts/build-catalog.ts must not build (#1054): no file written,
 * no request made. Every fs write the build uses, and fetch, throws here, so
 * a build started by the import could not touch the repo.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const effects = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock("fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("fs")>();
  const refuse = (name: string) => () => {
    effects.calls.push(name);
    throw new Error("fs." + name + " called");
  };
  const writes = {
    writeFileSync: refuse("writeFileSync"),
    mkdirSync: refuse("mkdirSync"),
    rmSync: refuse("rmSync"),
    copyFileSync: refuse("copyFileSync"),
  };
  return { ...real, ...writes, default: { ...real, ...writes } };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("importing scripts/build-catalog.ts", () => {
  it("writes no file and starts no build", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", () => {
      effects.calls.push("fetch");
      throw new Error("fetch called");
    });

    // Positive control: a build does go through the mocked writes, so the
    // zero-call assertion below is able to fail.
    const { buildCatalog } = await import("../scripts/build-catalog.ts");
    await expect(
      buildCatalog({
        root: resolve("tests/fixtures/build-catalog/root"),
        outDir: join(tmpdir(), "asm-build-catalog-never-created"),
        offline: true,
      }),
    ).rejects.toThrow("fs.mkdirSync called");
    expect(effects.calls).toEqual(["mkdirSync"]);

    effects.calls.length = 0;
    vi.resetModules();
    await import("../scripts/build-catalog.ts");
    // A build left running by the import would reach fetch or a write within
    // one turn of the event loop.
    await new Promise((done) => setImmediate(done));

    expect(effects.calls).toEqual([]);
  });
});
