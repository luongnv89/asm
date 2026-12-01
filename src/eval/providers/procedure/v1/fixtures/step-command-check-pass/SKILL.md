---
name: step-command-check-pass
description: Fixture for the procedure provider. Don't use for real work.
allowed-tools: Read, Bash(npm:*)
---

# step-command-check-pass

## Procedure

1. Install with `npm install` and confirm it exits with code 0.
2. Build:

   ```bash
   npm run build
   ```

   Check that `dist/` exists.

3. Run `npm test`; all tests should pass.
