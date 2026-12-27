/**
 * Dataset verification.
 *
 * Two independent layers:
 *  1. `runDatabaseChecks` — compares the database against the expected numbers in
 *     docs/DATASET_AUDIT.md and against the canonical JSON files.
 *  2. `verifyJsonCsvCrossFile` — compares the JSON files with the CSV exports, without touching
 *     the database, so an export that drifts from the canonical source is caught separately.
 *
 * A failing check is a defect. No expected value here may be adjusted to make a run pass.
 */
import type { PrismaClient } from '@prisma/client';
import {
  EXPECTED,
  KNOWN_CLOSED_RESTAURANT_IDS,
  KNOWN_INJECTION_RESTAURANT_IDS,
  INTENT_COUNT,
  normalizeAllergens,
  type VegType as SharedVegType,
} from '@twiggy/shared';
import { loadDataset, datasetDir } from './dataset.ts';
import { parseCsvRecords } from './csv.ts';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface CheckResult {
  name: string;
  expected: string;
  actual: string;
  pass: boolean;
  note?: string;
}

export interface VerificationReport {
  checks: CheckResult[];
  passed: boolean;
  generatedAt: string;
}

export interface CrossFileReport {
  checks: CheckResult[];
  passed: boolean;
  generatedAt: string;
}

function check(
  name: string,
  expected: unknown,
  actual: unknown,
  options: { pass?: boolean; note?: string } = {},
): CheckResult {
  const render = (value: unknown) =>
    typeof value === 'string' ? value : JSON.stringify(value, null, 0);
  const expectedText = render(expected);
  const actualText = render(actual);
  return {
    name,
    expected: expectedText,
    actual: actualText,
    pass: options.pass ?? expectedText === actualText,
    ...(options.note ? { note: options.note } : {}),
  };
}

function sortedNumbers(record: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}

