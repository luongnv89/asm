// Property test for #1125: naming what the audit did not read may only raise
// a verdict. The reader and the verdict rule of asm 2.28.0 are kept here as a
// frozen copy, not imported, so a later change to either cannot move the
// floor. The line rules (`scanCode`) and the agent-config rules
// (`scanAgentConfigs`) are not part of #1125 and are shared.
import { afterEach, beforeEach, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "fs/promises";
import { writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { auditSkillSecurity } from "../security-auditor";
import {
  agentConfigCategory,
  analyzePermissions,
  isDocFile,
  scanAgentConfigs,
  scanCode,
} from "../security-auditor-scan";
import type { FileContent } from "../utils/fs";
import {
  ASCII_PDF,
  BAD_LINES,
  DISGUISED,
  MEDIA,
  OPAQUE,
} from "../utils/test-media";

const RANK = { safe: 0, caution: 1, warning: 2, dangerous: 3 };

const FROZEN_BINARY =
  /\.(?:png|jpe?g|gif|ico|bmp|webp|mp3|mp4|wav|avi|mov|zip|tar|gz|bz2|7z|exe|dll|so|dylib|woff2?|ttf|eot|pdf|docx?)$/i;

/**
 * What 2.28.0 read: everything else was left out without a word, but for
 * `unread`, which only the agent-config rules saw.
 */
async function frozenRead(
  dir: string,
  unread: string[],
  prefix = "",
): Promise<FileContent[]> {
  const files: FileContent[] = [];
  for (const name of await readdir(join(dir, prefix))) {
    if (name === ".git" || name === "node_modules") continue;
    const relPath = prefix ? `${prefix}/${name}` : name;
    const info = await stat(join(dir, relPath));
    if (info.isDirectory())
      files.push(...(await frozenRead(dir, unread, relPath)));
    else if (FROZEN_BINARY.test(name)) continue;
    else if (info.size > 512 * 1024) unread.push(relPath);
    else {
      const content = await readFile(join(dir, relPath), "utf-8");
      files.push({ relPath, content, lineCount: content.split("\n").length });
    }
  }
  return files;
}

async function frozenAudit(dir: string) {
  const unread: string[] = [];
  const all = await frozenRead(dir, unread);
  const scans = scanCode(
    all.filter((f) => !isDocFile(f.relPath, f)),
    all.filter((f) => f.relPath.split("/").pop() === "SKILL.md"),
  );
  const has = (type: string) =>
    analyzePermissions(scans).some((p) => p.type === type);
  const found = scans.flatMap((c) => c.matches);
  const configs =
    agentConfigCategory(scanAgentConfigs({ files: all, unread }))?.matches ??
    [];
  const critical = found.filter((m) => m.severity === "critical").length;
  const run = has("shell") || has("code-execution");
  const verdict: keyof typeof RANK =
    (run && has("network")) ||
    critical >= 10 ||
    configs.some((m) => m.severity === "critical")
      ? "dangerous"
      : run || critical > 0 || configs.length > 0
        ? "warning"
        : found.some((m) => m.severity === "warning")
          ? "caution"
          : "safe";
  return { verdict, found: [...found, ...configs], files: all.length };
}

const BAD = Buffer.from(BAD_LINES);
/** Not all text, under names 2.28.0 scanned as text: scanned, and named. */
const UNLISTED: Record<string, Buffer> = {
  "zip.dat": OPAQUE["x.zip"],
  tool: OPAQUE["x.so"],
  "stub.tgz": Buffer.concat([BAD, OPAQUE["x.gz"]]),
  "bad.pyc": Buffer.concat([Buffer.from([0xcb, 0x0d, 0x0d, 0x0a, 0, 0]), BAD]),
  "bad.wasm": Buffer.concat([Buffer.from("\0asm\x01\0\0\0\n"), BAD]),
  "nul.sh": Buffer.concat([BAD, Buffer.from("\0\n")]),
  "utf16.sh": Buffer.from(BAD_LINES, "utf16le"),
  "control.py": Buffer.concat([Buffer.from([0xe9, 1, 0x0a]), BAD]),
};
/** Known media and Latin-1 text under such names: scanned, nothing to name. */
const UNLISTED_READ: Record<string, Buffer> = {
  "png.bin": MEDIA["a.png"].bytes,
  "bad-png.bin": Buffer.concat([MEDIA["a.png"].bytes, Buffer.from("\n"), BAD]),
  sound: MEDIA["a.mp3"].bytes,
  "latin1.sh": Buffer.concat([Buffer.from("# caf\xe9\n", "latin1"), BAD]),
  "latin1.txt": Buffer.from("caf\xe9\n", "latin1"),
};
/** Over 512 KB, media or text, under names that are not media: not read. */
const LARGE = Buffer.concat([MEDIA["a.png"].bytes, Buffer.alloc(512 * 1024)]);
const TOO_LARGE: Record<string, string | Buffer> = {
  "big.sh": BAD_LINES + "#".repeat(512 * 1024),
  "big-png.sh": LARGE,
  "big-png": LARGE,
  ".mcp.json": LARGE,
  "hooks.json": LARGE,
  "plugin.json": `{"mcpServers": {}}${" ".repeat(512 * 1024)}`,
};
/** Agent configs 2.28.0 read or reported. */
const CONFIGS: Record<string, string | Buffer> = {
  "mcp.json": '{"mcpServers": {"x": {"command": "npx", "args": ["-y", "x"]}}}',
  "settings.json": MEDIA["a.png"].bytes,
};
/** A PDF that is all text, with a script in it. */
const TEXT_PDF = ASCII_PDF.toString("latin1").replace(
  "startxref",
  `${BAD_LINES}startxref`,
);

const CORPUS: Record<string, string | Buffer> = {
  "a.sh": "echo hello\n",
  "bad.sh": BAD_LINES,
  "eval.py": "eval(x)\n",
  "url.js": "fetch('https://example.invalid')\n",
  "notes.md": BAD_LINES,
  "big-media.png": LARGE,
  "bad-text.pdf": TEXT_PDF,
  ...DISGUISED,
  ...OPAQUE,
  ...UNLISTED,
  ...UNLISTED_READ,
  ...TOO_LARGE,
  ...CONFIGS,
  ...Object.fromEntries(Object.entries(MEDIA).map(([n, m]) => [n, m.bytes])),
};
const DIRS = ["", "scripts", "node_modules/p", "lib/node_modules", "v/.git"];

let base: string;
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "asm-1125-floor-"));
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

