/**
 * Integration tests for POST /api/eval/token.
 *
 * The endpoint must give every caller a fresh user and a token that the MCP server accepts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@twiggy/db';
import { verifyAccessToken } from '@twiggy/commerce';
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

async function requestToken(payload: unknown) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/eval/token',
    payload: payload as object,
  });
  return { status: response.statusCode, body: response.json() };
}

describe('POST /api/eval/token', () => {
  it('creates a fresh user and profile for every request', async () => {
    const first = await requestToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 600,
    });
    const second = await requestToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 600,
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.user.id).not.toBe(second.body.user.id);
    expect(first.body.user.email).not.toBe(second.body.user.email);
    expect(first.body.token).not.toBe(second.body.token);
    expect(first.body.tokenType).toBe('Bearer');

    const stored = await prisma.userProfile.findUnique({
      where: { userId: first.body.user.id },
    });
    expect(stored?.diet).toBe('VEG');
    expect(stored?.allergens).toEqual(['peanut']);
    expect(stored?.city).toBe('Bengaluru');
    // A default address in the profile city, so MCP place_order works with no extra step.
    expect(stored?.addressLine).toBe('12 Residency Road');
    expect(first.body.user.profile.addressLine).toBe('12 Residency Road');
    expect(stored?.budgetRupees).toBe(600);
    // City centre coordinates are filled in so ETA calculations always work.
    expect(stored?.lat).toBeTypeOf('number');
    expect(stored?.lng).toBeTypeOf('number');
  });

  it('returns a bearer token that authenticates against /me', async () => {
    const created = await requestToken({
      diet: 'jain',
      allergens: [],
      city: 'Pune',
    });
    expect(created.status).toBe(201);

    const claims = await verifyAccessToken(created.body.token as string);
    expect(claims.userId).toBe(created.body.user.id);

    const me = await app.inject({
      method: 'GET',
      url: '/me',
      headers: { authorization: `Bearer ${created.body.token}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.id).toBe(created.body.user.id);
    expect(me.json().user.profile.diet).toBe('jain');
    expect(me.json().user.profile.city).toBe('Pune');
  });

  it.each(['veg', 'jain', 'eggetarian', 'nonveg'] as const)(
    'supports the %s diet',
    async (diet) => {
      const created = await requestToken({ diet, city: 'Mumbai' });
      expect(created.status).toBe(201);
      expect(created.body.user.profile.diet).toBe(diet);

      const profile = await prisma.userProfile.findUnique({
        where: { userId: created.body.user.id },
      });
      expect(profile?.diet).toBe(diet.toUpperCase());
    },
  );

  it('rejects an unknown allergen instead of silently ignoring it', async () => {
    const created = await requestToken({
      diet: 'veg',
      allergens: ['kiwi'],
      city: 'Delhi',
    });
    expect(created.status).toBe(400);
    expect(created.body.error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(created.body.error.details)).toContain('kiwi');
  });

  it('rejects an unknown diet', async () => {
    const created = await requestToken({ diet: 'pescatarian', city: 'Delhi' });
    expect(created.status).toBe(400);
    expect(created.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('never accepts a user id from the caller', async () => {
    const created = await requestToken({
      diet: 'veg',
      city: 'Chennai',
      userId: 'attacker-chosen-id',
    });
    expect(created.status).toBe(201);
    expect(created.body.user.id).not.toBe('attacker-chosen-id');
  });
});
