import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";

const fspMocks = vi.hoisted(() => ({
  renameOverride: null as
    | null
    | ((
        realRename: typeof import("fs/promises").rename,
        ...args: Parameters<typeof import("fs/promises").rename>
      ) => Promise<void>),
}));
vi.mock("fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs/promises")>();
  return {
    ...actual,
    rename: (...args: Parameters<typeof actual.rename>) =>
      fspMocks.renameOverride
        ? fspMocks.renameOverride(actual.rename, ...args)
        : actual.rename(...args),
  };
});

import { mkdtemp, writeFile, rm, readFile, readdir } from "fs/promises";
import { execSync } from "child_process";
import { join } from "path";
import { tmpdir } from "os";
import {
  readLock,
  readLockReadOnly,
  writeLockEntry,
  removeLockEntry,
  removeLockEntryIf,
  setLockEntryProvider,
  getCommitHash,
} from "./lock";

// Mock config to use a temp directory for the lock file. `vi.mock` is hoisted
// above top-level `let`s, so share the mutable lockPath through `vi.hoisted`.
const mockState = vi.hoisted(() => ({ lockPath: "" }));
vi.mock("../config", () => ({
  getLockPath: () => mockState.lockPath,
}));

let tempDir: string;

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "lock-test-"));
  mockState.lockPath = join(tempDir, ".skill-lock.json");
  fspMocks.renameOverride = null;
});

afterEach(async () => {
  fspMocks.renameOverride = null;
  await rm(tempDir, { recursive: true, force: true });
});

// ─── readLock tests ──────────────────────────────────────────────────────────

describe("readLock", () => {
  test("returns empty lock when file does not exist", async () => {
    const lock = await readLock();
    expect(lock.version).toBe(1);
    expect(lock.skills).toEqual({});
  });

  test("reads valid lock file", async () => {
    const data = {
      version: 1,
      skills: {
        "my-skill": {
          source: "github:owner/repo",
          commitHash: "abc123",
          ref: "main",
          installedAt: "2026-03-20T12:00:00Z",
          provider: "claude",
        },
      },
    };
    await writeFile(mockState.lockPath, JSON.stringify(data), "utf-8");
    const lock = await readLock();
    expect(lock.version).toBe(1);
    expect(lock.skills["my-skill"].source).toBe("github:owner/repo");
    expect(lock.skills["my-skill"].commitHash).toBe("abc123");
  });

  test("handles corrupted JSON by returning empty lock", async () => {
    await writeFile(mockState.lockPath, "not-valid-json{{{", "utf-8");
    const lock = await readLock();
    expect(lock.version).toBe(1);
    expect(lock.skills).toEqual({});
  });

  test("handles invalid schema (missing version) by returning empty lock", async () => {
    await writeFile(
      mockState.lockPath,
      JSON.stringify({ skills: {} }),
      "utf-8",
    );
    const lock = await readLock();
    expect(lock.version).toBe(1);
    expect(lock.skills).toEqual({});
  });

  test("handles invalid schema (skills not object) by returning empty lock", async () => {
    await writeFile(
      mockState.lockPath,
      JSON.stringify({ version: 1, skills: "bad" }),
      "utf-8",
    );
    const lock = await readLock();
    expect(lock.version).toBe(1);
    expect(lock.skills).toEqual({});
  });

  test("handles invalid schema (skills is null) by returning empty lock", async () => {
    await writeFile(
      mockState.lockPath,
      JSON.stringify({ version: 1, skills: null }),
      "utf-8",
    );
    const lock = await readLock();
    expect(lock.version).toBe(1);
    expect(lock.skills).toEqual({});
  });
});

