// Test helper: a folder asm cannot remove (#978, #1082).
import { spawnSync } from "child_process";

/**
 * Plant a path longer than PATH_MAX in `dir`, built by wrapping one short
 * folder in a new parent 25 times: lstat and rm cannot reach its end, so the
 * folder cannot be removed. Returns the shell's exit status.
 */
export function plantDeepPath(dir: string): number | null {
  return spawnSync("sh", [
    "-c",
    'cd "$1" && mkdir c && echo deep > c/f && i=0 && while [ $i -lt 25 ]; do mkdir p && mv c "p/$(printf "%0200d" 0)" && mv p c || exit 1; i=$((i+1)); done',
    "sh",
    dir,
  ]).status;
}
