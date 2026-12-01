import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { readFileSync } from "fs";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";

const spawnSyncMock = vi.hoisted(() => vi.fn());
const readFileSyncSpy = vi.hoisted(() => vi.fn());

vi.mock("child_process", () => ({
  spawnSync: spawnSyncMock,
}));

vi.mock("fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs")>();
  readFileSyncSpy.mockImplementation(actual.readFileSync);
  return { ...actual, readFileSync: readFileSyncSpy };
});

const originalInjectedCommit = process.env.__ASM_COMMIT__;
const originalInjectedVersion = process.env.__ASM_VERSION__;
const repoPackageJson = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../package.json",
);

function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

describe("version utility", () => {
  beforeEach(() => {
    vi.resetModules();
    spawnSyncMock.mockReset();
    readFileSyncSpy.mockClear();
    delete process.env.__ASM_COMMIT__;
    delete process.env.__ASM_VERSION__;
  });

  afterEach(() => {
    restoreEnv("__ASM_COMMIT__", originalInjectedCommit);
    restoreEnv("__ASM_VERSION__", originalInjectedVersion);
  });

  test("source run reads the repo package.json version", async () => {
    const { version: pkgVersion } = JSON.parse(
      readFileSync(repoPackageJson, "utf-8"),
    );
    const version = await import("./version");

    expect(version.VERSION).toBe(pkgVersion);
  });

  test("an injected (bundled) version wins and no package.json is read (#883)", async () => {
    process.env.__ASM_VERSION__ = "9.8.7";
    const version = await import("./version");

    expect(version.VERSION).toBe("9.8.7");
    expect(readFileSyncSpy).not.toHaveBeenCalledWith(
      expect.stringMatching(/package\.json$/),
      expect.anything(),
    );
  });

  test("does not resolve git commit when imported", async () => {
    await import("./version");

    expect(spawnSyncMock).not.toHaveBeenCalled();
  });

  test("uses the injected commit without spawning git", async () => {
    process.env.__ASM_COMMIT__ = "bundled123";
    const version = await import("./version");

    expect(version.getCommitHash()).toBe("bundled123");
    expect(version.getVersionString()).toBe(`v${version.VERSION} (bundled123)`);
    expect(spawnSyncMock).not.toHaveBeenCalled();
  });

  test("resolves git lazily and memoizes the commit", async () => {
    spawnSyncMock.mockReturnValue({ stdout: "dev123\n", stderr: "" });
    const version = await import("./version");

    expect(spawnSyncMock).not.toHaveBeenCalled();
    expect(version.getCommitHash()).toBe("dev123");
    expect(version.getVersionString()).toBe(`v${version.VERSION} (dev123)`);
    expect(version.getCommitHash()).toBe("dev123");
    expect(spawnSyncMock).toHaveBeenCalledTimes(1);
  });

  test("uses unknown when git resolution fails", async () => {
    spawnSyncMock.mockImplementation(() => {
      throw new Error("git unavailable");
    });
    const version = await import("./version");

    expect(version.getVersionString()).toBe(`v${version.VERSION} (unknown)`);
    expect(spawnSyncMock).toHaveBeenCalledTimes(1);
  });
});
