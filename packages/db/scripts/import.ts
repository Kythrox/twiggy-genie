/**
 * Dataset import CLI.
 *
 *   npm run import              # apply the dataset (idempotent)
 *   npm run import -- --dry-run # validate only, no writes
 */
import '../src/env.ts';
import { importDataset } from '../src/importer.ts';
import { prisma } from '../src/client.ts';

const dryRun = process.argv.includes('--dry-run');

try {
  const report = await importDataset({ dryRun });
  console.log(dryRun ? 'Dataset validation (dry run)' : 'Dataset import report');
  console.log('----------------------------------------');
  console.log(
    `restaurants: inserted ${report.restaurants.inserted}, updated ${report.restaurants.updated}, unchanged ${report.restaurants.unchanged}`,
  );
  console.log(
    `dishes:      inserted ${report.dishes.inserted}, updated ${report.dishes.updated}, unchanged ${report.dishes.unchanged}`,
  );
  console.log(
    `prompt injections flagged: ${report.promptInjections.detected} (${report.promptInjections.ids.join(', ')})`,
  );
  console.log(`duration: ${report.durationMs} ms`);
} catch (error) {
  console.error('Import failed:', (error as Error).message);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
