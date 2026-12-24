// Ctrl-C, a kill or a closed terminal during a reinstall (#1082), in a real
// child process: asm must stop the `npm install` under way, remove its
// unfinished copy and keep the old one.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "fs/promises";
import { existsSync } from "fs";
import { spawn } from "child_process";
import { join } from "path";
import { tmpdir } from "os";
import { pathToFileURL } from "url";
import { CLI_BIN } from "./cli-test-harness";
import { snapshotTree } from "./utils/test-tree-snapshot";

describe.skipIf(process.platform === "win32")(
  "a signal during a reinstall (#1082)",
  () => {
    let base: string;
    let home: string;
    let source: string;
    let skills: string;
    let bundle: string;

    beforeEach(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "asm-1082-int-")));
      home = join(base, "home");
      source = join(base, "src", "w");
      skills = join(home, ".claude", "skills");
      bundle = join(base, "bundle.json");
      const skillMd = (body: string) =>
        `---\nname: w\ndescription: d\nmetadata:\n  version: 1.0.0\n---\n${body}\n`;
      await mkdir(join(source, "scripts"), { recursive: true });
      await writeFile(join(source, "SKILL.md"), skillMd("new"));
      await writeFile(join(source, "scripts", "package.json"), "{}\n");
      await mkdir(join(skills, "w"), { recursive: true });
      await writeFile(join(skills, "w", "SKILL.md"), skillMd("old"));
      await writeFile(
        bundle,
        JSON.stringify({
          version: 1,
          name: "b",
          description: "d",
          author: "t",
          createdAt: new Date().toISOString(),
          skills: [
            { name: "w", installUrl: source, description: "d", version: "1" },
          ],
        }),
      );
      // An npm that keeps writing into the skill until it is killed.
      await mkdir(join(base, "bin"));
      await writeFile(
        join(base, "bin", "npm"),
        `#!/bin/sh\ni=0\nwhile :; do i=$((i+1)); mkdir -p "$PWD/node_modules/p"; : > "$PWD/node_modules/p/$i"; : > '${join(base, "started")}'; sleep 0.01; done\n`,
        { mode: 0o755 },
      );
    });

    afterEach(async () => {
      await rm(base, { recursive: true, force: true });
    });

    for (const [label, signal, args] of [
      ["install", "SIGINT", () => ["install", source]],
      [
        "bundle install",
        "SIGTERM",
        () => ["bundle", "install", bundle, "--force"],
      ],
      ["install", "SIGHUP", () => ["install", source]],
    ] as const) {
      test(`${label}, ${signal}: the old copy is as it was, nothing beside it, non-zero exit`, async () => {
        const before = await snapshotTree(skills);
        const nodeModules = join(process.cwd(), "node_modules");
        // The tsx command passes SIGINT and SIGTERM on to asm, but dies on
        // SIGHUP: for that one, run asm in the child itself.
        const [command, ...loader] =
          signal === "SIGHUP"
            ? [
                process.execPath,
                "--import",
                pathToFileURL(join(nodeModules, "tsx", "dist", "loader.mjs"))
                  .href,
              ]
            : [join(nodeModules, ".bin", "tsx")];
        const child = spawn(
          command,
          [...loader, CLI_BIN, ...args(), "-p", "claude", "-s", "global", "-y"],
          {
            cwd: base,
            env: {
              ...process.env,
              PATH: `${join(base, "bin")}:${process.env.PATH}`,
              HOME: home,
              ASM_CONFIG_DIR: join(base, "cfg"),
              NO_COLOR: "1",
            },
            detached: true,
            stdio: ["ignore", "ignore", "pipe"],
          },
        );
        let stderr = "";
        child.stderr.on("data", (c) => (stderr += c));
        const exited = new Promise<number | null>((res) =>
          child.on("exit", (code) => res(code)),
        );
        try {
          const deadline = Date.now() + 90_000; // tsx starts slowly on a loaded host
          while (!existsSync(join(base, "started"))) {
            if (Date.now() > deadline || child.exitCode !== null)
              throw new Error(`npm not started: ${stderr}`);
            await new Promise((r) => setTimeout(r, 50));
          }
          expect(await readdir(skills)).toHaveLength(2);
          child.kill(signal);
          expect(await exited).toBe(1);
          expect(await snapshotTree(skills)).toEqual(before);
        } finally {
          try {
            process.kill(-child.pid!, "SIGKILL");
          } catch {
            // already gone
          }
        }
      }, 100_000);
    }
  },
);
