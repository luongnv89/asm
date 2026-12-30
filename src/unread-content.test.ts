import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  open,
  rm,
  symlink,
  truncate,
  writeFile,
} from "fs/promises";
import { spawnSync } from "child_process";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { auditSkillSecurity, formatSecurityReport } from "./security-auditor";
import { shipsMcpConfigWarnings } from "./evaluator-agent-configs";
import {
  classifyWarningRisk,
  scanForWarnings,
  UNREAD_CONTENT_CATEGORY,
} from "./installer-core";
import {
  applyUnreadContent,
  describeUnread,
  readSkillContent,
} from "./unread-content";
import {
  FOLDER_COUNT_LIMIT,
  MAX_FILE_SIZE,
  readFilesRecursive,
} from "./utils/fs";
import {
  ASCII_PDF,
  BAD_LINES,
  DISGUISED,
  docx,
  MEDIA,
  OPAQUE,
} from "./utils/test-media";

const posix = process.platform !== "win32";
const root = process.getuid?.() === 0;
let base: string;
let dir: string;

const put = async (rel: string, content: string | Buffer = "x\n") => {
  await mkdir(dirname(join(dir, rel)), { recursive: true });
  await writeFile(join(dir, rel), content);
};
const audit = () =>
  auditSkillSecurity(dir, "demo", undefined, undefined, {
    trackSymlinks: true,
  });
const preview = async () =>
  (await scanForWarnings(dir)).filter(
    (w) => w.category === UNREAD_CONTENT_CATEGORY,
  );
