import { execFileSync } from "child_process";
import { describe, expect, it, vi } from "vitest";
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
import * as evaluatorFiles from "../../../../evaluator-files";
import { runProvider } from "../../../runner";
import { extractCitedPaths, skillBestPracticeProviderV1 } from "./index";

vi.mock("../../../../evaluator-files", async (importOriginal) => {
  const orig =
    await importOriginal<typeof import("../../../../evaluator-files")>();
  return {
    ...orig,
    listSkillFiles: vi.fn(orig.listSkillFiles),
  };
});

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

describe("uncited-on-demand-file (#951)", () => {
  type Check = { id: string; passed: boolean; advisory?: boolean };
  const uncitedCheck = (result: Awaited<ReturnType<typeof runProvider>>) =>
    (result.raw as { checks: Check[] }).checks.find(
      (c) => c.id === "uncited-on-demand-file",
    );

  it("passes when every on-demand file is cited", async () => {
    const result = await runWithFiles(
      "Read [a](references/a.md) and run `scripts/run.sh`.\n",
      { "references/a.md": "# A\n", "scripts/run.sh": "echo ok\n" },
    );
    expect(finding(result, "uncited-on-demand-file")).toBeUndefined();
    expect(uncitedCheck(result)).toMatchObject({
      passed: true,
      advisory: true,
    });
  });

  it("warns on a shipped file SKILL.md never cites, without changing the score", async () => {
    const body = "Read [a](references/a.md).\n";
    const cited = { "references/a.md": "# A\n" };
    const before = await runWithFiles(body, cited);
    const result = await runWithFiles(body, {
      ...cited,
      "references/b.md": "# B\n",
    });
    const f = finding(result, "uncited-on-demand-file");
    expect(f?.severity).toBe("warning");
    expect(f?.message).toContain(
      "1 of 2 on-demand file(s) are not cited from SKILL.md or a file it cites",
    );
    expect(f?.message).toContain(": references/b.md.");
    expect(f?.message).not.toContain("references/a.md");
    expect(result.score).toBe(before.score);
    expect(result.passed).toBe(before.passed);
    expect(result.categories[0]).toMatchObject({
      score: before.categories[0]?.score,
      max: before.categories[0]?.max,
    });
  });

  it("lists every uncited file, sorted, with no cap", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 12; i++) files[`references/r${i}.md`] = "# R\n";
    const f = finding(
      await runWithFiles("No citations.\n", files),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain("12 of 12 on-demand file(s)");
    expect(f?.message).toContain("references/r11.md");
    expect(f?.message).not.toContain("more");
  });

  it("accepts files cited one hop away: a routing page or a cited script", async () => {
    const result = await runWithFiles(
      "Start at `references/index.md`. Run `scripts/build.sh`.\n",
      {
        "references/index.md":
          "# Index\n\n- [B](b.md)\n- [C](./sub/c.md#top)\n- references/d.md\n",
        "references/b.md": "# B\n",
        "references/sub/c.md": "# C\n",
        "references/d.md": "# D\n",
        "scripts/build.sh": 'cat "$(dirname "$0")/../assets/tpl.json"\n',
        "assets/tpl.json": "{}\n",
      },
    );
    expect(finding(result, "uncited-on-demand-file")).toBeUndefined();
  });

  it("flags a file cited only from an uncited file, and that file", async () => {
    const f = finding(
      await runWithFiles("Read `references/a.md`.\n", {
        "references/a.md": "# A\n",
        "references/orphan.md": "See references/deep.md and [d](deep.md).\n",
        "references/deep.md": "# Deep\n",
      }),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain(": references/deep.md; references/orphan.md.");
  });

  it("does not follow a second hop", async () => {
    const f = finding(
      await runWithFiles("Read `references/a.md`.\n", {
        "references/a.md": "See [b](b.md).\n",
        "references/b.md": "See [c](c.md).\n",
        "references/c.md": "# C\n",
      }),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain(": references/c.md.");
  });

  it("counts a path named in a fenced block or a command, which the agent reads", async () => {
    const result = await runWithFiles(
      [
        "Read `references/a.md`. Run `python3 scripts/check.py <dir>`.",
        "",
        "```bash",
        'python3 "$SKILL_DIR/scripts/fenced.py"',
        "python -m scripts.module_form",
        "```",
        "",
      ].join("\n"),
      {
        "references/a.md": "~~~\n[x](hop-fenced.md)\n~~~\n",
        "references/hop-fenced.md": "# Hop\n",
        "scripts/check.py": "print('ok')\n",
        "scripts/fenced.py": "print('ok')\n",
        "scripts/module_form.py": "print('ok')\n",
        "scripts/__init__.py": "",
      },
    );
    expect(finding(result, "uncited-on-demand-file")).toBeUndefined();
    // The reverse check still reads only prose citations.
    expect(finding(result, "missing-referenced-file")).toBeUndefined();
  });

  it("never flags evals/ data, licence files, package markers or tool litter", async () => {
    const result = await runWithFiles("No citations.\n", {
      "evals/evals.json": "{}\n",
      "assets/LICENSE.txt": "MIT\n",
      "assets/fonts/LICENCE": "OFL\n",
      "scripts/COPYING": "GPL\n",
      "references/evals/case.md": "# Case\n",
      "scripts/__init__.py": "",
      "scripts/__pycache__/x.cpython-312.pyc": "bytes",
      "references/.gitkeep": "",
      "assets/LICENSE-MIT": "MIT\n",
      "assets/LICENSE-APACHE.txt": "Apache\n",
      "assets/LICENSE-2.0.txt": "Apache\n",
    });
    expect(finding(result, "uncited-on-demand-file")).toBeUndefined();
  });

  it("still flags files whose names only start like a licence", async () => {
    const f = finding(
      await runWithFiles("No citations.\n", {
        "scripts/license_check.py": "print('ok')\n",
        "references/copying-files.md": "# Copying\n",
        "references/licenses-overview.md": "# Licenses\n",
      }),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain(
      ": references/copying-files.md; references/licenses-overview.md; scripts/license_check.py.",
    );
  });

  it("matches a licence-like name in linear time", async () => {
    // `[0-9.]+` inside the repeated suffix group backtracked exponentially
    // on a run of dots: this one name took minutes.
    const name = `references/LICENSE-${".".repeat(60)}x`;
    const started = Date.now();
    const f = finding(
      await runWithFiles("No citations.\n", { [name]: "x\n" }),
      "uncited-on-demand-file",
    );
    expect(Date.now() - started).toBeLessThan(5000);
    expect(f?.message).toContain(name);
  });

  it("counts a script run through a script-dir variable, by its bare name", async () => {
    const result = await runWithFiles(
      'Set `here` to the scripts/ folder, then run `python3 "$here/run.py"`.\n',
      { "scripts/run.py": "print('ok')\n" },
    );
    expect(finding(result, "uncited-on-demand-file")).toBeUndefined();
  });

  it("does not count a plain word that matches an extensionless file", async () => {
    const f = finding(
      await runWithFiles("Then deploy the app. Run `scripts/check.sh`.\n", {
        "scripts/deploy": "#!/bin/sh\n",
        "scripts/check.sh": "echo ok\n",
      }),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain(": scripts/deploy.");
  });

  it("does not count a bare name that two files in the skill share", async () => {
    const f = finding(
      await runWithFiles('Run `python3 "$here/run.py"`.\n', {
        "scripts/run.py": "print('new')\n",
        "scripts/old/run.py": "print('old')\n",
      }),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain(": scripts/old/run.py; scripts/run.py.");
  });

  it("does not let a never-cited file make a bare name ambiguous", async () => {
    const result = await runWithFiles('Run `python3 "$here/run.py"`.\n', {
      "scripts/run.py": "print('ok')\n",
      "evals/run.py": "print('eval')\n",
      "assets/LICENSE.txt": "MIT\n",
      "references/LICENSE.txt": "MIT\n",
    });
    expect(finding(result, "uncited-on-demand-file")).toBeUndefined();
  });

  it("tokenizes one very long word in linear time", async () => {
    // Without the token regex's lookbehind, a match restarts at every
    // character of a word: 100,000 characters took about 28 s.
    const started = Date.now();
    const result = await runWithFiles(
      `Read \`references/a.md\`. ${"a".repeat(100_000)}\n`,
      { "references/a.md": "# A\n" },
    );
    expect(Date.now() - started).toBeLessThan(5000);
    expect(finding(result, "uncited-on-demand-file")).toBeUndefined();
  });

  it.each([
    ["a link opener run in a cited page", "references/a.md", "](", ""],
    ["a dot run inside a token", "references/a.md", ".", "a", "x"],
    ["a slash run inside a token", "references/a.md", "/", "a", "x"],
    [
      "a dot run before the end of a cited path",
      "references/a.md",
      ".",
      "references/",
      "x",
    ],
    [
      "a dot run after `from` in a cited script",
      "scripts/a.py",
      ".",
      "from ",
      "x",
    ],
  ])(
    "reads %s in linear time",
    async (_label, page, unit, prefix, suffix = "") => {
      // Each of these backtracked quadratically: 128 KiB took 20 s or more.
      const started = Date.now();
      const result = await runWithFiles(`Read \`${page}\`.\n`, {
        [page]: `${prefix}${unit.repeat(131_072)}${suffix}\n`,
        "references/b.md": "# B\n",
      });
      expect(Date.now() - started).toBeLessThan(5000);
      expect(finding(result, "uncited-on-demand-file")?.message).toContain(
        ": references/b.md.",
      );
    },
  );

  it("counts a bare name in SKILL.md or in a page it cites", async () => {
    const result = await runWithFiles(
      [
        "`references/` holds:",
        "",
        "| File | Use |",
        "| --- | --- |",
        "| `guide.md` | the full flow |",
        "",
        "Read `references/a.md` first.",
        "",
      ].join("\n"),
      {
        "references/guide.md": "# Guide\n",
        "references/a.md": "Then read `b.md`.\n",
        "references/b.md": "# B\n",
      },
    );
    expect(finding(result, "uncited-on-demand-file")).toBeUndefined();
  });

  it("counts what a script run by bare name imports, one hop only", async () => {
    const f = finding(
      await runWithFiles('Run `python3 "$here/agent.py" start`.\n', {
        "scripts/agent.py": "import hclib\n",
        "scripts/hclib.py": "import deep\n",
        "scripts/deep.py": "",
      }),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain("1 of 3 on-demand file(s)");
    expect(f?.message).toContain(": scripts/deep.py.");
  });

  it("never reads SKILL.md as its own hop, so frontmatter is not routing", async () => {
    const frontmatter = VALID_FRONTMATTER.replace(
      "  author: Test\n",
      "  author: Test\n  docs: references/a.md\n",
    );
    for (const body of ["No citations.\n", "This SKILL.md file is short.\n"]) {
      const f = finding(
        await runWithFiles(
          body,
          { "references/a.md": "# A\n" },
          async (skillPath) => {
            await writeFile(join(skillPath, "SKILL.md"), frontmatter + body);
          },
        ),
        "uncited-on-demand-file",
      );
      expect(f?.message).toContain(": references/a.md.");
    }
  });

  it("decodes SKILL.md's own Markdown links", async () => {
    const result = await runWithFiles("See [a](references/my%20file.md).\n", {
      "references/my file.md": "# A\n",
    });
    expect(finding(result, "uncited-on-demand-file")).toBeUndefined();
  });

  it("does not count a URL or another skill's path, but counts ../ inside the skill", async () => {
    const f = finding(
      await runWithFiles(
        "See https://example.com/references/a.md and ../other/references/b.md. Start at `references/index.md`.\n",
        {
          "references/a.md": "# A\n",
          "references/b.md": "# B\n",
          "references/index.md": "Run ../scripts/run.sh when done.\n",
          "scripts/run.sh": "echo ok\n",
        },
      ),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain(
      "2 of 4 on-demand file(s) are not cited from SKILL.md or a file it cites, so an agent never loads them: references/a.md; references/b.md.",
    );
  });

  it("does not count a ./../ path that leaves the skill", async () => {
    const f = finding(
      await runWithFiles("See ./../other/references/b.md.\n", {
        "references/b.md": "# B\n",
      }),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain(": references/b.md.");
  });

  it("resolves a ../ path from the page that names it", async () => {
    const f = finding(
      await runWithFiles("Start at `references/sub/page.md`.\n", {
        "references/sub/page.md": "Then read ../b.md.\n",
        "references/b.md": "# B\n",
        "scripts/b.md": "# Other B\n",
      }),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain("1 of 3 on-demand file(s)");
    expect(f?.message).toContain(": scripts/b.md.");
  });

  it("reads at most 512 KiB of a hop file", async () => {
    const f = finding(
      await runWithFiles("Read `references/big.md`.\n", {
        "references/big.md": "[b](b.md)\n" + "x".repeat(600 * 1024),
        "references/b.md": "# B\n",
      }),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain(": references/b.md.");
  });

  it("strips control bytes from the listed file names", async () => {
    const f = finding(
      await runWithFiles("No citations.\n", {
        "references/evil\u001b[31m\u0007.md": "# Evil\n",
      }),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain("references/evil");
    const codes = [...(f?.message ?? "")].map((c) => c.charCodeAt(0));
    expect(codes.some((c) => c < 0x20 || c === 0x7f)).toBe(false);
  });

  it("covers the files under a cited subfolder, not under a bare top folder", async () => {
    const f = finding(
      await runWithFiles("Fonts live in `assets/fonts`; see references/.\n", {
        "assets/fonts/a.ttf": "ttf",
        "references/r.md": "# R\n",
      }),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain("1 of 2 on-demand file(s)");
    expect(f?.message).toContain(": references/r.md.");
  });

  it("covers the files under a subfolder named with a trailing slash or glob", async () => {
    const f = finding(
      await runWithFiles(
        "Copy `assets/template/` and the `assets/fonts/*.ttf` files. Read [api](references/api/a.md).\n",
        {
          "assets/template/index.html": "<html></html>\n",
          "assets/template/kit/kit.css": "body{}\n",
          "assets/fonts/a.ttf": "ttf",
          "references/api/a.md": "# A\n",
          "references/api/b.md": "# B\n",
        },
      ),
      "uncited-on-demand-file",
    );
    // Citing one file in references/api/ does not cover its sibling.
    expect(f?.message).toContain("1 of 5 on-demand file(s)");
    expect(f?.message).toContain(": references/api/b.md.");
  });

  it("counts the modules a cited Python script imports, and only one hop", async () => {
    const f = finding(
      await runWithFiles("Run `python3 scripts/main.py <dir>`.\n", {
        "scripts/main.py":
          "import os, helper\nfrom .rel import x\nfrom scripts.root_mod import y\nfrom pkg.sub import z\n",
        "scripts/helper.py": "import deep\n",
        "scripts/rel.py": "",
        "scripts/root_mod.py": "",
        "scripts/pkg/sub.py": "",
        "scripts/deep.py": "",
      }),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain("1 of 6 on-demand file(s)");
    expect(f?.message).toContain(": scripts/deep.py.");
  });

  it("never follows or reads a symlink out of the folder", async () => {
    const result = await runWithFiles(
      "Read `references/a.md` and `references/out.md`.\n",
      {
        "references/a.md": "# A\n",
        "references/target.md": "# Only the outside file cites me\n",
      },
      async (skillPath, tmpRoot) => {
        await mkdir(join(tmpRoot, "outside"), { recursive: true });
        await writeFile(
          join(tmpRoot, "outside", "out.md"),
          "See references/target.md\n",
        );
        await writeFile(join(tmpRoot, "outside", "logo.png"), "png");
        await symlink(
          join(tmpRoot, "outside", "out.md"),
          join(skillPath, "references", "out.md"),
        );
        await symlink(join(tmpRoot, "outside"), join(skillPath, "assets"));
      },
    );
    const f = finding(result, "uncited-on-demand-file");
    // The outside file's citation is never read, and nothing behind a
    // link out of the folder is listed as an on-demand file.
    expect(f?.message).toContain("1 of 2 on-demand file(s)");
    expect(f?.message).toContain(": references/target.md.");
    expect(f?.message).not.toContain("out.md");
    expect(f?.message).not.toContain("logo.png");
  });

  it("does not count URLs whose query, userinfo or ~ part holds a file path (#961 F2)", async () => {
    const f = finding(
      await runWithFiles(
        [
          "See https://e.com/view?file=a.md",
          "and https://user@e.com/references/b.md",
          "and https://e.com/~x/references/c.md",
          "and https://e.com/view?file=references/d.md.",
          "",
        ].join("\n"),
        {
          "references/a.md": "# A\n",
          "references/b.md": "# B\n",
          "references/c.md": "# C\n",
          "references/d.md": "# D\n",
        },
      ),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain(
      "4 of 4 on-demand file(s) are not cited from SKILL.md or a file it cites, so an agent never loads them: references/a.md; references/b.md; references/c.md; references/d.md.",
    );
  });

  it("does not count home or absolute paths into another skill (#961 F2)", async () => {
    const f = finding(
      await runWithFiles(
        "Read ~/.claude/skills/other/references/a.md and /opt/skills/other/references/b.md.\n",
        {
          "references/a.md": "# A\n",
          "references/b.md": "# B\n",
        },
      ),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain(
      "2 of 2 on-demand file(s) are not cited from SKILL.md or a file it cites, so an agent never loads them: references/a.md; references/b.md.",
    );
  });

  it("does not count a mid-path .. that climbs out of the skill (#961 F2)", async () => {
    const f = finding(
      await runWithFiles(
        "See other/../../other/references/a.md and references/sub/../ok.md.\n",
        {
          "references/a.md": "# A\n",
          "references/ok.md": "# OK\n",
        },
      ),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain("1 of 2 on-demand file(s)");
    expect(f?.message).toContain(": references/a.md.");
    expect(f?.message).not.toContain("references/ok.md");
  });

  it("does not let the tail of an outside path hide an asset (#961 F2)", async () => {
    const f = finding(
      await runWithFiles(
        "Edit ~/.config/tool/config.json or /etc/tool/config.json.\n",
        {
          "assets/config.json": "{}\n",
        },
      ),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain(": assets/config.json.");
  });

  it("does not let citing a wrong folder hide a same-named file (#961 N-e)", async () => {
    const f = finding(
      await runWithFiles("Run `python3 evals/run.py`.\n", {
        "scripts/run.py": "print('ok')\n",
      }),
      "uncited-on-demand-file",
    );
    expect(f?.message).toContain(": scripts/run.py.");
  });

  it("still counts dynamic-prefixed, own-skill-prefixed, and strikethrough citations (#961)", async () => {
    const result = await runWithFiles(
      [
        'Run `"${SKILL_DIR}/scripts/a.py"` and `<SKILL_DIR>/scripts/b.py`.',
        "Read skills/test-skill/references/c.md and ~~references/d.md~~.",
        "",
      ].join("\n"),
      {
        "scripts/a.py": "print('a')\n",
        "scripts/b.py": "print('b')\n",
        "references/c.md": "# C\n",
        "references/d.md": "# D\n",
      },
    );
    expect(finding(result, "uncited-on-demand-file")).toBeUndefined();
  });

  it("distinguishes depth-limited cited paths from missing files, accepts visited ancestors, and reports incomplete advisory walks (#961)", async () => {
    const spy = vi.mocked(evaluatorFiles.listSkillFiles);
    const orig = spy.getMockImplementation()!;
    spy.mockImplementation(async (...args) => {
      const walk = await orig(...args);
      return {
        ...walk,
        depthLimited: ["references/guides/deep"],
      };
    });
    try {
      // Citing a known existing ancestor folder with no listed files under it
      // must pass missing-referenced-file rather than reporting (not found).
      const ancestorOnly = await runWithFiles("See `references/guides`.\n", {});
      expect(finding(ancestorOnly, "missing-referenced-file")).toBeUndefined();
      expect(ancestorOnly.passed).toBe(true);

      const onlyDepth = await runWithFiles(
        "Read `references/guides/deep/guide.md`.\n",
        {},
      );
      const depthOnlyFinding = finding(onlyDepth, "missing-referenced-file");
      expect(depthOnlyFinding?.message).toContain(
        "could not be checked because the folder exceeds the maximum walk depth",
      );
      expect(depthOnlyFinding?.message).toContain(
        "references/guides/deep/guide.md (not checked: references/guides/deep is past the maximum walk depth)",
      );
      expect(depthOnlyFinding?.message).not.toContain("(not found)");

      const advisory = finding(onlyDepth, "uncited-on-demand-file");
      expect(advisory?.message).toContain(
        "Walk stopped at maximum depth for 1 folder(s) (references/guides/deep); files below were not checked",
      );
      expect(onlyDepth.passed).toBe(true);

      // Mixed: visited ancestor passes; stopped folder and its descendant are
      // reported as not checked; truly missing sibling/prefix paths are not found.
      const mixed = await runWithFiles(
        "See `references/guides`, `references/guides/deep`, `references/guides/deep/guide.md`, `references/guides/missing.md`, and `references/guide`.\n",
        {},
      );
      const mixedFinding = finding(mixed, "missing-referenced-file");
      expect(mixedFinding?.message).toContain("4 of 5 cited file path(s)");
      expect(mixedFinding?.message).not.toContain(
        "references/guides (not found)",
      );
      expect(mixedFinding?.message).toContain(
        "references/guides/deep (not checked: references/guides/deep is past the maximum walk depth)",
      );
      expect(mixedFinding?.message).toContain(
        "references/guides/deep/guide.md (not checked: references/guides/deep is past the maximum walk depth)",
      );
      expect(mixedFinding?.message).toContain(
        "references/guides/missing.md (not found)",
      );
      expect(mixedFinding?.message).toContain("references/guide (not found)");
    } finally {
      spy.mockImplementation(orig);
    }
  });

  it.skipIf(process.platform === "win32")(
    "handles a depth-1000 folder and 1 MiB of deep path tokens fast (#961 F1)",
    async () => {
      const tmpRoot = await mkdtemp(
        join(tmpdir(), "skill-best-practice-depth-"),
      );
      const skillPath = join(tmpRoot, "test-skill");
      await mkdir(skillPath, { recursive: true });
      execFileSync(
        process.execPath,
        [
          "-e",
          `const fs = require("fs");
           fs.mkdirSync("references");
           process.chdir("references");
           for (let i = 0; i < 999; i++) { fs.mkdirSync("a"); process.chdir("a"); }
           fs.writeFileSync("leaf.md", "# deep\\n");`,
        ],
        { cwd: skillPath },
      );
      try {
        const deepToken = `${"a/".repeat(500)}leaf.md`;
        const body = `${deepToken}\n`.repeat(1024);
        await writeFile(join(skillPath, "SKILL.md"), VALID_FRONTMATTER + body);
        const started = Date.now();
        const result = await runProvider(skillBestPracticeProviderV1, {
          skillPath,
          skillMdPath: join(skillPath, "SKILL.md"),
        });
        expect(Date.now() - started).toBeLessThan(5000);
        expect(result.passed).toBe(true);
      } finally {
        execFileSync(
          process.execPath,
          [
            "-e",
            `const fs = require("fs");
             const refs = "references";
             if (fs.existsSync(refs)) {
               process.chdir(refs);
               let d = 0;
               while (fs.existsSync("a")) { process.chdir("a"); d++; }
               if (fs.existsSync("leaf.md")) fs.unlinkSync("leaf.md");
               for (let i = 0; i < d; i++) { process.chdir(".."); fs.rmdirSync("a"); }
             }`,
          ],
          { cwd: skillPath },
        );
        await rm(tmpRoot, { recursive: true, force: true });
      }
    },
  );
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
