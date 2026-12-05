// Property test for b0e168a (#834): the "Fatal error:" handler printed thrown
// messages raw, so a quoted argument or path could carry terminal control
// bytes. Documented by the fatalErrorForDisplay doc comment in
// src/utils/errors.ts (each line of a thrown string or an Error's message and
// stack, cause chain included, has its control bytes replaced with "?").
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { format } from "node:util";
import { fatalErrorForDisplay } from "../utils/errors";

const SEED = 834;

/** C0 except TAB and LF, DEL, and C1: what must never reach the terminal. */
function isControl(code: number): boolean {
  if (code === 0x09 || code === 0x0a) return false;
  return code < 0x20 || (code >= 0x7f && code <= 0x9f);
}
function hasControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (isControl(text.charCodeAt(i))) return true;
  }
  return false;
}
/** The documented result: every control byte becomes "?", the rest stays. */
function expected(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    out += isControl(text.charCodeAt(i)) ? "?" : text[i];
  }
  return out;
}

const CONTROL_CODES: number[] = [];
for (let code = 0; code <= 0x9f; code++) {
  if (isControl(code)) CONTROL_CODES.push(code);
}
const controlChar = fc
  .constantFrom(...CONTROL_CODES)
  .map((code: number) => String.fromCharCode(code));
const plain = fc.stringMatching(/^[A-Za-z0-9 .,:;/[\]()'"=_-]{1,12}$/);
const text = fc
  .array(
    fc.oneof(
      { weight: 4, arbitrary: plain },
      { weight: 3, arbitrary: controlChar },
      { weight: 1, arbitrary: fc.constantFrom("\n", "\t") },
    ),
    { minLength: 1, maxLength: 12 },
  )
  .map((parts: string[]) => parts.join(""));

describe("fatal errors are shown without control bytes (b0e168a, #834)", () => {
  it("a thrown string keeps everything except its control bytes", () => {
    fc.assert(
      fc.property(text, (message: string) => {
        const shown = fatalErrorForDisplay(message);
        expect(shown).toBe(expected(message));
        expect(hasControl(String(shown))).toBe(false);
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("an Error is stripped in place, through its cause chain", () => {
    fc.assert(
      fc.property(
        fc.array(text, { minLength: 1, maxLength: 4 }),
        (messages: string[]) => {
          // messages[0] is the outermost error; each next one is its cause.
          let chain: Error | undefined;
          const errors: Error[] = [];
          for (const message of [...messages].reverse()) {
            chain =
              chain === undefined
                ? new Error(message)
                : new Error(message, { cause: chain });
            errors.unshift(chain);
          }
          const outer = errors[0];

          const shown = fatalErrorForDisplay(outer);

          expect(shown).toBe(outer);
          errors.forEach((err, i) => {
            expect(err.message).toBe(expected(messages[i]));
            expect(hasControl(err.stack ?? "")).toBe(false);
          });
          expect(hasControl(format("Fatal error:", shown))).toBe(false);
        },
      ),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("the members of an AggregateError are stripped too", () => {
    fc.assert(
      fc.property(
        text,
        fc.array(text, { minLength: 1, maxLength: 3 }),
        (message: string, members: string[]) => {
          const inner = members.map((m) => new Error(m));
          const shown = fatalErrorForDisplay(
            new AggregateError(inner, message),
          );
          inner.forEach((err, i) => {
            expect(err.message).toBe(expected(members[i]));
          });
          expect(hasControl(format("Fatal error:", shown))).toBe(false);
        },
      ),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("strips the reported escape sequence and passes other values through", () => {
    const esc = String.fromCharCode(0x1b);
    const csi = String.fromCharCode(0x9b);
    const del = String.fromCharCode(0x7f);
    const hostile = "bad " + esc + "[31m" + csi + del + "\nsecond";

    expect(fatalErrorForDisplay(hostile)).toBe("bad ?[31m??\nsecond");
    const err = new Error(hostile);
    expect(fatalErrorForDisplay(err)).toBe(err);
    expect(err.message).toBe("bad ?[31m??\nsecond");

    const obj = { a: 1 };
    expect(fatalErrorForDisplay(obj)).toBe(obj);
    expect(fatalErrorForDisplay(42)).toBe(42);
  });
});
