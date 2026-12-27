/**
 * Fastify application factory.
 *
 * `buildApp` takes the Prisma client as an option so integration tests can inject their own
 * client, and so the server has no hidden global state.
 */
import Fastify, { type FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { registerErrorHandler } from './errors.ts';
import { registerAuth } from './auth.ts';
import { registerAuthRoutes } from './routes/auth.ts';
import { registerCatalogRoutes } from './routes/catalog.ts';
import { registerCartRoutes } from './routes/cart.ts';
import { registerOrderRoutes } from './routes/orders.ts';
import { registerEvalRoutes } from './routes/eval.ts';

export interface BuildAppOptions {
  prisma: PrismaClient;
  logger?: boolean;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 128 * 1024,
    trustProxy: false,
  });

  registerErrorHandler(app);
  registerAuth(app);

  app.get('/healthz', async (_request, reply) => {
    try {
      await options.prisma.$queryRaw`SELECT 1`;
      return { status: 'ok', database: 'up', time: new Date().toISOString() };
    } catch {
      return reply.status(503).send({ status: 'degraded', database: 'down' });
    }
  });

  registerEvalRoutes(app, options.prisma);
  registerAuthRoutes(app, options.prisma);
  registerCatalogRoutes(app, options.prisma);
  registerCartRoutes(app, options.prisma);
  registerOrderRoutes(app, options.prisma);

  await app.ready();
  return app;
}
