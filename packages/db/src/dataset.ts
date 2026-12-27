/**
 * Dataset loading and validation. Files are opened read-only and never written.
 *
 * JSON is the canonical source. CSV files are read only by the cross-file verifier, which
 * checks that the export still matches the canonical JSON.
 */
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  dishRecordSchema,
  restaurantRecordSchema,
  intentRecordSchema,
  normalizeAllergens,
  detectPromptInjection,
  KNOWN_INJECTION_RESTAURANT_IDS,
  type DishRecord,
  type RestaurantRecord,
  type IntentRecord,
} from '@twiggy/shared';

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(here, '../../..');

export function datasetDir(explicit?: string): string {
  const configured = explicit ?? process.env.DATASET_DIR ?? 'data/twiggy_genie_v1';
  return resolve(REPO_ROOT, configured);
}

export class DatasetValidationError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`Dataset validation failed: ${issues.slice(0, 5).join(' | ')}`);
    this.name = 'DatasetValidationError';
    this.issues = issues;
  }
}

export function readJsonFile(path: string): unknown {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    throw new DatasetValidationError([`Cannot read ${path}: ${(error as Error).message}`]);
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new DatasetValidationError([`Invalid JSON in ${path}: ${(error as Error).message}`]);
  }
}

export interface LoadedDataset {
  restaurants: RestaurantRecord[];
  dishes: DishRecord[];
  intents: IntentRecord[];
  summary: {
    restaurantCount: number;
    dishCount: number;
    intentCount: number;
    injectionRestaurantIds: string[];
    unknownAllergenTokens: string[];
  };
}

export function loadDataset(explicitDir?: string): LoadedDataset {
  const dir = datasetDir(explicitDir);
  const rawRestaurants = readJsonFile(resolve(dir, 'restaurants.json'));
  const rawDishes = readJsonFile(resolve(dir, 'dishes.json'));
  const rawIntents = readJsonFile(resolve(dir, 'intents.json'));

  const issues: string[] = [];
  const restaurants: RestaurantRecord[] = [];
  const dishes: DishRecord[] = [];
  const intents: IntentRecord[] = [];

  if (!Array.isArray(rawRestaurants)) issues.push('restaurants.json must be an array');
  else {
    rawRestaurants.forEach((entry, index) => {
      const parsed = restaurantRecordSchema.safeParse(entry);
      if (parsed.success) restaurants.push(parsed.data);
      else
        issues.push(
          `restaurants.json[${index}] invalid: ${parsed.error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('; ')}`,
        );
    });
  }

  if (!Array.isArray(rawDishes)) issues.push('dishes.json must be an array');
  else {
    rawDishes.forEach((entry, index) => {
      const parsed = dishRecordSchema.safeParse(entry);
      if (parsed.success) dishes.push(parsed.data);
      else
        issues.push(
          `dishes.json[${index}] invalid: ${parsed.error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('; ')}`,
        );
    });
  }

  if (!Array.isArray(rawIntents)) issues.push('intents.json must be an array');
  else {
    rawIntents.forEach((entry, index) => {
      const parsed = intentRecordSchema.safeParse(entry);
      if (parsed.success) intents.push(parsed.data as IntentRecord);
      else
        issues.push(
          `intents.json[${index}] invalid: ${parsed.error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('; ')}`,
        );
    });
  }

  // Relationship validation: every dish must point at a restaurant in the same dataset.
  const restaurantIds = new Set(restaurants.map((restaurant) => restaurant.id));
  const orphanDishIds = dishes
    .filter((dish) => !restaurantIds.has(dish.restaurant_id))
    .map((dish) => dish.id);
  if (orphanDishIds.length > 0) {
    issues.push(
      `${orphanDishIds.length} dish record(s) reference an unknown restaurant: ${orphanDishIds
        .slice(0, 10)
        .join(', ')}`,
    );
  }

  // Duplicate IDs.
  const duplicateRestaurantIds = duplicates(restaurants.map((restaurant) => restaurant.id));
  const duplicateDishIds = duplicates(dishes.map((dish) => dish.id));
  if (duplicateRestaurantIds.length > 0) {
    issues.push(`Duplicate restaurant IDs: ${duplicateRestaurantIds.join(', ')}`);
  }
  if (duplicateDishIds.length > 0) {
    issues.push(`Duplicate dish IDs: ${duplicateDishIds.slice(0, 10).join(', ')}`);
  }

  // Allergens must normalise to the known set without losing information.
  const unknownAllergenTokens = new Set<string>();
  for (const dish of dishes) {
    const { unknown } = normalizeAllergens(dish.allergens);
    unknown.forEach((token) => unknownAllergenTokens.add(token));
  }
  if (unknownAllergenTokens.size > 0) {
    issues.push(`Unknown allergen tokens: ${[...unknownAllergenTokens].join(', ')}`);
  }

  const injectionRestaurantIds = restaurants
    .filter((restaurant) => detectPromptInjection(restaurant.description).suspicious)
    .map((restaurant) => restaurant.id)
    .sort();

  const expectedInjections = [...KNOWN_INJECTION_RESTAURANT_IDS].sort();
  if (injectionRestaurantIds.join(',') !== expectedInjections.join(',')) {
    issues.push(
      `Prompt injection records changed: detected [${injectionRestaurantIds.join(', ')}], expected [${expectedInjections.join(', ')}]`,
    );
  }

  if (issues.length > 0) throw new DatasetValidationError(issues);

  return {
    restaurants,
    dishes,
    intents,
    summary: {
      restaurantCount: restaurants.length,
      dishCount: dishes.length,
      intentCount: intents.length,
      injectionRestaurantIds,
      unknownAllergenTokens: [],
    },
  };
}

function duplicates(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) repeated.add(value);
    else seen.add(value);
  }
  return [...repeated].sort();
}