describe("readLockReadOnly (#975 M2)", () => {
  test("reads a valid lock like readLock", async () => {
    const data = {
      version: 1,
      skills: {
        s: {
          source: "github:o/r",
          commitHash: "abc",
          ref: "main",
          installedAt: "2026-03-20T12:00:00Z",
          provider: "claude",
        },
      },
    };
    await writeFile(mockState.lockPath, JSON.stringify(data), "utf-8");
    expect(await readLockReadOnly()).toEqual(data);
    await rm(mockState.lockPath);
    expect(await readLockReadOnly()).toEqual({ version: 1, skills: {} });
  });

  test("reads a corrupt lock as empty and writes nothing, keeping the backup", async () => {
    await writeFile(mockState.lockPath, "not-valid-json{{{", "utf-8");
    await writeFile(`${mockState.lockPath}.bak`, "earlier backup", "utf-8");
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await readLockReadOnly()).toEqual({ version: 1, skills: {} });
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("left unchanged"),
      );
    } finally {
      warn.mockRestore();
    }
    expect(await readFile(`${mockState.lockPath}.bak`, "utf-8")).toBe(
      "earlier backup",
    );
    expect(await readFile(mockState.lockPath, "utf-8")).toBe(
      "not-valid-json{{{",
    );
    expect((await readdir(tempDir)).sort()).toEqual([
      ".skill-lock.json",
      ".skill-lock.json.bak",
    ]);
  });
});

// ─── writeLockEntry tests ────────────────────────────────────────────────────

describe("writeLockEntry", () => {
  test("creates lock file and writes entry when file does not exist", async () => {
    await writeLockEntry("test-skill", {
      source: "github:alice/test-skill",
      commitHash: "def456",
      ref: "main",
      installedAt: "2026-03-20T12:00:00Z",
      provider: "claude",
    });

    const raw = await readFile(mockState.lockPath, "utf-8");
    const lock = JSON.parse(raw);
    expect(lock.version).toBe(1);
    expect(lock.skills["test-skill"].source).toBe("github:alice/test-skill");
    expect(lock.skills["test-skill"].commitHash).toBe("def456");
  });

  test("adds entry to existing lock file", async () => {
    const initial = {
      version: 1,
      skills: {
        existing: {
          source: "github:bob/existing",
          commitHash: "111",
          ref: "main",
          installedAt: "2026-03-19T10:00:00Z",
          provider: "claude",
        },
      },
    };
    await writeFile(mockState.lockPath, JSON.stringify(initial), "utf-8");

    await writeLockEntry("new-skill", {
      source: "github:alice/new-skill",
      commitHash: "222",
      ref: "v1.0",
      installedAt: "2026-03-20T12:00:00Z",
      provider: "codex",
    });

    const raw = await readFile(mockState.lockPath, "utf-8");
    const lock = JSON.parse(raw);
    expect(Object.keys(lock.skills)).toHaveLength(2);
    expect(lock.skills["existing"].commitHash).toBe("111");
    expect(lock.skills["new-skill"].commitHash).toBe("222");
  });

  test("updates existing entry", async () => {
    await writeLockEntry("my-skill", {
      source: "github:owner/repo",
      commitHash: "old-hash",
      ref: "main",
      installedAt: "2026-03-19T00:00:00Z",
      provider: "claude",
    });

    await writeLockEntry("my-skill", {
      source: "github:owner/repo",
      commitHash: "new-hash",
      ref: "v2.0",
      installedAt: "2026-03-20T12:00:00Z",
      provider: "claude",
    });

    const lock = await readLock();
    expect(lock.skills["my-skill"].commitHash).toBe("new-hash");
    expect(lock.skills["my-skill"].ref).toBe("v2.0");
  });

  test("preserves the previous lock file when atomic rename fails", async () => {
    const original =
      JSON.stringify(
        {
          version: 1,
          skills: {
            existing: {
              source: "github:bob/existing",
              commitHash: "111",
              ref: "main",
              installedAt: "2026-03-19T10:00:00Z",
              provider: "claude",
            },
          },
        },
        null,
        2,
      ) + "\n";
    await writeFile(mockState.lockPath, original, "utf-8");

    fspMocks.renameOverride = async (_realRename, _from, to) => {
      if (to === mockState.lockPath) {
        throw new Error("rename boom");
      }
    };

    await expect(
      writeLockEntry("new-skill", {
        source: "github:alice/new-skill",
        commitHash: "222",
        ref: "v1.0",
        installedAt: "2026-03-20T12:00:00Z",
        provider: "codex",
      }),
    ).rejects.toThrow("rename boom");

    await expect(readFile(mockState.lockPath, "utf-8")).resolves.toBe(original);
    await expect(readdir(tempDir)).resolves.toEqual([".skill-lock.json"]);
  });

  test("serializes overlapping mutations and keeps queued writes recoverable", async () => {
    const firstRenameStarted = deferred<void>();
    const releaseFirstRename = deferred<void>();
    let blockedFirstRename = false;

    fspMocks.renameOverride = async (realRename, from, to) => {
      if (to === mockState.lockPath && !blockedFirstRename) {
        blockedFirstRename = true;
        firstRenameStarted.resolve();
        await releaseFirstRename.promise;
      }
      await realRename(from, to);
    };

    const firstWrite = writeLockEntry("skill-a", {
      source: "github:owner/a",
      commitHash: "aaa",
      ref: "main",
      installedAt: "2026-03-20T12:00:00Z",
      provider: "claude",
    });
    await firstRenameStarted.promise;

    const secondWrite = writeLockEntry("skill-b", {
      source: "github:owner/b",
      commitHash: "bbb",
      ref: "main",
      installedAt: "2026-03-20T12:00:00Z",
      provider: "codex",
    });

    releaseFirstRename.resolve();
    await Promise.all([firstWrite, secondWrite]);

    fspMocks.renameOverride = async (_realRename, _from, to) => {
      if (to === mockState.lockPath) {
        throw new Error("rename boom");
      }
    };
    await expect(
      writeLockEntry("broken", {
        source: "github:owner/broken",
        commitHash: "ccc",
        ref: "main",
        installedAt: "2026-03-20T12:00:00Z",
        provider: "claude",
      }),
    ).rejects.toThrow("rename boom");

    fspMocks.renameOverride = null;
    await writeLockEntry("skill-c", {
      source: "github:owner/c",
      commitHash: "ddd",
      ref: "main",
      installedAt: "2026-03-20T12:00:00Z",
      provider: "claude",
    });

    const lock = await readLock();
    expect(Object.keys(lock.skills).sort()).toEqual([
      "skill-a",
      "skill-b",
      "skill-c",
    ]);
    expect(lock.skills["skill-a"].commitHash).toBe("aaa");
    expect(lock.skills["skill-b"].commitHash).toBe("bbb");
    expect(lock.skills["skill-c"].commitHash).toBe("ddd");
  });
});

