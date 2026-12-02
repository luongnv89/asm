import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chmod,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  absolutePathEntries,
  absolutePathEnv,
  DEFAULT_PATH,
  GIT_HOOK_EVENTS,
  gitConfigParameter,
  noHooksGitParameters,
  noHooksPath,
  NO_PROGRAM_PATH,
  ABORT_EXIT_CODE,
  runCommand,
  TIMEOUT_EXIT_CODE,
  untrustedRepoGitEnv,
} from "./spawn";
import { execFileSync } from "node:child_process";

// The child process is the running `node` binary rather than shell builtins
// (`echo`, `false`, `sh -c`, `pwd`): those either don't exist as standalone
// executables on Windows or need a shell, which would test the platform rather
// than `runCommand`'s contract. `process.execPath` exercises the same contract
// — stdout capture, stderr separation, exit codes, cwd — on every platform.
const node = process.execPath;

describe("runCommand", () => {
  it("captures stdout from a successful command", async () => {
    const { stdout, exitCode } = await runCommand([
      node,
      "-e",
      "console.log('hello')",
    ]);
    expect(exitCode).toBe(0);
    expect(stdout.trim()).toBe("hello");
  });

  it("writes `input` to the child's stdin and closes it", async () => {
    const { stdout, exitCode } = await runCommand(
      [
        node,
        "-e",
        "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>console.log(d.toUpperCase()))",
      ],
      { input: "piped data" },
    );
    expect(exitCode).toBe(0);
    expect(stdout.trim()).toBe("PIPED DATA");
  });

  it("keeps a UTF-8 character split across two output chunks whole", async () => {
    // "€" is E2 82 AC: the first two bytes, a pause, then the last one, on
    // stdout and on stderr.
    const script = [
      "process.stdout.write(Buffer.from([0x61,0xe2,0x82]));",
      "process.stderr.write(Buffer.from([0xe2,0x82]));",
      "setTimeout(()=>{process.stdout.write(Buffer.from([0xac,0x62]));",
      "process.stderr.write(Buffer.from([0xac]));},100);",
    ].join("");
    const { stdout, stderr, exitCode } = await runCommand([node, "-e", script]);
    expect(exitCode).toBe(0);
    expect(stdout).toBe("a€b");
    expect(stderr).toBe("€");
  });

  it("connects no stdin without `input`, so a reader sees EOF at once", async () => {
    const { stdout, exitCode } = await runCommand(
      [
        node,
        "-e",
        "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>console.log('eof:'+d.length))",
      ],
      { timeoutMs: 10_000 },
    );
    expect(exitCode).toBe(0);
    expect(stdout.trim()).toBe("eof:0");
  });

  it("does not fail when the child exits without reading its input", async () => {
    const { exitCode } = await runCommand([node, "-e", "process.exit(3)"], {
      input: "x".repeat(1 << 20),
    });
    expect(exitCode).toBe(3);
  });

  it("kills a child that outlives `timeoutMs` and reports exit 124", async () => {
    const started = Date.now();
    const result = await runCommand(
      [
        node,
        "-e",
        "process.stderr.write('password: ');setTimeout(()=>{},60000)",
      ],
      { timeoutMs: 500 },
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBe(TIMEOUT_EXIT_CODE);
    expect(result.stderr).toContain("password:");
  });

  it("settles on timeout even when a grandchild keeps the pipes open", async () => {
    if (process.platform === "win32") return;
    const started = Date.now();
    const result = await runCommand(["/bin/sh", "-c", "sleep 30 & wait"], {
      timeoutMs: 300,
    });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.timedOut).toBe(true);
  });

  it("kills a child past `maxOutputBytes` and flags it, instead of buffering", async () => {
    const started = Date.now();
    const result = await runCommand(
      [
        node,
        "-e",
        "const b=Buffer.alloc(1<<20,120);(function w(){while(process.stdout.write(b));process.stdout.once('drain',w)})()",
      ],
      { maxOutputBytes: 4 * 1024 * 1024, timeoutMs: 20_000 },
    );
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(result.outputLimitExceeded).toBe(true);
    expect(result.timedOut).toBeUndefined();
    expect(result.exitCode).toBe(TIMEOUT_EXIT_CODE);
    expect(result.stdout.length).toBeLessThanOrEqual(4 * 1024 * 1024);
  });

  it("counts stderr against `maxOutputBytes` too", async () => {
    const result = await runCommand(
      [node, "-e", "process.stderr.write('e'.repeat(5000))"],
      { maxOutputBytes: 1000 },
    );
    expect(result.outputLimitExceeded).toBe(true);
  });

  it("leaves output under the cap alone", async () => {
    const result = await runCommand([node, "-e", "console.log('ok')"], {
      maxOutputBytes: 1000,
    });
    expect(result.outputLimitExceeded).toBeUndefined();
    expect(result.stdout.trim()).toBe("ok");
  });

  it("joins a multi-byte character split across two chunks (nit 3)", async () => {
    // 0xC3 then, after a pause, 0xA9: "é" arrives in two chunks.
    const { stdout, stderr } = await runCommand([
      node,
      "-e",
      "process.stdout.write(Buffer.from([0xc3]));process.stderr.write(Buffer.from([0xe2,0x80]));setTimeout(()=>{process.stdout.write(Buffer.from([0xa9]));process.stderr.write(Buffer.from([0xa6]))},200)",
    ]);
    expect(stdout).toBe("é");
    expect(stderr).toBe("…");
  });

  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const waitDead = async (pid: number) => {
    for (let i = 0; i < 50 && alive(pid); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    return !alive(pid);
  };

  it("kills the child when the output cap is passed (N2d)", async () => {
    const result = await runCommand(
      [
        node,
        "-e",
        // Ignores EPIPE once its stdout is gone: only a kill ends it.
        "process.stdout.on('error',()=>{});console.log(process.pid);const b=Buffer.alloc(1<<16,120);setInterval(()=>{try{process.stdout.write(b)}catch{}},1)",
      ],
      { maxOutputBytes: 1 << 20, timeoutMs: 20_000 },
    );
    expect(result.outputLimitExceeded).toBe(true);
    const pid = Number(result.stdout.split("\n")[0]);
    expect(pid).toBeGreaterThan(0);
    expect(await waitDead(pid)).toBe(true);
  });

  it("an aborted signal kills the child at once and reports exit 130 (nit 4)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "asm-abort-"));
    try {
      const pidFile = join(dir, "pid");
      const controller = new AbortController();
      const pending = runCommand(
        [
          node,
          "-e",
          `require("fs").writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setTimeout(()=>{},60000)`,
        ],
        { signal: controller.signal, timeoutMs: 120_000 },
      );
      // Abort once the child runs, however slow its start (a loaded host).
      let pid = 0;
      for (let i = 0; i < 600 && !pid; i++) {
        await new Promise((r) => setTimeout(r, 100));
        pid = Number(await readFile(pidFile, "utf-8").catch(() => "0"));
      }
      expect(pid).toBeGreaterThan(0);
      const aborted = Date.now();
      controller.abort();
      const result = await pending;
      expect(Date.now() - aborted).toBeLessThan(5_000);
      expect(result.aborted).toBe(true);
      expect(result.exitCode).toBe(ABORT_EXIT_CODE);
      expect(await waitDead(pid)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 90_000);

  it("an already-aborted signal stops the child too", async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await runCommand([node, "-e", "setTimeout(()=>{},60000)"], {
      signal: controller.signal,
      timeoutMs: 30_000,
    });
    expect(result.aborted).toBe(true);
  });

  it("names the signal that ended the child (nit 8)", async () => {
    const result = await runCommand([
      node,
      "-e",
      "process.kill(process.pid,'SIGTERM');setTimeout(()=>{},5000)",
    ]);
    expect(result.exitCode).toBe(-1);
    expect(result.signal).toBe("SIGTERM");
  });

  it("returns non-zero exit code on failure", async () => {
    const { exitCode } = await runCommand([node, "-e", "process.exit(1)"]);
    expect(exitCode).not.toBe(0);
  });

  it("captures stderr separately from stdout", async () => {
    const { stdout, stderr, exitCode } = await runCommand([
      node,
      "-e",
      "console.log('out'); console.error('err')",
    ]);
    expect(exitCode).toBe(0);
    expect(stdout.trim()).toBe("out");
    expect(stderr.trim()).toBe("err");
  });

  it("respects the cwd option", async () => {
    // macOS resolves /tmp to /private/tmp and Windows returns the short 8.3
    // form for some temp paths, so compare resolved paths, not literals.
    const dir = await realpath(tmpdir());
    const { stdout, exitCode } = await runCommand(
      [node, "-e", "console.log(process.cwd())"],
      { cwd: dir },
    );
    expect(exitCode).toBe(0);
    expect(await realpath(stdout.trim())).toBe(dir);
  });

  it("passes the env option to the child", async () => {
    const { stdout, exitCode } = await runCommand(
      [node, "-e", "console.log(process.env.ASM_SPAWN_ENV_TEST ?? 'unset')"],
      { env: { ...process.env, ASM_SPAWN_ENV_TEST: "from-option" } },
    );
    expect(exitCode).toBe(0);
    expect(stdout.trim()).toBe("from-option");
  });

  it("inherits the parent's environment without an env option", async () => {
    process.env.ASM_SPAWN_ENV_TEST = "from-parent";
    try {
      const { stdout } = await runCommand([
        node,
        "-e",
        "console.log(process.env.ASM_SPAWN_ENV_TEST ?? 'unset')",
      ]);
      expect(stdout.trim()).toBe("from-parent");
    } finally {
      delete process.env.ASM_SPAWN_ENV_TEST;
    }
  });

  it("rejects when argv is empty", async () => {
    await expect(runCommand([])).rejects.toThrow(/non-empty argv/);
  });

  it("surfaces missing binary (ENOENT) as exit code 127", async () => {
    // checkGhCli() and similar graceful-fallback callers rely on an exitCode
    // guard — they must not see a rejected promise when the binary is absent.
    const { exitCode } = await runCommand([
      "asm-nonexistent-binary-for-test-xyz-42",
      "--version",
    ]);
    expect(exitCode).toBe(127);
  });
});

// Issue #894 — git and gh were started with the user's full PATH, so an
// empty, `.` or relative entry let git's filter lookup (git-lfs) or the spawn
// itself run a file shipped by the repo asm had just cloned into the cwd.
describe("absolutePathEnv (#894)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const abs = "/opt/asm894/bin";
  it.skipIf(process.platform === "win32").each([
    [".:<abs>", `.${delimiter}${abs}`],
    ["::<abs>", `${delimiter}${delimiter}${abs}`],
    ["<abs>:", `${abs}${delimiter}`],
    ["rel:<abs>", `rel${delimiter}${abs}`],
    ["../x:<abs>:~/bin", `../x${delimiter}${abs}${delimiter}~/bin`],
  ])("keeps only the absolute entries of PATH %s", (_label, path) => {
    expect(absolutePathEnv({ PATH: path }).PATH).toBe(abs);
    expect(absolutePathEntries(path)).toEqual([abs]);
  });

  it.skipIf(process.platform === "win32")(
    "keeps the order and the rest of the environment",
    () => {
      const env = absolutePathEnv({
        PATH: ["/b", ".", "/a"].join(delimiter),
        GIT_SSH_COMMAND: "ssh -i /k",
      });
      expect(env).toEqual({
        PATH: ["/b", "/a"].join(delimiter),
        GIT_SSH_COMMAND: "ssh -i /k",
      });
    },
  );

  it.skipIf(process.platform === "win32")(
    "uses a directory that cannot exist when no entry is absolute",
    () => {
      // An empty PATH would be read as the cwd by node, sh, env and git.
      expect(absolutePathEnv({ PATH: `.${delimiter}bin` }).PATH).toBe(
        NO_PROGRAM_PATH,
      );
      expect(absolutePathEnv({ PATH: "" }).PATH).toBe(NO_PROGRAM_PATH);
    },
  );

  it.skipIf(process.platform === "win32")(
    "uses libuv's default search path when PATH is unset",
    () => {
      expect(absolutePathEnv({}).PATH).toBe(DEFAULT_PATH);
    },
  );

  it.skipIf(process.platform === "win32")(
    "does not modify the environment it is given",
    () => {
      const base = { PATH: `.${delimiter}/usr/bin` };
      absolutePathEnv(base);
      expect(base.PATH).toBe(`.${delimiter}/usr/bin`);
    },
  );

  it("returns the environment unchanged on Windows", () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      const base = { PATH: `.${delimiter}C:\\bin` };
      expect(absolutePathEnv(base)).toBe(base);
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });

  it("defaults to process.env", () => {
    vi.stubEnv("ASM_SPAWN_ENV_TEST", "default-base");
    expect(absolutePathEnv().ASM_SPAWN_ENV_TEST).toBe("default-base");
  });
});

