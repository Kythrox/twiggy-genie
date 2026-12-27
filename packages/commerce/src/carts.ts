/**
 * Cart service. All cart writes run in one transaction and always:
 *  - resolve the cart for the calling user (never from a client-supplied user id),
 *  - re-check restaurant availability and the diet/allergen policy on the server,
 *  - refuse to mix two restaurants in one active cart,
 *  - refuse a projected total above the profile budget, when a budget is set.
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  dietFromStorage,
  evaluateCart,
  evaluateDishForProfile,
  evaluateRestaurantAvailability,
  vegTypeFromStorage,
  type Diet,
  type ProfileLike,
} from '@twiggy/shared';
import { API_ERROR_CODES, ApiError } from './errors.ts';

type Db = PrismaClient | Prisma.TransactionClient;

export const cartInclude = {
  restaurant: true,
  items: { include: { dish: true }, orderBy: { createdAt: 'asc' } },
} satisfies Prisma.CartInclude;

export type CartWithItems = Prisma.CartGetPayload<{ include: typeof cartInclude }>;

const MAX_LINE_QUANTITY = 50;

export async function findActiveCart(db: Db, userId: string): Promise<CartWithItems | null> {
  return db.cart.findFirst({
    where: { userId, status: 'ACTIVE' },
    include: cartInclude,
    orderBy: { createdAt: 'desc' },
  });
}

export interface ProfileContext {
  diet: Diet;
  allergens: string[];
  addressLine: string | null;
  city: string | null;
  lat: number | null;
  lng: number | null;
  budgetRupees: number | null;
}

/** The stored profile of the authenticated user. Never taken from request input. */
export async function loadProfileContext(db: Db, userId: string): Promise<ProfileContext> {
  const profile = await db.userProfile.findUnique({ where: { userId } });
  if (!profile) {
    throw ApiError.conflict(
      API_ERROR_CODES.PROFILE_REQUIRED,
      'Complete your diet and allergen profile before ordering.',
    );
  }
  return {
    diet: dietFromStorage(profile.diet),
    allergens: profile.allergens,
    addressLine: profile.addressLine,
    city: profile.city,
    lat: profile.lat,
    lng: profile.lng,
    budgetRupees: profile.budgetRupees ?? null,
  };
}

export async function loadProfile(db: Db, userId: string): Promise<ProfileLike> {
  const profile = await loadProfileContext(db, userId);
  return { diet: profile.diet, allergens: profile.allergens };
}

/** Serialise per-user cart creation: two concurrent adds must not create two active carts. */
async function lockUser(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
}

async function requireOwnedCart(db: Db, userId: string, cartId: string): Promise<CartWithItems> {
  const cart = await db.cart.findFirst({ where: { id: cartId, userId }, include: cartInclude });
  // Same response for "does not exist" and "belongs to someone else": no id probing.
  if (!cart) throw ApiError.notFound('Cart not found.', API_ERROR_CODES.CART_NOT_FOUND);
  return cart;
}

function ensureUsableCart(cart: CartWithItems): CartWithItems {
  if (cart.status !== 'ACTIVE') {
    throw ApiError.conflict(API_ERROR_CODES.CART_NOT_FOUND, 'This cart is no longer active.');
  }
  return cart;
}

/**
 * Projected subtotal after a change. Prices come from stored dish rows only, so neither the
 * client nor a language model can influence the amount.
 */
export function projectedSubtotal(
  cart: CartWithItems,
  dishId: string,
  nextQuantity: number,
): number {
  let total = 0;
  for (const item of cart.items) {
    const quantity = item.dishId === dishId ? nextQuantity : item.quantity;
    total += item.dish.price * quantity;
  }
  if (!cart.items.some((item) => item.dishId === dishId)) {
    return total;
  }
  return total;
}

function assertWithinBudget(projected: number, budgetRupees: number | null): void {
  if (budgetRupees === null) return;
  if (projected > budgetRupees) {
    throw ApiError.conflict(
      API_ERROR_CODES.BUDGET_EXCEEDED,
      `The cart total would be ₹${projected}, above your budget of ₹${budgetRupees}.`,
      { projectedSubtotal: projected, budgetRupees },
    );
  }
}

