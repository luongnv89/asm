# Prompting Larch 2 Mini

Published by Larchwood AI, 2 December 2026. Larch 2 Mini is a small, fast model.

- **Give numbered steps.** Larch 2 Mini follows an explicit ordered list far better than an open goal.
- **Show one or two complete examples.** It copies structure closely, so make the example look exactly like what you want.
- **Put the output format last.** Instructions at the end of the prompt carry the most weight.
- **Do not ask it to verify in general terms.** Name the check, for example "confirm the end time is later than the start time".
- **It does not do arithmetic reliably.** Have a script or tool compute numbers.
- **If replies ramble**, add: "Stop after the last section." Add this only if you see it.
- Set `depth` to `quick` for summaries. This is a request parameter.
