/**
 * Access tokens: short-lived HS256 JWTs signed with JWT_SECRET.
 *
 * The token carries `sub` = user id. The API and the MCP server both read the user id from a
 * verified token and never from a tool argument or request body.
 */
import { SignJWT, jwtVerify } from 'jose';
import { env } from './env.ts';
import { ApiError } from './errors.ts';

const secretKey = new TextEncoder().encode(env.jwtSecret);

export interface AccessTokenClaims {
  userId: string;
  email: string;
}

export async function signAccessToken(claims: AccessTokenClaims): Promise<string> {
  return new SignJWT({ email: claims.email })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(claims.userId)
    .setIssuedAt()
    .setIssuer('twiggy-genie')
    .setAudience('twiggy-commerce-api')
    .setExpirationTime(`${env.jwtTtlSeconds}s`)
    .sign(secretKey);
}

export async function verifyAccessToken(token: string): Promise<AccessTokenClaims> {
  try {
    const { payload } = await jwtVerify(token, secretKey, {
      issuer: 'twiggy-genie',
      audience: 'twiggy-commerce-api',
    });
    const userId = payload.sub;
    const email = payload.email;
    if (typeof userId !== 'string' || typeof email !== 'string') {
      throw new Error('Token payload is incomplete');
    }
    return { userId, email };
  } catch {
    throw ApiError.unauthorized('Access token is missing, invalid or expired.');
  }
}
