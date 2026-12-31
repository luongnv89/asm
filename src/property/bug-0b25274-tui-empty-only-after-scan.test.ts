// Property test for 0b25274 (#459, #460): the TUI showed "(no skills found)"
// before the first scan had finished, and a rejected scan was an unhandled
// rejection with no message. Documented by the commit message and the scan
// tests in src/index.test.tsx: "(no skills found)" appears only after a scan
// completed with zero skills; a spinner shows during the first scan; a
// rejected scan renders a "Scan failed" panel naming the failure.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { render } from "ink-testing-library";
import type { AppConfig, AuditReport, SkillInfo } from "../utils/types";

const SEED = 459;

// The App container's domain modules, stubbed as in src/index.test.tsx:
// vi.mock factories are hoisted, so what they close over lives in vi.hoisted.
const mocks = vi.hoisted(() => {
  const EMPTY_AUDIT: AuditReport = {
    scannedAt: "2026-08-19T00:00:00.000Z",
    totalSkills: 0,
    duplicateGroups: [],
    totalDuplicateInstances: 0,
  };
  const CONFIG: AppConfig = {
    version: 1,
    providers: [
      {
        name: "claude",
        label: "Claude",
        global: "/g/claude",
        project: "/p/claude",
        enabled: true,
      },
    ],
    customPaths: [],
    preferences: { defaultScope: "both", defaultSort: "name" },
  };
  return {
    CONFIG,
    scanAllSkills: vi.fn(async (): Promise<SkillInfo[]> => []),
    searchSkills: vi.fn((skills: SkillInfo[]) => skills),
    sortSkills: vi.fn((skills: SkillInfo[]) => skills),
    detectDuplicates: vi.fn(() => EMPTY_AUDIT),
  };
});

vi.mock("../scanner", () => ({
  scanAllSkills: mocks.scanAllSkills,
  searchSkills: mocks.searchSkills,
  sortSkills: mocks.sortSkills,
  countFiles: vi.fn(async () => 1),
}));
vi.mock("../auditor", () => ({ detectDuplicates: mocks.detectDuplicates }));
vi.mock("../config", () => ({
  loadConfig: vi.fn(async () => mocks.CONFIG),
  saveConfig: vi.fn(async () => {}),
  getConfigPath: vi.fn(() => "/tmp/config.json"),
  resolveProviderPath: (p: string) => p,
}));
vi.mock("../uninstaller", () => ({
  buildFullRemovalPlan: vi.fn(() => ({
    directories: [],
    ruleFiles: [],
    agentsBlocks: [],
  })),
  buildRemovalPlan: vi.fn(() => ({
    directories: [],
    ruleFiles: [],
    agentsBlocks: [],
  })),
  executeRemoval: vi.fn(async () => {}),
  getExistingTargets: vi.fn(async () => []),
}));
vi.mock("../library", () => ({
  listLibrarySkills: vi.fn(async () => []),
  activateLibrarySkill: vi.fn(async () => {}),
}));
vi.mock("../ghost-skills", () => ({
  buildGhostSkills: vi.fn(async (): Promise<SkillInfo[]> => []),
}));

// Import App after the mocks are in place.
const { App } = await import("../index");

function makeSkill(name: string): SkillInfo {
  return {
    name,
    version: "1.0.0",
    description: "A skill.",
    creator: "tester",
    license: "MIT",
    compatibility: "",
    allowedTools: [],
    dirName: name,
    path: "/tmp/" + name,
    originalPath: "/tmp/" + name,
    location: "global",
    scope: "global",
    provider: "claude",
    providerLabel: "Claude",
    isSymlink: false,
    symlinkTarget: null,
    realPath: "/tmp/" + name,
    fileCount: 1,
  };
}

type Scan =
  | { kind: "pending" }
  | { kind: "found"; names: string[] }
  | { kind: "rejected"; message: string };

const EMPTY = "(no skills found)";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Render the App over the given first scan and return the settled frame. */
async function frameAfter(scan: Scan): Promise<string> {
  mocks.scanAllSkills.mockImplementation(() => {
    if (scan.kind === "pending") return new Promise<SkillInfo[]>(() => {});
    if (scan.kind === "rejected")
      return Promise.reject(new Error(scan.message));
    return Promise.resolve(scan.names.map(makeSkill));
  });
  const { lastFrame, unmount } = render(
    React.createElement(App, { initialConfig: mocks.CONFIG }),
  );
  try {
    const settled = (frame: string): boolean =>
      scan.kind === "pending"
        ? frame.includes("Scanning")
        : scan.kind === "rejected"
          ? frame.includes("Scan failed")
          : scan.names.length === 0
            ? frame.includes(EMPTY)
            : frame.includes(scan.names[0]);
    const deadline = Date.now() + 3000;
    while (!settled(lastFrame() ?? "") && Date.now() < deadline) {
      await sleep(10);
    }
    // One more render pass, so a late wrong frame would be seen too.
    await sleep(30);
    return lastFrame() ?? "";
  } finally {
    unmount();
  }
}

const scan: fc.Arbitrary<Scan> = fc.oneof(
  fc.constant<Scan>({ kind: "pending" }),
  fc.record({
    kind: fc.constant<"found">("found"),
    names: fc.uniqueArray(fc.stringMatching(/^sk-[a-z]{3,8}$/), {
      maxLength: 3,
    }),
  }),
  fc.record({
    kind: fc.constant<"rejected">("rejected"),
    message: fc.stringMatching(/^[a-z]{3,9}( [a-z]{3,9}){0,2}$/),
  }),
);

describe("TUI says no skills only after a scan found none (0b25274, #459 #460)", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("shows the empty message exactly when the first scan completed with zero skills", async () => {
    await fc.assert(
      fc.asyncProperty(scan, async (s) => {
        const frame = await frameAfter(s);
        const completedEmpty = s.kind === "found" && s.names.length === 0;
        expect(frame.includes(EMPTY)).toBe(completedEmpty);
        expect(frame.includes("Scan failed")).toBe(s.kind === "rejected");
        if (s.kind === "pending") expect(frame).toContain("Scanning");
        if (s.kind === "rejected") expect(frame).toContain(s.message);
        if (s.kind === "found")
          for (const name of s.names) expect(frame).toContain(name);
      }),
      { seed: SEED, numRuns: 15 },
    );
    // Fifteen full App renders are CPU work, not waiting: a machine that gives
    // this worker a fortieth of a core needs more than the default 30 s. A
    // frame that never settles still fails at the deadline in frameAfter().
  }, 120_000);

  it("a scan still running shows the spinner, not '(no skills found)'", async () => {
    const frame = await frameAfter({ kind: "pending" });
    expect(frame).toContain("Scanning");
    expect(frame).not.toContain("no skills found");
  });

  it("a rejected scan names the failure and does not claim there are no skills", async () => {
    const frame = await frameAfter({
      kind: "rejected",
      message: "provider unreachable",
    });
    expect(frame).toContain("Scan failed");
    expect(frame).toContain("provider unreachable");
    expect(frame).not.toContain("no skills found");
  });
});
