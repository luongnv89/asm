/**
 * Install pipeline — source parsing, cloning, validation, execution, provider
 * selection, and cross-tool linking.
 *
 * Split into two physical files for maintainability (issue #455):
 *   - `installer-core.ts` — source parsing, cloning, validation, execution
 *   - `installer-link.ts` — provider selection, npx support, cross-tool links
 *
 * Re-export everything here so existing imports continue to work.
 */

export {
  // ── Source parsing ──
  isLocalPath,
  isExistingLocalDir,
  parseLocalSource,
  parseSource,
  hasParentPathSegment,
  assertNoParentSegments,
  assertPathInsideRoot,
  resolveSubpath,
  sanitizeName,
  getInstallNameFromPath,
  findDuplicateInstallNames,
  // ── Install pipeline ──
  checkGitAvailable,
  isAuthError,
  cloneToTemp,
  withTransport,
  formatBothTransportsError,
  type BothTransportsError,
  validateSkill,
  SkillMdOutsideFolderError,
  readSourceSkillMd,
  discoverSkills,
  installScriptDependencies,
  type SecurityWarning,
  scanForWarnings,
  classifyWarningRisk,
  HIGH_RISK_WARNING_CATEGORIES,
  OUTSIDE_SYMLINK_CATEGORY,
  DEPTH_LIMIT_CATEGORY,
  executeInstall,
  executeInstallAllProviders,
  interruptInstall,
  cleanupTemp,
  // ── The install target is never the source (#1019) ──
  type TargetSourceOverlap,
  TargetIsSourceError,
  describeTargetSourceOverlap,
  findTargetSourceOverlap,
  blockingTargetOverlap,
  findInstallBlocker,
  linkedTargetRefusal,
  // ── Licence carry (#1014) ──
  readSourceLicense,
  carryLicense,
  isLicenseTarget,
} from "./installer-core";

export {
  // ── npx support ──
  resolveNpxCli,
  checkNpxAvailable,
  executeNpxSkillsAdd,
  buildRepoUrl,
  // ── Provider selection ──
  resolveProvider,
  formatSkippedProviders,
  resolveInstallScope,
  buildInstallPlan,
  checkConflict,
  // ── Cross-tool linking ──
  type CrossToolLinkInfo,
  checkCrossToolLink,
  linkExistingSkill,
} from "./installer-link";
