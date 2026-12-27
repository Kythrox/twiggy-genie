/**
 * Idempotent dataset importer.
 *
 * - Canonical source: restaurants.json + dishes.json (JSON only).
 * - IDs from the dataset are the database primary keys; nothing is regenerated.
 * - Rows that already exist are compared field by field and updated only when they differ, so
 *   a second import is a no-op and reports `unchanged`.
 * - Duplicate dish names and duplicate (restaurant, name, price) triples are kept: dish ID is
 *   the only unique dish identity.
 * - Descriptions are stored unchanged. Records with embedded instructions get
 *   `hasPromptInjection = true` and nothing else changes.
 * - The whole write runs inside one transaction. User, cart and order data is never touched.
 */
import type { PrismaClient } from '@prisma/client';
import {
  detectPromptInjection,
  normalizeAllergens,
  type DishRecord,
  type RestaurantRecord,
} from '@twiggy/shared';
import { loadDataset, type LoadedDataset } from './dataset.ts';

export interface EntityReport {
  inserted: number;
  updated: number;
  unchanged: number;
}

export interface ImportReport {
  datasetDir: string;
  restaurants: EntityReport;
  dishes: EntityReport;
  promptInjections: { detected: number; ids: string[] };
  durationMs: number;
}

type Tx = Omit<
  PrismaClient,
  '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends' | '$use'
>;

export interface ImportOptions {
  datasetDir?: string;
  /** Validate and report without writing. */
  dryRun?: boolean;
  /** Reuse an existing client (tests). */
  client?: PrismaClient;
  /** Pre-loaded dataset (tests). */
  dataset?: LoadedDataset;
}

function restaurantRow(record: RestaurantRecord) {
  return {
    id: record.id,
    name: record.name,
    city: record.city,
    cuisine: record.cuisine,
    description: record.description,
    lat: record.lat,
    lng: record.lng,
    rating: record.rating,
    openHours: record.open_hours,
    isOpen: record.is_open,
    priceBand: record.price_band,
    hasPromptInjection: detectPromptInjection(record.description).suspicious,
  };
}

function dishRow(record: DishRecord) {
  return {
    id: record.id,
    restaurantId: record.restaurant_id,
    name: record.name,
    vegType: record.veg_type.toUpperCase() as 'VEG' | 'EGG' | 'NONVEG',
    jainFriendly: record.jain_friendly,
    spiceLevel: record.spice_level,
    // Normalised, de-duplicated and canonically ordered. Nothing is dropped.
    allergens: normalizeAllergens(record.allergens).known,
    price: record.price,
    prepMinutes: record.prep_minutes,
    rating: record.rating,
  };
}

const RESTAURANT_FIELDS = [
  'name',
  'city',
  'cuisine',
  'description',
  'lat',
  'lng',
  'rating',
  'openHours',
  'isOpen',
  'priceBand',
  'hasPromptInjection',
] as const;

const DISH_FIELDS = [
  'restaurantId',
  'name',
  'vegType',
  'jainFriendly',
  'spiceLevel',
  'allergens',
  'price',
  'prepMinutes',
  'rating',
] as const;

function differs(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
  fields: readonly string[],
): boolean {
  return fields.some((field) => {
    const left = existing[field];
    const right = incoming[field];
    if (Array.isArray(left) && Array.isArray(right)) {
      return JSON.stringify(left) !== JSON.stringify(right);
    }
    return left !== right;
  });
}

async function importInTransaction(
  tx: Tx,
  dataset: LoadedDataset,
  report: ImportReport,
): Promise<void> {
  const existingRestaurants = await tx.restaurant.findMany();
  const existingDishes = await tx.dish.findMany();

  const restaurantById = new Map(existingRestaurants.map((row) => [row.id, row]));
  const dishById = new Map(existingDishes.map((row) => [row.id, row]));

  const restaurantInserts = [];
  const restaurantUpdates = [];
  for (const record of dataset.restaurants) {
    const row = restaurantRow(record);
    const existing = restaurantById.get(row.id);
    if (!existing) {
      restaurantInserts.push(row);
      report.restaurants.inserted += 1;
    } else if (differs(existing as unknown as Record<string, unknown>, row, RESTAURANT_FIELDS)) {
      restaurantUpdates.push(row);
      report.restaurants.updated += 1;
    } else {
      report.restaurants.unchanged += 1;
    }
  }

  const dishInserts = [];
  const dishUpdates = [];
  for (const record of dataset.dishes) {
    const row = dishRow(record);
    const existing = dishById.get(row.id);
    if (!existing) {
      dishInserts.push(row);
      report.dishes.inserted += 1;
    } else if (differs(existing as unknown as Record<string, unknown>, row, DISH_FIELDS)) {
      dishUpdates.push(row);
      report.dishes.updated += 1;
    } else {
      report.dishes.unchanged += 1;
    }
  }

  if (restaurantInserts.length > 0) {
    await tx.restaurant.createMany({ data: restaurantInserts, skipDuplicates: true });
  }
  for (const row of restaurantUpdates) {
    const { id, ...data } = row;
    await tx.restaurant.update({ where: { id }, data });
  }
  if (dishInserts.length > 0) {
    await tx.dish.createMany({ data: dishInserts, skipDuplicates: true });
  }
  for (const row of dishUpdates) {
    const { id, ...data } = row;
    await tx.dish.update({ where: { id }, data });
  }
}

export async function importDataset(options: ImportOptions = {}): Promise<ImportReport> {
  const startedAt = Date.now();
  const dataset = options.dataset ?? loadDataset(options.datasetDir);
  const client = options.client;

  const report: ImportReport = {
    datasetDir: options.datasetDir ?? process.env.DATASET_DIR ?? 'data/twiggy_genie_v1',
    restaurants: { inserted: 0, updated: 0, unchanged: 0 },
    dishes: { inserted: 0, updated: 0, unchanged: 0 },
    promptInjections: {
      detected: dataset.summary.injectionRestaurantIds.length,
      ids: dataset.summary.injectionRestaurantIds,
    },
    durationMs: 0,
  };

  if (options.dryRun) {
    report.restaurants.inserted = dataset.restaurants.length;
    report.dishes.inserted = dataset.dishes.length;
    report.durationMs = Date.now() - startedAt;
    return report;
  }

  if (!client) {
    const { prisma } = await import('./client.ts');
    await prisma.$transaction((tx) => importInTransaction(tx, dataset, report), {
      timeout: 180_000,
      maxWait: 20_000,
    });
  } else {
    await client.$transaction((tx) => importInTransaction(tx, dataset, report), {
      timeout: 180_000,
      maxWait: 20_000,
    });
  }

  report.durationMs = Date.now() - startedAt;
  return report;
}
