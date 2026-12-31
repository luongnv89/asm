# Step 2 — Snapshot pre-run skill counts

Record `skillCount` for each enabled repo **before** re-ingesting. Step 7 uses these as the "Before" column.

If a repo is enabled but has no existing index file, treat the pre-count as `0`. That repo will land in **updated** with a positive delta.

```bash
ROOT="$(git rev-parse --show-toplevel)"; RES="$ROOT/data/skill-index-resources.json"
SNAPSHOT="<run folder>/pre-snapshot.json"   # the literal path SKILL.md Step 2 printed
echo "{}" > "$SNAPSHOT"
for entry in $(jq -r '.repos[] | select(.enabled == true) | "\(.owner)_\(.repo)"' "$RES"); do
  file="$ROOT/data/skill-index/${entry}.json"
  if [ -f "$file" ]; then
    count=$(jq -r '.skillCount // 0' "$file")
    jq --arg k "$entry" --argjson v "$count" '. + {($k): $v}' "$SNAPSHOT" > "$SNAPSHOT.tmp" && mv "$SNAPSHOT.tmp" "$SNAPSHOT"
  fi
done
```

Write the snapshot only inside this run's folder: Cleanup deletes that folder and nothing else.
