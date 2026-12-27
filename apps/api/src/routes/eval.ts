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

export function registerEvalRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  app.post('/api/eval/token', async (request, reply) => {
    if (env.isProduction && process.env.EVAL_TOKEN_ENABLED !== 'true') {
      throw new ApiError(
        404,
        API_ERROR_CODES.NOT_FOUND,
        'Evaluation tokens are disabled in this deployment.',
      );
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