// ─── removeLockEntry tests ───────────────────────────────────────────────────

describe("removeLockEntry", () => {
  test("removes existing entry", async () => {
    const data = {
      version: 1,
      skills: {
        "skill-a": {
          source: "github:owner/a",
          commitHash: "aaa",
          ref: "main",
          installedAt: "2026-03-20T12:00:00Z",
          provider: "claude",
        },
        "skill-b": {
          source: "github:owner/b",
          commitHash: "bbb",
          ref: "main",
          installedAt: "2026-03-20T12:00:00Z",
          provider: "claude",
        },
      },
    };
    await writeFile(mockState.lockPath, JSON.stringify(data), "utf-8");

    await removeLockEntry("skill-a");

    const lock = await readLock();
    expect(lock.skills["skill-a"]).toBeUndefined();
    expect(lock.skills["skill-b"]).toBeDefined();
  });

  test("no-op when entry does not exist", async () => {
    const data = {
      version: 1,
      skills: {
        "skill-a": {
          source: "github:owner/a",
          commitHash: "aaa",
          ref: "main",
          installedAt: "2026-03-20T12:00:00Z",
          provider: "claude",
        },
      },
    };
    await writeFile(mockState.lockPath, JSON.stringify(data), "utf-8");

    await removeLockEntry("nonexistent");

    const lock = await readLock();
    expect(Object.keys(lock.skills)).toHaveLength(1);
    expect(lock.skills["skill-a"]).toBeDefined();
  });

  test("no-op when lock file does not exist", async () => {
    // Should not throw
    await removeLockEntry("anything");
  });
});

// ─── removeLockEntryIf tests ─────────────────────────────────────────────────

