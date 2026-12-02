# `asm eval trace` fixtures

Synthetic, hand-written data for `src/eval/trace/trace.test.ts` and
`src/cli-eval-trace.test.ts` (#953). No line comes from a real session: every
path is under the made-up `/home/fixture`, and every prompt, tool output, file
body and command carries a `SENTINEL_` marker so the tests can assert that none
of that text is ever printed.

| File                         | What it holds                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude-code-routing.jsonl`  | A Claude Code session: a `Skill` load of `pdf-tools` with its "Base directory" marker, one read inside the skill and one outside it, a `curl` command whose result is an error, one response streamed over two lines that repeat its `message.id` and `usage`, and an `api-request-blob` line that must be skipped. 5 turns, 4 tool calls, 1 error, 95 s. |
| `pdf-tools/evals/evals.json` | Eval cases for `pdf-tools`: case 1 with `expected_loads` (skill, two files, two `avoid` fragments), case 2 a negative trigger (`skill: null`), case 3 with no `expected_loads`.                                                                                                                                                                           |

Malformed, unknown-format, oversize and symlinked transcripts are written by the
tests into temp folders, so nothing here needs to be broken on purpose.
