/**
 * Genie web application: static frontend plus a small JSON API.
 *
 * - The browser talks only to this process. It never holds a bearer token or a provider key.
 * - Chat turns go browser → agent runtime → MCP client → MCP server → commerce services.
 * - Cart line quantity changes use the existing commerce API endpoints, because the MCP server
 *   has no "set quantity" tool. Both paths run the same server-side rules.
 * - Placing an order uses a confirmation id held here, never in the browser.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import type { LanguageModel } from 'ai';
import { AgentError } from './errors.ts';
import type { Emit } from './events.ts';
import { runChatTurn } from './chat.ts';
import { agentEnv } from './env.ts';
import { createGenieModel } from './llm.ts';
import { openMcpConnection, type McpConnection } from './mcp.ts';
import {
  CommerceClient,
  apiEvalToken,
  apiLogin,
  apiRegister,
  type ApiProfile,
  type ApiUser,
} from './commerce-client.ts';
import { placePendingOrder, requestPreviewWithTool } from './orders.ts';
import { SessionStore, type Session, type SessionUser } from './sessions.ts';
import { buildState, fetchCart } from './state.ts';
import { proxyRequest } from './proxy.ts';

const publicDir = fileURLToPath(new URL('../public', import.meta.url));
const COOKIE_NAME = 'genie_sid';
const MAX_BODY_BYTES = 64 * 1024;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

export interface AgentAppOptions {
  mcpUrl?: string;
  apiUrl?: string;
  /** `undefined` = use the environment; `null` = force the deterministic planner. */
  model?: LanguageModel | null;
  sessionTtlSeconds?: number;
}

export interface AgentApp {
  server: Server;
  store: SessionStore;
  mode: string;
  listen(port?: number, host?: string): Promise<{ port: number }>;
  close(): Promise<void>;
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(text);
}

function sendError(res: ServerResponse, error: unknown): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (error instanceof AgentError) {
    sendJson(res, error.statusCode, {
      error: { code: error.code, message: error.message, details: error.details ?? {} },
    });
    return;
  }
  console.error('[agent] unhandled request error', error);
  sendJson(res, 500, {
    error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' },
  });
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      throw AgentError.badRequest('BODY_TOO_LARGE', 'The request body is too large.');
    }
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw AgentError.badRequest('INVALID_JSON', 'The request body is not valid JSON.');
  }
}

function assertJsonRequest(req: IncomingMessage): void {
  const type = String(req.headers['content-type'] ?? '');
  if (!type.toLowerCase().includes('application/json')) {
    throw AgentError.badRequest('CONTENT_TYPE_REQUIRED', 'Send content-type: application/json.');
  }
}

function readCookie(req: IncomingMessage, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}

function sessionCookie(sessionId: string, maxAgeSeconds: number): string {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(sessionId)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (agentEnv.secureCookies) parts.push('Secure');
  return parts.join('; ');
}

function requireSession(req: IncomingMessage, store: SessionStore): Session {
  const session = store.get(readCookie(req, COOKIE_NAME));
  if (!session) throw AgentError.unauthorized('Your session ended. Please sign in again.');
  return session;
}

