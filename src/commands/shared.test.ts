import { describe, test, expect } from "vitest";
import { verdictToRiskScore, formatAuditMachineData } from "./shared";
import type {
  ExternalSymlink,
  HardLinkNote,
  SecurityAuditReport,
} from "../utils/types";

const ext: ExternalSymlink = {
  path: "x",
  target: "/etc",
  kind: "directory",
  severity: "critical",
  note: "points outside the skill",
};
const hard: HardLinkNote = {
  path: "y",
  links: 2,
  severity: "info",
  note: "hard link",
};

function report(
  skillName: string,
  verdict: SecurityAuditReport["verdict"],
  extra: Partial<SecurityAuditReport> = {},
): SecurityAuditReport {
  return {
    skillName,
    verdict,
    verdictReason: `${verdict} reason`,
    totalFiles: 2,
    totalLines: 40,
    ...extra,
  } as SecurityAuditReport;
}

describe("verdictToRiskScore", () => {
  test.each([
    ["dangerous", 3],
    ["warning", 2],
    ["caution", 1],
    ["safe", 0],
    ["unknown-verdict", 0],
  ])("%s scores %i", (verdict, score) => {
    expect(verdictToRiskScore(verdict)).toBe(score);
  });
});

describe("formatAuditMachineData", () => {
  test("all-safe reports give verdict safe and risk 0", () => {
    const data = formatAuditMachineData([
      report("a", "safe"),
      report("b", "safe"),
    ]);
    expect(data.verdict).toBe("safe");
    expect(data.risk_score).toBe(0);
  });

  test("caution without danger rolls up to warning and sums the scores", () => {
    const data = formatAuditMachineData([
      report("a", "safe"),
      report("b", "caution"),
      report("c", "warning"),
    ]);
    expect(data.verdict).toBe("warning");
    expect(data.risk_score).toBe(3);
  });

  test("any dangerous report makes the overall verdict dangerous", () => {
    const data = formatAuditMachineData([
      report("a", "caution"),
      report("b", "dangerous"),
    ]);
    expect(data.verdict).toBe("dangerous");
    expect(data.risk_score).toBe(4);
  });

  test("optional link fields appear only when present", () => {
    const unread = { path: "x.zip", reason: "binary" as const, size: 9 };
    const media = { path: "a.png", format: "png", size: 9 };
    const data = formatAuditMachineData([
      report("plain", "safe"),
      report("linked", "warning", {
        externalSymlinks: [ext],
        hardLinks: [hard],
        resolvedPath: "/real/linked",
        unreadContent: [unread],
        mediaFiles: [media],
      }),
    ]);
    expect(data.findings[0]).toEqual({
      skill: "plain",
      verdict: "safe",
      verdict_reason: "safe reason",
      total_files: 2,
      total_lines: 40,
    });
    expect(data.findings[1]).toMatchObject({
      skill: "linked",
      external_symlinks: [ext],
      hard_links: [hard],
      resolved_path: "/real/linked",
      unread_content: [unread],
      media_files: [media],
    });
  });
});
