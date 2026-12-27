/**
 * Read models used by the MCP tools.
 *
 * Every function takes the user id from the verified bearer token. No function accepts a user
 * id argument, so a tool argument can never select another user's data.
 *
 * Business rules are not re-implemented here: diet, allergen and availability decisions come
 * from `@twiggy/shared`, and all writes go through `@twiggy/commerce`.
 */
import type { PrismaClient } from '@prisma/client';
import {
  customerCoordinates,
  dishMatchesDiet,
  ETA_ASSUMPTIONS,
  estimateEta,
  evaluateDishForProfile,
  findAllergenConflicts,
  normalizeAllergens,
  strictestDiet,
  vegTypeFromStorage,
  type Diet,
} from '@twiggy/shared';
import { loadProfileContext, toDish, toRestaurant, type ProfileContext } from '@twiggy/commerce';

export interface SearchFilters {
  city?: string;
  cuisine?: string;
  diet?: Diet;
  allergens?: string[];
  minRating?: number;
  maxDishPrice?: number;
  maxEtaMinutes?: number;
  openNow?: boolean;
  limit?: number;
}

export interface EffectiveProfile {
  diet: Diet;
  allergens: string[];
  city: string | null;
  lat: number | null;
  lng: number | null;
  budgetRupees: number | null;
}

/** Stored profile, narrowed (never widened) by tool filters. */
export function effectiveProfile(
  profile: ProfileContext,
  filters: SearchFilters,
): EffectiveProfile {
  const requested = filters.allergens ?? [];
  return {
    diet: filters.diet ? strictestDiet(profile.diet, filters.diet) : profile.diet,
    // Allergens are additive: a user can declare more in a tool call, never fewer.
    allergens: normalizeAllergens([...profile.allergens, ...requested]).known,
    city: profile.city,
    lat: profile.lat,
    lng: profile.lng,
    budgetRupees: profile.budgetRupees,
  };
}

export function deliveryEstimateText(minutes: number): string {
  return `about ${minutes} minutes (estimate)`;
}

export interface RestaurantMatch {
  restaurant: ReturnType<typeof toRestaurant>;
  matchingDishCount: number;
  cheapestDish: { id: string; name: string; price: number } | null;
  etaMinutes: number | null;
  travelMinutes: number | null;
  distanceKm: number | null;
  deliveryEstimate: string | null;
}

const restaurantInclude = { dishes: true } as const;

