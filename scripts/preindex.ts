#!/usr/bin/env node

/**
 * Pre-index script: clones all repos from the curated list and generates
 * index JSON files into data/skill-index/ so they ship with the npm package.
 *
 * Reads the curated repo list from data/skill-index-resources.json.
 *
 * It then builds data/skill-search-index.json, the slim file a search reads,
 * from the index files in data/skill-index/. `--search-only` does only that:
 * no clone, and nothing written outside data/skill-search-index.json.
 *
 * Usage: node --experimental-strip-types scripts/preindex.ts [--search-only]
 */

import { resolve, join, dirname } from "path";
import { fileURLToPath } from "url";
import { mkdirSync, readFileSync } from "fs";
import { copyFile } from "fs/promises";
import { ingestRepo } from "../src/ingester";
import { getIndexDir } from "../src/config";
import { writeSearchIndex } from "../src/skill-index";
import type {
  SkillIndexResource,
  SkillIndexResources,
} from "../src/utils/types";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputDir = resolve(root, "data", "skill-index");
const resourcesPath = resolve(root, "data", "skill-index-resources.json");
const searchIndexPath = resolve(root, "data", "skill-search-index.json");
const searchOnly = process.argv.includes("--search-only");

function loadResources(): SkillIndexResource[] {
  const raw = readFileSync(resourcesPath, "utf-8");
  const data: SkillIndexResources = JSON.parse(raw);
  return data.repos.filter((r) => r.enabled);
}

/** Rebuild the slim search index from the index files now in data/. */
async function buildSearchFile() {
  const searchIndex = await writeSearchIndex(outputDir, searchIndexPath);
  const skills = searchIndex.repos.reduce((n, r) => n + r.skills.length, 0);
  console.log(
    `Search index: ${skills} skills from ${searchIndex.repos.length} repos, output in data/skill-search-index.json`,
  );
}

async function main() {
  if (searchOnly) {
    await buildSearchFile();
    return;
  }

  const repos = loadResources();

  // Ensure output directory exists and is clean
  mkdirSync(outputDir, { recursive: true });

  console.log(`Pre-indexing ${repos.length} repos into ${outputDir}\n`);

  let succeeded = 0;
  let failed = 0;

  for (const { source: repo, excludeSkills } of repos) {
    process.stdout.write(`  ${repo} ... `);
    const result = await ingestRepo(repo, { excludeSkills });

    if (result.success && result.repoIndex) {
      // ingestRepo writes to ~/.config/..., we need to copy to data/
      const srcFile = join(
        getIndexDir(),
        `${result.repoIndex.owner}_${result.repoIndex.repo}.json`,
      );
      const destFile = join(
        outputDir,
        `${result.repoIndex.owner}_${result.repoIndex.repo}.json`,
      );
      await copyFile(srcFile, destFile);
      console.log(`${result.repoIndex.skillCount} skills`);
      succeeded++;
    } else {
      console.log(`FAILED: ${result.error}`);
      failed++;
    }
  }

  console.log(
    `\nDone: ${succeeded} succeeded, ${failed} failed, output in data/skill-index/`,
  );

  // A failed repo keeps its previous index file, which the search index
  // must still describe.
  await buildSearchFile();

  if (failed > 0) {
    process.exit(1);
  }
}

main();
