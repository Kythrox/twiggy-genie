import { PrismaClient } from '@prisma/client';

/**
 * One Prisma client per process. `tsx watch` and Vitest reload modules, so the instance is
 * cached on `globalThis` to avoid connection pool leaks.
 */
const globalForPrisma = globalThis as unknown as { __twiggyPrisma?: PrismaClient };

export const prisma: PrismaClient = globalForPrisma.__twiggyPrisma ?? new PrismaClient();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.__twiggyPrisma = prisma;
}

export type { PrismaClient };
export * from '@prisma/client';
