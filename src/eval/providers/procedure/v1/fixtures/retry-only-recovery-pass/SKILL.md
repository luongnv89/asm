---
name: retry-only-recovery-pass
description: Fixture for the procedure provider. Don't use for real work.
---

# retry-only-recovery-pass

## Workflow

1. Fetch the data.
2. Clean it.
3. Publish it.

## Error recovery

| Error                    | What to do                               |
| ------------------------ | ---------------------------------------- |
| Fetch times out          | Retry                                    |
| Publish rejects the file | Remove rows with empty ids, then publish |
