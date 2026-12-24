import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectBaseline } from "./content-baseline.js";

const link = { href: "/a", text: "A", target: null, rel: null };
const docs = { text: "Install “asm” <now>", links: [link], code: ["asm list"] };
const changelog = { text: "v1", links: [], code: [] };

describe("expectBaseline", () => {
  let dir;
  let file;
  let recorded;

  beforeEach(() => {
    // This file also runs under the accept mode, as part of that run.
    vi.stubEnv("MODE", "test");
    dir = mkdtempSync(join(tmpdir(), "asm-content-baseline-"));
    file = join(dir, "baseline.json");
    recorded = JSON.stringify({ changelog, docs });
    writeFileSync(file, recorded);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("passes on the recorded content", () => {
    expectBaseline("docs", docs, file);
    expect(readFileSync(file, "utf8")).toBe(recorded);
  });

  it.each([
    ["text", { ...docs, text: "Install “asm” <later>" }],
    ["a link target", { ...docs, links: [{ ...link, href: "/b" }] }],
    ["a code span", { ...docs, code: ["asm  list"] }],
  ])("fails on changed %s and leaves the file alone", (_what, rendered) => {
    expect(() => expectBaseline("docs", rendered, file)).toThrow(
      "npm run test:site -- --mode accept-content",
    );
    expect(readFileSync(file, "utf8")).toBe(recorded);
  });

  it("records the accepted page only, and passes from then on", () => {
    const edited = { ...docs, text: "Install “asm” <later>" };
    vi.stubEnv("MODE", "accept-content");
    expectBaseline("docs", edited, file);

    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      changelog,
      docs: edited,
    });
    vi.stubEnv("MODE", "test");
    expectBaseline("docs", edited, file);
  });
});
