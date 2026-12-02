import { describe, expect, it } from "vitest";
import { formatComparison, pickerItems } from "./sync";
import { compareInventories, type SyncEntry } from "../sync";
import type { ExportedSkill, LockFile } from "../utils/types";

// Rendering of `asm sync` (#919): which rows say a GitHub plan drops edits.

function skill(
  over: Partial<ExportedSkill> & { dirName: string },
): ExportedSkill {
  return {
    name: over.dirName,
    version: "1.0.0",
    provider: "claude",
    scope: "global",
    path: `/x/${over.dirName}`,
    isSymlink: false,
    symlinkTarget: null,
    digest: `d-${over.dirName}`,
    modified: "2025-01-01T00:00:00.000Z",
    ...over,
  };
}

const lock: LockFile = {
  version: 1,
  skills: Object.fromEntries(
    ["gh-edit", "gh-bump", "gh-only"].map((name) => [
      name,
      {
        source: "github:owner/repo",
        commitHash: "abc",
        ref: "main",
        installedAt: "",
        provider: "claude",
        skillPath: `skills/${name}`,
        targetDir: `/x/${name}`,
        sourceType: "github" as const,
      },
    ]),
  ),
};

/** gh-edit: same version, edited here; gh-bump: newer version; gh-only; copy-edit. */
function entries(): SyncEntry[] {
  return compareInventories(
    [
      skill({ dirName: "gh-edit", modified: "2026-01-01T00:00:00.000Z" }),
      skill({ dirName: "gh-bump", version: "1.1.0" }),
      skill({ dirName: "gh-only" }),
      skill({ dirName: "copy-edit", modified: "2026-01-01T00:00:00.000Z" }),
    ],
    [
      skill({ dirName: "gh-edit", digest: "upstream" }),
      skill({ dirName: "gh-bump", digest: "older" }),
      skill({ dirName: "copy-edit", digest: "older" }),
    ],
  );
}

const NOT_CARRIED = "edits here are not carried";

describe("asm sync rendering of GitHub plans", () => {
  it("picker: the warning leads the row only for a GitHub skill edited here (S2d)", () => {
    const es = entries();
    const items = pickerItems(es, "devbox", lock);
    const byName = Object.fromEntries(
      es.map((e, i) => [e.name, items[i]] as const),
    );
    expect(byName["gh-edit"].hint).toMatch(
      new RegExp(
        `^1\\.0\\.0  ${NOT_CARRIED} — from github:owner/repo#main:skills/gh-edit`,
      ),
    );
    expect(byName["gh-edit"].checked).toBe(false);
    for (const name of ["gh-bump", "gh-only"]) {
      expect(byName[name].hint).not.toContain(NOT_CARRIED);
      expect(byName[name].hint).toContain(
        `from github:owner/repo#main:skills/${name}`,
      );
      expect(byName[name].checked).toBe(true);
    }
    expect(byName["copy-edit"].hint).not.toContain("github");
    expect(byName["copy-edit"].checked).toBe(true);
  });

  it("comparison: only the edited GitHub row says edits are not carried (nit 6)", () => {
    const out = formatComparison(entries(), "devbox", false, lock);
    const line = (name: string) =>
      out.split("\n").find((l) => l.includes(` ${name} `)) ?? "";
    expect(line("gh-edit")).toContain(
      `from github:owner/repo#main:skills/gh-edit — ${NOT_CARRIED}`,
    );
    expect(line("gh-bump")).toContain(
      "from github:owner/repo#main:skills/gh-bump",
    );
    expect(line("gh-bump")).not.toContain(NOT_CARRIED);
    expect(line("gh-only")).not.toContain(NOT_CARRIED);
    expect(line("copy-edit")).not.toContain("github");
  });
});
