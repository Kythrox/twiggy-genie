/**
 * Environment for every process that runs commerce code: the HTTP API, the MCP server and tests.
 *
 * Fail fast: no database URL and no signing key means no start, so a default or empty secret can
 * never end up in production.
 */
import { config } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
config({ path: resolve(repoRoot, '.env') });

function required(name: string): string {
  const value = process.env[name];
  if (!value || value.trim().length === 0) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function positiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number`);
  }
  return Math.floor(value);
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  host: process.env.HOST ?? '0.0.0.0',
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: required('DATABASE_URL'),
  jwtSecret: required('JWT_SECRET'),
  jwtTtlSeconds: positiveInt('JWT_TTL_SECONDS', 3600),
  confirmationTtlSeconds: positiveInt('CONFIRMATION_TTL_SECONDS', 300),
  bulkOrderThresholdRupees: positiveInt('BULK_ORDER_THRESHOLD_RUPEES', 2000),
  mcpPort: Number(process.env.MCP_PORT ?? 3001),
  mcpPath: process.env.MCP_PATH ?? '/mcp',
  /** Deterministic lifecycle offsets, in seconds from `placedAt`. */
  orderAcceptSeconds: positiveInt('ORDER_ACCEPT_SECONDS', 60),
  orderPrepareSeconds: positiveInt('ORDER_PREPARE_SECONDS', 180),
  orderDispatchSeconds: positiveInt('ORDER_DISPATCH_SECONDS', 420),
  isProduction: (process.env.NODE_ENV ?? 'development') === 'production',
} as const;

if (env.jwtSecret.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters long');
}

export { repoRoot };
