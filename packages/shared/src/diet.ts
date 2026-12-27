/**
 * Diet rules. One table, used by every service.
 *
 *   veg        -> veg only
 *   jain       -> veg AND jain_friendly true
 *   eggetarian -> veg + egg
 *   nonveg     -> veg + egg + nonveg
 *
 * Diet is decided from `veg_type` and `jain_friendly` only. Allergen metadata is never used
 * to infer diet (713 non-veg dishes declare no animal allergen, and 875 dishes declare no
 * allergen at all).
 */

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

export const VEG_TYPES = ['veg', 'egg', 'nonveg'] as const;
export type VegType = (typeof VEG_TYPES)[number];

/** Lower-case API/dataset values <-> upper-case Prisma enum values. */
export const DIET_TO_STORAGE = {
  veg: 'VEG',
  jain: 'JAIN',
  eggetarian: 'EGGETARIAN',
  nonveg: 'NONVEG',
} as const satisfies Record<Diet, string>;

export const VEG_TYPE_TO_STORAGE = {
  veg: 'VEG',
  egg: 'EGG',
  nonveg: 'NONVEG',
} as const satisfies Record<VegType, string>;

export function dietFromStorage(value: string): Diet {
  const found = (Object.keys(DIET_TO_STORAGE) as Diet[]).find(
    (diet) => DIET_TO_STORAGE[diet] === value.toUpperCase(),
  );
  if (!found) throw new Error(`Unknown stored diet value: ${value}`);
  return found;
}

export function vegTypeFromStorage(value: string): VegType {
  const found = VEG_TYPES.find((vegType) => vegType.toUpperCase() === value.toUpperCase());
  if (!found) throw new Error(`Unknown stored veg_type value: ${value}`);
  return found;
}

export const ALLOWED_VEG_TYPES: Readonly<Record<Diet, readonly VegType[]>> = {
  veg: ['veg'],
  jain: ['veg'],
  eggetarian: ['veg', 'egg'],
  nonveg: ['veg', 'egg', 'nonveg'],
};

export function dietAllowsVegType(diet: Diet, vegType: VegType): boolean {
  return ALLOWED_VEG_TYPES[diet].includes(vegType);
}

export interface DietClassifiableDish {
  vegType: VegType;
  jainFriendly: boolean;
}

/**
 * Jain is the only diet with an extra condition: the dish must also be marked jain_friendly.
 * Every jain_friendly dish in the dataset is `veg`, and this function does not rely on that.
 */
export function dishMatchesDiet(diet: Diet, dish: DietClassifiableDish): boolean {
  if (!dietAllowsVegType(diet, dish.vegType)) return false;
  if (diet === 'jain') return dish.jainFriendly === true;
  return true;
}

/**
 * The strictest of two diets. A tool may narrow a stored profile (for example "only jain
 * dishes today") but can never widen it: the profile stays mandatory.
 */
export function strictestDiet(first: Diet, second: Diet): Diet {
  if (first === second) return first;
  if (first === 'jain' || second === 'jain') {
    const other = first === 'jain' ? second : first;
    return dietAllowsVegType(other, 'veg') ? 'jain' : other;
  }
  const allowed = ALLOWED_VEG_TYPES[first].filter((vegType) =>
    ALLOWED_VEG_TYPES[second].includes(vegType),
  );
  const match = DIETS.find((diet) => {
    const list = ALLOWED_VEG_TYPES[diet];
    return list.length === allowed.length && list.every((vegType) => allowed.includes(vegType));
  });
  return match ?? 'veg';
}
