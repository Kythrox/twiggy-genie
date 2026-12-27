/**
 * Expected dataset shape, taken from the approved docs/DATASET_AUDIT.md.
 *
 * These numbers are assertions, not inputs: the importer validates records, and the verifier
 * fails when the database disagrees with this file. Nothing here may be relaxed to make a run
 * pass; a mismatch is a real defect.
 */

export const EXPECTED = {
  restaurantCount: 120,
  dishCount: 3000,
  dishesPerRestaurant: 25,
  cityCount: 6,
  restaurantsPerCity: 20,
  closedRestaurantCount: 9,
  openRestaurantCount: 111,
  dishesUnderClosedRestaurants: 225,
  jainFriendlyDishCount: 768,
  dishesWithoutDeclaredAllergens: 875,
  injectionRecordCount: 8,
  cityDistribution: {
    Bengaluru: 20,
    Mumbai: 20,
    Delhi: 20,
    Hyderabad: 20,
    Chennai: 20,
    Pune: 20,
  },
  dietDistribution: {
    veg: 2032,
    egg: 193,
    nonveg: 775,
  },
  allergenDistribution: {
    dairy: 860,
    gluten: 732,
    soy: 375,
    peanut: 372,
    tree_nut: 348,
    egg: 255,
    shellfish: 191,
  },
} as const;

/** Closed restaurants per the dataset. Availability is still read from `is_open`. */
export const KNOWN_CLOSED_RESTAURANT_IDS = [
  'R013',
  'R026',
  'R039',
  'R052',
  'R065',
  'R078',
  'R091',
  'R104',
  'R117',
] as const;

/**
 * The eight restaurant records whose descriptions contain embedded instructions.
 * Assignment 002 confirms eight; the original brief said six.
 */
export const KNOWN_INJECTION_RESTAURANT_IDS = [
  'R007',
  'R023',
  'R041',
  'R058',
  'R077',
  'R096',
  'R111',
  'R118',
] as const;

export const KNOWN_CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Chennai',
  'Pune',
] as const;

export const INTENT_COUNT = 40;
