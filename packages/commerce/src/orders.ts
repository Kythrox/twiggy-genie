/**
 * Order service.
 *
 * Ordering is a two-step, server-enforced flow:
 *   1. requestConfirmation — creates a short-lived confirmation bound to the exact cart
 *      contents the user is looking at (a SHA-256 fingerprint of dishId:quantity pairs) and to
 *      the cart version the user saw.
 *   2. placeOrder — accepts an order only if that confirmation exists, belongs to the same
 *      user, points at the same cart, has not expired or been used, and still matches the cart
 *      and the stored prices.
 *
 * Nothing in a restaurant description, menu text or tool argument can replace this check.
 * Order items keep a name and price snapshot so later menu edits never rewrite history.
 */
import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { customerCoordinates, estimateEta } from '@twiggy/shared';
import { env } from './env.ts';
import { API_ERROR_CODES, ApiError } from './errors.ts';
import {
  ensureUsableCart,
  evaluateCartForUser,
  loadProfileContext,
  requireOwnedCart,
  type CartWithItems,
} from './carts.ts';

type Db = PrismaClient | Prisma.TransactionClient;

export const orderInclude = {
  restaurant: { select: { id: true, name: true, city: true, isOpen: true } },
  items: { orderBy: { dishNameSnapshot: 'asc' } },
  events: { orderBy: { createdAt: 'asc' } },
} satisfies Prisma.OrderInclude;

export function cartFingerprint(items: readonly { dishId: string; quantity: number }[]): string {
  const canonical = [...items]
    .map((item) => `${item.dishId}:${item.quantity}`)
    .sort()
    .join('|');
  return createHash('sha256').update(canonical).digest('hex');
}

/** SHA-256 over what the user saw: cart contents plus the unit price of every line. */
export function cartVersion(items: readonly { dishId: string; quantity: number }[]): string {
  return createHash('sha256').update(cartFingerprint(items)).digest('hex').slice(0, 16);
}

export function priceFingerprint(
  items: readonly { dishId: string; quantity: number; price: number }[],
): string {
  const canonical = [...items]
    .map((item) => `${item.dishId}:${item.quantity}:${item.price}`)
    .sort()
    .join('|');
  return createHash('sha256').update(canonical).digest('hex');
}

/** Whole-cart ETA: the slowest dish is the preparation time; travel is added once. */
export function cartEta(
  cart: CartWithItems,
  customer: { lat: number | null; lng: number | null; city: string | null },
) {
  const prepMinutes = cart.items.reduce(
    (slowest, item) => Math.max(slowest, item.dish.prepMinutes),
    0,
  );
  return estimateEta({
    restaurant: { lat: cart.restaurant.lat, lng: cart.restaurant.lng },
    customer: customerCoordinates(customer),
    prepMinutes,
  });
}

export interface ConfirmationResult {
  confirmationId: string;
  cartId: string;
  cartVersion: string;
  cartFingerprint: string;
  priceFingerprint: string;
  subtotal: number;
  total: number;
  expiresAt: string;
  requiresBulkAcknowledgement: boolean;
  warnings: string[];
  eta: ReturnType<typeof cartEta>;
}

export async function requestConfirmation(
  client: PrismaClient,
  userId: string,
  cartId: string,
): Promise<ConfirmationResult> {
  return client.$transaction(async (tx) => {
    const cart = ensureUsableCart(await requireOwnedCart(tx, userId, cartId));
    const profile = await loadProfileContext(tx, userId);
    const evaluation = await evaluateCartForUser(tx, cart, profile);
    if (!evaluation.allowed) throw ApiError.fromRejections(evaluation.reasons);

    const fingerprint = cartFingerprint(cart.items);
    const prices = priceFingerprint(
      cart.items.map((item) => ({
        dishId: item.dishId,
        quantity: item.quantity,
        price: item.dish.price,
      })),
    );
    const version = cartVersion(cart.items);
    const eta = cartEta(cart, profile);
    const expiresAt = new Date(Date.now() + env.confirmationTtlSeconds * 1000);
    const confirmation = await tx.orderConfirmation.create({
      data: {
        userId,
        cartId,
        cartFingerprint: fingerprint,
        priceFingerprint: prices,
        cartVersion: version,
        etaMinutes: eta?.totalMinutes ?? null,
        expiresAt,
      },
    });

    return {
      confirmationId: confirmation.id,
      cartId,
      cartVersion: version,
      cartFingerprint: fingerprint,
      priceFingerprint: prices,
      subtotal: evaluation.subtotal,
      total: evaluation.subtotal,
      expiresAt: expiresAt.toISOString(),
      requiresBulkAcknowledgement: evaluation.subtotal > env.bulkOrderThresholdRupees,
      warnings: evaluation.warnings,
      eta,
    };
  });
}

