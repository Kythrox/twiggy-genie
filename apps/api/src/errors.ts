/**
 * HTTP error mapping for the API. Codes and `ApiError` come from @twiggy/commerce so the MCP
 * server returns exactly the same machine-readable codes.
 */
export { API_ERROR_CODES, ApiError, type ApiErrorCode } from '@twiggy/commerce';

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { ApiError, API_ERROR_CODES } from '@twiggy/commerce';

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) {
      return reply.status(error.statusCode).send({
        error: { code: error.code, message: error.message, details: error.details ?? {} },
      });
    }

    if (error instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: API_ERROR_CODES.VALIDATION_FAILED,
          message: 'Request validation failed.',
          details: {
            issues: error.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          },
        },
      });
    }

    // Fastify's own validation/parsing errors (bad JSON, unsupported media type).
    const fastifyError = error as { statusCode?: number; message?: string };
    const statusCode = typeof fastifyError.statusCode === 'number' ? fastifyError.statusCode : 500;
    if (statusCode < 500) {
      return reply.status(statusCode).send({
        error: {
          code: API_ERROR_CODES.VALIDATION_FAILED,
          message: fastifyError.message ?? 'Request rejected.',
        },
      });
    }

    request.log.error({ err: error }, 'Unhandled API error');
    return reply.status(500).send({
      error: {
        code: API_ERROR_CODES.INTERNAL_ERROR,
        message: 'Something went wrong. Please try again.',
      },
    });
  });

  app.setNotFoundHandler((request: FastifyRequest, reply: FastifyReply) =>
    reply.status(404).send({
      error: {
        code: API_ERROR_CODES.NOT_FOUND,
        message: `Route ${request.method} ${request.url} not found.`,
      },
    }),
  );
}