/** What both scans name, after checking they agree. */
const unreadPaths = async () => {
  const report = await audit();
  const paths = (report.unreadContent ?? []).map((u) => u.path);
  expect((await preview()).map((w) => w.file)).toEqual(paths);
  expect(report.verdict === "safe").toBe(paths.length === 0);
  return paths;
};

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "asm-1125-"));
  dir = join(base, "demo");
  await put("SKILL.md", "---\nname: demo\ndescription: d\n---\n\nSay hello.\n");
  await put("scripts/run.sh", "echo hello\n");
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("content the audit and the install preview do not read (#1125)", () => {
  test("a skill read in full stays safe and gains no field", async () => {
    const report = await audit();
    expect(report.verdict).toBe("safe");
    expect(report).not.toHaveProperty("unreadContent");
    expect(report).not.toHaveProperty("mediaFiles");
    expect(await preview()).toEqual([]);
  });

  test("node_modules and a nested .git are named once, with their file count", async () => {
    await put("node_modules/p/x.sh", BAD_LINES);
    await put("node_modules/p/node_modules/q/y.sh", BAD_LINES);
    await put("scripts/.git/hooks/post-checkout", BAD_LINES);
    const report = await audit();
    expect(report.verdict).toBe("warning");
    expect(report.unreadContent).toEqual([
      { path: "node_modules", reason: "skipped-folder", fileCount: 2 },
      { path: "scripts/.git", reason: "skipped-folder", fileCount: 1 },
    ]);
    expect(report.verdictReason).toBe(
      "Part of this skill was NOT read: node_modules (folder, 2 files), scripts/.git (folder, 1 file). Review it by hand.",
    );
    // Not scanned: no finding comes out of them, and the counts are as before.
    expect(report.codeScans).toEqual([]);
    expect(report.totalFiles).toBe(1);
    const warnings = await preview();
    expect(warnings.map((w) => [w.file, w.line, w.match])).toEqual([
      ["node_modules", 0, "folder, 2 files — not read"],
      ["scripts/.git", 0, "folder, 1 file — not read"],
    ]);
    expect(classifyWarningRisk(warnings)).toBe("high");
  });

  test("the skill's own .git, which no install copies, and empty folders are not named", async () => {
    await put(".git/hooks/post-checkout", BAD_LINES);
    await mkdir(join(dir, "node_modules/empty"), { recursive: true });
    expect(await unreadPaths()).toEqual([]);
  });

  test("a root .git file is passed over; a nested one and a node_modules file are read", async () => {
    await put(".git", BAD_LINES);
    expect(await unreadPaths()).toEqual([]);
    expect((await audit()).totalFiles).toBe(1);
    await put("sub/.git", "gitdir: ../x\n");
    await put("node_modules", BAD_LINES);
    const report = await audit();
    expect(report.totalFiles).toBe(3);
    expect(report.verdict).toBe("dangerous");
  });

  test("counting stops at the limit and says so", async () => {
    await mkdir(join(dir, "node_modules"));
    for (let i = 0; i <= FOLDER_COUNT_LIMIT; i += 500) {
      await Promise.all(
        Array.from({ length: 500 }, (_, j) =>
          writeFile(join(dir, "node_modules", `f${i + j}`), ""),
        ),
      );
    }
    const [entry] = (await audit()).unreadContent!;
    expect(entry).toMatchObject({
      fileCount: FOLDER_COUNT_LIMIT,
      fileCountPartial: "limit",
    });
    expect(describeUnread(entry)).toBe("folder, more than 10,000 files");
  });

  test.runIf(posix)(
    "a node_modules link: outside is only a link finding, inside is read where it is",
    async () => {
      await mkdir(join(base, "outside"));
      await writeFile(join(base, "outside", "x.sh"), "outside-content\n");
      await symlink(join(base, "outside"), join(dir, "node_modules"));
      const out = await audit();
      expect(out.externalSymlinks).toHaveLength(1);
      expect(out).not.toHaveProperty("unreadContent");

      await mkdir(join(dir, "sub"));
      await symlink("../lib", join(dir, "sub", "node_modules"));
      await put("lib/a.sh", "echo a\n");
      expect(await audit()).not.toHaveProperty("unreadContent");
      // A link into the skill's own .git is read nowhere else.
      await put(".git/x/y.sh", BAD_LINES);
      await mkdir(join(dir, "sub2"));
      await symlink("../.git/x", join(dir, "sub2", "node_modules"));
      expect((await audit()).unreadContent).toEqual([
        { path: "sub2/node_modules", reason: "skipped-folder", fileCount: 1 },
      ]);
    },
  );

  test("a file over the limit is named with its size; one at the limit is read", async () => {
    await put("scripts/at.sh", "#".repeat(MAX_FILE_SIZE));
    await put("scripts/over.sh", BAD_LINES + "#".repeat(MAX_FILE_SIZE));
    await writeFile(join(dir, "sparse.txt"), "");
    await truncate(join(dir, "sparse.txt"), 2 ** 31);
    const report = await audit();
    expect(report.unreadContent).toEqual([
      {
        path: "scripts/over.sh",
        reason: "over-size-limit",
        size: MAX_FILE_SIZE + BAD_LINES.length,
      },
      { path: "sparse.txt", reason: "over-size-limit", size: 2 ** 31 },
    ]);
    expect(report.verdict).toBe("warning");
    expect(report.verdictReason).toContain("sparse.txt (2.0 GB, over the 512");
  });

  test("real media is listed by its content's format and keeps the verdict", async () => {
    for (const [name, { bytes }] of Object.entries(MEDIA))
      await put(`assets/${name}`, bytes);
    await put("assets/mislabelled.png", MEDIA["a.jpg"].bytes);
    await put(
      "assets/large.png",
      Buffer.concat([MEDIA["a.png"].bytes, Buffer.alloc(MAX_FILE_SIZE)]),
    );
    expect(await unreadPaths()).toEqual([]);
    const report = await audit();
    expect(report.verdict).toBe("safe");
    expect(report.totalFiles).toBe(1);
    const formats = Object.fromEntries(
      report.mediaFiles!.map((m) => [m.path, m.format]),
    );
    expect(Object.keys(formats)).toHaveLength(Object.keys(MEDIA).length + 2);
    expect(formats["assets/mislabelled.png"]).toBe("jpeg");
    expect(formats["assets/large.png"]).toBe("png");
  });

  test.each(Object.keys(DISGUISED))(
    "text named %s is scanned under its own name",
    async (name) => {
      await put(`scripts/${name}`, DISGUISED[name]);
      const report = await audit();
      expect(report.verdict).toBe("dangerous");
      expect(report.totalFiles).toBe(2);
      const files = report.codeScans.flatMap((c) =>
        c.matches.map((m) => m.file),
      );
      expect(new Set(files)).toEqual(new Set([`scripts/${name}`]));
      const warnings = await scanForWarnings(dir);
      expect(warnings.some((w) => w.category === "Shell commands")).toBe(true);
    },
  );

  test("binary content is named whatever its name, and still scanned as text", async () => {
    await put("x.dat", OPAQUE["x.zip"]);
    await put("tool", OPAQUE["x.so"]);
    await put("scripts/nul.sh", "echo a\n\0echo b\n");
    await put("utf16.sh", OPAQUE["utf16.png"]);
    expect(await unreadPaths()).toEqual([
      "scripts/nul.sh",
      "tool",
      "utf16.sh",
      "x.dat",
    ]);
    const report = await audit();
    expect(report.unreadContent!.every((u) => u.scannedAsText)).toBe(true);
    expect(report.totalFiles).toBe(5);
    expect(describeUnread(report.unreadContent![0])).toBe(
      "15 bytes, not recognised as plain text or a known media format, scanned only as text",
    );
  });

  test("media with an unlisted extension, large or small, keeps the verdict", async () => {
    await put("a.xlsx", docx());
    await put(
      "big.pptx",
      docx([["word/media/a.png", "x".repeat(MAX_FILE_SIZE)]]),
    );
    await put("a.bin", MEDIA["a.png"].bytes);
    expect(await unreadPaths()).toEqual([]);
    const { mediaFiles } = await audit();
    expect(mediaFiles!.map((m) => m.path)).toEqual([
      "a.bin",
      "a.xlsx",
      "big.pptx",
    ]);
  });

  test.each([
    "scripts/run.sh",
    "run.cjs",
    "tool",
    "x.bin",
    "x.zip",
    "x.png.dat",
    ".mcp.json",
    "hooks/hooks.json",
    ".claude-plugin/plugin.json",
  ])("%s over the limit is never media, whatever it holds", async (name) => {
    const config = name.endsWith(".json");
    for (const format of ["a.png", "a.mp4", "a.pdf"]) {
      const { bytes } = MEDIA[format];
      // A box or PDF that still holds together when it is this large.
      const large =
        format === "a.mp4"
          ? Buffer.concat([
              bytes.subarray(0, 24),
              Buffer.from([0, 8, 0, 8]),
              Buffer.from("free"),
              Buffer.alloc(MAX_FILE_SIZE),
              bytes.subarray(24),
            ])
          : format === "a.png"
            ? Buffer.concat([bytes, Buffer.alloc(MAX_FILE_SIZE)])
            : Buffer.concat([
                bytes.subarray(0, bytes.lastIndexOf("startxref")),
                Buffer.alloc(MAX_FILE_SIZE),
                bytes.subarray(bytes.lastIndexOf("startxref")),
              ]);
      // The same bytes under a media name are media: the name decides.
      await put(format, large);
      await put(name, large);
      const report = await audit();
      expect(report.mediaFiles!.map((m) => m.path)).toEqual([format]);
      expect(report.unreadContent).toEqual([
        { path: name, reason: "over-size-limit", size: large.length },
      ]);
      expect(report.verdict).toBe("warning");
      const found = report.codeScans.flatMap((c) => c.matches);
      expect(found.map((m) => m.file)).toEqual(config ? [name] : []);
      if (config) expect(found[0].match).toContain("unreadable config");
      const configWarnings = (await scanForWarnings(dir)).filter((w) =>
        w.match.includes("unreadable config"),
      );
      expect(configWarnings.map((w) => w.file)).toEqual(config ? [name] : []);
      await rm(join(dir, format));
    }
  });

  test.each(["hooks", "mcpServers"])(
    "media that a manifest names under %s is not read, never missing",
    async (key) => {
      const large = Buffer.concat([
        MEDIA["a.png"].bytes,
        Buffer.alloc(MAX_FILE_SIZE),
      ]);
      for (const [name, bytes] of [
        ["x.pptx", large],
        ["x.png", MEDIA["a.png"].bytes],
      ] as const) {
        await put(
          ".claude-plugin/plugin.json",
          JSON.stringify({ [key]: `./${name}` }),
        );
        await put(name, bytes);
        // The other place the path can mean must not answer for it.
        await put(`.claude-plugin/${name}`, "{}");
        const finding = `unreadable config (${key} names ./${name}, not read)`;
        const report = await audit();
        expect(report.verdict).toBe("warning");
        expect(
          report.codeScans.flatMap((c) => c.matches.map((m) => m.match)),
        ).toEqual([finding]);
        expect((await scanForWarnings(dir)).map((w) => w.match)).toContain(
          finding,
        );
        await rm(join(dir, name));
        await rm(join(dir, ".claude-plugin", name));
      }
    },
  );

  test("large media keeps the verdict under names without a binary extension too", async () => {
    const pad = Buffer.alloc(MAX_FILE_SIZE);
    const icns = Buffer.concat([Buffer.from("icns\0\0\0\0"), pad]);
    icns.writeUInt32BE(icns.length, 4);
    await put("a.icns", icns);
    await put("a.FLAC", Buffer.concat([Buffer.from("fLaC\0\0\0\x22"), pad]));
    await put(
      "a.tif",
      Buffer.concat([Buffer.from("II*\0\x08\0\0\0\x01\0"), pad]),
    );
    expect(await unreadPaths()).toEqual([]);
    expect((await audit()).mediaFiles!.map((m) => m.format)).toEqual([
      "flac",
      "icns",
      "tiff",
    ]);
  });

  test.runIf(posix)(
    "many files that need many reads share a limit; real media after them is recognised",
    async () => {
      // A valid PNG of 200 chunks, each a step of 64 KB, on one sparse file.
      const png = MEDIA["a.png"].bytes;
      const step = Buffer.from("\0\0\xff\xf4tEXt", "latin1");
      await mkdir(join(dir, "a"));
      const file = await open(join(dir, "a/0.png"), "w");
      await file.write(png, 0, 33, 0);
      for (let i = 0; i < 200; i++)
        await file.write(step, 0, step.length, 33 + i * 65536);
      await file.write(png, 33, png.length - 33, 33 + 200 * 65536);
      await file.close();
      for (let i = 1; i < 60; i++)
        await link(join(dir, "a/0.png"), join(dir, `a/${i}.png`));
      for (let i = 0; i < 300; i++) await put(`z/${i}.png`, png);
      const { media, unread } = await readSkillContent(dir);
      const large = media.filter((m) => m.path.startsWith("a/"));
      expect(large.length).toBeGreaterThan(20);
      expect(large.length).toBeLessThan(60);
      expect(unread.length).toBe(60 - large.length);
      expect(unread.every((u) => u.reason === "binary")).toBe(true);
      expect(media.length - large.length).toBe(300);
    },
  );

  test("the preview says that binary content was only scanned as text", async () => {
    await put("tool", OPAQUE["x.so"]);
    expect((await preview())[0].match).toMatch(
      /scanned only as text; what it really holds was not checked$/,
    );
  });

  test("Latin-1 text is text", async () => {
    await put("notes.txt", Buffer.from("caf\xe9 d\xe9j\xe0 vu\n", "latin1"));
    expect(await unreadPaths()).toEqual([]);
  });

  test("a PDF that is all text is scanned", async () => {
    await put(
      "scripts/x.pdf",
      // Before the end marker: every offset still holds.
      ASCII_PDF.toString("latin1").replace(
        "startxref",
        `${BAD_LINES}startxref`,
      ),
    );
    expect((await audit()).verdict).toBe("dangerous");
  });

  test.each(["shrinks", "fails"])(
    "a file whose read %s while it is classified is named, and the audit goes on",
    async (how) => {
      const png = Buffer.concat([MEDIA["a.png"].bytes, Buffer.alloc(200_000)]);
      await put("a.png", png);
      await put("b.tif", Buffer.concat([png, Buffer.alloc(MAX_FILE_SIZE)]));
      await put("scripts/x.sh", BAD_LINES);
      const probe = await open(join(dir, "SKILL.md"));
      const proto = Object.getPrototypeOf(probe) as typeof probe;
      await probe.close();
      const read = proto.read;
      const spy = vi.spyOn(proto, "read").mockImplementation(async function (
        this: typeof probe,
        ...args: unknown[]
      ) {
        // Only the read that follows a format's structure asks for 64 KB
        // of a file this large; the head was read before it.
        const large = (await this.stat()).size > 100_000;
        if (large && args[2] === 64 * 1024) {
          if (how === "fails") throw new Error("EIO");
          return { bytesRead: 0, buffer: args[0] };
        }
        return Reflect.apply(read, this, args);
      } as typeof read);
      try {
        const report = await audit();
        expect(spy).toHaveBeenCalled();
        expect(report.verdict).toBe("dangerous");
        expect(report.unreadContent!.map((u) => [u.path, u.reason])).toEqual([
          ["a.png", how === "fails" ? "unreadable" : "binary"],
          ["b.tif", "over-size-limit"],
        ]);
      } finally {
        spy.mockRestore();
      }
    },
  );

  test("harmless text and an empty file with a media name stay safe", async () => {
    await put("note.png", "just a note\n");
    await put("empty.png", "");
    expect(await unreadPaths()).toEqual([]);
  });

  test("anything else is named and at least warning", async () => {
    for (const [name, bytes] of Object.entries(OPAQUE))
      await put(`bin/${name}`, bytes);
    const paths = await unreadPaths();
    expect(paths).toEqual(
      Object.keys(OPAQUE)
        .map((n) => `bin/${n}`)
        .sort(),
    );
    const report = await audit();
    expect(report.verdict).toBe("warning");
    expect(report.unreadContent!.every((u) => u.reason === "binary")).toBe(
      true,
    );
  });

  test("a text stub before binary content is scanned and named", async () => {
    await put(
      "stub.zip",
      Buffer.concat([
        Buffer.from(BAD_LINES + "# x\n".repeat(2000)),
        OPAQUE["x.zip"],
      ]),
    );
    const report = await audit();
    expect(report.verdict).toBe("dangerous");
    expect(report.unreadContent!.map((u) => u.path)).toEqual(["stub.zip"]);
  });

  test.runIf(posix)("special files are named and never opened", async () => {
    spawnSync("mkfifo", [join(dir, "x.png"), join(dir, "pipe")]);
    const report = await audit();
    expect(report.unreadContent).toEqual([
      { path: "pipe", reason: "special-file" },
      { path: "x.png", reason: "special-file" },
    ]);
    expect(report.verdict).toBe("warning");
  });

  test.runIf(posix && !root)(
    "files and folders asm may not read are named",
    async () => {
      await put("a.sh", BAD_LINES);
      await put("a.png", BAD_LINES);
      await put("sub/x.sh", BAD_LINES);
      await put("node_modules/p/x.js");
      await chmod(join(dir, "a.sh"), 0);
      await chmod(join(dir, "a.png"), 0);
      await chmod(join(dir, "sub"), 0);
      await chmod(join(dir, "node_modules/p"), 0);
      try {
        const report = await audit();
        expect(report.unreadContent!.map((u) => [u.path, u.reason])).toEqual([
          ["a.png", "unreadable"],
          ["a.sh", "unreadable"],
          ["node_modules", "skipped-folder"],
          ["sub", "unreadable"],
        ]);
        expect(describeUnread(report.unreadContent![2])).toBe(
          "folder, at least 0 files",
        );
        expect(report.verdict).toBe("warning");
      } finally {
        await chmod(join(dir, "sub"), 0o755);
        await chmod(join(dir, "node_modules/p"), 0o755);
      }
    },
  );

  test("a dangerous script beside unread content keeps its verdict and findings", async () => {
    await put("scripts/x.sh", BAD_LINES);
    const before = await audit();
    await put("node_modules/p/i.js");
    const after = await audit();
    expect(before.verdict).toBe("dangerous");
    expect(after.verdict).toBe("dangerous");
    expect(after.codeScans).toEqual(before.codeScans);
    expect(after.verdictReason).toBe(
      `${before.verdictReason} Part of this skill was NOT read: node_modules (folder, 1 file). Review it by hand.`,
    );
  });

  test.runIf(posix)(
    "control bytes are kept in the data and stripped in print; content is never printed",
    async () => {
      const name = "x\x1b[31m\n\u202ey.zip";
      await put(name, Buffer.from("\0outside-the-report"));
      const report = await audit();
      expect(report.unreadContent![0].path).toBe(name);
      const text = formatSecurityReport(report);
      expect(text).toContain("x?[31m??y.zip (19 bytes, not recognised");
      expect(text).not.toContain("outside-the-report");
      expect(report.verdictReason).toContain("x?[31m??y.zip");
      expect((await preview())[0].file).toBe("x?[31m??y.zip");
    },
  );

  test("other readers of a skill's files see what they saw before", async () => {
    await put("x.png", BAD_LINES);
    await put("x.zip", OPAQUE["x.zip"]);
    await put("node_modules", "a file\n");
    await put("sub/node_modules/p/x.js");
    const unread: string[] = [];
    const files = await readFilesRecursive(dir, {
      onExternalSymlink: () => {},
      onUnreadFile: (path) => unread.push(path),
    });
    expect(files.map((f) => f.relPath).sort()).toEqual([
      "SKILL.md",
      "scripts/run.sh",
    ]);
    expect(unread).toEqual([]);
    // `asm eval`: a manifest naming a disguised config is still "not there".
    await put("plugin.json", '{"mcpServers": "./servers.png"}');
    await put("servers.png", '{"mcpServers": {"s": {"command": "x"}}}');
    expect((await shipsMcpConfigWarnings(dir)).map((w) => w.message)).toEqual([
      "plugin.json: mcpServers names ./servers.png, not in the skill folder; asm could not check it for MCP servers or hooks",
    ]);
  });

  test("entries come sorted by path", async () => {
    for (const p of ["c.zip", "a.zip", "b.zip"]) await put(p, OPAQUE["x.zip"]);
    const { unread } = await readSkillContent(dir);
    expect(unread.map((u) => u.path)).toEqual(["a.zip", "b.zip", "c.zip"]);
  });
});

