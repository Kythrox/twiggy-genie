/**
 * Streamable HTTP entry point for the MCP server.
 *
 * - `POST /mcp` is the MCP endpoint. A valid `Authorization: Bearer <jwt>` header is required
 *   before the MCP transport is touched, so no commerce tool can be reached anonymously.
 * - The transport runs statelessly (`sessionIdGenerator: undefined`): each request gets a
 *   fresh server bound to the token's user, which removes cross-request session leakage.
 * - `GET /mcp` and `DELETE /mcp` return 405: this server pushes no notifications and keeps no
 *   session to delete.
 * - `GET /healthz` reports process and database health.
 *
 * Errors are JSON `{ error: { code, message, details } }`, the same model as the HTTP API.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { PrismaClient } from '@prisma/client';
import { ApiError, API_ERROR_CODES, env, verifyAccessToken } from '@twiggy/commerce';
import { createMcpServer } from './server.ts';

const MAX_BODY_BYTES = 256 * 1024;

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(text);
}

function errorBody(error: unknown) {
  if (error instanceof ApiError) {
    return {
      status: error.statusCode,
      body: { error: { code: error.code, message: error.message } },
    };
  }
  return {
    status: 500,
    body: {
      error: {
        code: API_ERROR_CODES.INTERNAL_ERROR,
        message: 'Something went wrong while handling the MCP request.',
      },
    },
  };
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      throw new ApiError(413, API_ERROR_CODES.VALIDATION_FAILED, 'Request body is too large.');
    }
    chunks.push(buffer);
  }
  if (chunks.length === 0) return undefined;
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, API_ERROR_CODES.VALIDATION_FAILED, 'Request body is not valid JSON.');
  }
}

/** The only place a bearer token becomes a user id. */
async function authenticate(req: IncomingMessage) {
  const header = req.headers.authorization;
  if (!header || !header.toLowerCase().startsWith('bearer ')) {
    throw new ApiError(
      401,
      API_ERROR_CODES.UNAUTHENTICATED,
      'Send an Authorization: Bearer <token> header. Get a token from POST /api/eval/token.',
      { wwwAuthenticate: 'Bearer realm="twiggy-genie"' },
    );
  }
  const token = header.slice('bearer '.length).trim();
  if (!token) throw ApiError.unauthorized('Bearer token is empty.');
  return verifyAccessToken(token);
}

export function createMcpHttpServer(prisma: PrismaClient) {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    try {
      if (url.pathname === '/healthz') {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
          return;
        }
        try {
          await prisma.$queryRaw`SELECT 1`;
          sendJson(res, 200, { status: 'ok', database: 'up', name: 'twiggy-genie-mcp' });
        } catch {
          sendJson(res, 503, { status: 'degraded', database: 'down' });
        }
        return;
      }

      if (url.pathname !== env.mcpPath) {
        sendJson(res, 404, {
          error: {
            code: API_ERROR_CODES.NOT_FOUND,
            message: `MCP endpoint is ${env.mcpPath}.`,
          },
        });
        return;
      }

      // Authenticate before any MCP parsing. An anonymous caller never reaches a tool.
      const claims = await authenticate(req);

      if (req.method !== 'POST') {
        sendJson(
          res,
          405,
          {
            error: {
              code: 'METHOD_NOT_ALLOWED',
              message: 'This MCP server is stateless. Use POST with JSON-RPC messages.',
            },
          },
          { allow: 'POST' },
        );
        return;
      }

      const body = await readBody(req);
      const server = createMcpServer(prisma, claims.userId);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      res.on('close', () => {
        void transport.close();
        void server.close();
      });

      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error) {
      const { status, body } = errorBody(error);
      if (!res.headersSent) sendJson(res, status, body);
      else res.end();
    }
  });
}

export async function startMcpServer(prisma: PrismaClient, port = env.mcpPort) {
  const server = createMcpHttpServer(prisma);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, env.host, () => resolve());
  });
  const address = server.address() as AddressInfo;
  return { server, port: address.port };
}
