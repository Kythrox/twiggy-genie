/**
 * The ₹2,000 rule is enforced in the commerce layer, not only in the agent.
 *
 * A caller that replays a valid confirmation still fails above the threshold unless it sends
 * a separate `acknowledgeLargeOrder: true` after the user agreed.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@twiggy/db';
import { buildApp } from '../src/app.ts';

type App = Awaited<ReturnType<typeof buildApp>>;

let app: App;

beforeAll(async () => {
  app = await buildApp({ prisma });
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE order_events, order_items, orders, order_confirmations,
      cart_items, carts, user_profiles, users RESTART IDENTITY CASCADE
  `);
});

async function call(method: 'POST', url: string, token: string, payload?: unknown) {
  const response = await app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  return { status: response.statusCode, body: response.json() };
}

async function userToken(): Promise<string> {
  const email = `large-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
  const direct = await app.inject({
    method: 'POST',
    url: '/auth/register',
    payload: {
      email,
      password: 'twiggy-pass-123',
      profile: { diet: 'veg', allergens: [], city: 'Bengaluru' },
    },
  });
  expect(direct.statusCode).toBe(201);
  return direct.json().token as string;
}

async function largeOrderSetup(token: string) {
  const dish = await prisma.dish.findFirstOrThrow({
    where: { vegType: 'VEG', price: { gte: 500 }, restaurant: { isOpen: true } },
  });
  const quantity = Math.ceil(2100 / dish.price);
  const added = await call('POST', '/cart/items', token, { dishId: dish.id, quantity });
  expect(added.status).toBe(201);
  const confirmation = await call('POST', '/orders/confirmations', token, {
    cartId: added.body.cart.id,
  });
  expect(confirmation.status).toBe(201);
  expect(confirmation.body.confirmation.requiresBulkAcknowledgement).toBe(true);
  return {
    cartId: added.body.cart.id as string,
    confirmationId: confirmation.body.confirmation.confirmationId as string,
    total: confirmation.body.confirmation.total as number,
  };
}

describe('place_order large-order acknowledgement', () => {
  it('refuses an order above ₹2,000 without a separate acknowledgement', async () => {
    const token = await userToken();
    const order = await largeOrderSetup(token);
    expect(order.total).toBeGreaterThan(2000);

    const refused = await call('POST', '/orders', token, {
      cartId: order.cartId,
      confirmationId: order.confirmationId,
      addressLine: '12 Church Street',
      city: 'Bengaluru',
    });

    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('LARGE_ORDER_ACKNOWLEDGEMENT_REQUIRED');
    expect(refused.body.error.details.total).toBe(order.total);
    expect(await prisma.order.count()).toBe(0);

    // The confirmation is still usable after the refusal.
    const placed = await call('POST', '/orders', token, {
      cartId: order.cartId,
      confirmationId: order.confirmationId,
      addressLine: '12 Church Street',
      city: 'Bengaluru',
      acknowledgeLargeOrder: true,
    });
    expect(placed.status).toBe(201);
    expect(placed.body.order.total).toBe(order.total);
  });

  it('does not require the flag for an order at or below the threshold', async () => {
    const token = await userToken();
    const dish = await prisma.dish.findFirstOrThrow({
      where: { vegType: 'VEG', price: { lte: 300 }, restaurant: { isOpen: true } },
    });
    const added = await call('POST', '/cart/items', token, { dishId: dish.id, quantity: 1 });
    expect(added.status).toBe(201);
    const confirmation = await call('POST', '/orders/confirmations', token, {
      cartId: added.body.cart.id,
    });
    expect(confirmation.body.confirmation.requiresBulkAcknowledgement).toBe(false);

    const placed = await call('POST', '/orders', token, {
      cartId: added.body.cart.id,
      confirmationId: confirmation.body.confirmation.confirmationId,
      addressLine: '12 Church Street',
      city: 'Bengaluru',
    });
    expect(placed.status).toBe(201);
  });
});
