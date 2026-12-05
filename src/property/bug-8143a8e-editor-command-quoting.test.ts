// Property test for 8143a8e (#16): $EDITOR with quoted arguments was split
// naively on whitespace. Documented by parseEditorCommand:
// 'emacsclient --tty -a ""' -> ["emacsclient", ["--tty", "-a", ""]].
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { parseEditorCommand } from "../utils/editor";

const SEED = 16;
const exe = fc.stringMatching(/^[a-z][a-z0-9_/.-]{0,10}$/);
const arg = fc
  .array(
    fc.constantFrom("a", "b", "-", "=", "/", " ", "\t", "'", '"', "\\", "x"),
    {
      maxLength: 8,
    },
  )
  .map((c) => c.join(""));
const dq = (s: string) =>
  '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';

describe("parseEditorCommand (8143a8e, #16)", () => {
  it("keeps each double-quoted argument as one token", () => {
    fc.assert(
      fc.property(exe, fc.array(arg, { maxLength: 4 }), (cmd, args) => {
        const line = [cmd, ...args.map(dq)].join(" ");
        expect(parseEditorCommand(line)).toEqual([cmd, args]);
      }),
      { seed: SEED, numRuns: 300 },
    );
  });

  it("keeps each single-quoted argument as one token", () => {
    fc.assert(
      fc.property(
        exe,
        fc.array(
          arg.filter((a) => !a.includes("'")),
          { maxLength: 4 },
        ),
        (cmd, args) => {
          const line = [cmd, ...args.map((a) => `'${a}'`)].join("  ");
          expect(parseEditorCommand(line)).toEqual([cmd, args]);
        },
      ),
      { seed: SEED },
    );
  });

  it("parses the documented examples", () => {
    expect(parseEditorCommand("vim")).toEqual(["vim", []]);
    expect(parseEditorCommand("code --wait")).toEqual(["code", ["--wait"]]);
    expect(parseEditorCommand('emacsclient --tty -a ""')).toEqual([
      "emacsclient",
      ["--tty", "-a", ""],
    ]);
  });
});
