import { describe, expect, test, vi } from "vitest";
import {
  describeAcceptedAudit,
  gateUpdate,
  type UpdateAudit,
} from "./update-gate";

const run = (
  report: UpdateAudit | Error,
  yes: boolean,
  extra: { rollback?: boolean; target?: string } = {},
) => {
  const override = vi.fn(() => ({
    overrideCommand: "asm install x --force",
    action: "install it anyway",
  }));
  const result = gateUpdate("demo", yes, {
    audit: async () => {
      if (report instanceof Error) throw report;
      return report;
    },
    auditTarget: () => extra.target,
    override,
    rollback: extra.rollback,
  });
  return { result, override };
};

const DANGEROUS: UpdateAudit = {
  verdict: "dangerous",
  verdictReason: "Shell and network.",
  codeScans: [
    {
      category: "Shell",
      description: "",
      matches: [
        { file: "a.sh", line: 2, match: "m", severity: "critical" } as never,
      ],
    },
  ],
};

describe("gateUpdate (#1120)", () => {
  test("safe proceeds with no reasons", async () => {
    expect(await run({ verdict: "safe" }, false).result).toEqual({
      proceed: true,
      securityVerdict: "safe",
    });
  });

  test.each([false, true])(
    "dangerous never proceeds (--yes: %s) and names findings and override",
    async (yes) => {
      const gate = await run(DANGEROUS, yes, { target: "github:o/r" }).result;
      expect(gate).toEqual({
        proceed: false,
        why: "dangerous",
        securityVerdict: "dangerous",
        securityReasons: ["Shell and network.", "a.sh:2 (Shell)"],
        reason:
          'Security audit: dangerous — update blocked — Shell and network. Findings: a.sh:2 (Shell). Run "asm audit security github:o/r" for the full report, or run "asm install x --force" to install it anyway.',
      });
    },
  );

  test.each(["warning", "caution"] as const)(
    "%s is held without --yes and proceeds with it",
    async (verdict) => {
      const report = { verdict, verdictReason: "Look at it." };
      const held = run(report, false);
      expect(await held.result).toEqual({
        proceed: false,
        why: "unconfirmed",
        securityVerdict: verdict,
        securityReasons: ["Look at it."],
        reason: `Security audit: ${verdict} — Look at it. Use --yes to update anyway.`,
      });
      // The way past a dangerous verdict is not offered for a lesser one.
      expect(held.override).not.toHaveBeenCalled();
      expect(await run(report, true).result).toEqual({
        proceed: true,
        securityVerdict: verdict,
        securityReasons: ["Look at it."],
      });
    },
  );

  test("a failed audit never proceeds and has no verdict", async () => {
    expect(await run(new Error("disk"), true).result).toEqual({
      proceed: false,
      why: "error",
      reason: "Security audit failed — skipping update: disk",
    });
  });

  test("a rollback says so", async () => {
    const held = await run({ verdict: "warning" }, false, { rollback: true })
      .result;
    expect(held).toMatchObject({
      reason: "Security audit: warning. Use --yes to roll back anyway.",
    });
    expect(await run(DANGEROUS, true, { rollback: true }).result).toMatchObject(
      { reason: expect.stringContaining("rollback blocked") },
    );
  });

  test("describeAcceptedAudit names the verdict and the reasons", () => {
    expect(describeAcceptedAudit("demo", "caution", ["a", "b"])).toBe(
      "  ⚠ Security audit returned caution for demo (a, b) — updated because --yes was supplied",
    );
    expect(describeAcceptedAudit("demo", "warning", undefined)).toBe(
      "  ⚠ Security audit returned warning for demo — updated because --yes was supplied",
    );
  });
});
