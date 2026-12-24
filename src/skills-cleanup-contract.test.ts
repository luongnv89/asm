import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The skills tell an agent which files to delete, so the documented commands
// are run here as written, on throwaway folders (#1090).

const REPO = fileURLToPath(new URL("..", import.meta.url));
const read = (relPath: string) => readFileSync(join(REPO, relPath), "utf8");

const TEMP_FOLDER_SKILLS = [
  "refresh-index",
  "skill-creator",
  "skill-index-updater",
  "skill-install-improved",
  "skill-upstream-pr",
];
const CLEANUP_SKILLS = [...TEMP_FOLDER_SKILLS, "skill-shortener"].sort();
const VERIFY = ".agents/skills/verify";

const cleanupDoc = (skill: string) =>
  read(`skills/${skill}/references/cleanup.md`);

/** Fenced bash blocks, dedented so blocks inside a list run as written. */
function bashBlocks(doc: string): string[] {
  return [...doc.matchAll(/^( *)```bash\n([\s\S]*?)\n\1```$/gm)].map((m) =>
    m[2].replace(new RegExp(`^${m[1]}`, "gm"), ""),
  );
}

function oneBlock(doc: string, needle: string): string {
  const hits = bashBlocks(doc).filter((block) => block.includes(needle));
  expect(hits, `one bash block with ${needle}`).toHaveLength(1);
  return hits[0];
}

/** Sets a documented `NAME=value` assignment, as the agent does. */
function assign(block: string, name: string, value: string): string {
  const pattern = new RegExp(`(^|[ ;])${name}=("<[^>]*>"|[a-z]+)`, "m");
  expect(block).toMatch(pattern);
  return block.replace(pattern, (_all, lead) => `${lead}${name}="${value}"`);
}

const deleteBlock = (doc: string) => oneBlock(doc, 'RUN_DIR="<run folder>"');
const deleteBlockOf = (skill: string) =>
  skill === "skill-install-improved"
    ? oneBlock(cleanupDoc(skill), 'RUN_DIR="<WORK>"')
    : deleteBlock(cleanupDoc(skill));

// Agents run these in the user's shell: bash on most Linux hosts, zsh on macOS.
const SHELLS = ["bash", "zsh"].filter(
  (shell) => spawnSync(shell, ["-c", "exit 0"]).status === 0,
);

/**
 * An agent's shell can load the user's aliases, and a block must survive them.
 * `eval` parses the block after the alias exists, as an agent's shell does.
 */
const withAlias = (name: string, value: string, block: string) =>
  `[ -z "$BASH_VERSION" ] || shopt -s expand_aliases
alias ${name}='${value}'
eval "$(command cat <<'END_OF_BLOCK'
${block}
END_OF_BLOCK
)"`;

/** Runs a block where `tool` always fails without output, as on an I/O error. */
const withFailing = (tool: string, block: string) =>
  `PATH="${failingBin(tool)}:$PATH"\n${block}`;

function failingBin(tool: string): string {
  const bin = join(root, "failing-bin");
  mkdirSync(bin);
  writeFileSync(join(bin, tool), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
  return bin;
}

let root: string; // canonical path of this test's own folder
let temp: string; // stands in for the system temp folder

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "asm-cleanup-contract-")));
  temp = join(root, "temp");
  mkdirSync(temp);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function sh(shell: string, script: string, cwd = root, tmp = temp) {
  const result = spawnSync(shell, ["-c", script], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: root,
      TMPDIR: tmp,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
    },
  });
  expect(result.error).toBeUndefined();
  return { status: result.status, out: result.stdout, err: result.stderr };
}

function folder(path: string): string {
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "sentinel"), "x");
  return path;
}

