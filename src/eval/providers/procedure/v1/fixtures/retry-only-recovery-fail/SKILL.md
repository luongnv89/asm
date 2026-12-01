---
name: retry-only-recovery-fail
description: Fixture for the procedure provider. Don't use for real work.
---

# retry-only-recovery-fail

## Workflow

1. Fetch the data.
2. Clean it.
3. Publish it.

## Common pitfalls

| Error                    | Fix                |
| ------------------------ | ------------------ |
| Fetch times out          | Retry              |
| Clean step crashes       | Try again.         |
| Publish rejects the file | Re-run the command |
