// Property test for cad04bf (#813): a project-scope disable entry was keyed
// only by skill and provider, so enabling from one directory cleared the same
// skill's entry in another project. Documented by the SkillStateScopes comment
// in src/utils/types.ts ("enabling from one directory never clears another
// project's entry") and by setDisabled / clearDisabled in src/skill-state.ts.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  clearDisabled,
  emptyState,
  isDisabled,
  setDisabled,
} from "../skill-state";
import type { SkillStateFile } from "../utils/types";

const SEED = 813;
const SKILLS = ["s1", "s2"] as const;
const PROVIDERS = ["claude", "codex"] as const;
const DIRS = [
  "/home/u/.claude/skills",
  "/work/proj13/.claude/skills",
  "/work/proj14/.claude/skills",
] as const;

/** One recordable place: global, the project-less entry, or one project dir. */
type Slot = "global" | "legacy-project" | (typeof DIRS)[number];
const SLOTS: Slot[] = ["global", "legacy-project", ...DIRS];

interface Op {
  set: boolean;
  skill: (typeof SKILLS)[number];
  provider: (typeof PROVIDERS)[number];
  slot: Slot;
}

const op = fc.record({
  set: fc.boolean(),
  skill: fc.constantFrom(...SKILLS),
  provider: fc.constantFrom(...PROVIDERS),
  slot: fc.constantFrom(...SLOTS),
});

function apply(state: SkillStateFile, o: Op): void {
  const change = o.set ? setDisabled : clearDisabled;
  if (o.slot === "global") change(state, o.skill, o.provider, "global");
  else if (o.slot === "legacy-project")
    change(state, o.skill, o.provider, "project");
  else change(state, o.skill, o.provider, "project", o.slot);
}

function read(
  state: SkillStateFile,
  skill: string,
  provider: string,
  slot: Slot,
): boolean {
  if (slot === "global") return isDisabled(state, skill, provider, "global");
  if (slot === "legacy-project")
    return isDisabled(state, skill, provider, "project");
  return isDisabled(state, skill, provider, "project", slot);
}

const key = (skill: string, provider: string, slot: Slot): string =>
  [skill, provider, slot].join("|");

describe("project disable state is keyed by project dir (cad04bf, #813)", () => {
  it("a change in one place never changes what any other place records", () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 40 }), (ops: Op[]) => {
        const state = emptyState();
        const model = new Set<string>();
        for (const o of ops) {
          apply(state, o);
          if (o.set) model.add(key(o.skill, o.provider, o.slot));
          else model.delete(key(o.skill, o.provider, o.slot));

          const recorded: string[] = [];
          for (const skill of SKILLS) {
            for (const provider of PROVIDERS) {
              for (const slot of SLOTS) {
                if (read(state, skill, provider, slot)) {
                  recorded.push(key(skill, provider, slot));
                }
              }
            }
          }
          expect(recorded.sort()).toEqual([...model].sort());
        }

        // Clearing everything that is still recorded leaves an empty state.
        for (const entry of [...model]) {
          const [skill, provider, slot] = entry.split("|");
          apply(state, {
            set: false,
            skill: skill as Op["skill"],
            provider: provider as Op["provider"],
            slot: slot as Slot,
          });
        }
        expect(state).toEqual(emptyState());
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("enabling s1 from HOME keeps proj13's entry (the reported case)", () => {
    const home = DIRS[0];
    const proj13 = DIRS[1];
    const state = emptyState();
    setDisabled(state, "s1", "claude", "global");
    setDisabled(state, "s1", "claude", "project", proj13);

    // asm enable s1 from HOME: the global instance and HOME's project dir.
    clearDisabled(state, "s1", "claude", "global");
    clearDisabled(state, "s1", "claude", "project", home);

    expect(isDisabled(state, "s1", "claude", "global")).toBe(false);
    expect(isDisabled(state, "s1", "claude", "project", proj13)).toBe(true);
    expect(isDisabled(state, "s1", "claude", "project", home)).toBe(false);
  });
});
