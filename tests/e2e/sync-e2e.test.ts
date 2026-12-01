import { fileURLToPath } from "url";
import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { join, resolve, dirname } from "path";
import {
  chmod,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "fs/promises";
import { tmpdir } from "os";
import { spawnCollect } from "../../src/utils/test-spawn";
import { createSshDouble, type SshDouble } from "../../src/sync-test-double";
import { shellQuote } from "../../src/utils/shell-quote";

// `asm sync` with the built CLI on both ends (#919). The ssh test double runs
// the remote command line through `sh -c`, and the remote `asm` is this same
// dist/ with its own sandboxed HOME and config, so the remote install, its
// security audit and its lockfile are real. No network, no real SSH.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIST_BIN = join(ROOT, "dist", "agent-skill-manager.js");

let tmp: string;
let localHome: string;
let remoteHome: string;
let dbl: SshDouble;

async function runSync(args: string[], extra: NodeJS.ProcessEnv = {}) {
  const res = await spawnCollect(["node", DIST_BIN, "sync", ...args], {
    env: {
      ...process.env,
      NO_COLOR: "1",
      HOME: localHome,
      USERPROFILE: localHome,
      ASM_CONFIG_DIR: join(localHome, ".config", "agent-skill-manager"),
      ASM_SYNC_CONNECT_TIMEOUT: "2",
      ...dbl.env(extra),
    },
    cwd: tmp,
  });
  return res;
}

async function writeSkill(home: string, dirName: string, version: string) {
  const dir = join(home, ".claude", "skills", dirName);
  await mkdir(join(dir, "references"), { recursive: true });
  await writeFile(
    join(dir, "SKILL.md"),
    `---\nname: ${dirName}\ndescription: Use when testing asm sync end to end.\nversion: ${version}\n---\n# ${dirName}\n`,
  );
  await writeFile(join(dir, "references", "notes.md"), `notes ${version}\n`);
  // An executable script: the digest hashes the owner-execute bit.
  await writeFile(join(dir, "run.sh"), "#!/bin/sh\necho ok\n");
  await chmod(join(dir, "run.sh"), 0o755);
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "asm-sync-e2e-"));
  localHome = join(tmp, "local-home");
  remoteHome = join(tmp, "remote-user-home");
  await mkdir(localHome, { recursive: true });
  await mkdir(remoteHome, { recursive: true });
  dbl = await createSshDouble(join(tmp, "ssh"), {
    remoteAsm: {
      script: `#!/bin/sh
exec env HOME=${shellQuote(remoteHome)} USERPROFILE=${shellQuote(remoteHome)} ASM_CONFIG_DIR=${shellQuote(join(remoteHome, ".config", "agent-skill-manager"))} NO_COLOR=1 ${shellQuote(process.execPath)} ${shellQuote(DIST_BIN)} "$@"
`,
    },
  });
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("E2E: asm sync", () => {
  test("compare, push through the remote asm, then everything is the same", async () => {
    await writeSkill(localHome, "only-here-skill", "1.0.0");
    await writeSkill(localHome, "bumped-skill", "1.2.0");
    await writeSkill(remoteHome, "bumped-skill", "1.1.0");
    await writeSkill(remoteHome, "remote-only-skill", "0.1.0");

    const dry = await runSync(["devbox", "--dry-run"]);
    expect(dry.exitCode, dry.stderr).toBe(0);
    expect(dry.stdout).toMatch(/Only here \(1\)\n\s+\+ only-here-skill/);
    expect(dry.stdout).toMatch(
      /Newer here \(1\)\n\s+↑ bumped-skill\s+1\.2\.0\s+\(devbox: 1\.1\.0\)/,
    );
    expect(dry.stdout).toMatch(/Only on devbox \(1\)\n\s+remote-only-skill/);
    expect(dry.stdout).toContain("Dry run: would install 2 skills on devbox");
    expect(await readdir(join(remoteHome, ".claude", "skills"))).toEqual([
      "bumped-skill",
      "remote-only-skill",
    ]);

    const push = await runSync(["devbox", "--all", "-y"]);
    expect(push.exitCode, push.stderr).toBe(0);
    expect(push.stdout).toContain("2 installed, 0 skipped, 0 failed on devbox");

    // Installed by the remote asm: files, lockfile entry, temp folder gone.
    expect(
      await readFile(
        join(remoteHome, ".claude", "skills", "only-here-skill", "SKILL.md"),
        "utf-8",
      ),
    ).toContain("version: 1.0.0");
    expect(
      await readFile(
        join(
          remoteHome,
          ".claude",
          "skills",
          "bumped-skill",
          "references",
          "notes.md",
        ),
        "utf-8",
      ),
    ).toBe("notes 1.2.0\n");
    const lock = JSON.parse(
      await readFile(
        join(remoteHome, ".config", "agent-skill-manager", ".skill-lock.json"),
        "utf-8",
      ),
    );
    expect(lock.skills["only-here-skill"]).toMatchObject({
      sourceType: "local",
      provider: "claude",
      scope: "global",
    });
    expect(await readdir(dbl.remoteTmp)).toEqual([]);

    // The remote copy now has the same digest as the local one.
    const after = await runSync(["devbox", "--dry-run", "--json"]);
    expect(after.exitCode, after.stderr).toBe(0);
    const out = JSON.parse(after.stdout);
    expect(out.counts).toEqual({
      "only-here": 0,
      "newer-here": 0,
      "newer-there": 0,
      "only-there": 1,
      same: 2,
    });
  }, 120_000);

  test("an ssh that would prompt is killed within the bound", async () => {
    const started = Date.now();
    const res = await runSync(["devbox", "--dry-run"], {
      FAKE_SSH_MODE: "prompt",
    });
    expect(res.exitCode).toBe(1);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(res.stderr).toContain('Run "ssh devbox" once in a terminal');
  }, 30_000);
});
