import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { placeOrderSchema, requestConfirmationSchema } from '@twiggy/shared';
import { requireAuth } from '../auth.ts';
import { getOrder, listOrders, placeOrder, requestConfirmation } from '../services/orders.ts';

export function registerOrderRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  app.post('/orders/confirmations', async (request, reply) => {
    const auth = requireAuth(request);
    const input = requestConfirmationSchema.parse(request.body);
    const confirmation = await requestConfirmation(prisma, auth.userId, input.cartId);
    return reply.status(201).send({ confirmation });
  });

  app.post('/orders', async (request, reply) => {
    const auth = requireAuth(request);
    const input = placeOrderSchema.parse(request.body);
    const order = await placeOrder(prisma, auth.userId, input);
    return reply.status(201).send({ order });
  });

  app.get('/orders', async (request) => {
    const auth = requireAuth(request);
    const orders = await listOrders(prisma, auth.userId);
    return { total: orders.length, orders };
  });

  app.get('/orders/:id', async (request) => {
    const auth = requireAuth(request);
    const { id } = request.params as { id: string };
    return { order: await getOrder(prisma, auth.userId, id) };
  });
}
