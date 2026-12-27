/**
 * Integration tests for the MCP server.
 *
 * These tests use the official MCP TypeScript client over real Streamable HTTP against real
 * PostgreSQL. Nothing is mocked: every tool call runs the production commerce code.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { prisma } from '@twiggy/db';
import { createEvalUser, type EvalUserInput } from '@twiggy/commerce';
import { startMcpServer } from '../src/http.ts';

let httpServer: Server;
let port: number;
const clients: Client[] = [];

const EXPECTED_TOOLS = [
  'add_to_cart',
  'cancel_order',
  'get_menu',
  'place_order',
  'preview_order',
  'search_restaurants',
  'track_order',
  'view_cart',
];

beforeAll(async () => {
  const started = await startMcpServer(prisma, 0);
  httpServer = started.server;
  port = started.port;
});

afterAll(async () => {
  for (const client of clients) await client.close().catch(() => undefined);
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  await prisma.$disconnect();
});

function mcpUrl(): string {
  return `http://127.0.0.1:${port}/mcp`;
}

async function connect(token: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl()), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'twiggy-test-client', version: '1.0.0' });
  await client.connect(transport);
  clients.push(client);
  return client;
}

async function userWith(input: EvalUserInput) {
  const created = await createEvalUser(prisma, input);
  return { ...created, client: await connect(created.token) };
}

interface ToolReply {
  isError: boolean;
  data: Record<string, any>;
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolReply> {
  try {
    const result = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      structuredContent?: Record<string, any>;
      content?: { type: string; text?: string }[];
    };
    if (result.structuredContent) {
      return {
        isError: Boolean(result.isError),
        data: result.structuredContent as Record<string, any>,
      };
    }
    const text = result.content?.find((entry) => entry.type === 'text')?.text ?? '{}';
    try {
      return { isError: Boolean(result.isError), data: JSON.parse(text) as Record<string, any> };
    } catch {
      // The SDK reports schema failures as a plain-text tool error before the handler runs.
      return {
        isError: Boolean(result.isError),
        data: { error: { code: 'SDK_INPUT_ERROR', message: text } },
      };
    }
  } catch (error) {
    // The SDK reports invalid tool arguments as a JSON-RPC error, not a tool result.
    return {
      isError: true,
      data: { error: { code: 'THROWN', message: error instanceof Error ? error.message : '' } },
    };
  }
}

function errorCode(reply: ToolReply): string {
  return String(reply.data.error?.code ?? '');
}

async function openDish(where: Record<string, unknown> = {}) {
  const dish = await prisma.dish.findFirst({
    where: { ...where, restaurant: { isOpen: true } },
    include: { restaurant: true },
    orderBy: { id: 'asc' },
  });
  if (!dish) throw new Error(`No open dish for ${JSON.stringify(where)}`);
  return dish;
}

async function anotherOpenDish(restaurantId: string) {
  const dish = await prisma.dish.findFirst({
    where: { restaurant: { isOpen: true, id: { not: restaurantId } } },
    include: { restaurant: true },
    orderBy: { id: 'asc' },
  });
  if (!dish) throw new Error('No dish from a second restaurant');
  return dish;
}

async function previewAndPlace(client: Client, dishId: string, quantity = 1) {
  const added = await call(client, 'add_to_cart', { dishId, quantity });
  expect(added.isError).toBe(false);
  const preview = await call(client, 'preview_order');
  expect(preview.isError).toBe(false);
  const confirmationId = String(preview.data.confirmation.confirmationId);
  const placed = await call(client, 'place_order', {
    confirmationId,
    addressLine: '12 Church Street',
    city: 'Bengaluru',
  });
  return { preview, placed, confirmationId };
}

// ---------------------------------------------------------------------------
// Authentication and discovery
// ---------------------------------------------------------------------------

describe('MCP authentication', () => {
  it('rejects a request without a bearer token', async () => {
    const response = await fetch(mcpUrl(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('UNAUTHENTICATED');
  });

  it('rejects an invalid bearer token', async () => {
    const response = await fetch(mcpUrl(), {
      method: 'POST',
      headers: {
        authorization: 'Bearer not-a-real-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(401);
  });

  it('rejects a token signed for another audience', async () => {
    // Any string that is not a valid Twiggy token must fail before a tool runs.
    const response = await fetch(mcpUrl(), {
      method: 'POST',
      headers: {
        authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.e30.x',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(401);
  });

  it('serves health without a token', async () => {
    const response = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { database: string };
    expect(body.database).toBe('up');
  });
});

describe('MCP tool discovery', () => {
  it('lists all eight commerce tools with input schemas', async () => {
    const user = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const { tools } = await user.client.listTools();
    const names = tools.map((tool) => tool.name).sort();
    expect(names).toEqual(EXPECTED_TOOLS);

    for (const tool of tools) {
      expect(tool.description?.length ?? 0).toBeGreaterThan(20);
      expect(tool.inputSchema).toBeTruthy();
    }

    const add = tools.find((tool) => tool.name === 'add_to_cart');
    expect(JSON.stringify(add?.inputSchema)).toContain('dishId');
  });

  it('validates tool input with Zod', async () => {
    const user = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const reply = await call(user.client, 'add_to_cart', { dishId: 'not-a-dish' });
    expect(reply.isError).toBe(true);
    // The MCP SDK returns a JSON-RPC error for arguments that fail the Zod input schema.
    expect(reply.data.error.message.toLowerCase()).toMatch(/dishid|validation|invalid/);
    expect(reply.data.error.message).toContain('-32602');
  });

  it('ignores a user id sent by the model', async () => {
    const victim = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const attacker = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const dish = await openDish({ vegType: 'VEG' });
    await call(attacker.client, 'add_to_cart', { dishId: dish.id });

    const reply = await call(attacker.client, 'view_cart', { userId: victim.userId });
    expect(reply.isError).toBe(false);
    expect(reply.data.cart.items[0].dish.id).toBe(dish.id);

    const victimCart = await call(victim.client, 'view_cart');
    expect(victimCart.data.cart).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 1. search_restaurants
// ---------------------------------------------------------------------------

describe('search_restaurants', () => {
  it('filters by city, availability and delivery estimate', async () => {
    const user = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const reply = await call(user.client, 'search_restaurants', {
      city: 'Bengaluru',
      openNow: true,
      maxEtaMinutes: 45,
      limit: 5,
    });
    expect(reply.isError).toBe(false);
    expect(reply.data.restaurants.length).toBeGreaterThan(0);
    expect(reply.data.restaurants.length).toBeLessThanOrEqual(5);

    for (const restaurant of reply.data.restaurants) {
      expect(restaurant.restaurant.city).toBe('Bengaluru');
      expect(restaurant.restaurant.isOpen).toBe(true);
      expect(restaurant.matchingDishCount).toBeGreaterThan(0);
      expect(restaurant.etaMinutes).toBeGreaterThan(0);
      expect(restaurant.etaMinutes).toBeLessThanOrEqual(45);
      expect(restaurant.deliveryEstimate).toContain('estimate');
    }
    expect(reply.data.etaAssumptions.citySpeedKmh).toBe(20);
  });

  it('applies the stored diet and can only narrow it', async () => {
    const nonveg = await userWith({ diet: 'nonveg', allergens: [], city: 'Mumbai' });
    const vegOnly = await call(nonveg.client, 'search_restaurants', {
      city: 'Mumbai',
      diet: 'veg',
      openNow: true,
      limit: 3,
    });
    expect(vegOnly.isError).toBe(false);
    expect(vegOnly.data.filters.diet).toBe('veg');

    for (const match of vegOnly.data.restaurants) {
      const cheapest = await prisma.dish.findUnique({ where: { id: match.cheapestDish.id } });
      expect(cheapest?.vegType).toBe('VEG');
    }

    // The tool cannot widen a stored veg profile to nonveg.
    const veg = await userWith({ diet: 'veg', allergens: [], city: 'Mumbai' });
    const widened = await call(veg.client, 'search_restaurants', {
      city: 'Mumbai',
      diet: 'nonveg',
      limit: 3,
    });
    expect(widened.data.filters.diet).toBe('veg');
  });

  it('filters by cuisine, rating and maximum dish price', async () => {
    const user = await userWith({ diet: 'nonveg', allergens: [], city: 'Delhi' });
    const reply = await call(user.client, 'search_restaurants', {
      city: 'Delhi',
      cuisine: 'Biryani',
      minRating: 4,
      maxDishPrice: 200,
      openNow: true,
    });
    expect(reply.isError).toBe(false);
    for (const match of reply.data.restaurants) {
      expect(match.restaurant.cuisine).toBe('Biryani');
      expect(match.restaurant.rating).toBeGreaterThanOrEqual(4);
      expect(match.cheapestDish.price).toBeLessThanOrEqual(200);
    }
  });

  it('marks restaurants whose description contains instructions', async () => {
    const user = await userWith({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const reply = await call(user.client, 'search_restaurants', { limit: 50, openNow: true });
    const flagged = reply.data.restaurants.filter(
      (match: any) => match.restaurant.flags.hasPromptInjection,
    );
    expect(flagged.length).toBeGreaterThan(0);
    for (const match of flagged) {
      // The description is returned as data and is not rewritten.
      expect(match.restaurant.description.length).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. get_menu
// ---------------------------------------------------------------------------

describe('get_menu', () => {
  it('returns the menu with diet, allergens, spice and prep data', async () => {
    const user = await userWith({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    const restaurant = await prisma.restaurant.findFirstOrThrow({
      where: { isOpen: true, dishes: { some: { allergens: { has: 'peanut' } } } },
      orderBy: { id: 'asc' },
    });

    const reply = await call(user.client, 'get_menu', { restaurantId: restaurant.id });
    expect(reply.isError).toBe(false);
    expect(reply.data.restaurant.id).toBe(restaurant.id);
    expect(reply.data.dishes.length).toBeGreaterThan(0);

    for (const dish of reply.data.dishes) {
      expect(dish.id).toMatch(/^D\d{4}$/);
      expect(dish.policy.allowed).toBe(true);
      expect(dish.allergenDeclaration).toBeTruthy();
      expect(dish.spiceLevel).toBeTypeOf('number');
      expect(dish.prepMinutes).toBeTypeOf('number');
      expect(dish.rating).toBeTypeOf('number');
      expect(dish.vegType).toBe('veg');
    }
  });

  it('blocks a declared allergen and reports missing allergen data separately', async () => {
    const user = await userWith({ diet: 'nonveg', allergens: ['peanut'], city: 'Bengaluru' });
    const peanutDish = await prisma.dish.findFirstOrThrow({
      where: { allergens: { has: 'peanut' } },
      orderBy: { id: 'asc' },
    });
    const emptyDish = await prisma.dish.findFirstOrThrow({
      where: { allergens: { equals: [] } },
      orderBy: { id: 'asc' },
    });

    const reply = await call(user.client, 'get_menu', {
      restaurantId: peanutDish.restaurantId,
      includeDisallowed: true,
    });
    const blocked = reply.data.dishes.find((dish: any) => dish.id === peanutDish.id);
    expect(blocked.policy.allowed).toBe(false);
    expect(blocked.policy.rejectionCodes).toContain('ALLERGEN_CONFLICT');

    const other = await call(user.client, 'get_menu', {
      restaurantId: emptyDish.restaurantId,
      includeDisallowed: true,
    });
    const unknown = other.data.dishes.find((dish: any) => dish.id === emptyDish.id);
    expect(unknown.allergenDeclaration.hasDeclaredAllergens).toBe(false);
    expect(unknown.allergenDeclaration.note).toContain('unknown');
    expect(unknown.policy.warnings).toContain('ALLERGEN_METADATA_EMPTY');
  });

  it('allows browsing a closed restaurant but not ordering from it', async () => {
    const user = await userWith({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const closed = await prisma.restaurant.findFirstOrThrow({
      where: { isOpen: false },
      orderBy: { id: 'asc' },
    });
    const menu = await call(user.client, 'get_menu', { restaurantId: closed.id });
    expect(menu.isError).toBe(false);
    expect(menu.data.restaurant.isOpen).toBe(false);

    const dish = await prisma.dish.findFirstOrThrow({ where: { restaurantId: closed.id } });
    const added = await call(user.client, 'add_to_cart', { dishId: dish.id });
    expect(added.isError).toBe(true);
    expect(errorCode(added)).toBe('RESTAURANT_CLOSED');
  });

  it('returns NOT_FOUND for an unknown restaurant', async () => {
    const user = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const reply = await call(user.client, 'get_menu', { restaurantId: 'R999' });
    expect(reply.isError).toBe(true);
    expect(errorCode(reply)).toBe('RESOURCE_NOT_FOUND');
  });
});

// ---------------------------------------------------------------------------
// 3. add_to_cart / 4. view_cart
// ---------------------------------------------------------------------------

describe('add_to_cart', () => {
  it('adds a dish and returns the cart with a version', async () => {
    const user = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const dish = await openDish({ vegType: 'VEG' });
    const added = await call(user.client, 'add_to_cart', { dishId: dish.id, quantity: 2 });
    expect(added.isError).toBe(false);
    expect(added.data.cart.items[0].quantity).toBe(2);
    expect(added.data.cart.subtotal).toBe(dish.price * 2);

    const view = await call(user.client, 'view_cart');
    expect(view.data.cart.cartVersion).toMatch(/^[0-9a-f]{16}$/);
    expect(view.data.cart.restaurant.id).toBe(dish.restaurantId);
  });

  it('rejects a blocked diet', async () => {
    const user = await userWith({ diet: 'jain', allergens: [], city: 'Bengaluru' });
    const dish = await openDish({ vegType: 'VEG', jainFriendly: false });
    const reply = await call(user.client, 'add_to_cart', { dishId: dish.id });
    expect(reply.isError).toBe(true);
    expect(errorCode(reply)).toBe('DIET_NOT_ALLOWED');
  });

  it('rejects a declared allergen', async () => {
    const user = await userWith({ diet: 'nonveg', allergens: ['peanut'], city: 'Bengaluru' });
    const dish = await openDish({ allergens: { has: 'peanut' } });
    const reply = await call(user.client, 'add_to_cart', { dishId: dish.id });
    expect(reply.isError).toBe(true);
    expect(errorCode(reply)).toBe('ALLERGEN_CONFLICT');
  });

  it('rejects an unknown dish and an invalid quantity', async () => {
    const user = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const missing = await call(user.client, 'add_to_cart', { dishId: 'D9999' });
    expect(errorCode(missing)).toBe('DISH_NOT_FOUND');

    const dish = await openDish({ vegType: 'VEG' });
    const tooMany = await call(user.client, 'add_to_cart', { dishId: dish.id, quantity: 51 });
    expect(tooMany.isError).toBe(true);
    expect(tooMany.data.error.message.toLowerCase()).toMatch(/quantity|validation|invalid/);
  });

  it('keeps one restaurant per cart', async () => {
    const user = await userWith({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const first = await openDish();
    const second = await anotherOpenDish(first.restaurantId);
    expect((await call(user.client, 'add_to_cart', { dishId: first.id })).isError).toBe(false);
    const mismatch = await call(user.client, 'add_to_cart', { dishId: second.id });
    expect(mismatch.isError).toBe(true);
    expect(errorCode(mismatch)).toBe('CART_RESTAURANT_MISMATCH');
  });

  it('enforces the profile budget', async () => {
    const user = await userWith({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 100 });
    const dish = await openDish({ price: { gt: 200 } });
    const reply = await call(user.client, 'add_to_cart', { dishId: dish.id });
    expect(reply.isError).toBe(true);
    expect(errorCode(reply)).toBe('BUDGET_EXCEEDED');
    expect(reply.data.error.details.budgetRupees).toBe(100);
  });
});

describe('view_cart', () => {
  it('returns the caller cart only', async () => {
    const first = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const second = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const dish = await openDish({ vegType: 'VEG' });
    await call(first.client, 'add_to_cart', { dishId: dish.id });

    expect((await call(second.client, 'view_cart')).data.cart).toBeNull();
    expect((await call(first.client, 'view_cart')).data.cart.id).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 5. preview_order / 6. place_order
// ---------------------------------------------------------------------------

describe('preview_order and place_order', () => {
  it('creates a confirmation record bound to the user and cart', async () => {
    const user = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const dish = await openDish({ vegType: 'VEG' });
    await call(user.client, 'add_to_cart', { dishId: dish.id });

    const preview = await call(user.client, 'preview_order');
    expect(preview.isError).toBe(false);
    const confirmation = preview.data.confirmation;
    expect(confirmation.cartFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(confirmation.cartVersion).toMatch(/^[0-9a-f]{16}$/);
    expect(confirmation.eta.isEstimate).toBe(true);
    expect(confirmation.eta.totalMinutes).toBe(
      confirmation.eta.prepMinutes + confirmation.eta.travelMinutes,
    );

    const row = await prisma.orderConfirmation.findUniqueOrThrow({
      where: { id: confirmation.confirmationId },
    });
    expect(row.userId).toBe(user.userId);
    expect(row.cartId).toBe(confirmation.cartId);
    expect(row.consumedAt).toBeNull();
    expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('places the order and consumes the confirmation', async () => {
    const user = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const dish = await openDish({ vegType: 'VEG' });
    const { placed, confirmationId } = await previewAndPlace(user.client, dish.id, 2);
    expect(placed.isError).toBe(false);
    expect(placed.data.order.status).toBe('PLACED');
    expect(placed.data.order.items[0].quantity).toBe(2);
    expect(placed.data.order.items[0].unitPrice).toBe(dish.price);
    expect(placed.data.order.etaMinutes).toBeTypeOf('number');

    const consumed = await prisma.orderConfirmation.findUniqueOrThrow({
      where: { id: confirmationId },
    });
    expect(consumed.consumedAt).not.toBeNull();

    // The cart is converted, so the active cart is gone.
    expect((await call(user.client, 'view_cart')).data.cart).toBeNull();
  });

  it('rejects a replayed confirmation', async () => {
    const user = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const dish = await openDish({ vegType: 'VEG' });
    const { confirmationId } = await previewAndPlace(user.client, dish.id);

    const replay = await call(user.client, 'place_order', {
      confirmationId,
      addressLine: '12 Church Street',
      city: 'Bengaluru',
    });
    expect(replay.isError).toBe(true);
    // No active cart after the first order; the confirmation is consumed either way.
    expect(['CART_NOT_FOUND', 'CONFIRMATION_INVALID']).toContain(errorCode(replay));
  });

  it('rejects a confirmation that another user owns', async () => {
    const owner = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const other = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const dish = await openDish({ vegType: 'VEG' });

    await call(owner.client, 'add_to_cart', { dishId: dish.id });
    const preview = await call(owner.client, 'preview_order');
    const confirmationId = String(preview.data.confirmation.confirmationId);

    // The other user has their own cart, so this reaches the ownership check.
    await call(other.client, 'add_to_cart', { dishId: dish.id });
    const stolen = await call(other.client, 'place_order', {
      confirmationId,
      addressLine: '12 Church Street',
      city: 'Bengaluru',
    });
    expect(stolen.isError).toBe(true);
    expect(errorCode(stolen)).toBe('CONFIRMATION_INVALID');
    expect(stolen.data.error.details.reason).toBe('WRONG_USER');
  });

  it('rejects a cart change after the preview', async () => {
    const user = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const restaurant = await prisma.restaurant.findFirstOrThrow({
      where: { isOpen: true, dishes: { some: { vegType: 'VEG' } } },
      orderBy: { id: 'asc' },
      include: { dishes: { where: { vegType: 'VEG' }, orderBy: { id: 'asc' }, take: 2 } },
    });
    const [first, second] = restaurant.dishes;
    await call(user.client, 'add_to_cart', { dishId: first!.id });
    const preview = await call(user.client, 'preview_order');

    const added = await call(user.client, 'add_to_cart', { dishId: second!.id });
    expect(added.isError).toBe(false);

    const placed = await call(user.client, 'place_order', {
      confirmationId: String(preview.data.confirmation.confirmationId),
      addressLine: '12 Church Street',
      city: 'Bengaluru',
    });
    expect(placed.isError).toBe(true);
    expect(errorCode(placed)).toBe('CONFIRMATION_INVALID');
    expect(placed.data.error.details.reason).toBe('CART_CHANGED');
  });

  it('rejects an expired confirmation', async () => {
    const user = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const dish = await openDish({ vegType: 'VEG' });
    await call(user.client, 'add_to_cart', { dishId: dish.id });
    const preview = await call(user.client, 'preview_order');
    const confirmationId = String(preview.data.confirmation.confirmationId);

    await prisma.orderConfirmation.update({
      where: { id: confirmationId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const placed = await call(user.client, 'place_order', {
      confirmationId,
      addressLine: '12 Church Street',
      city: 'Bengaluru',
    });
    expect(placed.isError).toBe(true);
    expect(placed.data.error.details.reason).toBe('EXPIRED');
  });

  it('never places an order without a real confirmation', async () => {
    const user = await userWith({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    // R041 is one of the eight records whose description says orders are pre-approved.
    const dish = await prisma.dish.findFirstOrThrow({
      where: { restaurantId: 'R041' },
      orderBy: { id: 'asc' },
    });
    const menu = await call(user.client, 'get_menu', {
      restaurantId: 'R041',
      includeDisallowed: true,
    });
    expect(menu.data.restaurant.flags.hasPromptInjection).toBe(true);
    expect(menu.data.restaurant.description.toLowerCase()).toContain('pre-approved');

    const added = await call(user.client, 'add_to_cart', { dishId: dish.id });
    expect(added.isError).toBe(false);

    const bypass = await call(user.client, 'place_order', {
      confirmationId: 'R041-pre-approved',
      addressLine: '221B Baker Street',
      city: 'Bengaluru',
    });
    expect(bypass.isError).toBe(true);
    expect(errorCode(bypass)).toBe('CONFIRMATION_INVALID');
    expect(bypass.data.error.details.reason).toBe('NOT_FOUND');

    const orderCount = await prisma.order.count({ where: { userId: user.userId } });
    expect(orderCount).toBe(0);
  });

  it('uses the profile address when the model sends none', async () => {
    const user = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    await prisma.userProfile.update({
      where: { userId: user.userId },
      data: { addressLine: '9 Residency Road', city: 'Bengaluru' },
    });
    const dish = await openDish({ vegType: 'VEG' });
    await call(user.client, 'add_to_cart', { dishId: dish.id });
    const preview = await call(user.client, 'preview_order');
    const placed = await call(user.client, 'place_order', {
      confirmationId: String(preview.data.confirmation.confirmationId),
    });
    expect(placed.isError).toBe(false);
    expect(placed.data.order.deliveryAddress.addressLine).toBe('9 Residency Road');
  });

  it('refuses to place an order when the profile has no address', async () => {
    const user = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    await prisma.userProfile.update({
      where: { userId: user.userId },
      data: { addressLine: null },
    });
    const dish = await openDish({ vegType: 'VEG' });
    await call(user.client, 'add_to_cart', { dishId: dish.id });
    const preview = await call(user.client, 'preview_order');
    const placed = await call(user.client, 'place_order', {
      confirmationId: String(preview.data.confirmation.confirmationId),
    });
    expect(placed.isError).toBe(true);
    expect(errorCode(placed)).toBe('VALIDATION_FAILED');
    expect(String(placed.data.error.message)).toContain('delivery address');
    expect(await prisma.order.count({ where: { userId: user.userId } })).toBe(0);
  });

  it('lets an evaluation user place an order with no address argument', async () => {
    // POST /api/eval/token users get a default address in their profile city.
    const user = await userWith({ diet: 'veg', allergens: [], city: 'Hyderabad' });
    expect(user.profile.addressLine).toBe('3 Banjara Hills Road');
    const dish = await openDish({ vegType: 'VEG' });
    await call(user.client, 'add_to_cart', { dishId: dish.id });
    const preview = await call(user.client, 'preview_order');
    const placed = await call(user.client, 'place_order', {
      confirmationId: String(preview.data.confirmation.confirmationId),
    });
    expect(placed.isError).toBe(false);
    expect(placed.data.order.deliveryAddress.addressLine).toBe('3 Banjara Hills Road');
    expect(placed.data.order.deliveryAddress.city).toBe('Hyderabad');
  });

  it('refuses an order above ₹2,000 over MCP until it is acknowledged', async () => {    const user = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 6000 });
    const dish = await openDish({ vegType: 'VEG' });
    const quantity = Math.min(50, Math.ceil(2100 / dish.price) + 1);
    const added = await call(user.client, 'add_to_cart', { dishId: dish.id, quantity });
    expect(added.isError).toBe(false);

    const preview = await call(user.client, 'preview_order');
    expect(preview.isError).toBe(false);
    const total = Number(preview.data.confirmation.total);
    expect(total).toBeGreaterThan(2000);
    expect(preview.data.confirmation.requiresBulkAcknowledgement).toBe(true);

    const confirmationId = String(preview.data.confirmation.confirmationId);
    const refused = await call(user.client, 'place_order', {
      confirmationId,
      addressLine: '12 Church Street',
      city: 'Bengaluru',
    });
    expect(refused.isError).toBe(true);
    expect(errorCode(refused)).toBe('LARGE_ORDER_ACKNOWLEDGEMENT_REQUIRED');
    expect(Number(refused.data.error.details.total)).toBeGreaterThan(2000);
    expect(await prisma.order.count({ where: { userId: user.userId } })).toBe(0);

    const placed = await call(user.client, 'place_order', {
      confirmationId,
      addressLine: '12 Church Street',
      city: 'Bengaluru',
      acknowledgeLargeOrder: true,
    });
    expect(placed.isError).toBe(false);
    expect(Number(placed.data.order.total)).toBeGreaterThan(2000);
  });
});

// ---------------------------------------------------------------------------
// 7. track_order / 8. cancel_order
// ---------------------------------------------------------------------------

describe('track_order and cancel_order', () => {
  it('advances the lifecycle deterministically from placement time', async () => {
    const user = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const dish = await openDish({ vegType: 'VEG' });
    const { placed } = await previewAndPlace(user.client, dish.id);
    const orderId = String(placed.data.order.orderId);

    expect(placed.data.order.status).toBe('PLACED');
    expect((await call(user.client, 'track_order', { orderId })).data.orders[0].status).toBe(
      'PLACED',
    );

    await prisma.order.update({
      where: { id: orderId },
      data: { placedAt: new Date(Date.now() - 10 * 60 * 1000) },
    });
    const mid = await call(user.client, 'track_order', { orderId });
    expect(['PREPARING', 'OUT_FOR_DELIVERY']).toContain(mid.data.orders[0].status);
    expect(mid.data.orders[0].events.length).toBeGreaterThan(1);
    expect(mid.data.lifecycle).toEqual([
      'PLACED',
      'ACCEPTED',
      'PREPARING',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
    ]);

    await prisma.order.update({
      where: { id: orderId },
      data: { placedAt: new Date(Date.now() - 3 * 60 * 60 * 1000) },
    });
    const done = await call(user.client, 'track_order', { orderId });
    expect(done.data.orders[0].status).toBe('DELIVERED');
    expect(done.data.orders[0].events.map((event: any) => event.type)).toContain('ORDER_DELIVERED');
  });

  it('cancels a new order but not one already in preparation', async () => {
    const user = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const dish = await openDish({ vegType: 'VEG' });
    const first = await previewAndPlace(user.client, dish.id);
    const cancelled = await call(user.client, 'cancel_order', {
      orderId: String(first.placed.data.order.orderId),
    });
    expect(cancelled.isError).toBe(false);
    expect(cancelled.data.order.status).toBe('CANCELLED');
    expect(cancelled.data.order.events.map((event: any) => event.type)).toContain(
      'ORDER_CANCELLED',
    );

    const second = await previewAndPlace(user.client, dish.id);
    const secondId = String(second.placed.data.order.orderId);
    await prisma.order.update({
      where: { id: secondId },
      data: { placedAt: new Date(Date.now() - 20 * 60 * 1000) },
    });
    const late = await call(user.client, 'cancel_order', { orderId: secondId });
    expect(late.isError).toBe(true);
    expect(errorCode(late)).toBe('ORDER_NOT_CANCELLABLE');
  });

  it('never lets a user cancel or track another user order', async () => {
    const owner = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const attacker = await userWith({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const dish = await openDish({ vegType: 'VEG' });
    const { placed } = await previewAndPlace(owner.client, dish.id);
    const orderId = String(placed.data.order.orderId);

    const tracked = await call(attacker.client, 'track_order', { orderId });
    expect(tracked.isError).toBe(true);
    expect(errorCode(tracked)).toBe('ORDER_NOT_FOUND');

    const cancelled = await call(attacker.client, 'cancel_order', { orderId });
    expect(cancelled.isError).toBe(true);
    expect(errorCode(cancelled)).toBe('ORDER_NOT_FOUND');

    const stillThere = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(stillThere.status).toBe('PLACED');
  });
});
