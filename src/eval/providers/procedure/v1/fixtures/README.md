# procedure/v1 fixtures

Each subdirectory is a real skill directory the provider can be pointed at.
`../index.test.ts` copies one into a tmp root and runs the provider on it.

Naming: `<check-id>-pass` / `<check-id>-fail`, one pair per check, plus:

- `knowledge-no-procedure` — numbered rules under a non-procedural heading
  and a retry-only table: no procedure, so no checks and no warnings.
- `fenced-numbered-lines` — numbered lines inside fences are not counted as
  steps. Prettier rewrites `~~~` fences in markdown files, so the tilde-fence
  cases live inline in `../index.test.ts`.