function text(value: unknown, field: string, max = 200): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw AgentError.badRequest('VALIDATION_FAILED', `${field} is required.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) {
    throw AgentError.badRequest('VALIDATION_FAILED', `${field} is too long.`);
  }
  return trimmed;
}

function optionalText(value: unknown, max = 200): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 || trimmed.length > max ? undefined : trimmed;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

function toSessionUser(user: ApiUser): SessionUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName ?? null,
    profile: user.profile ?? null,
  };
}

function toSessionProfile(profile: ApiProfile): ApiProfile {
  return profile;
}

export async function buildAgentApp(options: AgentAppOptions = {}): Promise<AgentApp> {
  const store = new SessionStore(options.sessionTtlSeconds ?? agentEnv.sessionTtlSeconds);
  const mcpUrl = options.mcpUrl ?? agentEnv.mcpUrl;
  const apiUrl = options.apiUrl ?? agentEnv.apiUrl;
  const model = options.model === undefined ? createGenieModel(agentEnv.llm) : options.model;
  const mode = model
    ? `AI agent · ${agentEnv.llm.model}`
    : 'Deterministic planner · real MCP tools';

  const sweep = setInterval(() => store.sweep(), 5 * 60 * 1000);
  sweep.unref();

  const withMcp = async <T>(
    session: Session,
    action: (mcp: McpConnection) => Promise<T>,
  ): Promise<T> => {
    const connection = await openMcpConnection(mcpUrl, session.token);
    try {
      return await action(connection);
    } finally {
      await connection.close();
    }
  };

  async function handleChat(req: IncomingMessage, res: ServerResponse): Promise<void> {
    assertJsonRequest(req);
    const session = requireSession(req, store);
    const body = await readJson(req);
    const message = text(body.message, 'message', agentEnv.maxMessageChars);

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(': connected\n\n');
    const emit: Emit = (event, data) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    emit('start', { mode });
    try {
      await runChatTurn(store, session, message, emit, { mcpUrl, apiUrl, model });
    } finally {
      res.end();
    }
  }

  async function handleAuth(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
  ): Promise<void> {
    if (path === '/api/auth/login' && req.method === 'POST') {
      assertJsonRequest(req);
      const body = await readJson(req);
      const email = text(body.email, 'Email', 254);
      const password = text(body.password, 'Password', 200);
      const result = await apiLogin(apiUrl, { email, password });
      const session = store.create(toSessionUser(result.user), result.token);
      sendJson(
        res,
        200,
        { user: session.user, mode },
        { 'set-cookie': sessionCookie(session.id, agentEnv.sessionTtlSeconds) },
      );
      return;
    }

    if (path === '/api/auth/register' && req.method === 'POST') {
      assertJsonRequest(req);
      const body = await readJson(req);
      const result = await apiRegister(apiUrl, {
        email: text(body.email, 'Email', 254),
        password: text(body.password, 'Password', 200),
        ...(optionalText(body.displayName, 80)
          ? { displayName: optionalText(body.displayName, 80) }
          : {}),
        profile: {
          diet: text(body.diet, 'Diet', 20),
          allergens: stringList(body.allergens),
          ...(optionalText(body.city, 80) ? { city: optionalText(body.city, 80) } : {}),
          ...(optionalText(body.addressLine, 200)
            ? { addressLine: optionalText(body.addressLine, 200) }
            : {}),
          ...(typeof body.budget === 'number' && Number.isFinite(body.budget)
            ? { budget: Math.floor(body.budget) }
            : {}),
        },
      });
      const session = store.create(toSessionUser(result.user), result.token);
      sendJson(
        res,
        201,
        { user: session.user, mode },
        { 'set-cookie': sessionCookie(session.id, agentEnv.sessionTtlSeconds) },
      );
      return;
    }

    if (path === '/api/auth/demo' && req.method === 'POST') {
      assertJsonRequest(req);
      const body = await readJson(req);
      const budget =
        typeof body.budget === 'number' && body.budget > 0 ? Math.floor(body.budget) : undefined;
      const result = await apiEvalToken(apiUrl, {
        diet: optionalText(body.diet, 20) ?? 'veg',
        allergens: stringList(body.allergens),
        city: optionalText(body.city, 80) ?? 'Bengaluru',
        ...(budget ? { budget } : {}),
      });
      const addressLine = optionalText(body.addressLine, 200);
      if (addressLine) {
        await new CommerceClient(apiUrl, result.token).updateProfile({ addressLine });
        result.user.profile = { ...(result.user.profile ?? {}), addressLine } as ApiProfile;
      }
      const session = store.create(toSessionUser(result.user), result.token);
      sendJson(
        res,
        201,
        { user: session.user, mode },
        { 'set-cookie': sessionCookie(session.id, agentEnv.sessionTtlSeconds) },
      );
      return;
    }

    if (path === '/api/auth/logout' && req.method === 'POST') {
      const sessionId = readCookie(req, COOKIE_NAME);
      if (sessionId) store.delete(sessionId);
      sendJson(res, 200, { signedOut: true }, { 'set-cookie': sessionCookie('', 0) });
      return;
    }

    throw AgentError.notFound(`Route ${req.method} ${path} not found.`);
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    if (path.startsWith('/api/auth/')) {
      await handleAuth(req, res, path);
      return;
    }
    if (path === '/api/healthz') {
      sendJson(res, 200, { status: 'ok', mode, mcpUrl, apiUrl });
      return;
    }
    if (path === '/api/chat') {
      if (req.method !== 'POST') throw AgentError.notFound('Use POST for /api/chat.');
      await handleChat(req, res);
      return;
    }

    const session = requireSession(req, store);

    if (path === '/api/state' && req.method === 'GET') {
      const snapshot = await withMcp(session, (mcp) => buildState(session, mcp));
      sendJson(res, 200, { mode, ...snapshot });
      return;
    }

    if (path === '/api/me' && req.method === 'GET') {
      sendJson(res, 200, { user: session.user, mode });
      return;
    }

    if (path === '/api/me/profile' && req.method === 'PATCH') {
      assertJsonRequest(req);
      const body = await readJson(req);
      const patch: Record<string, unknown> = {};
      if (body.diet !== undefined) patch.diet = text(body.diet, 'Diet', 20);
      if (body.allergens !== undefined) patch.allergens = stringList(body.allergens);
      if (body.city !== undefined) patch.city = text(body.city, 'City', 80);
      if (body.addressLine !== undefined) {
        patch.addressLine = optionalText(body.addressLine, 200) ?? null;
      }
      if (body.budget !== undefined) {
        patch.budget =
          typeof body.budget === 'number' && body.budget > 0 ? Math.floor(body.budget) : null;
      }
      if (Object.keys(patch).length === 0) {
        throw AgentError.badRequest('VALIDATION_FAILED', 'Send at least one profile field.');
      }
      const profile = await new CommerceClient(apiUrl, session.token).updateProfile(patch);
      session.user.profile = toSessionProfile(profile);
      // A profile change can invalidate a prepared summary.
      session.pending = null;
      sendJson(res, 200, { user: session.user });
      return;
    }

    if (path === '/api/chat/reset' && req.method === 'POST') {
      session.turns = [];
      session.pending = null;
      session.memory = { lastAddedDishIds: [] };
      sendJson(res, 200, { reset: true });
      return;
    }

    if (path === '/api/cart' && req.method === 'GET') {
      const cart = await withMcp(session, (mcp) => fetchCart(mcp));
      sendJson(res, 200, { cart });
      return;
    }

    if (path === '/api/cart/items' && req.method === 'POST') {
      assertJsonRequest(req);
      const body = await readJson(req);
      const dishId = text(body.dishId, 'Dish', 20);
      const quantity =
        typeof body.quantity === 'number' && Number.isInteger(body.quantity) && body.quantity > 0
          ? body.quantity
          : 1;
      const cart = await withMcp(session, async (mcp) => {
        await mcp.call('add_to_cart', { dishId, quantity });
        session.pending = null;
        return fetchCart(mcp);
      });
      sendJson(res, 200, { cart });
      return;
    }

    const itemMatch = path.match(/^\/api\/cart\/items\/([^/]+)$/);
    if (itemMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
      const dishId = decodeURIComponent(itemMatch[1] ?? '');
      if (!/^D\d{4}$/.test(dishId)) {
        throw AgentError.badRequest('VALIDATION_FAILED', 'Dish id must look like D0001.');
      }
      assertJsonRequest(req);
      const body = req.method === 'PATCH' ? await readJson(req) : {};
      const commerce = new CommerceClient(apiUrl, session.token);
      if (req.method === 'PATCH') {
        if (
          typeof body.quantity !== 'number' ||
          !Number.isInteger(body.quantity) ||
          body.quantity < 0
        ) {
          throw AgentError.badRequest(
            'QUANTITY_INVALID',
            'Quantity must be an integer of 0 or more.',
          );
        }
        await commerce.setCartItem(dishId, body.quantity);
      } else {
        await commerce.removeCartItem(dishId);
      }
      session.pending = null;
      const cart = await withMcp(session, (mcp) => fetchCart(mcp));
      sendJson(res, 200, { cart });
      return;
    }

    if (path === '/api/cart' && req.method === 'DELETE') {
      assertJsonRequest(req);
      await new CommerceClient(apiUrl, session.token).clearCart();
      session.pending = null;
      sendJson(res, 200, { cart: null });
      return;
    }

    if (path === '/api/cart/preview' && req.method === 'POST') {
      assertJsonRequest(req);
      await readJson(req);
      const result = await withMcp(session, async (mcp) => {
        const preview = await requestPreviewWithTool({
          session,
          mcp,
          emit: () => undefined,
        });
        return { preview: preview.pending, cart: await fetchCart(mcp) };
      });
      const publicView = await withMcp(session, (mcp) => buildState(session, mcp));
      sendJson(res, 200, {
        pending: publicView.pending,
        cart: result.cart,
        serverTime: new Date().toISOString(),
      });
      return;
    }

    if (path === '/api/orders/confirm' && req.method === 'POST') {
      assertJsonRequest(req);
      const body = await readJson(req);
      const order = await withMcp(session, async (mcp) => {
        const placed = await placePendingOrder(
          { session, mcp, emit: () => undefined },
          { acknowledgeBulk: body.acknowledgeBulk === true },
        );
        return placed.order;
      });
      sendJson(res, 201, { order });
      return;
    }

    if (path === '/api/orders' && req.method === 'GET') {
      const orders = await new CommerceClient(apiUrl, session.token).listOrders();
      sendJson(res, 200, { orders });
      return;
    }

    const trackMatch = path.match(/^\/api\/orders\/([^/]+)\/track$/);
    if (trackMatch && req.method === 'GET') {
      const orderId = decodeURIComponent(trackMatch[1] ?? '');
      const data = await withMcp(session, (mcp) => mcp.call('track_order', { orderId }));
      const orders = (data.orders as unknown[] | undefined) ?? [];
      sendJson(res, 200, {
        order: orders[0] ?? null,
        lifecycle: (data.lifecycle as string[] | undefined) ?? [],
        simulation: data.simulation === true,
      });
      return;
    }

    const cancelMatch = path.match(/^\/api\/orders\/([^/]+)\/cancel$/);
    if (cancelMatch && req.method === 'POST') {
      assertJsonRequest(req);
      const orderId = decodeURIComponent(cancelMatch[1] ?? '');
      const data = await withMcp(session, (mcp) => mcp.call('cancel_order', { orderId }));
      sendJson(res, 200, { order: data.order ?? null });
      return;
    }

    throw AgentError.notFound(`Route ${req.method} ${path} not found.`);
  }

  async function serveStatic(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
  ): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
      return;
    }
    const relative = path === '/' ? 'index.html' : decodeURIComponent(path.slice(1));
    const filePath = resolve(publicDir, relative);
    if (!filePath.startsWith(publicDir)) {
      sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });
      return;
    }
    try {
      const content = await readFile(filePath);
      res.writeHead(200, {
        'content-type': MIME[extname(filePath)] ?? 'application/octet-stream',
        'content-length': content.length,
        // Revalidate on every load: the app is served from source, not a hashed build.
        'cache-control': 'no-cache',
      });
      if (req.method === 'HEAD') res.end();
      else res.end(content);
    } catch {
      sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });
    }
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    // One public port: forward the MCP endpoint and the evaluation token to the internal
    // services. Everything else is the web app or its own JSON API.
    if (url.pathname === '/healthz') {
      sendJson(res, 200, { status: 'ok', mode, mcpPath: '/mcp' });
      return;
    }
    if (url.pathname === '/mcp') {
      proxyRequest(req, res, new URL(mcpUrl));
      return;
    }
    if (url.pathname.startsWith('/api/eval/')) {
      proxyRequest(req, res, new URL(apiUrl), `${url.pathname}${url.search}`);
      return;
    }

    const work = url.pathname.startsWith('/api/')
      ? handleApi(req, res, url.pathname)
      : serveStatic(req, res, url.pathname);
    void work.catch((error: unknown) => sendError(res, error));
  });

  return {
    server,
    store,
    mode,
    async listen(port = agentEnv.port, host = agentEnv.host) {
      await new Promise<void>((resolvePromise, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolvePromise());
      });
      return { port: (server.address() as AddressInfo).port };
    },
    async close() {
      clearInterval(sweep);
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    },
  };
}