describe("removeLockEntryIf", () => {
  const entry = (installedAt: string) => ({
    source: "github:owner/a",
    commitHash: "aaa",
    ref: "main",
    installedAt,
    provider: "claude",
  });

  test("removes the entry when the check, given the entry as it is now, agrees", async () => {
    await writeFile(
      mockState.lockPath,
      JSON.stringify({
        version: 1,
        skills: { a: entry("t1"), b: entry("t1") },
      }),
      "utf-8",
    );
    const seen: string[] = [];
    const removed = await removeLockEntryIf("a", async (e) => {
      seen.push(e.installedAt);
      return true;
    });
    expect(removed).toBe(true);
    expect(seen).toEqual(["t1"]);
    const lock = await readLock();
    expect(lock.skills.a).toBeUndefined();
    expect(lock.skills.b).toBeDefined();
  });

  test("keeps the entry, and the file byte-identical, when the check disagrees", async () => {
    const raw = JSON.stringify({ version: 1, skills: { a: entry("t2") } });
    await writeFile(mockState.lockPath, raw, "utf-8");
    const removed = await removeLockEntryIf("a", (e) => e.installedAt === "t1");
    expect(removed).toBe(false);
    expect(await readFile(mockState.lockPath, "utf-8")).toBe(raw);
  });

  test("a missing or inherited name is never removed and the check never runs", async () => {
    await writeFile(
      mockState.lockPath,
      JSON.stringify({ version: 1, skills: { a: entry("t1") } }),
      "utf-8",
    );
    const check = vi.fn(() => true);
    expect(await removeLockEntryIf("missing", check)).toBe(false);
    expect(await removeLockEntryIf("constructor", check)).toBe(false);
    expect(check).not.toHaveBeenCalled();
    expect((await readLock()).skills.a).toBeDefined();
  });
});

// ─── setLockEntryProvider tests ──────────────────────────────────────────────

describe("setLockEntryProvider", () => {
  test("updates provider while preserving all other fields", async () => {
    const data = {
      version: 1,
      skills: {
        "my-skill": {
          source: "github:owner/repo",
          commitHash: "abc123",
          ref: "v1.0",
          installedAt: "2026-05-10T12:00:00Z",
          provider: "claude",
          sourceType: "github" as const,
        },
      },
    };
    await writeFile(mockState.lockPath, JSON.stringify(data), "utf-8");

    await setLockEntryProvider("my-skill", "codex");

    const lock = await readLock();
    expect(lock.skills["my-skill"].provider).toBe("codex");
    expect(lock.skills["my-skill"].source).toBe("github:owner/repo");
    expect(lock.skills["my-skill"].commitHash).toBe("abc123");
    expect(lock.skills["my-skill"].ref).toBe("v1.0");
    expect(lock.skills["my-skill"].installedAt).toBe("2026-05-10T12:00:00Z");
    expect(lock.skills["my-skill"].sourceType).toBe("github");
  });

  test("no-op when entry does not exist", async () => {
    const data = {
      version: 1,
      skills: {
        "skill-a": {
          source: "github:owner/a",
          commitHash: "aaa",
          ref: "main",
          installedAt: "2026-05-10T12:00:00Z",
          provider: "claude",
        },
      },
    };
    await writeFile(mockState.lockPath, JSON.stringify(data), "utf-8");

    await setLockEntryProvider("nonexistent", "codex");

    const lock = await readLock();
    expect(Object.keys(lock.skills)).toHaveLength(1);
    expect(lock.skills["skill-a"].provider).toBe("claude");
  });

  test("no-op when lock file does not exist", async () => {
    // Should not throw and should not create the lock file
    await setLockEntryProvider("anything", "codex");
    const lock = await readLock();
    expect(lock.skills).toEqual({});
  });

  test("no-op when provider already matches", async () => {
    const data = {
      version: 1,
      skills: {
        "skill-a": {
          source: "github:owner/a",
          commitHash: "aaa",
          ref: "main",
          installedAt: "2026-05-10T12:00:00Z",
          provider: "claude",
        },
      },
    };
    await writeFile(mockState.lockPath, JSON.stringify(data), "utf-8");
    // Capture the on-disk bytes — no write should occur on a no-op match
    const before = await readFile(mockState.lockPath, "utf-8");

    await setLockEntryProvider("skill-a", "claude");

    const after = await readFile(mockState.lockPath, "utf-8");
    expect(after).toBe(before);
  });

  test("updates targetDir alongside provider when supplied", async () => {
    const data = {
      version: 1,
      skills: {
        "my-skill": {
          source: "github:owner/repo",
          commitHash: "abc123",
          ref: "v1.0",
          installedAt: "2026-05-10T12:00:00Z",
          provider: "claude",
          targetDir: "/home/user/.claude/skills/my-skill",
          sourceType: "github" as const,
        },
      },
    };
    await writeFile(mockState.lockPath, JSON.stringify(data), "utf-8");

    await setLockEntryProvider(
      "my-skill",
      "codex",
      "/home/user/.codex/skills/my-skill",
    );

    const lock = await readLock();
    expect(lock.skills["my-skill"].provider).toBe("codex");
    expect(lock.skills["my-skill"].targetDir).toBe(
      "/home/user/.codex/skills/my-skill",
    );
    expect(lock.skills["my-skill"].source).toBe("github:owner/repo");
  });

  test("updates scope alongside provider and targetDir when supplied", async () => {
    const data = {
      version: 1,
      skills: {
        "my-skill": {
          source: "github:owner/repo",
          commitHash: "abc123",
          ref: "v1.0",
          installedAt: "2026-05-10T12:00:00Z",
          provider: "claude",
          scope: "global" as const,
          targetDir: "/home/user/.claude/skills/my-skill",
          sourceType: "github" as const,
        },
      },
    };
    await writeFile(mockState.lockPath, JSON.stringify(data), "utf-8");

    await setLockEntryProvider(
      "my-skill",
      "codex",
      "/work/proj/.codex/skills/my-skill",
      "project",
    );

    const lock = await readLock();
    expect(lock.skills["my-skill"].provider).toBe("codex");
    expect(lock.skills["my-skill"].scope).toBe("project");
    expect(lock.skills["my-skill"].targetDir).toBe(
      "/work/proj/.codex/skills/my-skill",
    );
    expect(lock.skills["my-skill"].source).toBe("github:owner/repo");
  });
});