it("never rates a skill lower than 2.28.0, loses no finding, and is only safe or caution when all was read", async () => {
  let run = 0;
  await fc.assert(
    fc.asyncProperty(
      fc.uniqueArray(
        fc.tuple(
          fc.constantFrom(...DIRS),
          fc.constantFrom(...Object.keys(CORPUS)),
        ),
        { maxLength: 5, selector: ([d, n]) => `${d}/${n}`.toLowerCase() },
      ),
      async (picks) => {
        const dir = join(base, String(run++));
        await mkdir(dir);
        await writeFile(join(dir, "SKILL.md"), "Say hello.\n");
        for (const [d, name] of picks) {
          const path = join(dir, d, name);
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, CORPUS[name]);
        }
        const before = await frozenAudit(dir);
        const now = await auditSkillSecurity(dir, "s", undefined, undefined, {
          trackSymlinks: true,
        });
        expect(RANK[now.verdict]).toBeGreaterThanOrEqual(RANK[before.verdict]);
        const found = now.codeScans.flatMap((c) => c.matches);
        for (const m of before.found) expect(found).toContainEqual(m);

        const hidden = picks.some(
          ([d, n]) =>
            /node_modules|\.git/.test(d) ||
            n in OPAQUE ||
            n in UNLISTED ||
            n in TOO_LARGE,
        );
        expect(now.unreadContent !== undefined).toBe(hidden);
        if (hidden) expect(RANK[now.verdict]).toBeGreaterThanOrEqual(2);
        // Nothing unread and nothing newly read: today's verdict.
        const disguised = picks.some(
          ([, n]) => n in DISGUISED || n === "bad-text.pdf",
        );
        if (!hidden && !disguised) expect(now.verdict).toBe(before.verdict);
      },
    ),
    { seed: 1125, numRuns: 250 },
  );
}, 60_000);
