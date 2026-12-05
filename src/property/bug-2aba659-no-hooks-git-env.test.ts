// Property test for 2aba659 (#897): a relative core.hooksPath in the user's
// config could run hooks from a repo asm clones. Documented by
// untrustedRepoGitEnv: the settings go in GIT_CONFIG_PARAMETERS, appended so
// "the last entry wins", and "The user's own entries stay in place, ahead of
// these".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { noHooksGitParameters, untrustedRepoGitEnv } from "../utils/spawn";

const SEED = 897;
const inherited = fc.option(
  fc
    .array(
      fc.constantFrom(
        "'core.hooksPath=.githooks'",
        "'user.name=me'",
        "'a.b=c d'",
      ),
      {
        minLength: 1,
        maxLength: 3,
      },
    )
    .map((p) => p.join(" ")),
  { nil: undefined },
);

describe("untrustedRepoGitEnv (2aba659, #897)", () => {
  it("appends the no-hook settings after any inherited parameters", () => {
    fc.assert(
      fc.property(inherited, fc.string(), (params, other) => {
        const base: NodeJS.ProcessEnv = { PATH: "/usr/bin", OTHER: other };
        if (params !== undefined) base.GIT_CONFIG_PARAMETERS = params;
        const env = untrustedRepoGitEnv(base);
        const noHooks = noHooksGitParameters();
        expect(env.GIT_CONFIG_PARAMETERS).toBe(
          params ? `${params} ${noHooks}` : noHooks,
        );
        expect(env.GIT_CONFIG_PARAMETERS?.endsWith(noHooks)).toBe(true);
        expect(env.OTHER).toBe(other);
      }),
      { seed: SEED },
    );
  });

  it("turns the hooks folder and every listed hook event off", () => {
    const noHooks = noHooksGitParameters();
    expect(noHooks).toContain("core.hooksPath=");
    expect(noHooks).toContain("hook.pre-commit.enabled=false");
    expect(noHooks).toContain("hook.post-checkout.enabled=false");
  });
});
