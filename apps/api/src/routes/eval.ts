/**
 * Evaluation token endpoint.
 *
 *   POST /api/eval/token  { diet, allergens, city, budget? }
 *
 * Every request creates a brand-new user and profile, then returns a bearer token signed with
 * the same key the MCP server verifies. No user id is accepted from the caller, so one
 * evaluator can never reach another evaluator's cart or orders.
 *
 * Disabled only when NODE_ENV=production and EVAL_TOKEN_ENABLED is not "true".
 */
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { evalTokenSchema } from '@twiggy/shared';
import { createEvalUser, env } from '@twiggy/commerce';
import { API_ERROR_CODES, ApiError } from '../errors.ts';

const WINDOW_MS = 60_000;
const buckets = new Map<string, { count: number; resetAt: number }>();

function rateLimitPerMinute(): number {
  const raw = Number(process.env.EVAL_TOKEN_RATE_LIMIT_PER_MINUTE ?? 30);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 30;
}

/** True when this caller is under the limit; false when the request must be refused. */
function allowEvalToken(ip: string): boolean {
  const now = Date.now();
  const bucket = buckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= rateLimitPerMinute();
}

function clientIp(request: { ip?: string; headers: Record<string, unknown> }): string {
  const forwarded = request.headers['x-forwarded-for'];
  const first = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (typeof first === 'string' && first.trim()) return first.split(',')[0]!.trim();
  return request.ip ?? 'unknown';
}

export function registerEvalRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  app.post('/api/eval/token', async (request, reply) => {
    if (env.isProduction && process.env.EVAL_TOKEN_ENABLED !== 'true') {
      throw new ApiError(
        404,
        API_ERROR_CODES.NOT_FOUND,
        'Evaluation tokens are disabled in this deployment.',
      );
    }

    if (!allowEvalToken(clientIp(request))) {
      return reply
        .status(429)
        .header('retry-after', '60')
        .send({
          error: {
            code: API_ERROR_CODES.RATE_LIMITED,
            message: 'Too many evaluation tokens from this address. Try again in a minute.',
          },
        });
    }

    const input = evalTokenSchema.parse(request.body ?? {});
    const result = await createEvalUser(prisma, input);

    return reply.status(201).send({
      token: result.token,
      tokenType: result.tokenType,
      expiresInSeconds: result.expiresInSeconds,
      user: {
        id: result.userId,
        email: result.email,
        profile: result.profile,
      },
      mcp: {
        transport: 'streamable-http',
        path: env.mcpPath,
        headers: { authorization: 'Bearer <token>' },
      },
    });
  });
}
