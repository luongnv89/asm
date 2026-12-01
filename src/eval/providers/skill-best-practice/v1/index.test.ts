import { describe, expect, it } from "vitest";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "fs/promises";
import { dirname, join } from "path";
import { tmpdir } from "os";
import { runProvider } from "../../../runner";
import { extractCitedPaths, skillBestPracticeProviderV1 } from "./index";

const FIXTURES_DIR = join(__dirname, "fixtures");

// Tests build a real skill directory because the provider checks the
// frontmatter `name` against the parent directory basename. The outer tmp
// dir is throwaway; the inner `dirName` directory is what the provider sees
// as the skill root.
async function withSkill(
  dirName: string,
  content: string,
  testFn: (skillPath: string) => Promise<void>,
): Promise<void> {
  const tmpRoot = await mkdtemp(
    join(tmpdir(), "skill-best-practice-provider-"),
  );
  try {
    const skillPath = join(tmpRoot, dirName);
    await mkdir(skillPath, { recursive: true });
    await writeFile(join(skillPath, "SKILL.md"), content, "utf-8");
    await testFn(skillPath);
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
}

async function run(content: string, dirName = "test-skill") {
  let result: Awaited<ReturnType<typeof runProvider>> | null = null;
  await withSkill(dirName, content, async (skillPath) => {
    result = await runProvider(skillBestPracticeProviderV1, {
      skillPath,
      skillMdPath: join(skillPath, "SKILL.md"),
    });
  });
  return result!;
}

const VALID_FRONTMATTER = `---
name: test-skill
description: Validate a skill when asked. Don't use for unrelated docs.
metadata:
  version: 1.0.0
  author: Test
---
`;

// Run the provider on a skill folder holding SKILL.md plus `files`
// (relative path -> content) and the symlinks `setup` creates.
async function runWithFiles(
  body: string,
  files: Record<string, string> = {},
  setup?: (skillPath: string, tmpRoot: string) => Promise<void>,
) {
  const tmpRoot = await mkdtemp(
    join(tmpdir(), "skill-best-practice-provider-"),
  );
  try {
    const skillPath = join(tmpRoot, "test-skill");
    await mkdir(skillPath, { recursive: true });
    await writeFile(join(skillPath, "SKILL.md"), VALID_FRONTMATTER + body);
    for (const [rel, content] of Object.entries(files)) {
      await mkdir(dirname(join(skillPath, rel)), { recursive: true });
      await writeFile(join(skillPath, rel), content);
    }
    await setup?.(skillPath, tmpRoot);
    return await runProvider(skillBestPracticeProviderV1, {
      skillPath,
      skillMdPath: join(skillPath, "SKILL.md"),
    });
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
}

function finding(
  result: Awaited<ReturnType<typeof runProvider>>,
  code: string,
) {
  return result.findings.find((f) => f.code === code);
}

// A body of exactly `n` newline-terminated lines.
function bodyOfLines(n: number): string {
  return Array.from({ length: n }, (_, i) => `Line ${i + 1}.\n`).join("");
}

// Load a fixture skill from `./fixtures/<fixtureName>/SKILL.md`, copy it into
// a tmp directory whose basename equals `dirName` (defaults to the fixture
// name), and run the provider against it. Lets pass/fail fixtures live as
// real on-disk SKILL.md files (AC #3) while still controlling the directory
// basename the provider sees for `name-matches-directory`.
async function runFixture(fixtureName: string, dirName = fixtureName) {
  const content = await readFile(
    join(FIXTURES_DIR, fixtureName, "SKILL.md"),
    "utf-8",
  );
  return run(content, dirName);
}

describe("skillBestPracticeProviderV1", () => {
  it("accepts a valid skill", async () => {
    const result = await run(`---
name: test-skill
description: Validate a skill when asked. Don't use for unrelated docs.
license: MIT
compatibility: Claude Code
effort: medium
metadata:
  version: 1.0.0
  author: Test User
---

# Valid
`);
    expect(result.passed).toBe(true);
    expect(result.score).toBe(100);
    expect(result.findings).toHaveLength(0);
    expect(result.categories[0]?.score).toBe(result.categories[0]?.max);
  });

  it("accepts effort: xhigh", async () => {
    const result = await runFixture("effort-xhigh-pass");
    expect(result.passed).toBe(true);
    expect(result.findings.some((f) => f.code === "effort-enum")).toBe(false);
  });

  it("fails when frontmatter is missing", async () => {
    const result = await run(`# Missing

No frontmatter here.
`);
    expect(result.passed).toBe(false);
    expect(result.findings.some((f) => f.code === "missing-frontmatter")).toBe(
      true,
    );
  });

  it("fails when YAML is invalid", async () => {
    const result = await run(`---
name: bad
description: [unterminated
---
`);
    expect(result.passed).toBe(false);
    expect(result.findings.some((f) => f.code === "invalid-yaml")).toBe(true);
  });

  it("fails on disallowed keys", async () => {
    const result = await run(
      `---
name: disallowed-key
description: Validate a skill when asked. Don't use for unrelated docs.
creator: Somebody
---
`,
      "disallowed-key",
    );
    expect(result.passed).toBe(false);
    expect(result.findings.some((f) => f.code === "allowed-keys")).toBe(true);
  });

  it("allows optional skill dependency metadata", async () => {
    const result = await run(
      `---
name: dependency-metadata
description: Validate dependencies when asked. Don't use for unrelated docs.
dependencies:
  - code-review
  - github:owner/repo:skills/helper
---
`,
      "dependency-metadata",
    );
    expect(result.findings.some((f) => f.code === "allowed-keys")).toBe(false);
    expect(result.findings.some((f) => f.code === "dependencies-shape")).toBe(
      false,
    );
  });

  it.each([
    ["a mapping", "dependencies:\n  helper: github:owner/repo"],
    ["a scalar", "dependencies: code-review"],
    ["an empty list", "dependencies: []"],
    ["a nested value", "dependencies:\n  - [code-review]"],
    ["an empty string", 'dependencies:\n  - ""'],
  ])("fails when dependencies is %s", async (_label, dependenciesYaml) => {
    const result = await run(`---
name: test-skill
description: Validate dependencies when asked. Don't use for unrelated docs.
${dependenciesYaml}
metadata:
  version: 1.0.0
  author: Test
---
`);
    expect(result.passed).toBe(false);
    expect(
      result.findings.some(
        (finding) =>
          finding.code === "dependencies-shape" && finding.severity === "error",
      ),
    ).toBe(true);
  });

  it("fails on invalid effort values", async () => {
    const result = await runFixture("invalid-effort");
    expect(result.passed).toBe(false);
    expect(result.findings.some((f) => f.code === "effort-enum")).toBe(true);
  });

  it("fails when required fields are missing", async () => {
    const result = await run(`---
license: MIT
---
`);
    expect(result.passed).toBe(false);
    expect(result.findings.some((f) => f.code === "name-present")).toBe(true);
    expect(result.findings.some((f) => f.code === "description-present")).toBe(
      true,
    );
  });

  it("emits a warning when negative-trigger guidance is missing", async () => {
    const result = await run(`---
name: test-skill
description: Validate a skill when asked.
metadata:
  version: 1.0.0
  author: Test
---
`);
    expect(result.passed).toBe(true);
    expect(
      result.findings.some(
        (f) => f.code === "negative-trigger-clause" && f.severity === "warning",
      ),
    ).toBe(true);
  });

  it("warns when description exceeds the 250-char runtime budget", async () => {
    const result = await runFixture("runtime-budget-fail");
    expect(
      result.findings.some(
        (f) =>
          f.code === "description-runtime-budget" && f.severity === "warning",
      ),
    ).toBe(true);
  });

  it("does NOT warn when description fits the runtime budget", async () => {
    const result = await runFixture("runtime-budget-pass");
    expect(
      result.findings.some((f) => f.code === "description-runtime-budget"),
    ).toBe(false);
  });

  it("accepts metadata.version when present", async () => {
    const result = await runFixture("metadata-version-present-pass");
    expect(
      result.findings.some((f) => f.code === "metadata-version-present"),
    ).toBe(false);
  });

  it("fails when metadata.version is missing", async () => {
    const result = await runFixture("metadata-version-present-fail");
    expect(result.passed).toBe(false);
    expect(
      result.findings.some((f) => f.code === "metadata-version-present"),
    ).toBe(true);
  });

  it("accepts metadata.version in semver form", async () => {
    const result = await runFixture("metadata-version-semver-pass");
    expect(
      result.findings.some((f) => f.code === "metadata-version-semver"),
    ).toBe(false);
  });

  it("fails when metadata.version is not semver", async () => {
    const result = await runFixture("metadata-version-semver-fail");
    expect(result.passed).toBe(false);
    expect(
      result.findings.some((f) => f.code === "metadata-version-semver"),
    ).toBe(true);
  });

  it("accepts metadata.author when present", async () => {
    const result = await runFixture("metadata-author-present-pass");
    expect(
      result.findings.some((f) => f.code === "metadata-author-present"),
    ).toBe(false);
  });

  it("warns when metadata.author is missing", async () => {
    const result = await runFixture("metadata-author-present-fail");
    expect(result.passed).toBe(true);
    expect(
      result.findings.some(
        (f) => f.code === "metadata-author-present" && f.severity === "warning",
      ),
    ).toBe(true);
  });

  it("matches the name against the folder of a direct SKILL.md target (#949)", async () => {
    // A direct target carries the label "SKILL.md" as `skillPath`; the
    // directory the name must match is the one holding the file.
    await withSkill("test-skill", VALID_FRONTMATTER, async (skillPath) => {
      const result = await runProvider(skillBestPracticeProviderV1, {
        skillPath: "SKILL.md",
        skillMdPath: join(skillPath, "SKILL.md"),
      });
      expect(
        result.findings.some((f) => f.code === "name-matches-directory"),
      ).toBe(false);
    });
  });

  it("names a linked skill by its link, not by skillDir (#949)", async () => {
    await withSkill("dev-folder", VALID_FRONTMATTER, async (dir) => {
      // `asm eval` sets skillDir to the link's resolved target.
      const realDir = await realpath(dir);
      const link = join(dirname(dir), "test-skill");
      await symlink(realDir, link);
      const result = await runProvider(skillBestPracticeProviderV1, {
        skillPath: link,
        skillMdPath: join(link, "SKILL.md"),
        skillDir: realDir,
      });
      expect(result.findings).toEqual([]);
      expect(result.passed).toBe(true);
    });
  });

  it("fails when name does not match the parent directory", async () => {
    const result = await runFixture("actual-dir-name");
    expect(result.passed).toBe(false);
    expect(
      result.findings.some((f) => f.code === "name-matches-directory"),
    ).toBe(true);
  });
});

describe("body-line-budget (#902)", () => {
  it("does not warn on a body of exactly 500 lines", async () => {
    const result = await runWithFiles(bodyOfLines(500));
    expect(finding(result, "body-line-budget")).toBeUndefined();
    const check = (
      result.raw as { checks: { id: string; message: string }[] }
    ).checks.find((c) => c.id === "body-line-budget");
    expect(check?.message).toBe("Body is 500 lines (target ≤ 500).");
  });

  it("warns on a body of 501 lines, giving the measured value and target", async () => {
    const result = await runWithFiles(bodyOfLines(501));
    const f = finding(result, "body-line-budget");
    expect(f?.severity).toBe("warning");
    expect(f?.message).toContain("Body is 501 lines; target ≤ 500.");
    expect(result.passed).toBe(true);
  });
});

describe("missing-referenced-file (#902)", () => {
  it("warns when the body cites references/missing.md", async () => {
    const result = await runWithFiles("See `references/missing.md`.\n");
    const f = finding(result, "missing-referenced-file");
    expect(f?.severity).toBe("warning");
    expect(f?.message).toContain("references/missing.md (not found)");
    expect(result.passed).toBe(true);
    expect(result.score).toBeLessThan(100);
  });

  it("accepts cited files that exist, in code, prose and link targets", async () => {
    const result = await runWithFiles(
      [
        "Read `references/guide.md` first.",
        "Then run scripts/check.sh, and see [the template](./templates/report.md#top).",
        "Logo: **assets/logo.png**.",
        "",
      ].join("\n"),
      {
        "references/guide.md": "# Guide\n",
        "scripts/check.sh": "echo ok\n",
        "templates/report.md": "# Report\n",
        "assets/logo.png": "png",
      },
    );
    expect(finding(result, "missing-referenced-file")).toBeUndefined();
    expect(result.score).toBe(100);
  });

  it("skips placeholders, folder mentions, commands and other folders' paths", async () => {
    const result = await runWithFiles(
      [
        "Write `references/<topic>.md`, `scripts/*.py`, `assets/{name}.png` or `templates/x.md`.",
        "Keep detail in `references/` and `scripts/`.",
        "Run `npx tsx scripts/build-catalog.ts` from the repo root.",
        "Use `$SS/scripts/measure.py` or <SKILL_DIR>/scripts/quick_validate.py.",
        "See skills/other/references/guide.md and https://example.com/scripts/x.sh.",
        "```bash",
        "python3 scripts/fenced.py",
        "```",
        "",
      ].join("\n"),
    );
    expect(finding(result, "missing-referenced-file")).toBeUndefined();
  });

  it("reports a cited path behind a link out of the folder as not followed", async () => {
    const result = await runWithFiles(
      "See `references/linked.md` and `assets/outside/logo.png`.\n",
      {},
      async (skillPath, tmpRoot) => {
        await mkdir(join(tmpRoot, "outside"), { recursive: true });
        await writeFile(join(tmpRoot, "outside", "secret.md"), "secret\n");
        await writeFile(join(tmpRoot, "outside", "logo.png"), "png");
        await mkdir(join(skillPath, "references"), { recursive: true });
        await mkdir(join(skillPath, "assets"), { recursive: true });
        await symlink(
          join(tmpRoot, "outside", "secret.md"),
          join(skillPath, "references", "linked.md"),
        );
        await symlink(
          join(tmpRoot, "outside"),
          join(skillPath, "assets", "outside"),
        );
      },
    );
    const f = finding(result, "missing-referenced-file");
    expect(f?.message).toContain("2 of 2 cited file path(s)");
    expect(f?.message).toMatch(
      /references\/linked\.md \(symlink references\/linked\.md -> [^)]*outside[^)]*secret\.md, file, not followed\)/,
    );
    expect(f?.message).toMatch(
      /assets\/outside\/logo\.png \(symlink assets\/outside -> [^)]*, directory, not followed\)/,
    );
    expect(f?.message).not.toContain("secret\n");
  });

  it("reports a cited path that climbs out of the folder", async () => {
    const result = await runWithFiles("See references/../../etc/passwd.\n");
    expect(finding(result, "missing-referenced-file")?.message).toContain(
      "../etc/passwd (leaves the skill folder)",
    );
  });

  it("accepts a cited link that stays inside the folder", async () => {
    const result = await runWithFiles(
      "See `references/alias.md`.\n",
      { "references/real.md": "# Real\n" },
      async (skillPath) => {
        await symlink("real.md", join(skillPath, "references", "alias.md"));
      },
    );
    expect(finding(result, "missing-referenced-file")).toBeUndefined();
  });

  it("walks the folder holding SKILL.md when skillPath is only a label", async () => {
    const tmpRoot = await mkdtemp(
      join(tmpdir(), "skill-best-practice-provider-"),
    );
    try {
      const skillPath = join(tmpRoot, "test-skill");
      await mkdir(join(skillPath, "references"), { recursive: true });
      await writeFile(join(skillPath, "references", "guide.md"), "# Guide\n");
      await writeFile(
        join(skillPath, "SKILL.md"),
        VALID_FRONTMATTER +
          "See `references/guide.md` and `references/missing.md`.\n",
      );
      const result = await runProvider(skillBestPracticeProviderV1, {
        skillPath: "SKILL.md",
        skillMdPath: join(skillPath, "SKILL.md"),
      });
      const f = finding(result, "missing-referenced-file");
      expect(f?.message).toContain("1 of 2 cited file path(s)");
      expect(f?.message).toContain("references/missing.md (not found)");
      expect(f?.message).not.toContain("references/guide.md");
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("caps the listed paths at ten", async () => {
    const body = Array.from(
      { length: 12 },
      (_, i) => `See \`references/gone-${i}.md\`.`,
    ).join("\n");
    const f = finding(
      await runWithFiles(body + "\n"),
      "missing-referenced-file",
    );
    expect(f?.message).toContain("12 of 12 cited file path(s)");
    expect(f?.message).toContain("; +2 more.");
    expect(f?.message).not.toContain("gone-10.md");
  });
});

describe("extractCitedPaths (#902)", () => {
  it("normalizes, deduplicates and strips anchors and trailing punctuation", () => {
    expect(
      extractCitedPaths(
        "See references/a.md, ./references/a.md and [b](references/sub/../b.md#x); also scripts/run.sh.\n",
      ),
    ).toEqual(["references/a.md", "references/b.md", "scripts/run.sh"]);
  });

  it("ignores everything inside fenced blocks, including ~~~ fences", () => {
    expect(
      extractCitedPaths(
        "~~~\nreferences/a.md\n```\nreferences/b.md\n~~~\nreferences/c.md\n",
      ),
    ).toEqual(["references/c.md"]);
  });
});