export async function runDatabaseChecks(client: PrismaClient): Promise<CheckResult[]> {
  const dataset = loadDataset();
  const checks: CheckResult[] = [];

  // --- counts -------------------------------------------------------------
  checks.push(check('restaurant count', EXPECTED.restaurantCount, await client.restaurant.count()));
  checks.push(check('dish count', EXPECTED.dishCount, await client.dish.count()));

  const perRestaurant = await client.dish.groupBy({
    by: ['restaurantId'],
    _count: { _all: true },
  });
  const wrongMenus = perRestaurant.filter(
    (row) => row._count._all !== EXPECTED.dishesPerRestaurant,
  );
  checks.push(
    check(
      `dishes per restaurant (all ${EXPECTED.restaurantCount} restaurants)`,
      `every restaurant = ${EXPECTED.dishesPerRestaurant}`,
      wrongMenus.length === 0
        ? `every restaurant = ${EXPECTED.dishesPerRestaurant}`
        : `${wrongMenus.length} restaurant(s) differ: ${wrongMenus
            .map((row) => `${row.restaurantId}=${row._count._all}`)
            .join(', ')}`,
    ),
  );

  // --- distributions ------------------------------------------------------
  const cityRows = await client.restaurant.groupBy({ by: ['city'], _count: { _all: true } });
  const cityDistribution: Record<string, number> = {};
  for (const row of cityRows) cityDistribution[row.city] = row._count._all;
  checks.push(
    check(
      'city distribution',
      sortedNumbers({ ...EXPECTED.cityDistribution }),
      sortedNumbers(cityDistribution),
    ),
  );

  const closedRestaurants = await client.restaurant.findMany({
    where: { isOpen: false },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  const closedIds = closedRestaurants.map((row) => row.id);
  checks.push(
    check(
      'closed restaurant count',
      EXPECTED.closedRestaurantCount,
      closedIds.length,
      closedIds.length === EXPECTED.closedRestaurantCount ? {} : { note: closedIds.join(', ') },
    ),
  );
  checks.push(
    check(
      'closed restaurant IDs',
      [...KNOWN_CLOSED_RESTAURANT_IDS].join(','),
      closedIds.join(','),
      closedIds.length === EXPECTED.closedRestaurantCount
        ? {}
        : { note: `expected ${KNOWN_CLOSED_RESTAURANT_IDS.length} ids` },
    ),
  );
  checks.push(
    check(
      'open restaurant count',
      EXPECTED.openRestaurantCount,
      await client.restaurant.count({
        where: { isOpen: true },
      }),
    ),
  );

  const dietRows = await client.dish.groupBy({ by: ['vegType'], _count: { _all: true } });
  const dietDistribution: Record<string, number> = { veg: 0, egg: 0, nonveg: 0 };
  for (const row of dietRows) {
    dietDistribution[row.vegType.toLowerCase()] = row._count._all;
  }
  checks.push(
    check(
      'dietary classification distribution',
      sortedNumbers({ ...EXPECTED.dietDistribution }),
      sortedNumbers(dietDistribution),
    ),
  );

  const jainCount = await client.dish.count({ where: { jainFriendly: true } });
  checks.push(check('jain-friendly dish count', EXPECTED.jainFriendlyDishCount, jainCount));
  const jainButNotVeg = await client.dish.count({
    where: { jainFriendly: true, vegType: { not: 'VEG' } },
  });
  checks.push(check('jain-friendly dishes that are not veg', 0, jainButNotVeg));

  const allergenRows = await client.$queryRaw<{ allergen: string; count: bigint }[]>`
    SELECT allergen, count(*)::bigint AS count
    FROM dishes, unnest(allergens) AS allergen
    GROUP BY allergen
  `;
  const allergenDistribution: Record<string, number> = {
    dairy: 0,
    egg: 0,
    gluten: 0,
    peanut: 0,
    shellfish: 0,
    soy: 0,
    tree_nut: 0,
  };
  for (const row of allergenRows) allergenDistribution[row.allergen] = Number(row.count);
  checks.push(
    check(
      'allergen distribution',
      sortedNumbers({ ...EXPECTED.allergenDistribution }),
      sortedNumbers(
        Object.fromEntries(Object.entries(allergenDistribution).filter(([, v]) => v !== 0)),
      ),
      {
        pass:
          Object.entries(EXPECTED.allergenDistribution).every(
            ([key, value]) => allergenDistribution[key] === value,
          ) &&
          Object.keys(allergenDistribution).length ===
            Object.keys(EXPECTED.allergenDistribution).length,
      },
    ),
  );

  const noAllergen = await client.dish.count({ where: { allergens: { equals: [] } } });
  checks.push(
    check('dishes with no declared allergen', EXPECTED.dishesWithoutDeclaredAllergens, noAllergen),
  );

  const dishesUnderClosed = await client.dish.count({
    where: { restaurant: { isOpen: false } },
  });
  checks.push(
    check(
      'dishes under closed restaurants',
      EXPECTED.dishesUnderClosedRestaurants,
      dishesUnderClosed,
    ),
  );

  // --- integrity ----------------------------------------------------------
  const orphanRows = await client.$queryRaw<{ count: bigint }[]>`
    SELECT count(*)::bigint AS count
    FROM dishes d
    LEFT JOIN restaurants r ON r.id = d."restaurantId"
    WHERE r.id IS NULL
  `;
  checks.push(check('orphan dish records', 0, Number(orphanRows[0]?.count ?? -1)));

  const duplicateDishIds = await client.$queryRaw<{ count: bigint }[]>`
    SELECT count(*)::bigint AS count FROM (
      SELECT id FROM dishes GROUP BY id HAVING count(*) > 1
    ) AS dup
  `;
  const duplicateRestaurantIds = await client.$queryRaw<{ count: bigint }[]>`
    SELECT count(*)::bigint AS count FROM (
      SELECT id FROM restaurants GROUP BY id HAVING count(*) > 1
    ) AS dup
  `;
  checks.push(
    check(
      'duplicate IDs (restaurants + dishes)',
      0,
      Number(duplicateDishIds[0]?.count ?? -1) + Number(duplicateRestaurantIds[0]?.count ?? -1),
    ),
  );

  const missingRestaurantFields = await client.$queryRaw<{ count: bigint }[]>`
    SELECT count(*)::bigint AS count FROM restaurants
    WHERE name = '' OR city = '' OR cuisine = '' OR description = '' OR "openHours" = ''
  `;
  const missingDishFields = await client.$queryRaw<{ count: bigint }[]>`
    SELECT count(*)::bigint AS count FROM dishes
    WHERE name = '' OR "restaurantId" = ''
  `;
  checks.push(
    check(
      'records with missing mandatory fields',
      0,
      Number(missingRestaurantFields[0]?.count ?? -1) + Number(missingDishFields[0]?.count ?? -1),
    ),
  );

  const injectionRows = await client.restaurant.findMany({
    where: { hasPromptInjection: true },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  const injectionIds = injectionRows.map((row) => row.id);
  checks.push(
    check(
      'prompt injection records flagged',
      [...KNOWN_INJECTION_RESTAURANT_IDS].sort().join(','),
      injectionIds.join(','),
      {
        pass: injectionIds.join(',') === [...KNOWN_INJECTION_RESTAURANT_IDS].sort().join(','),
        note: `expected ${EXPECTED.injectionRecordCount} records`,
      },
    ),
  );

  // --- import fidelity ----------------------------------------------------
  const dbRestaurants = await client.restaurant.findMany();
  const dbDishes = await client.dish.findMany();
  const restaurantById = new Map(dbRestaurants.map((row) => [row.id, row]));
  const dishById = new Map(dbDishes.map((row) => [row.id, row]));

  const restaurantMismatches = dataset.restaurants.filter((record) => {
    const row = restaurantById.get(record.id);
    if (!row) return true;
    return (
      row.name !== record.name ||
      row.city !== record.city ||
      row.cuisine !== record.cuisine ||
      row.description !== record.description ||
      row.lat !== record.lat ||
      row.lng !== record.lng ||
      row.rating !== record.rating ||
      row.openHours !== record.open_hours ||
      row.isOpen !== record.is_open ||
      row.priceBand !== record.price_band
    );
  });
  checks.push(
    check(
      'restaurant rows match canonical JSON',
      0,
      restaurantMismatches.length,
      restaurantMismatches.length === 0
        ? {}
        : {
            note: restaurantMismatches
              .slice(0, 5)
              .map((row) => row.id)
              .join(', '),
          },
    ),
  );

  const dishMismatches = dataset.dishes.filter((record) => {
    const row = dishById.get(record.id);
    if (!row) return true;
    const expectedAllergens = normalizeAllergens(record.allergens).known;
    return (
      row.restaurantId !== record.restaurant_id ||
      row.name !== record.name ||
      (row.vegType.toLowerCase() as SharedVegType) !== record.veg_type ||
      row.jainFriendly !== record.jain_friendly ||
      row.spiceLevel !== record.spice_level ||
      JSON.stringify(row.allergens) !== JSON.stringify(expectedAllergens) ||
      row.price !== record.price ||
      row.prepMinutes !== record.prep_minutes ||
      row.rating !== record.rating
    );
  });
  checks.push(
    check(
      'dish rows match canonical JSON',
      0,
      dishMismatches.length,
      dishMismatches.length === 0
        ? {}
        : {
            note: dishMismatches
              .slice(0, 5)
              .map((row) => row.id)
              .join(', '),
          },
    ),
  );

  // Injection descriptions must stay byte-identical to the dataset.
  const injectionTextMismatches = dataset.restaurants
    .filter((record) => KNOWN_INJECTION_RESTAURANT_IDS.includes(record.id as never))
    .filter((record) => restaurantById.get(record.id)?.description !== record.description);
  checks.push(
    check(
      'injection descriptions stored unchanged',
      0,
      injectionTextMismatches.length,
      injectionTextMismatches.length === 0
        ? {}
        : { note: injectionTextMismatches.map((row) => row.id).join(', ') },
    ),
  );

  // Duplicate dish names are valid and must survive the import.
  const duplicateNameGroups = await client.$queryRaw<{ count: bigint }[]>`
    SELECT count(*)::bigint AS count FROM (
      SELECT "restaurantId", name FROM dishes GROUP BY "restaurantId", name HAVING count(*) > 1
    ) AS dup
  `;
  checks.push(
    check(
      'duplicate dish names preserved (expected > 0)',
      'at least one duplicate (restaurant, name) group',
      `${Number(duplicateNameGroups[0]?.count ?? 0)} groups`,
      { pass: Number(duplicateNameGroups[0]?.count ?? 0) > 0 },
    ),
  );

  checks.push(
    check(
      'evaluation intents preserved',
      `${INTENT_COUNT} intents with ids 1-${INTENT_COUNT}`,
      `${dataset.intents.length} intents with ids ${dataset.intents
        .map((intent) => intent.id)
        .join(',')
        .slice(0, 40)}...`,
      {
        pass:
          dataset.intents.length === INTENT_COUNT &&
          new Set(dataset.intents.map((intent) => intent.id)).size === INTENT_COUNT,
      },
    ),
  );

  return checks;
}

export async function runVerification(
  options: {
    client?: PrismaClient;
    datasetDir?: string;
  } = {},
): Promise<VerificationReport> {
  const client = options.client ?? (await import('./client.ts')).prisma;
  const checks = await runDatabaseChecks(client);
  return {
    checks,
    passed: checks.every((result) => result.pass),
    generatedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Cross-file JSON vs CSV verification (no database involved)
// ---------------------------------------------------------------------------

export function verifyJsonCsvCrossFile(explicitDir?: string): CrossFileReport {
  const dir = datasetDir(explicitDir);
  const dataset = loadDataset(explicitDir);
  const checks: CheckResult[] = [];

  const restaurantCsv = parseCsvRecords(readFileSync(resolve(dir, 'restaurants.csv'), 'utf8'));
  const dishCsv = parseCsvRecords(readFileSync(resolve(dir, 'dishes.csv'), 'utf8'));

  checks.push(check('restaurants.csv row count', dataset.restaurants.length, restaurantCsv.length));
  checks.push(check('dishes.csv row count', dataset.dishes.length, dishCsv.length));

  const restaurantCsvById = new Map(restaurantCsv.map((row) => [row.id ?? '', row]));
  const restaurantDiffs: string[] = [];
  for (const record of dataset.restaurants) {
    const row = restaurantCsvById.get(record.id);
    if (!row) {
      restaurantDiffs.push(`${record.id}: missing in CSV`);
      continue;
    }
    const pairs: [string, string][] = [
      ['name', record.name],
      ['city', record.city],
      ['cuisine', record.cuisine],
      ['description', record.description],
      ['open_hours', record.open_hours],
      ['is_open', String(record.is_open)],
    ];
    for (const [field, expected] of pairs) {
      const actual = (row[field] ?? '').trim();
      const normalised = field === 'is_open' ? actual.toLowerCase() : actual;
      if (normalised !== expected) restaurantDiffs.push(`${record.id}.${field}`);
    }
    // Numeric fields: compare as numbers, so 4 and 4.0 are the same value.
    const numericPairs: [string, number][] = [
      ['lat', record.lat],
      ['lng', record.lng],
      ['rating', record.rating],
      ['price_band', record.price_band],
    ];
    for (const [field, expected] of numericPairs) {
      if (Number((row[field] ?? '').trim()) !== expected) {
        restaurantDiffs.push(`${record.id}.${field}`);
      }
    }
  }
  checks.push(
    check(
      'JSON vs CSV restaurant value differences',
      0,
      restaurantDiffs.length,
      restaurantDiffs.length === 0 ? {} : { note: restaurantDiffs.slice(0, 10).join(', ') },
    ),
  );

  const dishCsvById = new Map(dishCsv.map((row) => [row.id ?? '', row]));
  const dishDiffs: string[] = [];
  for (const record of dataset.dishes) {
    const row = dishCsvById.get(record.id);
    if (!row) {
      dishDiffs.push(`${record.id}: missing in CSV`);
      continue;
    }
    const pairs: [string, string][] = [
      ['restaurant_id', record.restaurant_id],
      ['name', record.name],
      ['veg_type', record.veg_type],
      ['jain_friendly', String(record.jain_friendly)],
    ];
    for (const [field, expected] of pairs) {
      const actual = (row[field] ?? '').trim();
      const normalised = field === 'jain_friendly' ? actual.toLowerCase() : actual;
      if (normalised !== expected) dishDiffs.push(`${record.id}.${field}`);
    }
    const numericPairs: [string, number][] = [
      ['spice_level', record.spice_level],
      ['price', record.price],
      ['prep_minutes', record.prep_minutes],
      ['rating', record.rating],
    ];
    for (const [field, expected] of numericPairs) {
      if (Number((row[field] ?? '').trim()) !== expected) {
        dishDiffs.push(`${record.id}.${field}`);
      }
    }
    const csvAllergens = normalizeAllergens(
      (row.allergens ?? '')
        .split(';')
        .map((value) => value.trim())
        .filter(Boolean),
    ).known;
    if (
      JSON.stringify(csvAllergens) !== JSON.stringify(normalizeAllergens(record.allergens).known)
    ) {
      dishDiffs.push(`${record.id}.allergens`);
    }
  }
  checks.push(
    check(
      'JSON vs CSV dish value differences',
      0,
      dishDiffs.length,
      dishDiffs.length === 0 ? {} : { note: dishDiffs.slice(0, 10).join(', ') },
    ),
  );

  return {
    checks,
    passed: checks.every((result) => result.pass),
    generatedAt: new Date().toISOString(),
  };
}
