// Property test for 5e6d63c (#109): with --machine only console.info went to
// stderr, so console.log chatter landed on stdout beside the JSON envelope.
// Documented by redirectConsoleToStderr's doc comment: "Redirect console.log
// and console.info to stderr ... so human-readable chatter does not pollute
// the JSON envelope on stdout", and by the commit message.
import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { formatMachineOutput, redirectConsoleToStderr } from "../utils/machine";

const SEED = 109;

type Noise = { via: "log" | "info"; args: Array<string | number | boolean> };
const noise: fc.Arbitrary<Noise> = fc.record({
  via: fc.constantFrom<Noise["via"]>("log", "info"),
  args: fc.array(
    fc.oneof(fc.string({ maxLength: 20 }), fc.integer(), fc.boolean()),
    { maxLength: 4 },
  ),
});

/**
 * Run `body` with stand-ins for stdout's console methods and a captured
 * stderr; returns what reached each.
 */
function withStreams(body: () => void): { stdout: string[]; stderr: string } {
  const stdout: string[] = [];
  let stderr = "";
  const savedLog = console.log;
  const savedInfo = console.info;
  const toStdout = (...args: unknown[]): void => {
    stdout.push(args.map(String).join(" "));
  };
  const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: unknown,
  ): boolean => {
    stderr += String(chunk);
    return true;
  }) as unknown as typeof process.stderr.write);
  console.log = toStdout;
  console.info = toStdout;
  try {
    body();
  } finally {
    console.log = savedLog;
    console.info = savedInfo;
    errSpy.mockRestore();
  }
  return { stdout, stderr };
}

describe("--machine keeps chatter off stdout (5e6d63c, #109)", () => {
  it("sends every console.log and console.info line to stderr, leaving one envelope on stdout", () => {
    fc.assert(
      fc.property(
        fc.array(noise, { maxLength: 6 }),
        fc.stringMatching(/^[a-z]{1,10}$/),
        fc.jsonValue(),
        (lines: Noise[], command: string, data: unknown) => {
          const { stdout, stderr } = withStreams(() => {
            const stdoutLog = console.log;
            const stdoutInfo = console.info;
            const restore = redirectConsoleToStderr();
            try {
              for (const line of lines) console[line.via](...line.args);
            } finally {
              restore();
            }
            // restore() hands back exactly the methods it replaced.
            expect(console.log).toBe(stdoutLog);
            expect(console.info).toBe(stdoutInfo);
            console.log(formatMachineOutput(command, data, performance.now()));
          });

          expect(stderr).toBe(
            lines
              .map((line: Noise) => line.args.map(String).join(" ") + "\n")
              .join(""),
          );
          expect(stdout).toHaveLength(1);
          const envelope = JSON.parse(stdout[0]) as {
            version: number;
            command: string;
            status: string;
            data?: unknown;
          };
          expect(envelope.version).toBe(1);
          expect(envelope.command).toBe(command);
          expect(envelope.status).toBe("ok");
          expect(envelope.data).toEqual(JSON.parse(JSON.stringify(data)));
        },
      ),
      { seed: SEED },
    );
  });

  it("redirects a console.log line, the call the fix added", () => {
    const { stdout, stderr } = withStreams(() => {
      const restore = redirectConsoleToStderr();
      try {
        console.log("Installing skill", 3);
        console.info("done");
      } finally {
        restore();
      }
    });
    expect(stdout).toEqual([]);
    expect(stderr).toBe("Installing skill 3\ndone\n");
  });
});