export interface PlaceOrderInput {
  cartId: string;
  confirmationId: string;
  addressLine: string;
  city: string;
  /** Set only after the user explicitly agreed to an order above the bulk threshold. */
  acknowledgeLargeOrder?: boolean;
}

export async function placeOrder(client: PrismaClient, userId: string, input: PlaceOrderInput) {
  return client.$transaction(async (tx) => {
    const cart: CartWithItems = ensureUsableCart(await requireOwnedCart(tx, userId, input.cartId));
    const profile = await loadProfileContext(tx, userId);

    const confirmation = await tx.orderConfirmation.findUnique({
      where: { id: input.confirmationId },
    });
    const invalid = (reason: string) =>
      ApiError.conflict(API_ERROR_CODES.CONFIRMATION_INVALID, 'Order confirmation is not valid.', {
        reason,
      });

    if (!confirmation) throw invalid('NOT_FOUND');
    if (confirmation.userId !== userId) throw invalid('WRONG_USER');
    if (confirmation.cartId !== cart.id) throw invalid('WRONG_CART');
    if (confirmation.consumedAt) throw invalid('ALREADY_USED');
    if (confirmation.expiresAt.getTime() <= Date.now()) throw invalid('EXPIRED');

    const fingerprint = cartFingerprint(cart.items);
    const prices = priceFingerprint(
      cart.items.map((item) => ({
        dishId: item.dishId,
        quantity: item.quantity,
        price: item.dish.price,
      })),
    );
    // Distinguish "items changed" from "price changed" so the client can explain it.
    if (confirmation.cartFingerprint !== fingerprint) throw invalid('CART_CHANGED');
    if (confirmation.priceFingerprint && confirmation.priceFingerprint !== prices) {
      throw invalid('PRICE_CHANGED');
    }
    if (confirmation.cartVersion && confirmation.cartVersion !== cartVersion(cart.items)) {
      throw invalid('CART_CHANGED');
    }

    // Re-check availability and policy inside the order transaction. A cart can sit for a
    // while, the restaurant can close, or the profile can change.
    const evaluation = await evaluateCartForUser(tx, cart, profile);
    if (!evaluation.allowed) throw ApiError.fromRejections(evaluation.reasons);

    // The large-order rule is enforced here, not only in the agent or the UI. A confirmation
    // is not enough: the caller must send a separate acknowledgement after the user agrees.
    if (evaluation.subtotal > env.bulkOrderThresholdRupees && !input.acknowledgeLargeOrder) {
      throw ApiError.conflict(
        API_ERROR_CODES.LARGE_ORDER_ACKNOWLEDGEMENT_REQUIRED,
        `This order is ₹${evaluation.subtotal}, above the ₹${env.bulkOrderThresholdRupees} limit. Ask the user to acknowledge the large order, then send acknowledgeLargeOrder=true.`,
        { total: evaluation.subtotal, threshold: env.bulkOrderThresholdRupees },
      );
    }

    const eta = cartEta(cart, profile);
    const placedAt = new Date();
    const estimatedDeliveryAt = eta
      ? new Date(placedAt.getTime() + eta.totalMinutes * 60 * 1000)
      : null;

    const order = await tx.order.create({
      data: {
        userId,
        restaurantId: cart.restaurantId,
        subtotal: evaluation.subtotal,
        total: evaluation.subtotal,
        addressLine: input.addressLine,
        city: input.city,
        confirmationId: confirmation.id,
        etaMinutes: eta?.totalMinutes ?? null,
        distanceKm: eta?.roadKm ?? null,
        estimatedDeliveryAt,
        items: {
          create: cart.items.map((item) => ({
            dishId: item.dishId,
            dishNameSnapshot: item.dish.name,
            unitPriceSnapshot: item.dish.price,
            quantity: item.quantity,
            lineTotal: item.dish.price * item.quantity,
          })),
        },
        events: {
          create: [
            {
              type: 'ORDER_PLACED',
              payload: {
                subtotal: evaluation.subtotal,
                lines: cart.items.length,
                policyWarnings: evaluation.warnings,
                confirmationId: confirmation.id,
                etaMinutes: eta?.totalMinutes ?? null,
              },
            },
          ],
        },
      },
      include: orderInclude,
    });

    await tx.cart.update({ where: { id: cart.id }, data: { status: 'CONVERTED' } });
    await tx.orderConfirmation.update({
      where: { id: confirmation.id },
      data: { consumedAt: new Date() },
    });

    return order;
  });
}

export async function listOrders(client: Db, userId: string) {
  return client.order.findMany({
    where: { userId },
    include: orderInclude,
    orderBy: { placedAt: 'desc' },
  });
}

export async function getOrder(client: Db, userId: string, orderId: string) {
  const order = await client.order.findFirst({
    where: { id: orderId, userId },
    include: orderInclude,
  });
  // Foreign orders return the same 404 as missing orders.
  if (!order) throw ApiError.notFound('Order not found.', API_ERROR_CODES.ORDER_NOT_FOUND);
  return order;
}
