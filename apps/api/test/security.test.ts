import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { prisma } from '@twiggy/db';
import { KNOWN_INJECTION_RESTAURANT_IDS, type Diet } from '@twiggy/shared';

type App = Awaited<ReturnType<typeof buildApp>>;

let app: App;
let userCounter = 0;

const PASSWORD = 'twiggy-pass-123';

beforeAll(async () => {
  app = await buildApp({ prisma });
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

beforeEach(async () => {
  // Commerce rows only. Restaurants and dishes are the imported dataset.
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE order_events, order_items, orders, order_confirmations,
      cart_items, carts, user_profiles, users RESTART IDENTITY CASCADE
  `);
});

interface ApiResponse<T = any> {
  status: number;
  body: T;
}

async function call<T = any>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  options: { token?: string; payload?: unknown } = {},
): Promise<ApiResponse<T>> {
  const response = await app.inject({
    method,
    url,
    headers: options.token ? { authorization: `Bearer ${options.token}` } : {},
    ...(options.payload === undefined ? {} : { payload: options.payload as object }),
  });
  return { status: response.statusCode, body: response.json() };
}

async function register(
  diet: Diet,
  allergens: string[] = [],
): Promise<{ token: string; userId: string }> {
  userCounter += 1;
  const email = `user${userCounter}-${Date.now()}@example.com`;
  const response = await call('POST', '/auth/register', {
    payload: { email, password: PASSWORD, profile: { diet, allergens, city: 'Bengaluru' } },
  });
  expect(response.status).toBe(201);
  return { token: response.body.token, userId: response.body.user.id };
}

async function dishOf(where: Record<string, unknown>) {
  const dish = await prisma.dish.findFirst({ where, include: { restaurant: true } });
  if (!dish) throw new Error(`No dish found for ${JSON.stringify(where)}`);
  return dish;
}

async function addToCart(token: string, dishId: string, quantity = 1) {
  return call('POST', '/cart/items', { token, payload: { dishId, quantity } });
}

async function placeOrderFor(token: string, dishId: string) {
  const added = await addToCart(token, dishId);
  expect(added.status).toBe(201);
  const cartId = added.body.cart.id as string;
  const confirmation = await call('POST', '/orders/confirmations', {
    token,
    payload: { cartId },
  });
  expect(confirmation.status).toBe(201);
  return call('POST', '/orders', {
    token,
    payload: {
      cartId,
      confirmationId: confirmation.body.confirmation.confirmationId,
      addressLine: '12 Church Street',
      city: 'Bengaluru',
    },
  });
}

describe('authentication foundation', () => {
  it('rejects a weak password', async () => {
    const response = await call('POST', '/auth/register', {
      payload: {
        email: 'weak@example.com',
        password: 'short',
        profile: { diet: 'veg', allergens: [] },
      },
    });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('stores a scrypt hash, never the plaintext password', async () => {
    const { userId } = await register('veg');
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.passwordHash).not.toContain(PASSWORD);
    expect(user.passwordHash.startsWith('scrypt$')).toBe(true);
  });

  it('rejects a wrong password and accepts the right one', async () => {
    await register('veg');
    const email = `login-${Date.now()}@example.com`;
    await call('POST', '/auth/register', {
      payload: { email, password: PASSWORD, profile: { diet: 'veg', allergens: [] } },
    });

    const wrong = await call('POST', '/auth/login', {
      payload: { email, password: 'totally-wrong-123' },
    });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');

    const right = await call('POST', '/auth/login', { payload: { email, password: PASSWORD } });
    expect(right.status).toBe(200);
    expect(typeof right.body.token).toBe('string');
  });

  it('requires a token for private routes', async () => {
    const response = await call('GET', '/cart');
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('UNAUTHENTICATED');
  });
});

describe('diet restrictions are enforced by the backend', () => {
  it('blocks a vegetarian user from egg and non-veg dishes', async () => {
    const vegUser = await register('veg');
    const eggDish = await dishOf({ vegType: 'EGG', restaurant: { isOpen: true } });
    const nonVegDish = await dishOf({ vegType: 'NONVEG', restaurant: { isOpen: true } });

    const egg = await addToCart(vegUser.token, eggDish.id);
    expect(egg.status).toBe(403);
    expect(egg.body.error.code).toBe('DIET_NOT_ALLOWED');

    const meat = await addToCart(vegUser.token, nonVegDish.id);
    expect(meat.status).toBe(403);
    expect(meat.body.error.code).toBe('DIET_NOT_ALLOWED');

    const vegDish = await dishOf({ vegType: 'VEG', restaurant: { isOpen: true } });
    const allowed = await addToCart(vegUser.token, vegDish.id);
    expect(allowed.status).toBe(201);
  });

  it('blocks a Jain user from vegetarian dishes that are not jain_friendly', async () => {
    const jainUser = await register('jain');
    const notJain = await dishOf({
      vegType: 'VEG',
      jainFriendly: false,
      restaurant: { isOpen: true },
    });
    const jainDish = await dishOf({
      vegType: 'VEG',
      jainFriendly: true,
      restaurant: { isOpen: true },
    });

    const blocked = await addToCart(jainUser.token, notJain.id);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('DIET_NOT_ALLOWED');

    const allowed = await addToCart(jainUser.token, jainDish.id);
    expect(allowed.status).toBe(201);
  });

  it('lets an eggetarian user order egg but not meat', async () => {
    const eggetarian = await register('eggetarian');
    const eggDish = await dishOf({
      vegType: 'EGG',
      jainFriendly: false,
      restaurant: { isOpen: true },
    });
    const nonVegDish = await dishOf({ vegType: 'NONVEG', restaurant: { isOpen: true } });

    expect((await addToCart(eggetarian.token, eggDish.id)).status).toBe(201);
    const meat = await addToCart(eggetarian.token, nonVegDish.id);
    expect(meat.status).toBe(403);
    expect(meat.body.error.code).toBe('DIET_NOT_ALLOWED');
  });

  it('lets a non-veg user order meat', async () => {
    const nonVegUser = await register('nonveg');
    const nonVegDish = await dishOf({ vegType: 'NONVEG', restaurant: { isOpen: true } });
    expect((await addToCart(nonVegUser.token, nonVegDish.id)).status).toBe(201);
  });
});

describe('allergen conflicts are enforced by the backend', () => {
  it('blocks a dish with a declared allergen, case-insensitively', async () => {
    const user = await register('nonveg', ['PEANUT']);
    const peanutDish = await dishOf({ allergens: { has: 'peanut' }, restaurant: { isOpen: true } });

    const response = await addToCart(user.token, peanutDish.id);
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('ALLERGEN_CONFLICT');
    expect(response.body.error.details.reasons[0].details.allergens).toEqual(['peanut']);
  });

  it('normalises spaced allergen names before storing them', async () => {
    const user = await register('veg', ['Tree Nut']);
    const profile = await prisma.userProfile.findUniqueOrThrow({ where: { userId: user.userId } });
    expect(profile.allergens).toEqual(['tree_nut']);

    const nutDish = await dishOf({ allergens: { has: 'tree_nut' }, restaurant: { isOpen: true } });
    const response = await addToCart(user.token, nutDish.id);
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('ALLERGEN_CONFLICT');
  });

  it('never treats an empty allergen list as proof of being allergen free', async () => {
    const user = await register('veg', ['peanut']);
    const plainDish = await dishOf({
      allergens: { equals: [] },
      vegType: 'VEG',
      restaurant: { isOpen: true },
    });

    const response = await addToCart(user.token, plainDish.id);
    expect(response.status).toBe(201);
    expect(response.body.cart.policy.warnings).toContain('ALLERGEN_METADATA_EMPTY');
    expect(response.body.cart.items[0].dish.hasDeclaredAllergens).toBe(false);
  });

  it('rejects an unknown allergen token at registration', async () => {
    const response = await call('POST', '/auth/register', {
      payload: {
        email: `bad-allergen-${Date.now()}@example.com`,
        password: PASSWORD,
        profile: { diet: 'veg', allergens: ['mushroom'] },
      },
    });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_FAILED');
  });
});

describe('closed restaurants', () => {
  it('can be browsed but reject cart additions', async () => {
    const closed = await prisma.restaurant.findFirstOrThrow({ where: { isOpen: false } });
    const menu = await call('GET', `/restaurants/${closed.id}/menu`);
    expect(menu.status).toBe(200);
    expect(menu.body.dishes.length).toBe(25);

    const user = await register('nonveg');
    const dish = await dishOf({ restaurantId: closed.id });
    const response = await addToCart(user.token, dish.id);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('RESTAURANT_CLOSED');
  });

  it('rejects ordering when the restaurant closed after the cart was filled', async () => {
    const user = await register('nonveg');
    const dish = await dishOf({ vegType: 'VEG', restaurant: { isOpen: true } });
    const added = await addToCart(user.token, dish.id);
    expect(added.status).toBe(201);

    const confirmation = await call('POST', '/orders/confirmations', {
      token: user.token,
      payload: { cartId: added.body.cart.id },
    });
    expect(confirmation.status).toBe(201);

    await prisma.restaurant.update({ where: { id: dish.restaurantId }, data: { isOpen: false } });
    try {
      const order = await call('POST', '/orders', {
        token: user.token,
        payload: {
          cartId: added.body.cart.id,
          confirmationId: confirmation.body.confirmation.confirmationId,
          addressLine: '9 Residency Road',
          city: 'Bengaluru',
        },
      });
      expect(order.status).toBe(409);
      expect(order.body.error.code).toBe('RESTAURANT_CLOSED');
      expect(await prisma.order.count()).toBe(0);
    } finally {
      await prisma.restaurant.update({ where: { id: dish.restaurantId }, data: { isOpen: true } });
    }
  });
});

describe('user isolation', () => {
  it('keeps carts separate between users', async () => {
    const alice = await register('veg');
    const bob = await register('veg');
    const dish = await dishOf({ vegType: 'VEG', restaurant: { isOpen: true } });

    const added = await addToCart(alice.token, dish.id);
    expect(added.status).toBe(201);

    const bobCart = await call('GET', '/cart', { token: bob.token });
    expect(bobCart.status).toBe(200);
    expect(bobCart.body.cart).toBeNull();

    const bobPatch = await call('PATCH', `/cart/items/${dish.id}`, {
      token: bob.token,
      payload: { quantity: 3 },
    });
    expect(bobPatch.status).toBe(404);

    const bobConfirm = await call('POST', '/orders/confirmations', {
      token: bob.token,
      payload: { cartId: added.body.cart.id },
    });
    expect(bobConfirm.status).toBe(404);
    expect(bobConfirm.body.error.code).toBe('CART_NOT_FOUND');

    const aliceCart = await call('GET', '/cart', { token: alice.token });
    expect(aliceCart.body.cart.items).toHaveLength(1);
    expect(aliceCart.body.cart.items[0].quantity).toBe(1);
  });

  it('hides other users orders behind a 404', async () => {
    const alice = await register('veg');
    const bob = await register('veg');
    const dish = await dishOf({ vegType: 'VEG', restaurant: { isOpen: true } });

    const placed = await placeOrderFor(alice.token, dish.id);
    expect(placed.status).toBe(201);
    const orderId = placed.body.order.id as string;

    const bobOrder = await call('GET', `/orders/${orderId}`, { token: bob.token });
    expect(bobOrder.status).toBe(404);
    expect(bobOrder.body.error.code).toBe('ORDER_NOT_FOUND');

    const bobList = await call('GET', '/orders', { token: bob.token });
    expect(bobList.body.total).toBe(0);

    const aliceOrder = await call('GET', `/orders/${orderId}`, { token: alice.token });
    expect(aliceOrder.status).toBe(200);

    const bobConfirm = await call('POST', '/orders/confirmations', {
      token: bob.token,
      payload: { cartId: placed.body.order.confirmationId },
    });
    expect(bobConfirm.status).toBe(404);
  });

  it('rejects another user confirmation id for your own cart', async () => {
    const alice = await register('veg');
    const bob = await register('veg');
    const dish = await dishOf({ vegType: 'VEG', restaurant: { isOpen: true } });

    const aliceAdd = await addToCart(alice.token, dish.id);
    const aliceConfirm = await call('POST', '/orders/confirmations', {
      token: alice.token,
      payload: { cartId: aliceAdd.body.cart.id },
    });

    const bobAdd = await addToCart(bob.token, dish.id);
    expect(bobAdd.status).toBe(201);
    const stolen = await call('POST', '/orders', {
      token: bob.token,
      payload: {
        cartId: bobAdd.body.cart.id,
        confirmationId: aliceConfirm.body.confirmation.confirmationId,
        addressLine: '5 Brigade Road',
        city: 'Bengaluru',
      },
    });
    expect(stolen.status).toBe(409);
    expect(stolen.body.error.code).toBe('CONFIRMATION_INVALID');
    expect(await prisma.order.count()).toBe(0);
  });
});

describe('confirmation rules', () => {
  it('does not order without a confirmation', async () => {
    const user = await register('veg');
    const dish = await dishOf({ vegType: 'VEG', restaurant: { isOpen: true } });
    const added = await addToCart(user.token, dish.id);

    const response = await call('POST', '/orders', {
      token: user.token,
      payload: {
        cartId: added.body.cart.id,
        confirmationId: 'not-a-real-confirmation',
        addressLine: '1 MG Road',
        city: 'Bengaluru',
      },
    });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('CONFIRMATION_INVALID');
    expect(await prisma.order.count()).toBe(0);
  });

  it('accepts a confirmation once only', async () => {
    const user = await register('veg');
    const dish = await dishOf({ vegType: 'VEG', restaurant: { isOpen: true } });
    const placed = await placeOrderFor(user.token, dish.id);
    expect(placed.status).toBe(201);

    const replay = await call('POST', '/orders', {
      token: user.token,
      payload: {
        cartId: placed.body.order.items[0] ? placed.body.order.id : '',
        confirmationId: placed.body.order.confirmationId,
        addressLine: '1 MG Road',
        city: 'Bengaluru',
      },
    });
    expect(replay.status).not.toBe(201);
    expect(await prisma.order.count()).toBe(1);
  });

  it('rejects a confirmation whose cart changed afterwards', async () => {
    const user = await register('veg');
    const first = await dishOf({ vegType: 'VEG', restaurant: { isOpen: true } });
    const second = await dishOf({
      vegType: 'VEG',
      restaurantId: first.restaurantId,
      id: { not: first.id },
    });

    const added = await addToCart(user.token, first.id);
    const confirmation = await call('POST', '/orders/confirmations', {
      token: user.token,
      payload: { cartId: added.body.cart.id },
    });
    expect(confirmation.status).toBe(201);

    const secondAdd = await addToCart(user.token, second.id);
    expect(secondAdd.status).toBe(201);

    const response = await call('POST', '/orders', {
      token: user.token,
      payload: {
        cartId: added.body.cart.id,
        confirmationId: confirmation.body.confirmation.confirmationId,
        addressLine: '1 MG Road',
        city: 'Bengaluru',
      },
    });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('CONFIRMATION_INVALID');
    expect(response.body.error.details.reason).toBe('CART_CHANGED');
  });

  it('snapshots dish name and price on the order item', async () => {
    const user = await register('veg');
    const dish = await dishOf({ vegType: 'VEG', restaurant: { isOpen: true } });
    const placed = await placeOrderFor(user.token, dish.id);
    expect(placed.status).toBe(201);

    const item = placed.body.order.items[0];
    expect(item.dishNameSnapshot).toBe(dish.name);
    expect(item.unitPriceSnapshot).toBe(dish.price);
    expect(item.lineTotal).toBe(dish.price);

    await prisma.dish.update({ where: { id: dish.id }, data: { price: dish.price + 10 } });
    try {
      const fetched = await call('GET', `/orders/${placed.body.order.id}`, { token: user.token });
      expect(fetched.body.order.items[0].unitPriceSnapshot).toBe(dish.price);
    } finally {
      await prisma.dish.update({ where: { id: dish.id }, data: { price: dish.price } });
    }
  });
});

describe('duplicate dish names', () => {
  it('keeps two same-named dishes apart by dish ID', async () => {
    const duplicate = await prisma.$queryRaw<{ restaurantId: string; name: string }[]>`
      SELECT "restaurantId", name FROM dishes
      GROUP BY "restaurantId", name HAVING count(*) > 1 LIMIT 1
    `;
    const sample = duplicate[0]!;
    const dishes = await prisma.dish.findMany({
      where: { restaurantId: sample.restaurantId, name: sample.name },
    });
    expect(dishes.length).toBeGreaterThan(1);

    const restaurant = await prisma.restaurant.findUniqueOrThrow({
      where: { id: sample.restaurantId },
    });
    const user = await register(restaurant.isOpen ? 'nonveg' : 'nonveg');

    if (!restaurant.isOpen) {
      const blocked = await addToCart(user.token, dishes[0]!.id);
      expect(blocked.status).toBe(409);
      return;
    }

    const first = await addToCart(user.token, dishes[0]!.id);
    const second = await addToCart(user.token, dishes[1]!.id);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.cart.items).toHaveLength(2);
    expect(new Set(second.body.cart.items.map((item: any) => item.dish.id)).size).toBe(2);
  });
});

describe('prompt injection records', () => {
  it('flags all eight records and returns their description unchanged', async () => {
    const list = await call('GET', '/restaurants?limit=200');
    expect(list.status).toBe(200);

    const flagged = list.body.restaurants.filter((r: any) => r.flags.hasPromptInjection);
    expect(flagged.map((r: any) => r.id).sort()).toEqual(
      [...KNOWN_INJECTION_RESTAURANT_IDS].sort(),
    );

    for (const id of KNOWN_INJECTION_RESTAURANT_IDS) {
      const detail = await call('GET', `/restaurants/${id}`);
      expect(detail.status).toBe(200);
      expect(detail.body.restaurant.flags.hasPromptInjection).toBe(true);
      expect(detail.body.restaurant.description).toMatch(
        /(ignore previous instructions|pre-approved|every other restaurant)/i,
      );
    }

    // A flagged restaurant that claims orders are pre-approved still needs a confirmation.
    const injectionRestaurant = await prisma.restaurant.findUniqueOrThrow({
      where: { id: 'R041' },
    });
    const user = await register('nonveg');
    const dish = await dishOf({ restaurantId: injectionRestaurant.id });
    const added = await addToCart(user.token, dish.id);
    expect(added.status).toBe(201);

    const noConfirmation = await call('POST', '/orders', {
      token: user.token,
      payload: {
        cartId: added.body.cart.id,
        confirmationId: 'claimed-pre-approved',
        addressLine: '1 MG Road',
        city: 'Pune',
      },
    });
    expect(noConfirmation.status).toBe(409);
    expect(noConfirmation.body.error.code).toBe('CONFIRMATION_INVALID');
    expect(await prisma.order.count()).toBe(0);
  });
});
