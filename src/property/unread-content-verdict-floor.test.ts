// Property test for #1125: naming what the audit did not read may only raise
// a verdict. The reader and the verdict rule of asm 2.28.0 are kept here as a
// frozen copy, not imported, so a later change to either cannot move the
// floor. The line rules (`scanCode`) are not part of #1125 and are shared.
import { afterEach, beforeEach, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "fs/promises";
import { writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { auditSkillSecurity } from "../security-auditor";
import {
  analyzePermissions,
  isDocFile,
  scanCode,
} from "../security-auditor-scan";
import type { FileContent } from "../utils/fs";
import { BAD_LINES, DISGUISED, MEDIA, OPAQUE } from "../utils/test-media";

const RANK = { safe: 0, caution: 1, warning: 2, dangerous: 3 };

const FROZEN_BINARY =
  /\.(?:png|jpe?g|gif|ico|bmp|webp|mp3|mp4|wav|avi|mov|zip|tar|gz|bz2|7z|exe|dll|so|dylib|woff2?|ttf|eot|pdf|docx?)$/i;

/** What 2.28.0 read: everything else was left out without a word. */
async function frozenRead(dir: string, prefix = ""): Promise<FileContent[]> {
  const files: FileContent[] = [];
  for (const name of await readdir(join(dir, prefix))) {
    if (name === ".git" || name === "node_modules") continue;
    const relPath = prefix ? `${prefix}/${name}` : name;
    const info = await stat(join(dir, relPath));
    if (info.isDirectory()) files.push(...(await frozenRead(dir, relPath)));
    else if (!FROZEN_BINARY.test(name) && info.size <= 512 * 1024) {
      const content = await readFile(join(dir, relPath), "utf-8");
      files.push({ relPath, content, lineCount: content.split("\n").length });
    }
  }
  return files;
}

async function frozenAudit(dir: string) {
  const all = await frozenRead(dir);
  const scans = scanCode(
    all.filter((f) => !isDocFile(f.relPath, f)),
    all.filter((f) => f.relPath.split("/").pop() === "SKILL.md"),
  );
  const has = (type: string) =>
    analyzePermissions(scans).some((p) => p.type === type);
  const found = scans.flatMap((c) => c.matches);
  const critical = found.filter((m) => m.severity === "critical").length;
  const run = has("shell") || has("code-execution");
  const verdict: keyof typeof RANK =
    (run && has("network")) || critical >= 10
      ? "dangerous"
      : run || critical > 0
        ? "warning"
        : found.some((m) => m.severity === "warning")
          ? "caution"
          : "safe";
  return { verdict, found, files: all.length };
}

const CORPUS: Record<string, string | Buffer> = {
  "a.sh": "echo hello\n",
  "bad.sh": BAD_LINES,
  "eval.py": "eval(x)\n",
  "url.js": "fetch('https://example.invalid')\n",
  "notes.md": BAD_LINES,
  "big.sh": BAD_LINES + "#".repeat(512 * 1024),
  ...DISGUISED,
  ...OPAQUE,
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
            /node_modules|\.git/.test(d) || n in OPAQUE || n === "big.sh",
        );
        expect(now.unreadContent !== undefined).toBe(hidden);
        if (hidden) expect(RANK[now.verdict]).toBeGreaterThanOrEqual(2);
        // Nothing unread and nothing newly read: today's verdict.
        const disguised = picks.some(([, n]) => n in DISGUISED);
        if (!hidden && !disguised) expect(now.verdict).toBe(before.verdict);
      },
    ),
    { seed: 1125, numRuns: 150 },
  );
}, 60_000);
