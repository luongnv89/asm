/**
 * The security gate every update passes before its new content is installed:
 * one verdict → hold / proceed rule and its messages, shared by `asm update`
 * (with `--rollback`) and `asm library update` (#1120).
 */
import { debug } from "./logger";
import { describeSecurityHold } from "./security-auditor";
import type { SecurityAuditReport, SecurityVerdict } from "./utils/types";

/** What the gate reads of an audit report. */
export type UpdateAudit = { verdict: SecurityVerdict } & Partial<
  Pick<SecurityAuditReport, "verdictReason" | "externalSymlinks" | "codeScans">
>;

/** The deliberate way past a dangerous verdict: a command, or what to do by hand. */
export interface UpdateOverride {
  overrideCommand?: string;
  action: string;
}

export type UpdateGate =
  | {
      proceed: true;
      securityVerdict: SecurityVerdict;
      securityReasons?: string[];
    }
  | {
      proceed: false;
      /** `error`: the audit itself failed, so there is no verdict. */
      why: "dangerous" | "unconfirmed" | "error";
      reason: string;
      securityVerdict?: SecurityVerdict;
      securityReasons?: string[];
    };

/**
 * Audit the incoming content and decide. `dangerous` never proceeds, `--yes`
 * included; `warning` and `caution` proceed only with `--yes`; an audit that
 * throws never proceeds. The caller maps a held update to its own status.
 */
export async function gateUpdate(
  name: string,
  skipConfirm: boolean,
  input: {
    audit: () => Promise<UpdateAudit>;
    /** `asm audit security` target for the incoming content, if any. */
    auditTarget: () => string | undefined;
    /** Asked only for a dangerous verdict. */
    override: (auditTarget: string | undefined) => UpdateOverride;
    rollback?: boolean;
  },
): Promise<UpdateGate> {
  const { rollback = false } = input;
  debug(`updater: running security audit on ${name}`);
  try {
    const report = await input.audit();
    const securityVerdict = report.verdict;
    const auditTarget = input.auditTarget();

    if (securityVerdict === "dangerous") {
      // --yes never applies a dangerous update. Name the findings and the
      // deliberate override (#809).
      const hold = describeSecurityHold(report, {
        verdict: `dangerous — ${rollback ? "rollback" : "update"} blocked`,
        prefix: "Security audit",
        auditTarget,
        ...input.override(auditTarget),
        findings: 5,
      });
      return {
        proceed: false,
        why: "dangerous",
        reason: hold.message,
        securityVerdict,
        securityReasons: [...hold.reasons, ...hold.findings],
      };
    }

    if (securityVerdict === "warning" || securityVerdict === "caution") {
      // Name why (e.g. the symlinks not read) and the next step (#791).
      const hold = describeSecurityHold(report, {
        verdict: securityVerdict,
        prefix: "Security audit",
        auditTarget,
        overrideFlag: "--yes",
        action: rollback ? "roll back anyway" : "update anyway",
      });
      if (!skipConfirm) {
        return {
          proceed: false,
          why: "unconfirmed",
          reason: hold.message,
          securityVerdict,
          securityReasons: hold.reasons,
        };
      }
      debug(
        `updater: security audit ${securityVerdict} for ${name} — proceeding (--yes)`,
      );
      return { proceed: true, securityVerdict, securityReasons: hold.reasons };
    }
    return { proceed: true, securityVerdict };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    debug(`updater: security audit failed for ${name}: ${msg}`);
    return {
      proceed: false,
      why: "error",
      reason: `Security audit failed — skipping update: ${msg}`,
    };
  }
}

/** The line shown for an update that `--yes` let through. */
export function describeAcceptedAudit(
  name: string,
  verdict: SecurityVerdict,
  reasons: string[] | undefined,
): string {
  const why = reasons?.length ? ` (${reasons.join(", ")})` : "";
  return `  ⚠ Security audit returned ${verdict} for ${name}${why} — updated because --yes was supplied`;
}
