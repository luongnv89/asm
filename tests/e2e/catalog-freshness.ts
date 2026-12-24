/**
 * website/catalog.json is gitignored; website/*-stats.json are tracked. A pull
 * or a checkout updates only the tracked ones, so a developer's copies can come
 * from two builds of scripts/build-catalog.ts, which stamps every file it
 * compares here with one `generatedAt`.
 */
export interface BuildStamp {
  generatedAt?: string;
}

/**
 * Why `catalog` cannot be compared with `stats` (keyed by path), or null when
 * one build wrote them all.
 */
export function staleCatalogReason(
  catalog: BuildStamp,
  stats: Record<string, BuildStamp>,
): string | null {
  const others = Object.entries(stats).filter(
    ([, file]) => !file.generatedAt || file.generatedAt !== catalog.generatedAt,
  );
  if (others.length === 0) return null;
  const built = (file: BuildStamp) => file.generatedAt ?? "unknown time";
  return (
    `The generated catalog files are out of date: website/catalog.json (built ${built(catalog)}) is not from the same build as ` +
    others.map(([path, file]) => `${path} (${built(file)})`).join(", ") +
    ". To run the checks that compare them, rebuild with " +
    "`ASM_STARS_OFFLINE=1 npx tsx scripts/build-catalog.ts`; it also rewrites the tracked " +
    "website/*-stats.json, so do not commit those unless you mean to."
  );
}
