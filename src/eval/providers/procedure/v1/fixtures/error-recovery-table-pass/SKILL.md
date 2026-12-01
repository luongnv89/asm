---
name: error-recovery-table-pass
description: Fixture for the procedure provider. Don't use for real work.
---

# error-recovery-table-pass

## Workflow

1. Fetch the data.
2. Clean it.
3. Publish it.

## Troubleshooting

| Failure                  | Fix                                      |
| ------------------------ | ---------------------------------------- |
| Fetch returns 401        | Refresh the token with `gh auth refresh` |
| Publish rejects the file | Remove rows with empty ids, then publish |
