import { describe, test, expect, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join, resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";

// Runs skill-creator's quick_validate.py as a subprocess and checks the
// non-fatal "missing ## Self-Improve" warning, including its fence stripping.

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(
  REPO_ROOT,
  "skills/skill-creator/scripts/quick_validate.py",
);
const WARNING = "has no '## Self-Improve' section";

// The validator imports PyYAML; CI's unit job installs neither python3 nor it.
const pythonAvailable =
  spawnSync("python3", ["-c", "import yaml"], { stdio: "ignore" }).status === 0;

const FRONTMATTER = [
  "---",
  "name: fixture-skill",
  "description: Fixture skill for quick_validate tests. Don't use for anything real.",
  "---",
  "",
].join("\n");

const FENCE3 = "```";
const FENCE4 = "````";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function validate(dir: string) {
  const result = spawnSync("python3", [SCRIPT, dir], { encoding: "utf8" });
  return {
    status: result.status,
    stdout: result.stdout.trim(),
    stderr: result.stderr,
  };
}

function validateFrontmatter(lines: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "asm-quick-validate-"));
  tempDirs.push(dir);
  writeFileSync(
    join(dir, "SKILL.md"),
    [
      "---",
      "name: fixture-skill",
      "description: Fixture skill for quick_validate tests. Don't use for anything real.",
      ...lines,
      "---",
      "",
      "# Fixture",
      "",
      "## Self-Improve",
      "",
    ].join("\n"),
  );
  return validate(dir);
}

function validateBody(bodyLines: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "asm-quick-validate-"));
  tempDirs.push(dir);
  writeFileSync(
    join(dir, "SKILL.md"),
    FRONTMATTER + bodyLines.join("\n") + "\n",
  );
  return validate(dir);
}

describe.skipIf(!pythonAvailable)(
  "quick_validate.py Self-Improve warning (skipped when python3 with PyYAML is not available)",
  () => {
    test("heading present: no warning", () => {
      const { status, stderr } = validateBody([
        "# Fixture",
        "",
        "## Self-Improve",
        "",
        "Propose improvements.",
      ]);
      expect(status).toBe(0);
      expect(stderr).not.toContain(WARNING);
    });

    test("heading missing: warning, still exit 0", () => {
      const { status, stderr } = validateBody(["# Fixture", "", "No section."]);
      expect(status).toBe(0);
      expect(stderr).toContain(WARNING);
    });

    test("heading only inside a backtick fence: warning", () => {
      const { status, stderr } = validateBody([
        "# Fixture",
        "",
        FENCE3 + "markdown",
        "## Self-Improve",
        FENCE3,
      ]);
      expect(status).toBe(0);
      expect(stderr).toContain(WARNING);
    });

    test("heading only inside a tilde fence: warning", () => {
      const { status, stderr } = validateBody([
        "# Fixture",
        "",
        "~~~",
        "## Self-Improve",
        "~~~",
      ]);
      expect(status).toBe(0);
      expect(stderr).toContain(WARNING);
    });

    test("heading after a fenced block: no warning", () => {
      const { status, stderr } = validateBody([
        "# Fixture",
        "",
        FENCE3 + "bash",
        "echo hi",
        FENCE3,
        "",
        "## Self-Improve",
      ]);
      expect(status).toBe(0);
      expect(stderr).not.toContain(WARNING);
    });

    test("lowercase heading with a suffix: no warning", () => {
      const { status, stderr } = validateBody([
        "# Fixture",
        "",
        "## self-improve (opt-out)",
      ]);
      expect(status).toBe(0);
      expect(stderr).not.toContain(WARNING);
    });

    test("a fence closed by a longer run is closed: real heading after it, no warning", () => {
      // The later exact closer matters: without it, an exact-match closer
      // rule leaves the fence unstripped and the heading is found anyway.
      const { status, stderr } = validateBody([
        "# Fixture",
        "",
        FENCE3,
        "example",
        FENCE4,
        "",
        "## Self-Improve",
        "",
        FENCE3 + "bash",
        "echo later",
        FENCE3,
      ]);
      expect(status).toBe(0);
      expect(stderr).not.toContain(WARNING);
    });

    test("an indented fence inside a list item hides a quoted heading: warning", () => {
      const { status, stderr } = validateBody([
        "# Fixture",
        "",
        "- item",
        "  " + FENCE3 + "markdown",
        "## Self-Improve",
        "  " + FENCE3,
      ]);
      expect(status).toBe(0);
      expect(stderr).toContain(WARNING);
    });

    test("an unclosed fence runs to the end of the body: warning", () => {
      const { status, stderr } = validateBody([
        "# Fixture",
        "",
        FENCE3,
        "## Self-Improve",
      ]);
      expect(status).toBe(0);
      expect(stderr).toContain(WARNING);
    });

    test("a backtick run with a backtick in its info string is not a fence: no warning", () => {
      const { status, stderr } = validateBody([
        "# Fixture",
        "",
        FENCE3 + "not a fence" + FENCE3,
        "",
        "## Self-Improve",
      ]);
      expect(status).toBe(0);
      expect(stderr).not.toContain(WARNING);
    });

    test("the shipped skill-creator skill: exit 0, no warning", () => {
      const { status, stderr } = validate(
        join(REPO_ROOT, "skills/skill-creator"),
      );
      expect(status).toBe(0);
      expect(stderr).toBe("");
    });
  },
);

