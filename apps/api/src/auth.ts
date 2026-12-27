/**
 * Fastify authentication wiring.
 *
 * Password hashing and token signing live in @twiggy/commerce, so the API and the MCP server
 * verify tokens with the same code. `registerAuth` turns the bearer header into `request.auth`.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError, verifyAccessToken, type AccessTokenClaims } from '@twiggy/commerce';

export { hashPassword, verifyPassword, signAccessToken } from '@twiggy/commerce';
export type { AccessTokenClaims } from '@twiggy/commerce';

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AccessTokenClaims;
  }
}

export function requireAuth(request: FastifyRequest): AccessTokenClaims {
  if (!request.auth) throw ApiError.unauthorized();
  return request.auth;
}

export function registerAuth(app: FastifyInstance): void {
  app.addHook('onRequest', async (request) => {
    const header = request.headers.authorization;
    if (!header || !header.toLowerCase().startsWith('bearer ')) return;
    const token = header.slice('bearer '.length).trim();
    if (!token) return;
    request.auth = await verifyAccessToken(token);
  });

  app.decorate('requireAuth', requireAuth);
}