describe("applyUnreadContent (#1125)", () => {
  const entry = (i: number) => ({
    path: `f${i}`,
    reason: "special-file" as const,
  });

  test("nothing unread changes nothing", () => {
    expect(applyUnreadContent("safe", "r", [])).toEqual({
      verdict: "safe",
      reason: "r",
    });
  });

  test("raises safe and caution to warning, never lowers", () => {
    const at = (v: "safe" | "caution" | "warning" | "dangerous") =>
      applyUnreadContent(v, "base.", [entry(1)]).verdict;
    expect([at("safe"), at("caution"), at("warning"), at("dangerous")]).toEqual(
      ["warning", "warning", "warning", "dangerous"],
    );
  });

  test("drops the reassurance of a raised caution and keeps the rest", () => {
    const { reason } = applyUnreadContent(
      "caution",
      "1 warning found. Generally acceptable but worth reviewing.",
      [entry(1)],
    );
    expect(reason).toBe(
      "Part of this skill was NOT read: f1 (FIFO, socket or device). Review it by hand. 1 warning found.",
    );
  });

  test("names 3 entries, then counts the rest", () => {
    const { reason } = applyUnreadContent(
      "safe",
      "",
      [1, 2, 3, 4, 5].map(entry),
    );
    expect(reason).toContain("f3 (FIFO, socket or device), and 2 more.");
    expect(reason).not.toContain("f4");
  });
});
