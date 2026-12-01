import { describe, it, expect } from "vitest";
import { mkdtemp, readFile, rm, stat } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { spawnSync } from "child_process";
import { buildTar } from "./tar";

const hasTar =
  process.platform !== "win32" &&
  spawnSync("tar", ["--version"], { stdio: "ignore" }).status === 0;

async function extract(archive: Buffer): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "asm-tar-"));
  const res = spawnSync("tar", ["-xf", "-", "-C", dir], { input: archive });
  expect(res.status, String(res.stderr)).toBe(0);
  return dir;
}

describe("buildTar", () => {
  it("pads to 512-byte blocks and ends with two zero blocks", () => {
    const tar = buildTar([
      { path: "a.txt", type: "file", data: Buffer.from("hi") },
    ]);
    // header + one data block + two end blocks
    expect(tar.length).toBe(512 * 4);
    expect(tar.subarray(512 * 2).every((b) => b === 0)).toBe(true);
    expect(tar.subarray(257, 263).toString("ascii")).toBe("ustar\0");
  });

  it.each([
    ["absolute", "/etc/passwd"],
    ["parent", "../escape"],
    ["nested parent", "a/../../escape"],
    ["empty segment", "a//b"],
    ["empty", ""],
  ])("refuses an %s path", (_label, path) => {
    expect(() => buildTar([{ path, type: "file" }])).toThrow(/Unsafe path/);
  });

  it("refuses a path ustar cannot hold", () => {
    expect(() => buildTar([{ path: "x".repeat(101), type: "file" }])).toThrow(
      /too long/,
    );
  });

  it("takes a folder name of exactly 100 bytes, typeflag 5, without the /", () => {
    const name = "d".repeat(100);
    const tar = buildTar([{ path: name, type: "dir" }]);
    expect(tar.subarray(0, 100).toString("ascii")).toBe(name);
    expect(tar.subarray(156, 157).toString("ascii")).toBe("5");
    // A shorter folder keeps its trailing "/".
    const short = buildTar([{ path: "d".repeat(99), type: "dir" }]);
    expect(short.subarray(0, 100).toString("ascii")).toBe(`${"d".repeat(99)}/`);
    expect(() => buildTar([{ path: "d".repeat(101), type: "dir" }])).toThrow(
      /too long/,
    );
  });

  it.skipIf(!hasTar)(
    "extracts a 100-byte folder name with the system tar",
    async () => {
      const name = "d".repeat(100);
      const dir = await extract(
        buildTar([
          { path: name, type: "dir" },
          { path: `${name}/f.txt`, type: "file", data: Buffer.from("f") },
        ]),
      );
      try {
        expect((await stat(join(dir, name))).isDirectory()).toBe(true);
        expect(await readFile(join(dir, name, "f.txt"), "utf-8")).toBe("f");
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!hasTar)(
    "extracts with the system tar: contents, folders, modes, long paths, odd names",
    async () => {
      const longDir = `${"d".repeat(120)}/${"e".repeat(30)}`;
      const odd = "it's $(touch PWNED) `x` ; name.md";
      const tar = buildTar([
        { path: "SKILL.md", type: "file", data: Buffer.from("# skill\n") },
        { path: "scripts", type: "dir" },
        {
          path: "scripts/run.sh",
          type: "file",
          data: Buffer.from("#!/bin/sh\necho ok\n"),
          mode: 0o755,
        },
        { path: longDir, type: "dir" },
        { path: `${longDir}/f.txt`, type: "file", data: Buffer.alloc(700, 7) },
        { path: odd, type: "file", data: Buffer.from("odd") },
        { path: "empty.txt", type: "file" },
      ]);
      const dir = await extract(tar);
      try {
        expect(await readFile(join(dir, "SKILL.md"), "utf-8")).toBe(
          "# skill\n",
        );
        expect((await stat(join(dir, "scripts/run.sh"))).mode & 0o111).not.toBe(
          0,
        );
        expect(await readFile(join(dir, longDir, "f.txt"))).toEqual(
          Buffer.alloc(700, 7),
        );
        expect(await readFile(join(dir, odd), "utf-8")).toBe("odd");
        expect((await stat(join(dir, "empty.txt"))).size).toBe(0);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});
