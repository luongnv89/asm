// Property test for ef9ddca (#1010, CE-013): scorePII toggled its
// "inside frontmatter" state on every `---` line, so a Markdown horizontal
// rule in the body hid every PII match up to the next rule. Documented by the
// commit message ("treat only a leading line-0 `---` pair as frontmatter so
// mid-body Markdown horizontal rules never suppress PII detection") and by the
// CE-013 cases in src/invariant-counterexample-fixes.test.ts.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scorePII } from "../evaluator-pii-lint";

const SEED = 1010;

type BodyLine = "text" | "rule" | "ssn";

interface Doc {
  /** A leading `---` block, itself holding an SSN that must stay hidden. */
  frontmatter: boolean;
  /** Body lines after a first plain line. */
  body: BodyLine[];
}

const doc: fc.Arbitrary<Doc> = fc.record({
  frontmatter: fc.boolean(),
  body: fc.array(fc.constantFrom<BodyLine>("text", "rule", "ssn"), {
    maxLength: 12,
  }),
});

function render(d: Doc): { content: string; ssnLines: number[] } {
  const lines: string[] = [];
  if (d.frontmatter) {
    lines.push("---", "name: x", "ssn: 111-22-3333", "---");
  }
  lines.push("intro");
  const ssnLines: number[] = [];
  for (const kind of d.body) {
    if (kind === "text") lines.push("plain words here");
    else if (kind === "rule") lines.push("---");
    else {
      lines.push("123-45-6789");
      ssnLines.push(lines.length);
    }
  }
  return { content: lines.join("\n") + "\n", ssnLines };
}

describe("a body horizontal rule never hides PII (ef9ddca, CE-013)", () => {
  let base: string;
  let run = 0;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "asm-prop-ef9ddca-"));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  async function check(d: Doc): Promise<void> {
    const dir = join(base, "run-" + String(run++));
    await mkdir(dir, { recursive: true });
    const { content, ssnLines } = render(d);
    await writeFile(join(dir, "SKILL.md"), content);
    const result = await scorePII(dir);
    const reported = result.findings
      .map((f) => /^\[ssn\] SKILL\.md:(\d+) /.exec(f))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => Number(m[1]));
    // Every body SSN line is reported, and nothing from the frontmatter is.
    expect(reported).toEqual(ssnLines);
    expect(result.score).toBe(ssnLines.length > 0 ? 8 : 10);
  }

  it("reports every SSN line outside the leading frontmatter block", async () => {
    await fc.assert(
      fc.asyncProperty(doc, async (d: Doc) => {
        await check(d);
      }),
      { seed: SEED, numRuns: 60 },
    );
  });

  it("reports the SSN after the rule in the original counterexample", async () => {
    // "intro\n---\n123-45-6789\n"
    await check({ frontmatter: false, body: ["rule", "ssn"] });
    // "---\nname: x\nssn: 111-22-3333\n---\nintro\n---\n123-45-6789\n"
    await check({ frontmatter: true, body: ["rule", "ssn"] });
  });
});
