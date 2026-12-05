// Property test for e39fdac (#106): a name resolved from the registry was
// turned into "github:<author>/<owner>/<repo>#<commit>", doubling the owner,
// so the source no longer parsed. The commit message documents the property:
// the source is "github:author/repo", built from the manifest's repository
// URL alone. Observed through the "parsed source" debug line of parseSource.
import { afterEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCliInProcess } from "../cli-test-harness";

const SEED = 106;

interface Sandbox {
  root: string;
  home: string;
  cfg: string;
  project: string;
  env: NodeJS.ProcessEnv;
}

// A throwaway HOME, config dir and working directory under one temp root.
async function makeSandbox(): Promise<Sandbox> {
  const root = await mkdtemp(join(tmpdir(), "asm-prop-e39fdac-"));
  const home = join(root, "home");
  const cfg = join(root, "cfg");
  const project = join(root, "project");
  for (const dir of [home, cfg, project]) await mkdir(dir, { recursive: true });
  return { root, home, cfg, project, env: { HOME: home, ASM_CONFIG_DIR: cfg } };
}

interface Entry {
  name: string;
  author: string;
  owner: string;
  repo: string;
  commit: string;
  skillPath: string | undefined;
}

const entry: fc.Arbitrary<Entry> = fc.record({
  name: fc.stringMatching(/^[a-z][a-z0-9]{2,8}$/),
  author: fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{1,8}$/),
  owner: fc.stringMatching(/^[a-z][a-z0-9]{1,8}$/),
  repo: fc.stringMatching(/^[a-z][a-z0-9-]{0,8}[a-z0-9]$/),
  commit: fc.stringMatching(/^[0-9a-f]{40}$/),
  skillPath: fc.option(
    fc
      .array(fc.stringMatching(/^[a-z][a-z0-9-]{0,6}$/), {
        minLength: 1,
        maxLength: 3,
      })
      .map((parts) => parts.join("/")),
    { nil: undefined },
  ),
});

function stubRegistry(e: Entry): void {
  const index = {
    generated_at: "2026-01-01T00:00:00Z",
    manifests: [
      {
        name: e.name,
        author: e.author,
        description: "A registry skill",
        repository: `https://github.com/${e.owner}/${e.repo}`,
        commit: e.commit,
        security_verdict: "pass",
        published_at: "2026-01-01T00:00:00Z",
        ...(e.skillPath ? { skill_path: e.skillPath } : {}),
      },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify(index), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ),
  );
}

// The run stops at the --path check, which comes after the source is parsed
// and before git or the network is used.
async function resolveAndParse(e: Entry, scoped: boolean) {
  const box = await makeSandbox();
  try {
    stubRegistry(e);
    const res = await runCliInProcess(
      [
        "install",
        scoped ? `${e.author}/${e.name}` : e.name,
        "--path",
        "../outside",
        "--no-cache",
        "--json",
        "-V",
      ],
      {
        env: {
          ...box.env,
          ASM_REGISTRY_CACHE: join(box.root, "registry-cache.json"),
        },
        cwd: box.project,
      },
    );
    return res;
  } finally {
    vi.unstubAllGlobals();
    await rm(box.root, { recursive: true, force: true });
  }
}

function expectParsedOnce(
  res: { stdout: string; stderr: string; exitCode: number },
  e: Entry,
): void {
  expect(res.stderr).toContain(
    `install: parsed source -> owner=${e.owner} repo=${e.repo} ref=${e.commit} subpath=${e.skillPath ?? "null"}`,
  );
  const out = JSON.parse(res.stdout) as { success: boolean; error: string };
  expect(out.success).toBe(false);
  expect(out.error).toContain("escapes the repository");
  expect(out.error).not.toContain("invalid characters");
  expect(res.exitCode).toBe(1);
}

describe("registry resolution builds github:owner/repo once (e39fdac, #106)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("parses to the owner, repo and commit of the manifest for any author", async () => {
    await fc.assert(
      fc.asyncProperty(entry, fc.boolean(), async (e, scoped) => {
        expectParsedOnce(await resolveAndParse(e, scoped), e);
      }),
      { seed: SEED, numRuns: 20 },
    );
  });

  it("handles the reported shape: the author is also the repository owner", async () => {
    const e: Entry = {
      name: "code-review",
      author: "luongnv89",
      owner: "luongnv89",
      repo: "skills",
      commit: "0123456789abcdef0123456789abcdef01234567",
      skillPath: undefined,
    };
    expectParsedOnce(await resolveAndParse(e, false), e);
    expectParsedOnce(await resolveAndParse(e, true), e);
  });
});
