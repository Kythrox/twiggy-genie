/**
 * Fresh evaluation users.
 *
 * `POST /api/eval/token` creates a brand-new user and profile for every call, so evaluation
 * runs never share a cart, an order or an allergen profile. The caller never chooses the email,
 * the password or the user id.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { CITY_CENTERS, DIET_TO_STORAGE, type Diet } from '@twiggy/shared';
import { env } from './env.ts';
import { hashPassword } from './passwords.ts';
import { signAccessToken } from './tokens.ts';

export interface EvalUserInput {
  diet: Diet;
  allergens: string[];
  city: string;
  budget?: number;
}

/**
 * A default street address per city, so an evaluation user can place an order over MCP
 * straight after `POST /api/eval/token` with no extra profile step.
 */
const DEFAULT_ADDRESS_BY_CITY: Record<string, string> = {
  Bengaluru: '12 Residency Road',
  Mumbai: '4 Marine Drive',
  Delhi: '8 Connaught Place',
  Hyderabad: '3 Banjara Hills Road',
  Pune: '5 Aundh Road',
  Chennai: '7 Anna Salai',
};

const DEFAULT_ADDRESS = '1 City Centre Road';

export function defaultEvalAddress(city: string): string {
  return DEFAULT_ADDRESS_BY_CITY[city] ?? DEFAULT_ADDRESS;
}

export interface EvalUserResult {
  userId: string;
  email: string;
  token: string;
  tokenType: 'Bearer';
  expiresInSeconds: number;
  profile: {
    diet: Diet;
    allergens: string[];
    addressLine: string;
    city: string;
    lat: number | null;
    lng: number | null;
    budgetRupees: number | null;
  };
}

export async function createEvalUser(
  client: PrismaClient,
  input: EvalUserInput,
): Promise<EvalUserResult> {
  const email = `eval-${randomUUID()}@eval.twiggy.local`;
  const password = `eval-${randomBytes(18).toString('base64url')}`;
  const passwordHash = await hashPassword(password);
  const centre = CITY_CENTERS[input.city] ?? null;
  const addressLine = defaultEvalAddress(input.city);

  const user = await client.user.create({
    data: {
      email,
      passwordHash,
      displayName: 'Evaluation user',
      profile: {
        create: {
          diet: DIET_TO_STORAGE[input.diet] as 'VEG',
          allergens: input.allergens,
          addressLine,
          city: input.city,
          // The profile gets the city centre so distance and ETA calculations always work.
          lat: centre?.lat ?? null,
          lng: centre?.lng ?? null,
          budgetRupees: input.budget ?? null,
        },
      },
    },
    include: { profile: true },
  });

  const token = await signAccessToken({ userId: user.id, email: user.email });

  return {
    userId: user.id,
    email: user.email,
    token,
    tokenType: 'Bearer',
    expiresInSeconds: env.jwtTtlSeconds,
    profile: {
      diet: input.diet,
      allergens: user.profile?.allergens ?? [],
      addressLine,
      city: input.city,
      lat: centre?.lat ?? null,
      lng: centre?.lng ?? null,
      budgetRupees: input.budget ?? null,
    },
  };
}