export async function addCartItem(
  client: PrismaClient,
  userId: string,
  dishId: string,
  quantity: number,
): Promise<CartWithItems> {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_LINE_QUANTITY) {
    throw new ApiError(400, API_ERROR_CODES.QUANTITY_INVALID, 'Quantity must be between 1 and 50.');
  }

  return client.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const profile = await loadProfileContext(tx, userId);
    const dish = await tx.dish.findUnique({ where: { id: dishId }, include: { restaurant: true } });
    if (!dish) throw ApiError.notFound('Dish not found.', API_ERROR_CODES.DISH_NOT_FOUND);

    const availability = evaluateRestaurantAvailability({ isOpen: dish.restaurant.isOpen });
    if (!availability.allowed) throw ApiError.fromRejections(availability.reasons);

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
    if (!decision.allowed) throw ApiError.fromRejections(decision.reasons);

    let cart = await findActiveCart(tx, userId);
    if (!cart) {
      cart = await tx.cart.create({
        data: { userId, restaurantId: dish.restaurantId },
        include: cartInclude,
      });
    }
    if (cart.restaurantId !== dish.restaurantId) {
      throw ApiError.conflict(
        API_ERROR_CODES.CART_RESTAURANT_MISMATCH,
        'Your active cart is from another restaurant. Clear it before ordering from this one.',
        { cartRestaurantId: cart.restaurantId, dishRestaurantId: dish.restaurantId },
      );
    }

    const existing = cart.items.find((item) => item.dishId === dishId);
    const nextQuantity = (existing?.quantity ?? 0) + quantity;
    if (nextQuantity > MAX_LINE_QUANTITY) {
      throw new ApiError(
        400,
        API_ERROR_CODES.QUANTITY_INVALID,
        `A single line can hold at most ${MAX_LINE_QUANTITY} units.`,
      );
    }

    const projected =
      projectedSubtotal(cart, dishId, nextQuantity) + (existing ? 0 : dish.price * quantity);
    assertWithinBudget(projected, profile.budgetRupees);

    await tx.cartItem.upsert({
      where: { cartId_dishId: { cartId: cart.id, dishId } },
      create: { cartId: cart.id, dishId, quantity },
      update: { quantity: nextQuantity },
    });

    return (await findActiveCart(tx, userId)) as CartWithItems;
  });
}

export async function updateCartItem(
  client: PrismaClient,
  userId: string,
  dishId: string,
  quantity: number,
): Promise<CartWithItems | null> {
  return client.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const cart = await findActiveCart(tx, userId);
    if (!cart) throw ApiError.notFound('Cart not found.', API_ERROR_CODES.CART_NOT_FOUND);
    ensureUsableCart(cart);

    const item = cart.items.find((candidate) => candidate.dishId === dishId);
    if (!item) throw ApiError.notFound('Item not in cart.', API_ERROR_CODES.DISH_NOT_FOUND);

    if (quantity === 0) {
      await tx.cartItem.delete({ where: { cartId_dishId: { cartId: cart.id, dishId } } });
    } else {
      // Re-evaluate: the profile may have changed since the item was added.
      const profile = await loadProfileContext(tx, userId);
      const decision = evaluateDishForProfile(
        {
          id: item.dish.id,
          name: item.dish.name,
          vegType: vegTypeFromStorage(item.dish.vegType),
          jainFriendly: item.dish.jainFriendly,
          allergens: item.dish.allergens,
        },
        profile,
      );
      if (!decision.allowed) throw ApiError.fromRejections(decision.reasons);
      assertWithinBudget(projectedSubtotal(cart, dishId, quantity), profile.budgetRupees);
      await tx.cartItem.update({
        where: { cartId_dishId: { cartId: cart.id, dishId } },
        data: { quantity },
      });
    }

    const remaining = await tx.cartItem.count({ where: { cartId: cart.id } });
    if (remaining === 0) return null;
    return findActiveCart(tx, userId);
  });
}

export async function removeCartItem(
  client: PrismaClient,
  userId: string,
  dishId: string,
): Promise<CartWithItems | null> {
  return updateCartItem(client, userId, dishId, 0);
}

export async function abandonActiveCart(client: PrismaClient, userId: string): Promise<boolean> {
  const result = await client.cart.updateMany({
    where: { userId, status: 'ACTIVE' },
    data: { status: 'ABANDONED' },
  });
  return result.count > 0;
}

/** Server-side cart evaluation used by the cart view, the confirmation and the order step. */
export async function evaluateCartForUser(db: Db, cart: CartWithItems, profile: ProfileLike) {
  return evaluateCart({
    restaurant: { id: cart.restaurantId, isOpen: cart.restaurant.isOpen },
    profile,
    lines: cart.items.map((item) => ({
      dish: {
        id: item.dish.id,
        name: item.dish.name,
        vegType: vegTypeFromStorage(item.dish.vegType),
        jainFriendly: item.dish.jainFriendly,
        allergens: item.dish.allergens,
        price: item.dish.price,
      },
      quantity: item.quantity,
    })),
  });
}

export { requireOwnedCart, ensureUsableCart, MAX_LINE_QUANTITY };
