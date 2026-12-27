/**
 * Vitest global setup for the integration tests.
 *
 * Requires a running PostgreSQL (npm run db:start). It applies migrations, imports the dataset
 * (idempotent) and clears user-owned tables so each run starts from a clean commerce state.
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { loadRootEnv, prisma } from '@twiggy/db';

const repoRoot = resolve(import.meta.dirname, '..');

function run(command: string, args: string[], cwd: string): void {
  execFileSync(command, args, { cwd, stdio: 'pipe', env: process.env });
}

export default async function setup(): Promise<void> {
  loadRootEnv();

  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch (error) {
    throw new Error(
      `PostgreSQL is not reachable at ${process.env.DATABASE_URL}. Start it with "npm run db:start".\n${(error as Error).message}`,
    );
  }

  await prisma.$disconnect();

  run('npm', ['run', '-w', '@twiggy/db', 'migrate'], repoRoot);
  run('npm', ['run', '-w', '@twiggy/db', 'import'], repoRoot);

  const client = prisma;
  await client.$executeRawUnsafe(`
    TRUNCATE TABLE order_events, order_items, orders, order_confirmations,
      cart_items, carts, user_profiles, users RESTART IDENTITY CASCADE
  `);
  await client.$disconnect();
}