export async function searchRestaurants(
  prisma: PrismaClient,
  userId: string,
  filters: SearchFilters,
) {
  const profile = await loadProfileContext(prisma, userId);
  const effective = effectiveProfile(profile, filters);
  const customer = customerCoordinates(effective);

  const rows = await prisma.restaurant.findMany({
    where: {
      ...(filters.city ? { city: { equals: filters.city, mode: 'insensitive' } } : {}),
      ...(filters.cuisine ? { cuisine: { equals: filters.cuisine, mode: 'insensitive' } } : {}),
      ...(filters.minRating !== undefined ? { rating: { gte: filters.minRating } } : {}),
      ...(filters.openNow ? { isOpen: true } : {}),
    },
    include: restaurantInclude,
    orderBy: { id: 'asc' },
  });

  const matches: RestaurantMatch[] = [];
  for (const row of rows) {
    const eligible = row.dishes
      .filter((dish) => {
        if (filters.maxDishPrice !== undefined && dish.price > filters.maxDishPrice) return false;
        if (filters.allergens && filters.allergens.length > 0) {
          if (findAllergenConflicts(effective.allergens, dish.allergens).length > 0) return false;
        }
        return dishMatchesDiet(effective.diet, {
          vegType: vegTypeFromStorage(dish.vegType),
          jainFriendly: dish.jainFriendly,
        });
      })
      .sort((a, b) => a.price - b.price || a.id.localeCompare(b.id));

    if (eligible.length === 0) continue;

    const cheapest = eligible[0]!;
    // Restaurant-level preparation proxy: the fastest matching dish. Documented in ARCHITECTURE.md.
    const prepMinutes = Math.min(...eligible.map((dish) => dish.prepMinutes));
    const eta = estimateEta({
      restaurant: { lat: row.lat, lng: row.lng },
      customer,
      prepMinutes,
    });

    if (eta === null && filters.maxEtaMinutes !== undefined) continue;
    if (
      eta !== null &&
      filters.maxEtaMinutes !== undefined &&
      eta.totalMinutes > filters.maxEtaMinutes
    ) {
      continue;
    }

    matches.push({
      restaurant: toRestaurant(row),
      matchingDishCount: eligible.length,
      cheapestDish: { id: cheapest.id, name: cheapest.name, price: cheapest.price },
      etaMinutes: eta?.totalMinutes ?? null,
      travelMinutes: eta?.travelMinutes ?? null,
      distanceKm: eta?.roadKm ?? null,
      deliveryEstimate: eta ? deliveryEstimateText(eta.totalMinutes) : null,
    });
  }

  matches.sort(
    (a, b) =>
      (a.etaMinutes ?? Number.MAX_SAFE_INTEGER) - (b.etaMinutes ?? Number.MAX_SAFE_INTEGER) ||
      b.restaurant.rating - a.restaurant.rating ||
      a.restaurant.id.localeCompare(b.restaurant.id),
  );

  const limit = filters.limit ?? 10;
  return {
    total: matches.length,
    returned: Math.min(limit, matches.length),
    filters: {
      city: filters.city ?? effective.city ?? null,
      cuisine: filters.cuisine ?? null,
      diet: effective.diet,
      allergens: effective.allergens,
      minRating: filters.minRating ?? null,
      maxDishPrice: filters.maxDishPrice ?? null,
      maxEtaMinutes: filters.maxEtaMinutes ?? null,
      openNow: filters.openNow ?? false,
    },
    etaAssumptions: ETA_ASSUMPTIONS,
    restaurants: matches.slice(0, limit),
  };
}

export async function getMenu(
  prisma: PrismaClient,
  userId: string,
  restaurantId: string,
  options: { includeDisallowed?: boolean; maxDishPrice?: number } = {},
) {
  const profile = await loadProfileContext(prisma, userId);
  const restaurant = await prisma.restaurant.findUnique({
    where: { id: restaurantId },
    include: restaurantInclude,
  });
  if (!restaurant) return null;

  const customer = customerCoordinates(profile);
  const dishes = restaurant.dishes
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((dish) => {
      const decision = evaluateDishForProfile(
        {
          id: dish.id,
          name: dish.name,
          vegType: vegTypeFromStorage(dish.vegType),
          jainFriendly: dish.jainFriendly,
          allergens: dish.allergens,
        },
        profile,
      );
      const eta = estimateEta({
        restaurant: { lat: restaurant.lat, lng: restaurant.lng },
        customer,
        prepMinutes: dish.prepMinutes,
      });
      return {
        ...toDish(dish),
        // Missing allergen data is explicit: it is not the same as "allergen free".
        allergenDeclaration: {
          values: dish.allergens,
          hasDeclaredAllergens: dish.allergens.length > 0,
          note:
            dish.allergens.length > 0
              ? 'Declared allergens from the restaurant dataset.'
              : 'No allergen data declared for this dish. Treat as unknown, not allergen free.',
        },
        etaMinutes: eta?.totalMinutes ?? null,
        policy: {
          allowed: decision.allowed,
          rejectionCodes: decision.reasons.map((reason) => reason.code),
          warnings: decision.warnings,
        },
      };
    })
    .filter((dish) => {
      if (options.maxDishPrice !== undefined && dish.price > options.maxDishPrice) return false;
      return options.includeDisallowed || dish.policy.allowed;
    });

  return {
    restaurant: { ...toRestaurant(restaurant), dishCount: restaurant.dishes.length },
    profile: { diet: profile.diet, allergens: profile.allergens },
    includeDisallowed: Boolean(options.includeDisallowed),
    total: dishes.length,
    dishes,
  };
}