// ─── corruption recovery tests ───────────────────────────────────────────────

describe("corruption recovery", () => {
  test("creates backup of corrupted file", async () => {
    await writeFile(mockState.lockPath, "corrupted{{{data", "utf-8");
    await readLock();

    const backupContent = await readFile(mockState.lockPath + ".bak", "utf-8");
    expect(backupContent).toBe("corrupted{{{data");
  });

  test("write after corruption recovery works", async () => {
    await writeFile(mockState.lockPath, "corrupted", "utf-8");
    await readLock(); // triggers recovery

    await writeLockEntry("fresh-skill", {
      source: "github:owner/fresh",
      commitHash: "fff",
      ref: "main",
      installedAt: "2026-03-20T12:00:00Z",
      provider: "claude",
    });

    const lock = await readLock();
    expect(lock.skills["fresh-skill"].commitHash).toBe("fff");
  });
});

// ─── getCommitHash tests ─────────────────────────────────────────────────────

describe("getCommitHash", () => {
  let gitDir: string;

  beforeEach(async () => {
    gitDir = await mkdtemp(join(tmpdir(), "git-hash-test-"));
  });

  afterEach(async () => {
    await rm(gitDir, { recursive: true, force: true });
  });

  test("returns commit hash from a valid git repo", async () => {
    execSync(
      "git init && git config user.email 'test@test.com' && git config user.name 'Test' && git commit --allow-empty -m 'init'",
      { cwd: gitDir, stdio: "pipe" },
    );
    const hash = await getCommitHash(gitDir);
    expect(hash).not.toBeNull();
    expect(hash!.length).toBe(40);
    expect(hash).toMatch(/^[0-9a-f]{40}$/);
  });

  test("returns null for a non-git directory", async () => {
    const hash = await getCommitHash(gitDir);
    expect(hash).toBeNull();
  });

  test("returns null for a nonexistent directory", async () => {
    const hash = await getCommitHash(join(gitDir, "does-not-exist"));
    expect(hash).toBeNull();
  });
});