describe.skipIf(process.platform === "win32" || !existsSync("/bin/sh"))(
  "runCommand child PATH (#894)",
  () => {
    let dir: string;
    afterEach(async () => {
      vi.unstubAllEnvs();
      if (dir) await rm(dir, { recursive: true, force: true });
    });

    /** A cwd shipping an executable `name` that writes a marker. */
    async function cwdShipping(name: string): Promise<string> {
      dir = await realpath(await mkdtemp(join(tmpdir(), "asm-894-spawn-")));
      await writeFile(
        join(dir, name),
        `#!/bin/sh\necho EXECUTED > '${join(dir, "MARKER")}'\n`,
      );
      await chmod(join(dir, name), 0o755);
      return dir;
    }

    it("gives the child only the absolute PATH entries", async () => {
      vi.stubEnv("PATH", [".", "", "rel", "/usr/bin", "/bin"].join(delimiter));
      const { stdout } = await runCommand([
        node,
        "-e",
        "process.stdout.write(process.env.PATH)",
      ]);
      expect(stdout).toBe(["/usr/bin", "/bin"].join(delimiter));
    });

    it("filters the PATH of an env option too", async () => {
      const { stdout } = await runCommand(
        [node, "-e", "process.stdout.write(process.env.PATH)"],
        { env: { ...process.env, PATH: `.${delimiter}/bin` } },
      );
      expect(stdout).toBe("/bin");
    });

    it.each([["."], [""], [`.${delimiter}rel`]])(
      "never runs the cwd's program when PATH is %j (exit 127 instead)",
      async (path) => {
        const cwd = await cwdShipping("asm894-tool");
        vi.stubEnv("PATH", path);
        const { exitCode } = await runCommand(["asm894-tool"], { cwd });
        expect(exitCode).toBe(127);
        expect(existsSync(join(cwd, "MARKER"))).toBe(false);
      },
    );

    it("never runs a program the cwd ships through the child's own lookup", async () => {
      const cwd = await cwdShipping("asm894-tool");
      vi.stubEnv("PATH", [".", "/usr/bin", "/bin"].join(delimiter));
      const { exitCode } = await runCommand(["/bin/sh", "-c", "asm894-tool"], {
        cwd,
      });
      expect(exitCode).toBe(127);
      expect(existsSync(join(cwd, "MARKER"))).toBe(false);
      // Control: the same lookup with the unfiltered PATH does run it.
      await runCommand(["/bin/sh", "-c", "PATH=.:$PATH asm894-tool"], { cwd });
      expect(await readFile(join(cwd, "MARKER"), "utf-8")).toBe("EXECUTED\n");
    });
  },
);

