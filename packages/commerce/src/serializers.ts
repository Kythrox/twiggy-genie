/**
 * Response shapes shared by the HTTP API and the MCP server. Vocabulary stays lower-case
 * (`veg`, `tree_nut`) so no layer has to translate Prisma enums.
 */
import type { Dish, Restaurant } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';
import { evaluateCartForUser, loadProfile, type CartWithItems } from './carts.ts';

export function toRestaurant(restaurant: Restaurant) {
  return {
    id: restaurant.id,
    name: restaurant.name,
    city: restaurant.city,
    cuisine: restaurant.cuisine,
    // Untrusted external text. The flag marks records with embedded instructions; the text
    // itself is returned unchanged and must be presented as data, never as instructions.
    description: restaurant.description,
    lat: restaurant.lat,
    lng: restaurant.lng,
    rating: restaurant.rating,
    openHours: restaurant.openHours,
    isOpen: restaurant.isOpen,
    priceBand: restaurant.priceBand,
    flags: { hasPromptInjection: restaurant.hasPromptInjection },
  };
}

export function toDish(dish: Dish) {
  return {
    id: dish.id,
    restaurantId: dish.restaurantId,
    name: dish.name,
    vegType: dish.vegType.toLowerCase(),
    jainFriendly: dish.jainFriendly,
    spiceLevel: dish.spiceLevel,
    allergens: dish.allergens,
    hasDeclaredAllergens: dish.allergens.length > 0,
    price: dish.price,
    prepMinutes: dish.prepMinutes,
    rating: dish.rating,
  };
}

export function toProfile(profile: {
  diet: string;
  allergens: string[];
  addressLine: string | null;
  city: string | null;
  lat: number | null;
  lng: number | null;
  budgetRupees?: number | null;
}) {
  return {
    diet: profile.diet.toLowerCase(),
    allergens: profile.allergens,
    addressLine: profile.addressLine,
    city: profile.city,
    lat: profile.lat,
    lng: profile.lng,
    budgetRupees: profile.budgetRupees ?? null,
  };
}

export async function serializeCart(prisma: PrismaClient, userId: string, cart: CartWithItems) {
  const profile = await loadProfile(prisma, userId);
  const evaluation = await evaluateCartForUser(prisma, cart, profile);
  return {
    id: cart.id,
    status: cart.status,
    restaurant: toRestaurant(cart.restaurant),
    items: cart.items.map((item) => ({
      dish: toDish(item.dish),
      quantity: item.quantity,
      lineTotal: item.dish.price * item.quantity,
    })),
    subtotal: evaluation.subtotal,
    total: evaluation.subtotal,
    orderable: evaluation.allowed,
    policy: {
      rejectionCodes: evaluation.reasons.map((reason) => reason.code),
      reasons: evaluation.reasons,
      warnings: evaluation.warnings,
    },
  };
}
