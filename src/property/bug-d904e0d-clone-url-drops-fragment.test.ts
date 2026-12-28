// Property test for d904e0d: sourceToCloneUrl left the #ref fragment in the
// clone URL. Documented by the function: "Strip #ref or #ref:subpath
// fragments (lock entries may contain them)".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { sourceToCloneUrl } from "../updater-core";

const SEED = 0xd904e0d;
const name = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,10}$/);
// An owner `asm install` accepts: anything else gives no URL at all (#1118).
const ownerName = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9_-]{0,10}$/);
const ref = fc.stringMatching(/^[A-Za-z0-9._/-]{1,16}$/);
const subpath = fc.option(fc.stringMatching(/^[A-Za-z0-9._/-]{1,16}$/), {
  nil: undefined,
});

describe("sourceToCloneUrl (d904e0d)", () => {
  it("gives the same URL with and without a #ref[:subpath] fragment", () => {
    fc.assert(
      fc.property(ownerName, name, ref, subpath, (owner, repo, r, sub) => {
        const plain = `github:${owner}/${repo}`;
        const withRef = `${plain}#${r}${sub ? `:${sub}` : ""}`;
        const url = sourceToCloneUrl(withRef);
        expect(url).toBe(sourceToCloneUrl(plain));
        expect(url).toBe(`https://github.com/${owner}/${repo}.git`);
        expect(url).not.toContain("#");
      }),
      { seed: SEED },
    );
  });

  it("strips the reported fragment", () => {
    expect(sourceToCloneUrl("github:o/r#v1.2.0:skills/x")).toBe(
      "https://github.com/o/r.git",
    );
  });
});
