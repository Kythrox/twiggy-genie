import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { DIET_TO_STORAGE, loginSchema, registerSchema, updateProfileSchema } from '@twiggy/shared';
import { hashPassword, requireAuth, signAccessToken, verifyPassword } from '../auth.ts';
import { API_ERROR_CODES, ApiError } from '../errors.ts';
import { toProfile } from '../serializers.ts';

export function registerAuthRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  app.post('/auth/register', async (request, reply) => {
    const input = registerSchema.parse(request.body);

    const existing = await prisma.user.findUnique({ where: { email: input.email } });
    if (existing) {
      throw new ApiError(409, API_ERROR_CODES.EMAIL_IN_USE, 'That email is already registered.');
    }

    const passwordHash = await hashPassword(input.password);
    const user = await prisma.user.create({
      data: {
        email: input.email,
        passwordHash,
        displayName: input.displayName ?? null,
        profile: {
          create: {
            diet: DIET_TO_STORAGE[input.profile.diet] as 'VEG',
            allergens: input.profile.allergens,
            addressLine: input.profile.addressLine ?? null,
            city: input.profile.city ?? null,
            lat: input.profile.lat ?? null,
            lng: input.profile.lng ?? null,
            budgetRupees: input.profile.budget ?? null,
          },
        },
      },
      include: { profile: true },
    });

    const token = await signAccessToken({ userId: user.id, email: user.email });
    return reply.status(201).send({
      token,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        profile: user.profile ? toProfile(user.profile) : null,
      },
    });
  });

  app.post('/auth/login', async (request) => {
    const input = loginSchema.parse(request.body);
    const user = await prisma.user.findUnique({
      where: { email: input.email },
      include: { profile: true },
    });

    // Verify against a dummy hash when the user is missing so timing does not reveal accounts.
    const storedHash =
      user?.passwordHash ??
      'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const valid = await verifyPassword(input.password, storedHash);
    if (!user || !valid) {
      throw new ApiError(
        401,
        API_ERROR_CODES.INVALID_CREDENTIALS,
        'Email or password is incorrect.',
      );
    }

    const token = await signAccessToken({ userId: user.id, email: user.email });
    return {
      token,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        profile: user.profile ? toProfile(user.profile) : null,
      },
    };
  });

  app.get('/me', async (request) => {
    const auth = requireAuth(request);
    const user = await prisma.user.findUnique({
      where: { id: auth.userId },
      include: { profile: true },
    });
    if (!user) throw ApiError.unauthorized();
    return {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        profile: user.profile ? toProfile(user.profile) : null,
      },
    };
  });

  app.patch('/me/profile', async (request) => {
    const auth = requireAuth(request);
    const input = updateProfileSchema.parse(request.body);

    const data = {
      ...(input.diet ? { diet: DIET_TO_STORAGE[input.diet] as 'VEG' } : {}),
      ...(input.allergens ? { allergens: input.allergens } : {}),
      ...(input.addressLine !== undefined ? { addressLine: input.addressLine } : {}),
      ...(input.city !== undefined ? { city: input.city } : {}),
      ...(input.lat !== undefined ? { lat: input.lat } : {}),
      ...(input.lng !== undefined ? { lng: input.lng } : {}),
      ...(input.budget !== undefined ? { budgetRupees: input.budget } : {}),
    };

    const profile = await prisma.userProfile.upsert({
      where: { userId: auth.userId },
      create: {
        userId: auth.userId,
        diet: (data.diet ?? 'NONVEG') as 'NONVEG',
        allergens: data.allergens ?? [],
        addressLine: data.addressLine ?? null,
        city: data.city ?? null,
        lat: data.lat ?? null,
        lng: data.lng ?? null,
        budgetRupees: data.budgetRupees ?? null,
      },
      update: data,
    });

    return { profile: toProfile(profile) };
  });
}
