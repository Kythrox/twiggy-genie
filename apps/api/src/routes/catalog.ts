import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import {
  dietFromStorage,
  evaluateDishForProfile,
  menuQuerySchema,
  restaurantQuerySchema,
  vegTypeFromStorage,
  type ProfileLike,
} from '@twiggy/shared';
import { requireAuth } from '../auth.ts';
import { API_ERROR_CODES, ApiError } from '../errors.ts';
import { toDish, toRestaurant } from '../serializers.ts';

export function registerCatalogRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  // Browsing is public. Closed restaurants stay visible; only ordering is blocked.
  app.get('/restaurants', async (request) => {
    const query = restaurantQuerySchema.parse(request.query);
    const where = {
      ...(query.city ? { city: query.city } : {}),
      ...(query.cuisine ? { cuisine: query.cuisine } : {}),
      ...(query.isOpen === undefined ? {} : { isOpen: query.isOpen }),
    };
    const [total, rows] = await Promise.all([
      prisma.restaurant.count({ where }),
      prisma.restaurant.findMany({
        where,
        orderBy: [{ city: 'asc' }, { id: 'asc' }],
        take: query.limit,
        skip: query.offset,
      }),
    ]);
    return { total, limit: query.limit, offset: query.offset, restaurants: rows.map(toRestaurant) };
  });

  app.get('/restaurants/:id', async (request) => {
    const { id } = request.params as { id: string };
    const restaurant = await prisma.restaurant.findUnique({
      where: { id },
      include: { _count: { select: { dishes: true } } },
    });
    if (!restaurant) throw ApiError.notFound('Restaurant not found.');
    const { _count, ...rest } = restaurant;
    return { restaurant: { ...toRestaurant(rest), dishCount: _count.dishes } };
  });

  app.get('/restaurants/:id/menu', async (request) => {
    const { id } = request.params as { id: string };
    const query = menuQuerySchema.parse(request.query);

    const restaurant = await prisma.restaurant.findUnique({ where: { id } });
    if (!restaurant) throw ApiError.notFound('Restaurant not found.');

    const dishes = await prisma.dish.findMany({
      where: { restaurantId: id },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });

    // Filters default to the signed-in user's stored profile; a query filter overrides it.
    let profile: ProfileLike | undefined;
    if (query.diet) {
      profile = { diet: query.diet, allergens: query.allergens ?? [] };
    } else if (request.auth) {
      const stored = await prisma.userProfile.findUnique({
        where: { userId: request.auth.userId },
      });
      if (stored) {
        profile = {
          diet: dietFromStorage(stored.diet),
          allergens: query.allergens ?? stored.allergens,
        };
      }
    }

    const evaluated = dishes.map((dish) => {
      const policy = profile
        ? evaluateDishForProfile(
            {
              id: dish.id,
              name: dish.name,
              vegType: vegTypeFromStorage(dish.vegType),
              jainFriendly: dish.jainFriendly,
              allergens: dish.allergens,
            },
            profile,
          )
        : null;
      return {
        ...toDish(dish),
        policy: policy
          ? {
              allowed: policy.allowed,
              rejectionCodes: policy.reasons.map((reason) => reason.code),
              warnings: policy.warnings,
            }
          : null,
      };
    });

    const visible =
      query.includeDisallowed || !profile
        ? evaluated
        : evaluated.filter((dish) => dish.policy?.allowed !== false);

    return {
      restaurant: toRestaurant(restaurant),
      filters: {
        diet: profile?.diet ?? null,
        allergens: profile?.allergens ?? [],
        includeDisallowed: Boolean(query.includeDisallowed),
      },
      total: visible.length,
      dishes: visible,
    };
  });

  app.get('/dishes/:id', async (request) => {
    const { id } = request.params as { id: string };
    const dish = await prisma.dish.findUnique({
      where: { id },
      include: { restaurant: { select: { id: true, name: true, isOpen: true } } },
    });
    if (!dish) throw ApiError.notFound('Dish not found.', API_ERROR_CODES.DISH_NOT_FOUND);
    return {
      dish: {
        ...toDish(dish),
        restaurant: {
          id: dish.restaurant.id,
          name: dish.restaurant.name,
          isOpen: dish.restaurant.isOpen,
        },
      },
    };
  });

  app.get('/me/profile-check', async (request) => {
    const auth = requireAuth(request);
    const profile = await prisma.userProfile.findUnique({ where: { userId: auth.userId } });
    return { hasProfile: Boolean(profile) };
  });
}
