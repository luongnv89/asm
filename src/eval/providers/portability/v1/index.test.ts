import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { dirname, join } from "path";
import { tmpdir } from "os";
import { runProvider } from "../../../runner";
import type { Finding } from "../../../types";
import {
  findMachineSpecificPaths,
  findSharedTempFiles,
  findUnboundedPolling,
  lintPortability,
  portabilityProviderV1,
} from "./index";

const FM = "---\nname: s\ndescription: d\n---\n\n";

/** Write files (relPath -> content) into a temp skill folder and run the provider. */
async function run(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "portability-provider-"));
  try {
    const skillPath = join(root, "skill");
    for (const [rel, content] of Object.entries({
      "SKILL.md": FM + "# s\n",
      ...files,
    })) {
      await mkdir(dirname(join(skillPath, rel)), { recursive: true });
      await writeFile(join(skillPath, rel), content, "utf-8");
    }
    return await runProvider(portabilityProviderV1, {
      skillPath,
      skillMdPath: join(skillPath, "SKILL.md"),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function byCode(findings: Finding[], code: string): Finding | undefined {
  return findings.find((f) => f.code === code);
}

const tmp = (content: string, relPath = "scripts/run.sh") =>
  findSharedTempFiles({ relPath, content });
const home = (content: string, relPath = "SKILL.md") =>
  findMachineSpecificPaths({ relPath, content });
const poll = (content: string, relPath = "scripts/poll.sh") =>
  findUnboundedPolling({ relPath, content });

const POLL_DETAIL =
  "polling loop sleeps with no timeout, deadline, counter or elapsed check";

describe("portabilityProviderV1", () => {
  it("is an advisory provider", () => {
    expect(portabilityProviderV1.id).toBe("portability");
    expect(portabilityProviderV1.version).toBe("1.0.0");
    expect(portabilityProviderV1.advisory).toBe(true);
    expect(portabilityProviderV1.schemaVersion).toBe(1);
  });

  it("always passes and marks its result advisory, even when every lint fires", async () => {
    const result = await run({
      "SKILL.md": FM + "Write the message to /tmp/commit_msg.txt.\n",
      "scripts/ci.sh":
        "#!/bin/sh\ncd /Users/alice/src/app\nwhile true; do\n  gh run view && break\n  sleep 30\ndone\n",
    });
    expect(result.advisory).toBe(true);
    expect(result.passed).toBe(true);
    expect(result.score).toBe(0);
    expect(result.findings.map((f) => f.code).sort()).toEqual([
      "machine-specific-path",
      "polling-without-timeout",
      "shared-temp-file",
    ]);
    for (const f of result.findings) {
      expect(f.severity).toBe("warning");
      expect(f.categoryId).toBe("portability");
    }
  });

  it("reports SKILL.md hits by line and script hits by file:line", async () => {
    const result = await run({
      "SKILL.md":
        FM + "# s\n\n```bash\ngit commit -F /tmp/commit_msg.txt\n```\n",
      "scripts/pr.sh": "#!/bin/sh\necho msg > /tmp/pr_body.md\n",
    });
    const f = byCode(result.findings, "shared-temp-file");
    expect(f?.message).toBe(
      "shared temp file; concurrent sessions collide: 2 fixed /tmp paths. Create temp files with mktemp, or build the name from $$ or a variable.",
    );
    expect(f?.evidence).toEqual([
      { line: 9, missing: "/tmp/commit_msg.txt has a fixed name" },
      { missing: "scripts/pr.sh:2: /tmp/pr_body.md has a fixed name" },
    ]);
  });

  it("walks the skill folder for a direct SKILL.md target (#925)", async () => {
    const root = await mkdtemp(join(tmpdir(), "portability-provider-"));
    try {
      const skillPath = join(root, "skill");
      await mkdir(join(skillPath, "scripts"), { recursive: true });
      await writeFile(join(skillPath, "SKILL.md"), FM + "# s\n");
      await writeFile(
        join(skillPath, "scripts", "pr.sh"),
        "#!/bin/sh\necho msg > /tmp/pr_body.md\n",
      );
      // `asm eval <skill>/SKILL.md` passes the bare label as skillPath.
      const result = await runProvider(portabilityProviderV1, {
        skillPath: "SKILL.md",
        skillMdPath: join(skillPath, "SKILL.md"),
      });
      expect(byCode(result.findings, "shared-temp-file")?.evidence).toEqual([
        { missing: "scripts/pr.sh:2: /tmp/pr_body.md has a fixed name" },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("gives a clean skill no warnings", async () => {
    const result = await run({
      "SKILL.md": FM + "Run `scripts/ci.sh`.\n",
      "scripts/ci.sh":
        '#!/bin/sh\nmsg="$(mktemp)"\nlog="$TMPDIR/ci.$$"\ndeadline=$((SECONDS + 600))\nwhile true; do\n  [ "$SECONDS" -ge "$deadline" ] && exit 1\n  sleep 30\ndone\n',
    });
    expect(result.findings).toEqual([]);
    expect(result.score).toBe(100);
  });

  it("skips the polling lint when the skill has no scripts", async () => {
    const result = await run({});
    const raw = result.raw as { checks: { id: string }[]; files: string[] };
    expect(raw.checks.map((c) => c.id)).toEqual([
      "shared-temp-file",
      "machine-specific-path",
    ]);
    expect(raw.files).toEqual(["SKILL.md"]);
  });

  it("reads only SKILL.md and shell or Python scripts", async () => {
    const result = await run({
      "references/notes.md": "Saved to /tmp/notes.txt by /Users/alice/.\n",
      "data/x.txt": "/tmp/x.txt\n",
    });
    expect(result.findings).toEqual([]);
  });

  it("reports an advisory incomplete-scan finding when walk depth is truncated (#961)", async () => {
    const deepDir = Array.from({ length: 33 }, (_, i) => `d${i + 1}`).join("/");
    const result = await run({
      "SKILL.md": FM + "Write output to /tmp/fixed.txt.\n",
      [`${deepDir}/run.sh`]: "#!/bin/sh\ncd /Users/alice/src/app\n",
    });
    expect(result.advisory).toBe(true);
    expect(result.passed).toBe(true);
    // Scanned findings remain intact alongside the incomplete-scan warning.
    expect(byCode(result.findings, "shared-temp-file")).toBeDefined();
    const incomplete = byCode(result.findings, "incomplete-scan");
    expect(incomplete).toBeDefined();
    expect(incomplete?.severity).toBe("warning");
    expect(incomplete?.categoryId).toBe("portability");
    expect(incomplete?.evidence).toEqual([
      { missing: `${deepDir}: folder nested past the maximum walk depth` },
    ]);
    const raw = result.raw as { depthLimited?: string[] };
    expect(raw.depthLimited).toEqual([deepDir]);
  });

  it("preserves original paths in raw.depthLimited while sanitizing evidence (#961)", () => {
    const rawDir = "deep\nfolder\x1bname";
    const { findings, raw } = lintPortability(
      [{ relPath: "SKILL.md", content: FM + "# s\n" }],
      { depthLimited: [rawDir] },
    );
    expect(raw.depthLimited).toEqual([rawDir]);
    const incomplete = byCode(findings, "incomplete-scan");
    expect(incomplete?.evidence).toEqual([
      {
        missing: "deep?folder?name: folder nested past the maximum walk depth",
      },
    ]);
  });
});

describe("shared-temp-file (a)", () => {
  it("fires on a fixed /tmp path", () => {
    expect(tmp("git commit -F /tmp/commit_msg.txt\n")).toEqual([
      {
        file: "scripts/run.sh",
        line: 1,
        detail: "/tmp/commit_msg.txt has a fixed name",
      },
    ]);
    expect(tmp('OUT = "/tmp/result.json"\n', "x.py")).toHaveLength(1);
    expect(tmp("Write it to /tmp/out.txt.\n", "SKILL.md")[0]?.detail).toBe(
      "/tmp/out.txt has a fixed name",
    );
  });

  it("reports one path once per file", () => {
    expect(tmp("a > /tmp/x\ncat /tmp/x\nrm /tmp/x /tmp/y\n")).toHaveLength(2);
  });

  it.each([
    ["mktemp", 'f="$(mktemp /tmp/msg.XXXXXX)"'],
    ["mktemp on the line", "f=$(mktemp) && cp $f /tmp/keep"],
    ["$$", "echo hi > /tmp/commit_msg.$$"],
    ["$RANDOM", "echo hi > /tmp/msg_$RANDOM.txt"],
    ["a variable", 'echo hi > "/tmp/${SESSION_ID}.txt"'],
    ["$TMPDIR/$$", 'echo hi > "$TMPDIR/$$"'],
    ["a TMPDIR default", 'echo hi > "${TMPDIR:-/tmp}/x.$$"'],
    ["a <placeholder>", "open /tmp/eval_review_<skill-name>.html"],
    ["a {placeholder}", 'path = f"/tmp/run-{uuid.uuid4()}.log"'],
    ["a glob", "rm -f /tmp/asm-*"],
    ["tempfile", 'tempfile.mkstemp(dir="/tmp/work")'],
    ["/tmp alone", "cd /tmp && ls /tmp/"],
    ["a longer path", "cat /var/tmp/x ./tmp/y ~/tmp/z"],
    ["a URL", "curl https://example.com/tmp/file.txt"],
  ])("does not fire on %s", (_label, line) => {
    expect(tmp(line + "\n")).toEqual([]);
  });
});

describe("machine-specific-path (b)", () => {
  it.each([
    ["/Users/<u>/", "cd /Users/alice/projects/app", "/Users/alice/"],
    ["/home/<u>/", "python3 /home/bob/tools/run.py", "/home/bob/"],
    ["C:\\Users\\<u>\\", "C:\\Users\\carol\\AppData\\x", "C:\\Users\\carol\\"],
    [
      "C:\\\\Users\\\\<u>\\\\",
      'p = "C:\\\\Users\\\\dave\\\\x"',
      "C:\\\\Users\\\\dave\\\\",
    ],
    ["C:/Users/<u>/", "C:/Users/erin/x", "C:/Users/erin/"],
    ["a PATH entry", "export PATH=$PATH:/home/bob/bin", "/home/bob/"],
  ])("fires on %s", (_label, line, shown) => {
    expect(home(line + "\n")).toEqual([
      {
        file: "SKILL.md",
        line: 1,
        detail: shown + " is one machine's home directory",
      },
    ]);
  });

  it.each([
    "/Users/me/x",
    "/home/user/x",
    "/Users/username/x",
    "/home/you/x",
    "/home/runner/work/x",
    "/home/linuxbrew/.linuxbrew/bin",
    "/Users/Me/x",
    "/home/<user>/x",
    "/home/{user}/x",
    "/home/$USER/x",
    "/Users/${USER}/x",
    "C:\\Users\\%USERNAME%\\x",
    "C:\\Users\\<you>\\x",
    "/Users/YOUR_NAME/x",
    "/Users/.../x",
    "https://example.com/home/alice/x",
    "/srv/home/alice/x",
  ])("does not fire on %s", (line) => {
    expect(home(line + "\n")).toEqual([]);
  });
});

describe("polling-without-timeout (c)", () => {
  it.each([
    ["multi-line", "while true; do\n  gh run view || true\n  sleep 30\ndone\n"],
    ["do on its own line", "while true\ndo\n  sleep 5\ndone\n"],
    ["while :", "while :; do\n  sleep 5\ndone\n"],
    ["one line", "while true; do check && break; sleep 30; done\n"],
    [
      "break only",
      "while true; do\n  if ci_done; then break; fi\n  sleep 30\ndone\n",
    ],
    [
      "a nested loop",
      "while true; do\n  for i in a b; do\n    echo $i\n  done\n  sleep 5\ndone\n",
    ],
  ])("fires on a shell loop: %s", (_label, script) => {
    expect(poll(script)).toEqual([
      { file: "scripts/poll.sh", line: 1, detail: POLL_DETAIL },
    ]);
  });

  it("fires on a Python while True loop", () => {
    const script =
      "import time\n\nwhile True:\n    if ready():\n        break\n    time.sleep(30)\n";
    expect(poll(script, "scripts/poll.py")).toEqual([
      { file: "scripts/poll.py", line: 3, detail: POLL_DETAIL },
    ]);
    expect(poll("while 1: time.sleep(1)\n", "p.py")).toHaveLength(1);
  });

  it.each([
    [
      "a deadline",
      "deadline=$((SECONDS+600))\nwhile true; do\n  [ $SECONDS -gt $deadline ] && exit 1\n  sleep 30\ndone\n",
    ],
    [
      "a timeout",
      "while true; do\n  [ $waited -ge $TIMEOUT ] && exit 1\n  sleep 5\ndone\n",
    ],
    [
      "a counter",
      "while true; do\n  i=$((i+1))\n  [ $i -gt 10 ] && exit 1\n  sleep 5\ndone\n",
    ],
    ["(( n++ ))", "while true; do\n  (( n++ ))\n  sleep 5\ndone\n"],
    [
      "an attempt limit",
      "while true; do\n  [ $attempt -ge $MAX_ATTEMPTS ] && break\n  sleep 5\ndone\n",
    ],
    [
      "date +%s",
      "while true; do\n  [ $(date +%s) -ge $end ] && exit 1\n  sleep 5\ndone\n",
    ],
    ["no sleep", "while true; do\n  read -r line || break\ndone\n"],
    ["a quoted while true", 'echo "while true; do sleep 1; done"\n'],
    ["a commented loop", "# while true; do sleep 1; done\n"],
    [
      "a sleep after the loop",
      "while true; do\n  read -r x || break\ndone\nsleep 5\n",
    ],
  ])("does not fire on a shell loop with %s", (_label, script) => {
    expect(poll(script)).toEqual([]);
  });

  it.each([
    [
      "curl --max-time",
      "while true; do\n  curl --max-time 5 -fsS $URL && break\n  sleep 5\ndone\n",
    ],
    [
      "the timeout command",
      "while true; do\n  timeout 10 check && break\n  sleep 5\ndone\n",
    ],
    [
      "a clock it only logs",
      'while true; do\n  echo "$(date +%s) waiting"\n  sleep 5\ndone\n',
    ],
  ])("fires on a shell loop bounded only per call: %s", (_label, script) => {
    expect(poll(script)).toHaveLength(1);
  });

  it.each([
    [
      "a requests timeout",
      "while True:\n    r = requests.get(url, timeout=10)\n    if r.ok:\n        break\n    time.sleep(5)\n",
    ],
    [
      "a logged clock",
      "while True:\n    print(datetime.now(), 'waiting')\n    time.sleep(5)\n",
    ],
  ])("fires on a Python loop bounded only per call: %s", (_label, script) => {
    expect(poll(script, "scripts/poll.py")).toHaveLength(1);
  });

  it("scans a large crafted script in linear time", () => {
    const script = "while true; do\n".repeat(20000) + "sleep 1\n";
    const started = Date.now();
    expect(poll(script)).toHaveLength(20000);
    const py = Array.from(
      { length: 2000 },
      (_, i) => " ".repeat(i) + "while True:",
    ).join("\n");
    expect(
      poll(py + "\n" + " ".repeat(2000) + "time.sleep(1)\n", "p.py"),
    ).toHaveLength(2000);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("stays fast on long crafted lines", () => {
    const started = Date.now();
    const longLines = (s: string) =>
      Array.from({ length: 100 }, () => s.repeat(4000 / s.length)).join("\n");
    for (const f of [
      { relPath: "a.sh", content: "-".repeat(400000) },
      { relPath: "a.py", content: "a.".repeat(200000) },
      { relPath: "a.sh", content: longLines("-") },
      { relPath: "a.py", content: longLines("a.") },
      { relPath: "a.sh", content: longLines("timeout --a ") },
    ]) {
      findUnboundedPolling(f);
      findSharedTempFiles(f);
      findMachineSpecificPaths(f);
    }
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("does not take an (( status )) test for a counter", () => {
    expect(
      poll("while true; do\n  (( status == 0 )) && break\n  sleep 5\ndone\n"),
    ).toHaveLength(1);
  });

  it.each([
    [
      "time.monotonic",
      "start = time.monotonic()\nwhile True:\n    if time.monotonic() - start > 600:\n        raise TimeoutError\n    time.sleep(5)\n",
    ],
    ["a counter", "while True:\n    tries += 1\n    time.sleep(5)\n"],
    [
      "a deadline",
      "while True:\n    if now() > deadline:\n        break\n    time.sleep(5)\n",
    ],
    [
      "a sleep after the loop",
      "while True:\n    x = q.get()\n    if x is None:\n        break\ntime.sleep(1)\n",
    ],
  ])("does not fire on a Python loop with %s", (_label, script) => {
    expect(poll(script, "scripts/poll.py")).toEqual([]);
  });

  it("does not lint SKILL.md or non-script files", () => {
    const loop = "while true; do\n  sleep 30\ndone\n";
    expect(poll(loop, "SKILL.md")).toEqual([]);
    expect(poll(loop, "scripts/notes.txt")).toEqual([]);
  });
});

describe("lintPortability", () => {
  it("caps evidence at 20 entries but counts every hit", () => {
    const content = Array.from(
      { length: 25 },
      (_, i) => "echo x > /tmp/f" + i,
    ).join("\n");
    const { findings } = lintPortability([
      { relPath: "SKILL.md", content: FM },
      { relPath: "scripts/a.sh", content },
    ]);
    const f = byCode(findings, "shared-temp-file");
    expect(f?.message).toContain("25 fixed /tmp paths");
    expect(f?.evidence).toHaveLength(20);
  });
});