describe.skipIf(!pythonAvailable)(
  "quick_validate.py error-recovery table (skipped when python3 with PyYAML is not available)",
  () => {
    const RECOVERY = "no '## Error recovery' failure -> fix table";
    const STEPS = ["## Step 1 — Fetch", "", "## Step 2 — Render", ""];
    const TABLE = [
      "| Step | Failure | Fix |",
      "| ---- | ------- | --- |",
      "| 1 | HTTP 401 | Stop. Report the URL. Next: renew the token |",
    ];
    const END = ["", "## Self-Improve"];

    test.each([
      ["no section", [...STEPS, ...END]],
      [
        "a section without a table",
        [...STEPS, "## Error recovery", "", "Try again.", ...END],
      ],
      [
        "a table with no data row",
        [...STEPS, "## Error recovery", "", ...TABLE.slice(0, 2), ...END],
      ],
      [
        "a table under the next heading",
        [...STEPS, "## Error recovery", "", "## Report", "", ...TABLE, ...END],
      ],
      [
        "a section quoted in a fence",
        [...STEPS, FENCE3, "## Error recovery", ...TABLE, FENCE3, ...END],
      ],
      [
        "phases instead of steps",
        ["### Phase 1 — A", "### Phase 2 — B", ...END],
      ],
    ])("ordered steps with %s: warns, exit 0", (_name, body) => {
      const { status, stderr } = validateBody(body);
      expect(status).toBe(0);
      expect(stderr).toContain(RECOVERY);
    });

    test.each([
      ["a filled table", [...STEPS, "## Error recovery", "", ...TABLE, ...END]],
      [
        "a pointer to the table",
        [
          ...STEPS,
          "## Error recovery",
          "",
          "Read `references/errors.md`.",
          ...END,
        ],
      ],
      [
        "no ordered steps (knowledge skill)",
        ["## Safe DDL", "", "## Locking", ...END],
      ],
      ["one step heading", ["## Step 1 — Only", ...END]],
    ])("%s: no warning", (_name, body) => {
      const { status, stderr } = validateBody(body);
      expect(status).toBe(0);
      expect(stderr).not.toContain(RECOVERY);
    });
  },
);

describe.skipIf(!pythonAvailable)(
  "quick_validate.py plugin-directory frontmatter (skipped when python3 with PyYAML is not available)",
  () => {
    const LEGACY_WARNING = "WARNING: top-level";

    test("valid metadata.effort and metadata.dependencies: exit 0, no legacy warning", () => {
      const { status, stdout, stderr } = validateFrontmatter([
        "metadata:",
        "  effort: high",
        '  dependencies: "skill-a, skill-b"',
        '  compatibility: "Python 3"',
      ]);
      expect(status).toBe(0);
      expect(stdout).toBe("Skill is valid!");
      expect(stderr).not.toContain(LEGACY_WARNING);
    });

    test("invalid metadata.effort: exit 1", () => {
      const { status, stdout } = validateFrontmatter([
        "metadata:",
        "  effort: huge",
      ]);
      expect(status).toBe(1);
      expect(stdout).toBe(
        "metadata.effort 'huge' is not valid. Allowed values: high, low, max, medium, xhigh",
      );
    });

    test("metadata.dependencies with no references: exit 1", () => {
      const { status, stdout } = validateFrontmatter([
        "metadata:",
        '  dependencies: " , "',
      ]);
      expect(status).toBe(1);
      expect(stdout).toBe(
        "metadata.dependencies must be a non-empty comma-separated string of skill references",
      );
    });

    test("non-string metadata.dependencies: exit 1", () => {
      const { status, stdout } = validateFrontmatter([
        "metadata:",
        "  dependencies: 3",
      ]);
      expect(status).toBe(1);
      expect(stdout).toBe(
        "metadata.dependencies must be a non-empty comma-separated string of skill references",
      );
    });

    test("non-mapping metadata: exit 1", () => {
      const { status, stdout } = validateFrontmatter(["metadata: plain"]);
      expect(status).toBe(1);
      expect(stdout).toBe("Metadata must be a YAML mapping");
    });

    test("nested map under metadata: exit 1", () => {
      const { status, stdout } = validateFrontmatter([
        "metadata:",
        "  extra:",
        "    key: value",
      ]);
      expect(status).toBe(1);
      expect(stdout).toBe(
        "metadata.extra must be a plain value, not a nested dict",
      );
    });

    test("metadata.compatibility over 500 characters: exit 1", () => {
      const { status, stdout } = validateFrontmatter([
        "metadata:",
        `  compatibility: "${"x".repeat(501)}"`,
      ]);
      expect(status).toBe(1);
      expect(stdout).toBe(
        "metadata.compatibility is too long (501 characters). Maximum is 500 characters.",
      );
    });

    test("non-string metadata.compatibility: exit 1", () => {
      const { status, stdout } = validateFrontmatter([
        "metadata:",
        "  compatibility: 3",
      ]);
      expect(status).toBe(1);
      expect(stdout).toBe("metadata.compatibility must be a string, got int");
    });

    test("legacy top-level effort: warning, still exit 0", () => {
      const { status, stdout, stderr } = validateFrontmatter(["effort: high"]);
      expect(status).toBe(0);
      expect(stdout).toBe("Skill is valid!");
      expect(stderr).toContain(
        "WARNING: top-level effort in frontmatter. The Claude plugin directory",
      );
    });

    test("legacy top-level keys are all named, sorted", () => {
      const { status, stderr } = validateFrontmatter([
        "effort: low",
        "compatibility: Python 3",
        "allowed-tools: Bash",
        "dependencies:",
        "  - skill-a",
      ]);
      expect(status).toBe(0);
      expect(stderr).toContain(
        "WARNING: top-level allowed-tools, compatibility, dependencies, effort in frontmatter.",
      );
    });
  },
);