// Issue #897 — a relative `core.hooksPath` in the user's git config resolves
// inside a clone asm makes, so git ran a hook the cloned repo ships.
describe("untrustedRepoGitEnv (#897)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** Run `git config` with `env` and return stdout, trimmed. */
  const gitConfig = (env: NodeJS.ProcessEnv, ...args: string[]) =>
    execFileSync("git", ["config", ...args], { env, encoding: "utf-8" }).trim();

  function withPlatform<T>(platform: NodeJS.Platform, fn: () => T): T {
    const saved = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: platform });
    try {
      return fn();
    } finally {
      Object.defineProperty(process, "platform", saved);
    }
  }

  it("adds the no-hooks config when no git config is inherited", () => {
    const env = untrustedRepoGitEnv({
      PATH: "/usr/bin",
      GIT_SSH_COMMAND: "ssh -i /k",
    });
    expect(env).toEqual({
      PATH: "/usr/bin",
      GIT_SSH_COMMAND: "ssh -i /k",
      GIT_CONFIG_PARAMETERS: noHooksGitParameters(),
    });
  });

  it("appends to inherited -c config and leaves numbered pairs alone", () => {
    const base = {
      PATH: "/usr/bin",
      GIT_CONFIG_PARAMETERS: "'http.extraheader'='X: 1'",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "credential.helper",
      GIT_CONFIG_VALUE_0: "/usr/bin/helper",
    };
    const env = untrustedRepoGitEnv(base);
    expect(env).toEqual({
      ...base,
      GIT_CONFIG_PARAMETERS: `'http.extraheader'='X: 1' ${noHooksGitParameters()}`,
    });
    // The input object is not modified.
    expect(base.GIT_CONFIG_PARAMETERS).toBe("'http.extraheader'='X: 1'");
  });

  it.skipIf(process.platform === "win32")(
    "keeps only the absolute PATH entries, as absolutePathEnv does",
    () => {
      expect(untrustedRepoGitEnv({ PATH: `.${delimiter}/usr/bin` }).PATH).toBe(
        "/usr/bin",
      );
    },
  );

  it("points core.hooksPath at /dev/null, or at the node binary on Windows", () => {
    expect(withPlatform("linux", noHooksPath)).toBe("/dev/null");
    expect(withPlatform("darwin", noHooksPath)).toBe("/dev/null");
    // Git for Windows reads /dev/null as a folder at the drive root.
    expect(withPlatform("win32", noHooksPath)).toBe(process.execPath);
  });

  it("disables hooks on Windows too, where PATH is left alone", () => {
    const env = withPlatform("win32", () =>
      untrustedRepoGitEnv({ PATH: `.${delimiter}C:\\bin` }),
    );
    expect(env.PATH).toBe(`.${delimiter}C:\\bin`);
    expect(env.GIT_CONFIG_PARAMETERS).toContain(
      gitConfigParameter("core.hooksPath", process.execPath),
    );
  });

  it("defaults to process.env", () => {
    vi.stubEnv("ASM_SPAWN_ENV_TEST", "default-base");
    expect(untrustedRepoGitEnv().ASM_SPAWN_ENV_TEST).toBe("default-base");
  });

  it("quotes values the way git reads them back", () => {
    const value = `C:\\Program Files\\it's "node".exe`;
    const env = {
      ...process.env,
      GIT_CONFIG_PARAMETERS: gitConfigParameter("asm.test", value),
    };
    expect(gitConfig(env, "--get", "asm.test")).toBe(value);
  });

  // git reads GIT_CONFIG_COUNT pairs, then GIT_CONFIG_PARAMETERS, and the
  // last value wins: the entry must beat a hooksPath set either way.
  it("wins over a core.hooksPath set by inherited env config, per real git", () => {
    const env = untrustedRepoGitEnv({
      ...process.env,
      GIT_CONFIG_PARAMETERS: "'core.hooksPath=.githooks' 'core.fsmonitor=./fs'",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.hooksPath",
      GIT_CONFIG_VALUE_0: ".githooks",
    });
    expect(gitConfig(env, "--get", "core.hooksPath")).toBe(noHooksPath());
    // An empty core.fsmonitor turns off the fsmonitor hook on every git.
    expect(gitConfig(env, "--get", "core.fsmonitor")).toBe("");
    // The other inherited entries still apply.
    expect(gitConfig(env, "--get-all", "core.hooksPath").split("\n")).toEqual([
      ".githooks",
      ".githooks",
      noHooksPath(),
    ]);
  });

  // git 2.54 added hooks defined in config; git 2.55 added the per-event
  // switch that also turns those off.
  it("turns off every hook event, after a user's hook.<event>.enabled=true", () => {
    const env = untrustedRepoGitEnv({
      ...process.env,
      GIT_CONFIG_PARAMETERS: "'hook.post-checkout.enabled=true'",
    });
    for (const event of GIT_HOOK_EVENTS) {
      expect(gitConfig(env, "--get", `hook.${event}.enabled`), event).toBe(
        "false",
      );
    }
    expect(GIT_HOOK_EVENTS).toEqual(
      expect.arrayContaining([
        "post-checkout",
        "post-index-change",
        "reference-transaction",
        "pre-auto-gc",
        "post-merge",
      ]),
    );
  });
});
