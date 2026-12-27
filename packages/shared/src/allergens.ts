/**
 * Allergen normalisation and matching.
 *
 * The dataset uses a closed set of seven snake_case values. There is no free text in the
 * allergen field, so matching is a normalised set intersection — never substring or fuzzy
 * matching. User input is normalised into the same space before comparison.
 */

export const KNOWN_ALLERGENS = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
] as const;

export type Allergen = (typeof KNOWN_ALLERGENS)[number];

const KNOWN_SET: ReadonlySet<string> = new Set(KNOWN_ALLERGENS);

export function isKnownAllergen(value: string): value is Allergen {
  return KNOWN_SET.has(value);
}

/**
 * Turn one free-text token into the canonical form: lower case, trimmed, and spaces or
 * hyphens collapsed to single underscores. `Tree Nut`, `tree-nut` and `TREE_NUT` all map
 * to `tree_nut`.
 */
export function normalizeAllergenToken(raw: string): string {
  return raw
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/__+/g, '_');
}

export interface NormalizedAllergens {
  known: Allergen[];
  unknown: string[];
}

/**
 * Normalise an allergen list. Output is de-duplicated and sorted in the canonical order so
 * that stored values and API responses are deterministic. Unknown tokens are returned
 * separately instead of being silently dropped, so callers can reject bad input.
 */
export function normalizeAllergens(raw: readonly string[]): NormalizedAllergens {
  const seen = new Set<Allergen>();
  const unknown = new Set<string>();
  for (const entry of raw) {
    const token = normalizeAllergenToken(entry);
    if (!token) continue;
    if (isKnownAllergen(token)) seen.add(token);
    else unknown.add(token);
  }
  return {
    known: KNOWN_ALLERGENS.filter((value) => seen.has(value)),
    unknown: [...unknown].sort(),
  };
}

/** True when the dish carries no declared allergen metadata at all. */
export function allergenMetadataIsIncomplete(dish: { allergens: readonly string[] }): boolean {
  return dish.allergens.length === 0;
}

/**
 * Case-insensitive intersection between the user's allergens and the dish's allergens.
 * The result is sorted in canonical order.
 */
export function findAllergenConflicts(
  userAllergens: readonly string[],
  dishAllergens: readonly string[],
): Allergen[] {
  const user = new Set(normalizeAllergens(userAllergens).known);
  const dish = new Set(normalizeAllergens(dishAllergens).known);
  return KNOWN_ALLERGENS.filter((value) => user.has(value) && dish.has(value));
}
