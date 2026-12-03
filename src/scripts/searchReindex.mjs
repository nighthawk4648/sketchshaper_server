// Rebuilds the Meilisearch catalog index from the database: npm run search:reindex
import { prisma } from "../db/prisma.mjs";
import { rebuildAll } from "../modules/search/search.indexer.mjs";

try {
  const { items, textures } = await rebuildAll();
  console.log(`Reindexed ${items} items (${textures} Poly Haven textures).`);
} catch (error) {
  console.error(`Reindex failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
