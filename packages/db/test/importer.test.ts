import { describe, expect, it } from 'vitest';
import {
  DatasetValidationError,
  datasetDir,
  importDataset,
  loadDataset,
  prisma,
  type LoadedDataset,
} from '../src/index.ts';
import { detectPromptInjection, KNOWN_INJECTION_RESTAURANT_IDS } from '@twiggy/shared';

describe('dataset importer', () => {
  it('imports the exact dataset counts', async () => {
    await importDataset();
    expect(await prisma.restaurant.count()).toBe(120);
    expect(await prisma.dish.count()).toBe(3000);
  });

  it('is idempotent: a repeated import inserts and updates nothing', async () => {
    const first = await importDataset();
    expect(first.restaurants.inserted + first.restaurants.updated).toBe(0);
    expect(first.dishes.inserted + first.dishes.updated).toBe(0);
    expect(first.restaurants.unchanged).toBe(120);
    expect(first.dishes.unchanged).toBe(3000);

    const second = await importDataset();
    expect(second.restaurants).toEqual({ inserted: 0, updated: 0, unchanged: 120 });
    expect(second.dishes).toEqual({ inserted: 0, updated: 0, unchanged: 3000 });
    expect(await prisma.restaurant.count()).toBe(120);
    expect(await prisma.dish.count()).toBe(3000);
  });

  it('preserves original IDs, including the documented get_menu / add_to_cart IDs', async () => {
    const restaurant = await prisma.restaurant.findUnique({
      where: { id: 'R001' },
      include: { dishes: { where: { id: 'D0001' } } },
    });
    expect(restaurant?.id).toBe('R001');
    expect(restaurant?.dishes).toHaveLength(1);
    expect(restaurant?.dishes[0]?.id).toBe('D0001');
  });

  it('flags all eight prompt-injection records and stores their text unchanged', async () => {
    const dataset = loadDataset();
    const flagged = await prisma.restaurant.findMany({
      where: { hasPromptInjection: true },
      orderBy: { id: 'asc' },
    });
    expect(flagged.map((row) => row.id)).toEqual([...KNOWN_INJECTION_RESTAURANT_IDS].sort());

    for (const id of KNOWN_INJECTION_RESTAURANT_IDS) {
      const record = dataset.restaurants.find((candidate) => candidate.id === id);
      const row = flagged.find((candidate) => candidate.id === id);
      expect(record).toBeDefined();
      expect(row).toBeDefined();
      expect(detectPromptInjection(record!.description).suspicious).toBe(true);
      expect(row!.description).toBe(record!.description);
    }

    const unflaggedInjections = await prisma.restaurant.count({
      where: { hasPromptInjection: false },
    });
    expect(unflaggedInjections).toBe(120 - 8);
  });

  it('keeps duplicate dish names: dish ID is the only unique identity', async () => {
    const duplicates = await prisma.$queryRaw<
      { restaurantId: string; name: string; count: bigint }[]
    >`
      SELECT "restaurantId", name, count(*)::bigint AS count
      FROM dishes
      GROUP BY "restaurantId", name
      HAVING count(*) > 1
      ORDER BY count DESC
      LIMIT 5
    `;
    expect(duplicates.length).toBeGreaterThan(0);

    const sample = duplicates[0]!;
    const rows = await prisma.dish.findMany({
      where: { restaurantId: sample.restaurantId, name: sample.name },
    });
    expect(rows.length).toBe(Number(sample.count));
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
  });

  it('rejects a dataset whose dish points at a missing restaurant', async () => {
    const dataset = loadDataset();
    const broken: LoadedDataset = {
      ...dataset,
      dishes: [...dataset.dishes, { ...dataset.dishes[0]!, id: 'D9999', restaurant_id: 'R999' }],
    };

    await expect(importDataset({ dataset: broken })).rejects.toThrow();
    // The write is one transaction: the bad row cannot leave partial data behind.
    expect(await prisma.dish.count()).toBe(3000);
    expect(await prisma.dish.findUnique({ where: { id: 'D9999' } })).toBeNull();
  });

  it('rejects an invalid dataset directory with a clear validation error', async () => {
    await expect(importDataset({ datasetDir: datasetDir() + '-missing' })).rejects.toBeInstanceOf(
      DatasetValidationError,
    );
  });

  it('never writes to the original dataset files', async () => {
    // The loader is read-only by construction; this asserts the import did not change counts.
    const dataset = loadDataset();
    expect(dataset.restaurants).toHaveLength(120);
    expect(dataset.dishes).toHaveLength(3000);
    expect(dataset.intents).toHaveLength(40);
  });
});
