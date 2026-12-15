// Property test for 9619ec8: readLine() left process.stdin flowing after it
// had its answer, so asm kept running after the interactive tool selection.
// Documented by the commit message ("Fix process hang after interactive
// provider selection by pausing stdin") and readLine's cleanup in
// src/commands/shared.ts: once the line is read, stdin is paused and
// readLine's listeners are gone.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { EventEmitter } from "events";
import { readLine } from "../commands/shared";

const SEED = 9619;

/** A stand-in for process.stdin that records whether it is flowing. */
class FakeStdin extends EventEmitter {
  flowing = false;
  encoding: string | null = null;
  resume(): this {
    this.flowing = true;
    return this;
  }
  pause(): this {
    this.flowing = false;
    return this;
  }
  setEncoding(encoding: string): this {
    this.encoding = encoding;
    return this;
  }
}

describe("readLine leaves stdin paused (9619ec8)", () => {
  let original: PropertyDescriptor | undefined;
  let stdin: FakeStdin;

  beforeEach(() => {
    original = Object.getOwnPropertyDescriptor(process, "stdin");
    stdin = new FakeStdin();
    Object.defineProperty(process, "stdin", {
      configurable: true,
      get: () => stdin,
    });
  });
  afterEach(() => {
    if (original) Object.defineProperty(process, "stdin", original);
  });

  /** Feed the chunks, then end the input with a newline chunk or EOF. */
  async function answer(
    chunks: string[],
    ending: { kind: "newline"; chunk: string } | { kind: "eof" },
  ): Promise<{ line: string; whileReading: boolean }> {
    stdin = new FakeStdin();
    const pending = readLine();
    const whileReading = stdin.flowing;
    for (const chunk of chunks) stdin.emit("data", chunk);
    if (ending.kind === "newline") stdin.emit("data", ending.chunk);
    else stdin.emit("end");
    return { line: await pending, whileReading };
  }

  // Typed text without a line break, in the pieces the terminal delivers.
  const piece = fc.stringMatching(/^[A-Za-z0-9 ,.\t-]{0,8}$/);
  const ending = fc.oneof(
    fc.record({
      kind: fc.constant<"newline">("newline"),
      chunk: fc
        .tuple(piece, fc.constantFrom("\n", "\r\n"))
        .map(([a, b]) => a + b),
    }),
    fc.record({ kind: fc.constant<"eof">("eof") }),
  );

  it("resolves with the trimmed line, then stdin is paused and has no listeners left", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(piece, { maxLength: 5 }),
        ending,
        async (chunks, end) => {
          const r = await answer(chunks, end);
          const typed =
            chunks.join("") + (end.kind === "newline" ? end.chunk : "");
          expect(r.line).toBe(typed.trim());
          expect(r.whileReading).toBe(true);
          expect(stdin.flowing).toBe(false);
          expect(stdin.listenerCount("data")).toBe(0);
          expect(stdin.listenerCount("end")).toBe(0);
        },
      ),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("after the tool selection is answered with a number, stdin no longer keeps the process alive", async () => {
    const r = await answer([], { kind: "newline", chunk: "2\n" });
    expect(r.line).toBe("2");
    expect(stdin.flowing).toBe(false);
  });
});