describe("the clean-up record (docs/skill-cleanup.md)", () => {
  it("has exactly one row per skill in skills/, plus the repo's verify", () => {
    // Read from skills/ only: .agents/skills/ can hold a developer's own skills.
    const skills = readdirSync(join(REPO, "skills")).filter((name) =>
      existsSync(join(REPO, "skills", name, "SKILL.md")),
    );
    const rows = [
      ...read("docs/skill-cleanup.md").matchAll(/^\| `([^`]+)`/gm),
    ].map((m) => m[1]);
    expect(skills.length).toBeGreaterThan(0);
    expect([...rows].sort()).toEqual([...skills, "verify"].sort());
  });
});

describe("every end of a run reaches the clean-up", () => {
  it.each(CLEANUP_SKILLS)("%s sends every end to cleanup.md", (skill) => {
    const doc = read(`skills/${skill}/SKILL.md`);
    const section = doc.match(/^## Cleanup[^\n]*\n([\s\S]*?)(?=^## )/m)?.[1];
    expect(section).toContain("references/cleanup.md");
    expect(section).toMatch(/\*\*every\*\* end/i);
  });

  it.each(CLEANUP_SKILLS)(
    "%s reports what it keeps, with its size",
    (skill) => {
      // The leftover listing prints sizes too; this is about this run's own files.
      const [ownRun, leftovers] =
        cleanupDoc(skill).split(/^## .*Leftovers.*$/m);
      expect(leftovers).toBeDefined();
      expect(ownRun).toContain("du -sh");
      expect(ownRun).toMatch(/\breason\b/);
    },
  );

  it.each(TEMP_FOLDER_SKILLS)("%s creates only named temp folders", (skill) => {
    const dir = join(REPO, "skills", skill);
    const files = readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".md"))
      .map((file) => readFileSync(join(dir, file), "utf8"));
    const commands = files.flatMap(bashBlocks).join("\n");
    const made = commands.match(/mktemp(?: -d)?(?: "[^"]*")?/g) ?? [];
    expect(made).toContain(`mktemp -d "\${TMPDIR:-/tmp}/${skill}.XXXXXX"`);
    // Anything else must sit inside the run folder.
    for (const command of made) {
      expect(command).toMatch(/\/tmp\}\/[a-z-]+\.X{6}"$|"<run folder>\//);
    }
  });

  it("refresh-index no longer writes to the shared /tmp/refresh-index", () => {
    expect(read("skills/refresh-index/SKILL.md")).not.toContain(
      "/tmp/refresh-index/",
    );
    expect(read("skills/refresh-index/references/snapshot.md")).not.toContain(
      "/tmp/refresh-index",
    );
  });
});

describe.each(SHELLS)("the documented target check, in %s", (shell) => {
  describe.each(TEMP_FOLDER_SKILLS)("%s", (skill) => {
    const attempt = (path: string, cwd = root) =>
      sh(shell, assign(deleteBlockOf(skill), "RUN_DIR", path), cwd);

    function create(tmp: string): string {
      const docs = ["SKILL.md", "references"].flatMap((entry) => {
        const path = join(REPO, "skills", skill, entry);
        return entry === "SKILL.md"
          ? [readFileSync(path, "utf8")]
          : readdirSync(path).map((f) => readFileSync(join(path, f), "utf8"));
      });
      const command = docs
        .flatMap(bashBlocks)
        .filter((b) => b.includes(`/${skill}.XXXXXX`));
      expect(command).toHaveLength(1);
      return sh(shell, command[0], root, tmp).out.trim();
    }

    it("removes the folder its own command created, and nothing beside it", () => {
      const other = folder(join(temp, `${skill}.Other1`));
      const made = create(temp);
      expect(made.startsWith(`${temp}/${skill}.`)).toBe(true);
      const result = attempt(made);
      expect(result.out).toContain(`removed ${made}`);
      expect(existsSync(made)).toBe(false);
      expect(existsSync(join(other, "sentinel"))).toBe(true);
    });

    it("works when TMPDIR is a symlink that ends in a slash, as on macOS", () => {
      symlinkSync(temp, join(root, "link"));
      const made = create(`${join(root, "link")}/`);
      expect(made.startsWith(`${temp}/${skill}.`)).toBe(true);
      const script = assign(deleteBlockOf(skill), "RUN_DIR", made);
      sh(shell, script, root, `${join(root, "link")}/`);
      expect(existsSync(made)).toBe(false);
    });

    it("refuses every other target and deletes nothing", () => {
      const own = folder(join(temp, `${skill}.Abc123`));
      const victim = folder(join(root, "victim"));
      symlinkSync(victim, join(temp, `${skill}.Linked`));
      const targets = [
        "",
        "/",
        "..",
        `${skill}.Abc123`, // relative
        join(temp, `${skill}.Gone12`),
        temp,
        `${own}/`,
        `${own}/..`,
        `${temp}/x/../${skill}.Abc123`,
        join(temp, `${skill}.Linked`),
        folder(join(temp, "nested", `${skill}.Abc123`)),
        folder(join(own, `${skill}.Abc123`)),
        folder(join(root, `${skill}.Abc123`)), // outside the temp folder
        folder(join(temp, "tmp.Abc123")),
        folder(join(temp, `${skill}.toolong7`)),
        victim,
      ];
      for (const target of targets) {
        const result = attempt(target, temp);
        expect(result.err, `target ${target}`).toContain("NOT removed");
        expect(result.out).not.toContain("removed ");
      }
      for (const dir of targets.slice(-5).concat(own, victim)) {
        expect(existsSync(join(dir, "sentinel")), dir).toBe(true);
      }
    });
  });

  it("skill-index-updater frees a clone only inside the run folder", () => {
    const line = oneBlock(
      read("skills/skill-index-updater/SKILL.md"),
      'rm -rf "<tempRoot>"',
    );
    const run = folder(join(temp, "skill-index-updater.Abc123"));
    const free = (tempRoot: string, runFolder = run) =>
      sh(
        shell,
        line
          .replaceAll("<run folder>", () => runFolder)
          .replaceAll("<tempRoot>", () => tempRoot),
      );
    const outside = folder(join(temp, "clone.Out123"));
    const nested = folder(join(run, "a", "clone.Abc123"));
    const inside = folder(join(run, "clone.Abc123"));
    for (const target of [outside, nested, run, `${run}/..`, "", root]) {
      free(target);
    }
    free(outside, "");
    for (const dir of [outside, nested, run, inside]) {
      expect(existsSync(join(dir, "sentinel")), dir).toBe(true);
    }
    free(inside);
    expect(existsSync(inside)).toBe(false);
    expect(existsSync(join(run, "sentinel"))).toBe(true);
  });

  it("refresh-index removes the old shared folder only when it is a real one", () => {
    const block = oneBlock(cleanupDoc("refresh-index"), "d=/tmp/refresh-index");
    const old = join(temp, "refresh-index");
    const script = block.replace("/tmp/refresh-index", () => old);
    const victim = folder(join(root, "victim"));
    symlinkSync(victim, old);
    expect(sh(shell, script).err).toContain("NOT removed");
    expect(existsSync(join(victim, "sentinel"))).toBe(true);
    rmSync(old);
    folder(old);
    expect(sh(shell, script).out).toContain("removed ");
    expect(existsSync(old)).toBe(false);
  });

  it("skill-creator removes an approved page or command file, and nothing else", () => {
    const block = oneBlock(cleanupDoc("skill-creator"), 'rm -f "$f"');
    const remove = (path: string) => sh(shell, assign(block, "f", path));
    for (const name of [
      "eval_review_x.html",
      "skill_description_report_x_20260101_000000.html",
      "x-skill-0a1b2c3d.md",
    ]) {
      const file = join(folder(temp), name);
      writeFileSync(file, "x");
      remove(file);
      expect(existsSync(file), name).toBe(false);
    }
    const keep = join(temp, "notes.md");
    writeFileSync(keep, "x");
    symlinkSync(keep, join(temp, "eval_review_link.html"));
    for (const path of [keep, join(temp, "eval_review_link.html"), "", temp]) {
      expect(remove(path).err).toContain("NOT removed");
    }
    expect(existsSync(join(temp, "eval_review_link.html"))).toBe(true);
    expect(existsSync(keep)).toBe(true);
  });
});

describe.each(SHELLS)("skill-shortener keeps the undo copy, in %s", (shell) => {
  let work: string;
  let skill: string;
  let run: string;

  beforeEach(() => {
    skill = folder(join(root, "my-skill"));
    work = join(root, "cwd");
    mkdirSync(work);
    const create = oneBlock(
      read("skills/skill-shortener/SKILL.md"),
      'mkdir ".skill-shortener/run-$RUN_EPOCH"',
    );
    run = sh(
      shell,
      `SKILL_PATH="${skill}"; RUN_EPOCH=1787948450\n${create}`,
      work,
    ).out.trim();
    expect(run).toBe(join(work, ".skill-shortener", "run-1787948450"));
    writeFileSync(join(run, "baseline.json"), "{}");
  });

  function script(accepted: "yes" | "no", target = run) {
    let block = oneBlock(cleanupDoc("skill-shortener"), "ACCEPTED=no");
    block = assign(block, "ACCEPTED", accepted);
    block = assign(block, "RUN_DIR", target);
    return assign(block, "SKILL_PATH", skill);
  }

  const clean = (accepted: "yes" | "no", target = run) =>
    sh(shell, script(accepted, target), work);

  function snapshot() {
    mkdirSync(join(run, "snapshot"));
    writeFileSync(join(run, "snapshot", "sentinel"), "x");
    writeFileSync(join(run, "manifest.json"), "{}");
  }

  it("removes the folder when the skill is identical to the snapshot", () => {
    snapshot();
    expect(clean("no").out).toContain("removed ");
    expect(existsSync(join(work, ".skill-shortener"))).toBe(false);
    expect(existsSync(join(skill, "sentinel"))).toBe(true);
  });

  it("compares links as links, so an unchanged dangling one is no change", () => {
    snapshot();
    symlinkSync("missing", join(skill, "optional"));
    expect(clean("no").err).toContain("KEPT");
    symlinkSync("missing", join(run, "snapshot", "optional"));
    expect(clean("no").out).toContain("removed ");
  });

  it("keeps the snapshot of a changed skill until the user accepts", () => {
    snapshot();
    writeFileSync(join(skill, "sentinel"), "shorter");
    expect(clean("no").err).toContain("KEPT");
    expect(existsSync(join(run, "snapshot", "sentinel"))).toBe(true);
    expect(clean("yes").out).toContain("removed ");
    expect(existsSync(run)).toBe(false);
  });

  it.each(["ls", "grep", "diff"])(
    "keeps the snapshot of a changed skill when %s is aliased",
    (name) => {
      snapshot();
      writeFileSync(join(skill, "sentinel"), "shorter");
      sh(shell, withAlias(name, "true", script("no")), work);
      expect(existsSync(join(run, "snapshot", "sentinel"))).toBe(true);
    },
  );

  it.each(["ls", "grep", "diff"])(
    "keeps the snapshot of a changed skill when %s fails",
    (tool) => {
      snapshot();
      writeFileSync(join(skill, "sentinel"), "shorter");
      expect(sh(shell, withFailing(tool, script("no")), work).err).toContain(
        "KEPT",
      );
      expect(existsSync(join(run, "snapshot", "sentinel"))).toBe(true);
    },
  );

  it("keeps an audit-only plan, and removes a run that holds only a baseline", () => {
    writeFileSync(join(run, "manifest.json"), "{}");
    expect(clean("no").err).toContain("KEPT");
    rmSync(join(run, "manifest.json"));
    expect(clean("no").out).toContain("removed ");
  });

  it("refuses targets that are not a run folder, even when accepted", () => {
    const base = join(work, ".skill-shortener");
    symlinkSync(skill, join(base, "run-1"));
    const targets = [
      "",
      "/",
      join(base, "run-1"),
      join(base, "run-2"),
      `${run}/..`,
      base,
      skill,
      folder(join(base, "run-12a")),
      folder(join(base, "other")),
      folder(join(run, "run-3")),
      folder(join(work, "run-4")),
    ];
    for (const target of targets) {
      const result = clean("yes", target);
      expect(result.err, `target ${target}`).toContain("NOT removed");
    }
    for (const dir of [skill, ...targets.slice(-4)]) {
      expect(existsSync(join(dir, "sentinel")), dir).toBe(true);
    }
    expect(existsSync(run)).toBe(true);
  });
});

describe.each(SHELLS)(
  "skill-shortener restores the original, in %s",
  (shell) => {
    const SKILL_MD = read("skills/skill-shortener/SKILL.md");
    const CREATE = oneBlock(
      SKILL_MD,
      'mkdir ".skill-shortener/run-$RUN_EPOCH"',
    );
    const SNAPSHOT = oneBlock(SKILL_MD, 'mkdir "$SNAP"');
    const RESTORE = oneBlock(cleanupDoc("skill-shortener"), "restored $REAL");
    let skills: string;
    let skill: string; // the real folder
    let link: string;
    let work: string;

    beforeEach(() => {
      skills = join(root, "skills");
      skill = folder(join(skills, "my-skill"));
      writeFileSync(join(skill, "sentinel"), "original");
      folder(join(skill, ".hidden"));
      link = join(root, "linked-skill");
      symlinkSync(skill, link);
      work = join(root, "cwd");
      mkdirSync(work);
    });

    const create = (path: string, cwd = work) =>
      sh(shell, `SKILL_PATH="${path}"; RUN_EPOCH=1\n${CREATE}`, cwd);

    /** Puts a stand-in for `tool` first in PATH; `body` is its script. */
    function fake(tool: string, body: string): string {
      const bin = join(root, `fake-${tool}`);
      mkdirSync(bin);
      writeFileSync(join(bin, tool), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      return `PATH="${bin}:$PATH"\n`;
    }
    // Copies one file, then fails, as on a full disk.
    const HALF_CP =
      'for to; do :; done; mkdir -p "$to"; echo partial >"$to/sentinel"; exit 1';

    const snapshot = (run: string, path: string, prefix = "", cwd = work) =>
      sh(
        shell,
        `${prefix}SKILL_PATH="${path}"; RUN_DIR="${run}"\n${SNAPSHOT}`,
        cwd,
      );

    const restore = (run: string, path: string, prefix = "", cwd = work) =>
      sh(
        shell,
        prefix + assign(assign(RESTORE, "RUN_DIR", run), "SKILL_PATH", path),
        cwd,
      );

    /** Snapshots the skill as documented, then replaces it with a worse one. */
    function shortened(path = skill): string {
      const run = create(path).out.trim();
      expect(snapshot(run, path).status).toBe(0);
      makeWorse();
      return run;
    }

    function makeWorse() {
      writeFileSync(join(skill, "sentinel"), "worse");
      folder(join(skill, "references"));
    }

    const content = (dir: string) =>
      readFileSync(join(dir, "sentinel"), "utf8");

    function expectUntouched(run: string) {
      expect(content(skill)).toBe("worse");
      expect(existsSync(join(skill, "references", "sentinel"))).toBe(true);
      expect(content(join(run, "snapshot"))).toBe("original");
      expect(readdirSync(skills)).toEqual(["my-skill"]);
    }

    it("creates no run folder inside the skill, however its path is written", () => {
      const inner = join(skill, ".hidden");
      for (const [path, cwd] of [
        [skill, skill],
        [link, skill],
        [link, inner],
        [link, link],
        [`${skill}/`, skill],
        [".", skill],
        ["..", inner],
        [join(root, "missing"), work],
      ]) {
        const { status } = create(path, cwd);
        expect(status, `${path} from ${cwd}`).not.toBe(0);
        expect(existsSync(join(cwd, ".skill-shortener")), path).toBe(false);
      }
    });

    it.each([
      ["a folder", () => skill],
      ["a link to a shared folder", () => link],
      ["a path with a trailing slash", () => `${link}/`],
      ["a relative path", () => "../skills/my-skill"],
    ])("restores %s and leaves nothing else behind", (_name, path) => {
      const run = shortened(path());
      expect(restore(run, path()).out).toMatch(/^restored/m);
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(lstatSync(skill).isDirectory()).toBe(true);
      expect(readdirSync(skill).sort()).toEqual([".hidden", "sentinel"]);
      expect(content(skill)).toBe("original");
      expect(readdirSync(skills)).toEqual(["my-skill"]);
    });

    it("refuses when the run folder is inside the skill", () => {
      const run = join(skill, ".skill-shortener", "run-1");
      folder(join(run, "snapshot"));
      writeFileSync(join(run, "snapshot", "sentinel"), "original");
      writeFileSync(join(run, "snapshot.ok"), `${skill}\n`);
      makeWorse();
      for (const [path, cwd] of [
        [skill, work],
        [link, work],
        [`${skill}/`, work],
        [".", skill],
      ]) {
        expect(restore(run, path, "", cwd).out).not.toContain("restored");
        expectUntouched(run);
      }
    });

    it("refuses a snapshot whose copy failed, and changes nothing", () => {
      const run = create(skill).out.trim();
      expect(snapshot(run, skill, fake("cp", HALF_CP)).status).not.toBe(0);
      expect(content(join(run, "snapshot"))).toBe("partial\n");
      expect(restore(run, skill).out).not.toMatch(/^restored/m);
      expect(content(skill)).toBe("original");
      expect(existsSync(join(skill, ".hidden", "sentinel"))).toBe(true);
    });

    it("keeps the first snapshot when the step runs again after the edit", () => {
      const run = shortened();
      const again = snapshot(run, skill);
      expect(again.status).not.toBe(0);
      expect(again.err).toContain("keep any snapshot.ok");
      expect(content(join(run, "snapshot"))).toBe("original");
      expect(readFileSync(join(run, "snapshot.ok"), "utf8")).toBe(`${skill}\n`);
      // The one case where a failed step allows the delete needs the marker gone.
      expect(cleanupDoc("skill-shortener")).toMatch(
        /has no `snapshot\.ok`[^.]*ACCEPTED=yes/,
      );
      expect(restore(run, skill).out).toMatch(/^restored/m);
    });

    it("refuses another existing folder than the one in the snapshot", () => {
      const run = shortened();
      const other = folder(join(root, "other-skill"));
      for (const path of [skills, other, root, join(root, "missing"), ""]) {
        expect(restore(run, path).out, path).not.toMatch(/^restored/m);
        expectUntouched(run);
      }
      expect(content(other)).toBe("x");
    });

    it("keeps the current skill and the snapshot when the copy fails midway", () => {
      const run = shortened(link);
      expect(restore(run, link, fake("cp", HALF_CP)).out).not.toMatch(
        /^restored/m,
      );
      expectUntouched(run);
      expect(restore(run, link).out).toMatch(/^restored/m); // a retry works
      expect(content(skill)).toBe("original");
    });

    it("puts the current skill back when the swap fails", () => {
      const run = shortened(link);
      const mv = fake(
        "mv",
        'case "$1" in */new) exit 1 ;; esac; exec /bin/mv "$@"',
      );
      const { out, err } = restore(run, link, mv);
      expect(out).not.toMatch(/^restored/m);
      expect(err).toContain(join(run, "snapshot"));
      expect(content(skill)).toBe("worse");
      // The skill's own path, as its folder and SKILL.md names can differ.
      const [staging] = readdirSync(skills).filter((n) => n !== "my-skill");
      expect(readFileSync(join(skills, staging, "path"), "utf8")).toBe(
        `${skill}\n`,
      );
      expect(content(join(run, "snapshot"))).toBe("original");
    });
  },
);

describe.each(SHELLS)(
  "skill-upstream-pr keeps unpushed work, in %s",
  (shell) => {
    const BRANCH = "skill-upstream-pr/improve-20260101-000000";
    let run: string;
    let clone: string;

    function git(...args: string[]): string {
      const quoted = args.map((arg) => `'${arg}'`).join(" ");
      const result = sh(
        "bash",
        `git ${quoted}`,
        existsSync(clone) ? clone : root,
      );
      expect(result.status, `git ${args.join(" ")}: ${result.err}`).toBe(0);
      return result.out;
    }

    function commit(file: string) {
      writeFileSync(join(clone, file), file);
      git("add", file);
      git("commit", "-q", "-m", file);
    }

    function script(mode: "delete" | "check" | "named" = "delete") {
      const block = deleteBlock(cleanupDoc("skill-upstream-pr"));
      return assign(assign(block, "RUN_DIR", run), "MODE", mode);
    }

    const clean = (mode?: "delete" | "check" | "named") =>
      sh(shell, script(mode));

    function expectKept(reason: string) {
      expect(clean().err).toContain(reason);
      expect(existsSync(clone)).toBe(true);
    }

    // The layout `gh repo fork --clone --remote` leaves: origin = fork.
    beforeEach(() => {
      run = join(temp, "skill-upstream-pr.Abc123");
      clone = join(run, "seed");
      git("init", "-q", "-b", "main", clone);
      commit("SKILL.md");
      writeFileSync(join(clone, ".gitignore"), "ignored.txt\n__pycache__/\n");
      git("add", ".gitignore");
      git("commit", "-q", "-m", "ignore");
      for (const name of ["upstream", "fork"]) {
        git("clone", "-q", "--bare", clone, join(root, `${name}.git`));
      }
      rmSync(clone, { recursive: true });
      const target = join(run, "repo");
      git("clone", "-q", join(root, "fork.git"), target);
      clone = target;
      git("remote", "add", "upstream", join(root, "upstream.git"));
      git("fetch", "-q", "upstream");
      git("checkout", "-q", "-b", BRANCH);
    });

    it("removes a clone whose branch is on the fork", () => {
      commit("change");
      git("push", "-q", "-u", "origin", BRANCH);
      mkdirSync(join(clone, "__pycache__"));
      writeFileSync(join(clone, "__pycache__", "x.pyc"), "x");
      expect(clean("check").out).toContain("nothing to lose");
      expect(existsSync(clone)).toBe(true);
      expect(clean().out).toContain(`removed ${run}`);
      expect(existsSync(run)).toBe(false);
    });

    it("removes a clone in which nothing was changed", () => {
      folder(join(clone, ".asm-improver"));
      expect(clean().out).toContain(`removed ${run}`);
      expect(existsSync(run)).toBe(false);
    });

    it("still checks and deletes the clone where g is an alias of git", () => {
      const aliased = () => sh(shell, withAlias("g", "git", script()));
      commit("change");
      expect(aliased().err).toContain("is not on the fork");
      expect(existsSync(clone)).toBe(true);
      git("push", "-q", "-u", "origin", BRANCH);
      expect(aliased().out).toContain(`removed ${run}`);
      expect(existsSync(run)).toBe(false);
    });

    // "true" stands in for a replacement tool that rejects the block's flags.
    it.each(["ls", "grep"])(
      "keeps the user's file when %s is aliased",
      (name) => {
        writeFileSync(join(clone, "notes.md"), "user's text");
        sh(shell, withAlias(name, "true", script()));
        expect(existsSync(join(clone, "notes.md"))).toBe(true);
      },
    );

    it.each([
      ["a folder whose name only ends in __pycache__", "my__pycache__"],
      ["a user's file inside __pycache__", "__pycache__"],
    ])("keeps %s", (_name, dir) => {
      mkdirSync(join(clone, dir));
      writeFileSync(join(clone, dir, "notes.txt"), "user's text");
      expectKept("notes.txt");
    });

    it("keeps a file in __pycache__ that Python 3 did not write", () => {
      mkdirSync(join(clone, "__pycache__"));
      writeFileSync(join(clone, "__pycache__", "work.pyo"), "user's");
      expectKept("work.pyo");
    });

    it.each([
      ["origin", "fork"],
      ["upstream", "upstream"],
    ])(
      "trusts %s, not the clone's record of it, for other branches",
      (remote, repo) => {
        git("checkout", "-q", "-b", "side");
        commit("side-work");
        git("push", "-q", remote, "side");
        git("fetch", "-q", remote);
        git("checkout", "-q", BRANCH);
        expect(clean("check").out).toContain("nothing to lose");
        sh("bash", `git -C '${join(root, `${repo}.git`)}' branch -D side`);
        expectKept("another branch");
      },
    );

    it("stops a stalled call to the fork and keeps the clone", () => {
      commit("change");
      git("push", "-q", "-u", "origin", BRANCH);
      git("config", "remote.origin.url", "ssh://example.invalid/x.git");
      git("config", "core.sshCommand", "sleep 20; :");
      const started = Date.now();
      const { err } = sh(shell, script().replace("alarm 30", "alarm 1"));
      expect(err).toContain("is not on the fork");
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(existsSync(clone)).toBe(true);
    });

    it("removes an empty run folder, left when the clone failed", () => {
      rmSync(clone, { recursive: true });
      expect(clean().out).toContain(`removed ${run}`);
    });

    it("keeps a commit that is not on the fork, until the user names it", () => {
      commit("change");
      expectKept("is not on the fork");
      git("push", "-q", "-u", "origin", BRANCH);
      commit("later");
      expectKept("is not on the fork");
      expect(clean("check").out).toContain("is not on the fork");
      expect(existsSync(clone)).toBe(true);
      clean("named");
      expect(existsSync(run)).toBe(false);
    });

    it("keeps a pushed clone when the fork cannot be reached", () => {
      commit("change");
      git("push", "-q", "-u", "origin", BRANCH);
      rmSync(join(root, "fork.git"), { recursive: true });
      expectKept("is not on the fork");
    });

    it.each([
      ["an edited file", "SKILL.md"],
      ["an untracked file", "notes.md"],
      ["an ignored file", "ignored.txt"],
    ])("keeps a clone with %s, before and after a push", (_name, file) => {
      writeFileSync(join(clone, file), "user's text");
      expectKept(file);
      rmSync(join(clone, file));
      git("checkout", "-q", "--", ".");
      commit("change");
      git("push", "-q", "-u", "origin", BRANCH);
      writeFileSync(join(clone, file), "user's text");
      expectKept(file);
    });

    it("keeps a clone with a stash or an unpushed second branch", () => {
      commit("change");
      git("push", "-q", "-u", "origin", BRANCH);
      git("checkout", "-q", "-b", "side");
      commit("side-work");
      git("checkout", "-q", BRANCH);
      expectKept("another branch");
      git("branch", "-q", "-D", "side");
      writeFileSync(join(clone, "SKILL.md"), "stashed");
      git("stash", "-q");
      expectKept("stash");
    });

    /** Deletes the stored commit, so git fails when it reads that ref. */
    function dropCommit(ref: string) {
      const id = git("rev-parse", ref).trim();
      rmSync(join(clone, ".git", "objects", id.slice(0, 2), id.slice(2)));
    }

    it("keeps a clone whose other branch git cannot read", () => {
      git("checkout", "-q", "-b", "side");
      commit("side-work");
      git("checkout", "-q", BRANCH);
      dropCommit("side");
      expectKept("another branch");
    });

    it("keeps a clone whose stash git cannot read", () => {
      writeFileSync(join(clone, "SKILL.md"), "stashed");
      git("stash", "-q");
      dropCommit("refs/stash");
      expectKept("stash");
      writeFileSync(join(clone, ".git", "refs", "stash"), "garbage");
      expectKept("stash");
    });

    it.each(["ls", "grep", "git"])("keeps the clone when %s fails", (tool) => {
      writeFileSync(join(clone, "notes.md"), "user's text");
      const { err } = sh(shell, withFailing(tool, script()));
      expect(err).toContain(`KEPT ${run}`);
      expect(existsSync(join(clone, "notes.md"))).toBe(true);
    });

    it("does not reset the 7-day idle clock when it only lists and checks", () => {
      const listing = oneBlock(
        cleanupDoc("skill-upstream-pr"),
        "-ctime -7",
      ).split("\nasm deps")[0];
      // The listing runs git only in the unnamed folders of older versions.
      const older = join(temp, "tmp.Older12345", "repo");
      git("clone", "-q", join(root, "fork.git"), older);
      sh("bash", `git -C '${older}' checkout -q -b '${BRANCH}'`);
      const ctimes = () =>
        [clone, older].map(
          (dir) => statSync(join(dir, ".git"), { bigint: true }).ctimeNs,
        );
      const before = ctimes();
      expect(sh(shell, listing).out).toContain("tmp.Older12345");
      expect(clean("check").out).toContain("nothing to lose");
      expect(ctimes()).toEqual(before);
    });

    it("keeps a broken clone", () => {
      rmSync(join(clone, ".git", "HEAD"));
      expectKept("not one complete clone");
    });
  },
);

describe("leftovers are offered, never swept", () => {
  const docs: Array<[string, string]> = [
    ...CLEANUP_SKILLS.map((s): [string, string] => [s, cleanupDoc(s)]),
    ["verify", read(`${VERIFY}/SKILL.md`)],
  ];

  it.each(docs)(
    "%s asks separately and only lists with no user",
    (name, doc) => {
      expect(doc).toContain("-ctime -7");
      expect(doc).toMatch(/no user present[^\n]*(delete nothing|only list)/i);
      expect(doc).toMatch(
        name === "verify" ? /ask the user to confirm/ : /needs its own yes/,
      );
    },
  );

  it.each(SHELLS.flatMap((shell) => TEMP_FOLDER_SKILLS.map((s) => [shell, s])))(
    "in %s, %s lists only its own folders and deletes none",
    (shell, skill) => {
      const own = folder(join(temp, `${skill}.Abc123`));
      const others = ["tmp.Abc123", "other", `${skill}-notes`].map((name) =>
        folder(join(temp, name)),
      );
      // Only the listing: the lease command after it needs an installed asm.
      const listing = oneBlock(cleanupDoc(skill), "-ctime -7").split(
        "\nasm deps",
      )[0];
      const lines = (script: string) =>
        sh(shell, script)
          .out.split("\n")
          .filter((line) => line.includes(temp));
      expect(lines(listing)).toEqual([expect.stringMatching(/^recent\t/)]);
      // No file can be given an old ctime, so match nothing instead.
      const later = lines(listing.replace("-ctime -7", "-ctime +99999"));
      expect(later).toEqual([expect.stringMatching(/^idle\t/)]);
      expect(later[0]).toContain(own);
      for (const dir of [own, ...others]) {
        expect(existsSync(join(dir, "sentinel")), dir).toBe(true);
      }
    },
  );

  /** Runs a listing as "recent" and as "idle"; returns the paths of each. */
  function listed(shell: string, block: string): string[][] {
    // No file can be given an old ctime, so match nothing instead.
    const idle = block.replace("-ctime -7", "-ctime +99999");
    return [
      ["recent", block],
      ["idle", idle],
    ].map(([age, script]) => {
      const result = sh(shell, script);
      expect(result.err).toBe("");
      return result.out
        .trimEnd()
        .split("\n")
        .map((line) => {
          const [lineAge, size, path] = line.split("\t");
          expect(lineAge).toBe(age);
          expect(size).toMatch(/^\d/);
          return path;
        })
        .sort();
    });
  }

  it.each(SHELLS)(
    "in %s, skill-shortener lists exactly its own files and deletes none",
    (shell) => {
      const base = join(root, ".skill-shortener");
      const own = [
        folder(join(base, "run-1787948450")),
        folder(join(base, "snapshot-1787948000")),
        join(base, "baseline.json"),
        join(base, "manifest.json"),
      ];
      for (const file of own.slice(2)) writeFileSync(file, "{}");
      const others = [
        folder(join(base, "notes")),
        folder(join(root, "run-1787948450")), // not in .skill-shortener/
      ];
      // A killed restore leaves its staging folder beside the real skill folder.
      const link = join(root, "linked-skill");
      symlinkSync(folder(join(root, "skills", "my-skill")), link);
      own.push(folder(join(root, "skills", ".skill-shortener-restore.Abc123")));
      others.push(folder(join(root, "skills", "other")));
      const block = assign(
        oneBlock(cleanupDoc("skill-shortener"), "-ctime -7"),
        "SKILL_PATH",
        link,
      );
      for (const paths of listed(shell, block.split("\nasm deps")[0])) {
        expect(paths).toEqual([...own].sort());
      }
      for (const dir of [...own.slice(0, 2), own[4], ...others]) {
        expect(existsSync(join(dir, "sentinel")), dir).toBe(true);
      }
      for (const file of own.slice(2)) expect(existsSync(file)).toBe(true);
    },
  );

  it.each(SHELLS)(
    "in %s, skill-shortener marks a staging folder that may hold the only copy",
    (shell) => {
      const skills = join(root, "skills");
      const staging = (id: string, ...parts: string[]) => {
        const path = join(skills, `.skill-shortener-restore.${id}`);
        for (const part of parts) folder(join(path, part));
        return path;
      };
      const rows = [
        `recent ${staging("Copied", "new")}`, // killed before the swap
        `recent ${staging("Swappd", "old")}`, // killed after it
        `unswapped ${staging("Killed", "old", "new")}`, // killed inside it
      ].sort();
      const skill = folder(join(skills, "my-skill"));
      mkdirSync(join(root, "links"));
      const link = join(root, "links", "my-skill");
      symlinkSync("../skills/my-skill", link);
      const listing = (path = skill) =>
        sh(
          shell,
          assign(
            oneBlock(cleanupDoc("skill-shortener"), "-ctime -7"),
            "SKILL_PATH",
            path,
          ).split("\nasm deps")[0],
        )
          .out.trimEnd()
          .split("\n")
          .map((line) => line.split("\t"))
          .map(([state, , path]) => `${state} ${path}`)
          .sort();
      expect(listing()).toEqual(rows);
      rmSync(skill, { recursive: true }); // the target itself is the one missing
      expect(listing()).toEqual(rows);
      expect(listing(link)).toEqual(rows); // now a dangling link
      expect(cleanupDoc("skill-shortener")).toMatch(
        /^- \*\*`unswapped`\*\*[^\n]*never offer to delete it[^\n]*move `new` back/im,
      );
    },
  );

  it.each(SHELLS)(
    "in %s, verify lists exactly its own folders and deletes none",
    (shell) => {
      sh("bash", "git init -q");
      const base = join(root, ".verify");
      const own = [
        "runs/20260101T000000Z-123",
        "tmp-123",
        "tmp",
        "cache",
        "logs",
        "data",
      ].map((name) => folder(join(base, name)));
      const others = ["runs/notes", "notes"].map((name) =>
        folder(join(base, name)),
      );
      const block = oneBlock(read(`${VERIFY}/SKILL.md`), "-ctime -7");
      for (const paths of listed(shell, block)) {
        expect(paths).toEqual([...own].sort());
      }
      for (const dir of [...own, ...others]) {
        expect(existsSync(join(dir, "sentinel")), dir).toBe(true);
      }
    },
  );

  it("skill-upstream-pr finds an older clone by its branch, not other clones", () => {
    const listing = oneBlock(
      cleanupDoc("skill-upstream-pr"),
      "-ctime -7",
    ).split("\nasm deps")[0];
    const make = (name: string, branch: string) =>
      sh(
        "bash",
        `git init -q -b '${branch}' '${temp}/${name}/repo' && cd '${temp}/${name}/repo' && git commit -q --allow-empty -m x`,
      );
    make("tmp.Older12345", "skill-upstream-pr/improve-20260101-000000");
    make("tmp.Other12345", "main");
    const { out } = sh("bash", listing);
    expect(out).toContain(join(temp, "tmp.Older12345"));
    expect(out).not.toContain("tmp.Other12345");
  });
});

describe.each(SHELLS)(
  "skill-install-improved copies the target, in %s",
  (shell) => {
    it.each([
      ["a folder", "real", ""],
      ["a linked folder", "linked", ""],
      ["a SKILL.md in a linked folder", "linked", "/SKILL.md"],
    ])(
      "never lets an edit reach the user's files: %s",
      (_name, name, suffix) => {
        const source = folder(join(root, "real"));
        for (const file of ["SKILL.md", ".hidden"]) {
          writeFileSync(join(source, file), "original");
        }
        symlinkSync(source, join(root, "linked"));
        const work = join(root, "work");
        mkdirSync(work);
        const block = assign(
          oneBlock(
            read(
              "skills/skill-install-improved/references/target-resolution.md",
            ),
            'SRC="<path the user gave>"',
          ),
          "SRC",
          join(root, name) + suffix,
        );
        const { out } = sh(
          shell,
          `WORK="${work}"\n${block}\nprintf '%s' "$SKILL_PATH"`,
        );
        // The basename is the installed directory name, so it stays as the user gave it.
        expect(out).toBe(join(work, name));
        expect(realpathSync(out)).toBe(out);
        expect(readdirSync(out).sort()).toEqual([
          ".hidden",
          "SKILL.md",
          "sentinel",
        ]);
        writeFileSync(join(out, "SKILL.md"), "improved");
        expect(readFileSync(join(source, "SKILL.md"), "utf8")).toBe("original");
      },
    );
  },
);

describe("Python commands leave no __pycache__ in skill-creator", () => {
  // These scripts import a sibling module, so Python would write its cache there.
  const SCRIPTS =
    /(?:\bpython3?|"\$PY") (?:-m scripts\.\w+|"\$QV"|\S*(?:quick_validate|init_skill)\.py)/g;

  it("prefixes every documented one", () => {
    const found = readdirSync(join(REPO, "skills"), {
      recursive: true,
      encoding: "utf8",
    })
      .filter((file) => file.endsWith(".md"))
      .flatMap((file) => {
        const doc = read(join("skills", file));
        return [...doc.matchAll(SCRIPTS)].map((m) => ({
          command: `${file}: ${m[0]}`,
          prefixed: doc
            .slice(0, m.index)
            .endsWith("PYTHONDONTWRITEBYTECODE=1 "),
        }));
      });
    expect(found.length).toBeGreaterThan(5);
    expect(found.filter((c) => !c.prefixed).map((c) => c.command)).toEqual([]);
  });
});

describe("the repo's verify skill", () => {
  it("has two identical copies", () => {
    for (const file of ["SKILL.md", "feature-map.md"]) {
      expect(read(`.claude/skills/verify/${file}`)).toBe(
        read(`${VERIFY}/${file}`),
      );
    }
  });

  // F10 without a scope also removed the repository's own hello-world (#1068).
  it("changes no project skill when it links and uninstalls one", () => {
    sh("bash", "git init -q");
    const projectFiles = [
      ".agents/skills/hello-world/SKILL.md",
      ".claude/skills/hello-world/SKILL.md",
      ".cursor/rules/hello-world.mdc",
      "AGENTS.md",
    ];
    const content =
      "---\nname: hello-world\ndescription: Project copy.\n---\n" +
      "<!-- agent-skill-manager: hello-world -->\nx\n<!-- /agent-skill-manager: hello-world -->\n";
    for (const file of projectFiles) {
      mkdirSync(join(root, file, ".."), { recursive: true });
      writeFileSync(join(root, file), content);
    }

    const setup = oneBlock(
      read(`${VERIFY}/SKILL.md`),
      'echo "RUN_DIR=$RUN_DIR"',
    );
    const command = (id: string) => {
      const row = read(`${VERIFY}/feature-map.md`).match(
        new RegExp("^\\| " + id + " +\\|[^|]*\\| `([^`]+)`", "m"),
      );
      expect(row, `the command of ${id}`).not.toBeNull();
      return row![1];
    };
    // The setup's asm runs dist/, which a unit test cannot expect; run src/.
    const { status, out, err } = sh(
      "bash",
      `${setup}
asm() { TMPDIR='${tmpdir()}' '${join(REPO, "node_modules/.bin/tsx")}' '${join(REPO, "bin/agent-skill-manager.ts")}' "$@"; }
cp -R '${join(REPO, "tests/fixtures/skills/hello-world")}' "$RUN_DIR/hello-world"
set -e
${command("F8")}
${command("F9")}
[ -L "$HOME/.claude/skills/hello-world" ]; echo linked
${command("F10")}
[ ! -L "$HOME/.claude/skills/hello-world" ]; echo unlinked
[ -f "$RUN_DIR/hello-world/SKILL.md" ]; echo source kept`,
    );
    expect(status, err).toBe(0);
    expect(out).toMatch(/linked[^]*unlinked[^]*source kept/);
    for (const file of projectFiles) {
      expect(existsSync(join(root, file)), `${file} is kept`).toBe(true);
      expect(readFileSync(join(root, file), "utf8")).toBe(content);
    }
  }, 60_000);

  it.each(SHELLS)(
    "deletes temp files and keeps the evidence, in %s",
    (shell) => {
      sh("bash", "git init -q");
      const runs = join(root, ".verify", "runs");
      const run = folder(join(runs, "20260101T000000Z-123"));
      for (const name of ["cache", "logs"]) folder(join(run, name));
      const mine = folder(join(root, ".verify", "tmp-123"));
      const otherRun = folder(join(root, ".verify", "tmp-456"));
      const block = deleteBlock(read(`${VERIFY}/SKILL.md`));
      const clean = (path: string, prefix = "") =>
        sh(shell, prefix + assign(block, "RUN_DIR", path));

      const wrong = folder(join(runs, "notes"));
      folder(join(wrong, "cache"));
      for (const path of ["", runs, wrong, `${run}/`, root]) {
        expect(clean(path).err, `target ${path}`).toContain("NOT cleaned");
      }
      expect(existsSync(join(wrong, "cache", "sentinel"))).toBe(true);

      const failed = clean(run, `PATH="${failingBin("rm")}:$PATH"\n`);
      expect(failed.err).toContain("delete failed");
      const done = clean(run);
      expect(done.out).toContain(run);
      expect(done.err).toBe("");
      expect(readdirSync(run).sort()).toEqual(["logs", "sentinel"]);
      expect(existsSync(mine)).toBe(false);
      expect(existsSync(join(otherRun, "sentinel"))).toBe(true);
    },
  );

  it.each(SHELLS)(
    "gives two runs from one shell their own temp folders, in %s",
    (shell) => {
      sh("bash", "git init -q");
      const doc = read(`${VERIFY}/SKILL.md`);
      const setup = oneBlock(doc, 'echo "RUN_DIR=$RUN_DIR"');
      // Subshells share $$, the id earlier versions used.
      const { out } = sh(
        shell,
        [1, 2]
          .map(() => `(\n${setup}\nprintf 'TMPDIR=%s\\n' "$TMPDIR"\n)`)
          .join("\n"),
      );
      const values = (name: string) =>
        [...out.matchAll(new RegExp(`^${name}=(.*)$`, "gm"))].map((m) => m[1]);
      const [first, second] = values("TMPDIR");
      expect(existsSync(first)).toBe(true);
      expect(second).not.toBe(first);
      const run = values("RUN_DIR")[0];
      const cleaned = sh(shell, assign(deleteBlock(doc), "RUN_DIR", run));
      expect(cleaned.err).toBe("");
      expect(existsSync(first)).toBe(false);
      expect(existsSync(second)).toBe(true);
    },
  );

  it.each(SHELLS)(
    "cleans up when .verify is a link, and stops without a temp folder, in %s",
    (shell) => {
      sh("bash", "git init -q");
      mkdirSync(join(root, "elsewhere"));
      symlinkSync("elsewhere", join(root, ".verify"));
      const doc = read(`${VERIFY}/SKILL.md`);
      const setup = oneBlock(doc, 'echo "RUN_DIR=$RUN_DIR"');
      const run = sh(shell, setup).out.match(/^RUN_DIR=(.*)$/m)?.[1] ?? "";
      const cleaned = sh(shell, assign(deleteBlock(doc), "RUN_DIR", run));
      expect(cleaned.err).toBe("");
      expect(readdirSync(join(root, "elsewhere"))).toEqual(["runs"]);

      const failed = sh(shell, withFailing("mktemp", setup));
      expect(failed.status).not.toBe(0);
      expect(failed.out).not.toContain("RUN_DIR=");
    },
  );
});
