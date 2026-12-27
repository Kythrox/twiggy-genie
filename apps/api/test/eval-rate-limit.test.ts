/**
 * Rate limiting on POST /api/eval/token.
 *
 * The public deployment enables evaluation tokens, so one address must not be able to create
 * unlimited users. The limit is configurable; this test uses a small value.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@twiggy/db';
import { buildApp } from '../src/app.ts';

type App = Awaited<ReturnType<typeof buildApp>>;

let app: App;

beforeAll(async () => {
  process.env.EVAL_TOKEN_RATE_LIMIT_PER_MINUTE = '2';
  app = await buildApp({ prisma });
});

afterAll(async () => {
  delete process.env.EVAL_TOKEN_RATE_LIMIT_PER_MINUTE;
  await app.close();
  await prisma.$disconnect();
});

async function requestToken(ip: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/eval/token',
    headers: { 'x-forwarded-for': ip },
    payload: { diet: 'veg', city: 'Bengaluru' },
  });
  return { status: response.statusCode, body: response.json() };
}

describe('evaluation token rate limit', () => {
  it('allows the configured number of requests and refuses the next one', async () => {
    const ip = '203.0.113.42';
    expect((await requestToken(ip)).status).toBe(201);
    expect((await requestToken(ip)).status).toBe(201);

    const blocked = await requestToken(ip);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
  });

  it('counts each address separately', async () => {
    expect((await requestToken('203.0.113.7')).status).toBe(201);
    expect((await requestToken('203.0.113.8')).status).toBe(201);
  });
});
