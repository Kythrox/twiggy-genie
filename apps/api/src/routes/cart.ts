import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { addCartItemSchema, updateCartItemSchema } from '@twiggy/shared';
import { serializeCart } from '@twiggy/commerce';
import { requireAuth } from '../auth.ts';
import { ApiError } from '../errors.ts';
import {
  abandonActiveCart,
  addCartItem,
  findActiveCart,
  removeCartItem,
  updateCartItem,
} from '../services/carts.ts';

export function registerCartRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  app.get('/cart', async (request) => {
    const auth = requireAuth(request);
    const cart = await findActiveCart(prisma, auth.userId);
    if (!cart) return { cart: null };
    return { cart: await serializeCart(prisma, auth.userId, cart) };
  });

  app.post('/cart/items', async (request, reply) => {
    const auth = requireAuth(request);
    const input = addCartItemSchema.parse(request.body);
    const cart = await addCartItem(prisma, auth.userId, input.dishId, input.quantity);
    return reply.status(201).send({ cart: await serializeCart(prisma, auth.userId, cart) });
  });

  app.patch('/cart/items/:dishId', async (request) => {
    const auth = requireAuth(request);
    const { dishId } = request.params as { dishId: string };
    const input = updateCartItemSchema.parse(request.body);
    const cart = await updateCartItem(prisma, auth.userId, dishId, input.quantity);
    if (!cart) return { cart: null };
    return { cart: await serializeCart(prisma, auth.userId, cart) };
  });

  app.delete('/cart/items/:dishId', async (request) => {
    const auth = requireAuth(request);
    const { dishId } = request.params as { dishId: string };
    const cart = await removeCartItem(prisma, auth.userId, dishId);
    if (!cart) return { cart: null };
    return { cart: await serializeCart(prisma, auth.userId, cart) };
  });

  app.delete('/cart', async (request) => {
    const auth = requireAuth(request);
    const cleared = await abandonActiveCart(prisma, auth.userId);
    if (!cleared) throw ApiError.notFound('Cart not found.', 'CART_NOT_FOUND');
    return { cleared: true };
  });
}
