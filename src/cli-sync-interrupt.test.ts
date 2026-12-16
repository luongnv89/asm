import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { join } from "path";
import { tmpdir } from "os";
import { chmod, mkdtemp, mkdir, readdir, rm, writeFile } from "fs/promises";
import { spawn } from "child_process";
import { CLI_BIN } from "./cli-test-harness";
import { createSshDouble, type SshDouble } from "./sync-test-double";
import { DIGEST_SCHEME } from "./exporter";

// The Ctrl-C tests of `asm sync`, apart from src/cli-sync.test.ts so they run
// in a worker of their own beside it: the hung-`rm` test waits about 33 s of
// real time on the 30 s cleanup bound of removeDir in src/sync.ts, which no
// test can shorten. See docs/AGENT_ENVIRONMENT.md.

const onPosix = process.platform !== "win32";

let tmp: string;
let home: string;
let cfg: string;
let dbl: SshDouble;
let exportFile: string;

async function writeSkill(
  dirName: string,
  fm: { name?: string; version?: string },
  body = "# body\n",
): Promise<string> {
  const dir = join(home, ".claude", "skills", dirName);
  await mkdir(dir, { recursive: true });
  const name = fm.name ?? dirName;
  await writeFile(
    join(dir, "SKILL.md"),
    `---\nname: ${JSON.stringify(name)}\ndescription: test skill\nversion: ${fm.version ?? "1.0.0"}\n---\n${body}`,
  );
  return dir;
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "asm-sync-cli-"));
  home = join(tmp, "home");
  cfg = join(tmp, "cfg");
  await mkdir(home, { recursive: true });
  await mkdir(cfg, { recursive: true });
  dbl = await createSshDouble(join(tmp, "ssh"));
  exportFile = join(tmp, "remote-export.json");
  // An empty remote inventory: everything here is only on this machine.
  await writeFile(
    exportFile,
    JSON.stringify({
      version: 1,
      exportedAt: new Date().toISOString(),
      digest: DIGEST_SCHEME,
      skills: [],
    }),
  );
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe.skipIf(!onPosix)("asm sync: review round 1 (#954)", () => {
  const isAlive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  /**
   * Start a real `asm sync devbox --all -y` child, wait for `ready`, send
   * SIGINT to the asm process only (so only asm's own handler can stop the
   * ssh call in flight), and return what happened.
   */
  async function interruptPush(
    extraEnv: NodeJS.ProcessEnv,
    ready: () => Promise<boolean>,
  ) {
    const tsx = join(process.cwd(), "node_modules", ".bin", "tsx");
    const child = spawn(tsx, [CLI_BIN, "sync", "devbox", "--all", "-y"], {
      env: {
        ...process.env,
        ...dbl.env({
          FAKE_REMOTE_EXPORT: exportFile,
          ASM_SYNC_CONNECT_TIMEOUT: "2",
          ...extraEnv,
        }),
        HOME: home,
        USERPROFILE: home,
        ASM_CONFIG_DIR: cfg,
        NO_COLOR: "1",
      },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    let stdout = "";
    child.stderr.on("data", (c) => (stderr += c));
    child.stdout.on("data", (c) => (stdout += c));
    const exited = new Promise<number | null>((res) =>
      child.on("exit", (code) => res(code)),
    );
    try {
      const deadline = Date.now() + 90_000; // tsx starts slowly on a loaded host
      while (!(await ready())) {
        if (Date.now() > deadline) throw new Error(`not ready: ${stderr}`);
        await new Promise((r) => setTimeout(r, 100));
      }
      // The ssh call in flight now, by its recorded pid.
      const pids = await dbl.sshPids();
      const inFlight = pids[pids.length - 1];
      child.kill("SIGINT");
      const code = await exited;
      // Before the group cleanup below: did asm itself stop the ssh call?
      const inFlightAlive = isAlive(inFlight);
      // Any ssh call asm started, including after the Ctrl-C, still running.
      const leftAlive = (await dbl.sshPids()).filter(isAlive);
      return { code, stdout, stderr, inFlightAlive, leftAlive };
    } finally {
      // The fake remote's `sleep` is ours: end the whole group.
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        // already gone
      }
    }
  }

  test("N1: Ctrl-C during a push kills the ssh call, removes the temp folder, exits 130", async () => {
    await writeSkill("slow-a", {});
    await writeSkill("slow-b", {});
    const r = await interruptPush({ FAKE_ASM_INSTALL_SLEEP: "30" }, async () =>
      (await dbl.asmCalls()).some((c) => c.argv[0] === "install"),
    );
    expect(r.code).toBe(130);
    expect(r.stderr).toContain(
      "Interrupted: removing the temp folder on devbox",
    );
    expect(await readdir(dbl.remoteTmp)).toEqual([]);
    // The install's ssh process was killed by asm, not left running.
    expect(r.inFlightAlive).toBe(false);
    // The second skill was never started.
    expect(
      (await dbl.asmCalls()).filter((c) => c.argv[0] === "install").length,
    ).toBe(1);
    // Review nit 2: the skill in flight reads as interrupted, like the
    // skills after it; nothing reports a failure.
    expect(r.stderr).toMatch(/slow-a\s+skipped: interrupted/);
    expect(r.stderr).toMatch(/slow-b\s+skipped: interrupted/);
    expect(r.stderr).not.toMatch(/failed|Error: Interrupted/);
    expect(r.stdout).not.toMatch(/[1-9] failed/);
  }, 150_000);

  test("nit 4: Ctrl-C before any push (ssh waiting on the inventory) kills that ssh", async () => {
    await writeSkill("a", {});
    const r = await interruptPush(
      { FAKE_SSH_MODE: "prompt", ASM_SYNC_CONNECT_TIMEOUT: "20" },
      // The pid file is written just after the call's argv file.
      async () => (await dbl.sshPids().catch(() => [])).length >= 1,
    );
    expect(r.code).toBe(130);
    expect(r.inFlightAlive).toBe(false);
    expect(await readdir(dbl.remoteTmp)).toEqual([]);
  }, 150_000);

  test("Ctrl-C while the remote rm hangs leaves no ssh call running after asm exits", async () => {
    await writeSkill("slow-a", {});
    await writeFile(
      join(dbl.remoteBin, "rm"),
      '#!/bin/sh\nsleep 100\nexec /bin/rm "$@"\n',
    );
    await chmod(join(dbl.remoteBin, "rm"), 0o755);
    const r = await interruptPush({ FAKE_ASM_INSTALL_SLEEP: "30" }, async () =>
      (await dbl.asmCalls()).some((c) => c.argv[0] === "install"),
    );
    expect(r.code).toBe(130);
    expect(r.stderr).toContain("remove it by hand");
    expect(r.leftAlive).toEqual([]);
  }, 150_000);

  test("nit 4: Ctrl-C while the temp folder is being made still removes it", async () => {
    await writeSkill("slow-a", {});
    const r = await interruptPush({ FAKE_MKDIR_SLEEP: "30" }, async () =>
      (await readdir(dbl.remoteTmp)).some((n) => n.startsWith("asm-sync.")),
    );
    expect(r.code).toBe(130);
    expect(r.stderr).toContain(
      "Interrupted: removing the temp folder on devbox",
    );
    expect(await readdir(dbl.remoteTmp)).toEqual([]);
    expect(r.inFlightAlive).toBe(false);
    expect(
      (await dbl.asmCalls()).filter((c) => c.argv[0] === "install"),
    ).toEqual([]);
  }, 150_000);
});
