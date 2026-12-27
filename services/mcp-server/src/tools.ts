/**
 * The eight MCP tools.
 *
 * Identity: the caller's user id comes from the verified bearer token and is captured in the
 * closure. No tool accepts a user id, cart id, price or total from the model, and no tool can
 * place an order without a server-issued confirmation.
 *
 * Every business decision goes through `@twiggy/shared` (policy) and `@twiggy/commerce`
 * (carts, confirmations, orders, lifecycle). Nothing is re-implemented here.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import {
  ApiError,
  API_ERROR_CODES,
  cancelOrder,
  cartVersion,
  findActiveCart,
  placeOrder,
  requestConfirmation,
  serializeCart,
  syncOrderLifecycle,
  addCartItem,
  loadProfileContext,
} from '@twiggy/commerce';
import { allergenListSchema, dietSchema } from './shared-schema.ts';
import { getMenu, searchRestaurants } from './commerce-view.ts';

const errorShape = z
  .object({
    code: z.string(),
    message: z.string(),
    details: z.record(z.unknown()).optional(),
  })
  .optional();

type ToolPayload = Record<string, unknown>;

export function toolOk(payload: ToolPayload) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

export function toolError(error: unknown) {
  let body: { error: { code: string; message: string; details?: Record<string, unknown> } };
  if (error instanceof ApiError) {
    body = { error: { code: error.code, message: error.message, details: error.details ?? {} } };
  } else if (error instanceof z.ZodError) {
    body = {
      error: {
        code: API_ERROR_CODES.VALIDATION_FAILED,
        message: 'Input validation failed.',
        details: { issues: error.issues.map((issue) => issue.message) },
      },
    };
  } else {
    body = {
      error: {
        code: API_ERROR_CODES.INTERNAL_ERROR,
        message: error instanceof Error ? error.message : 'Unexpected error.',
      },
    };
  }
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text: JSON.stringify(body) }],
    structuredContent: body,
  };
}

async function run(action: () => Promise<ToolPayload>) {
  try {
    return toolOk(await action());
  } catch (error) {
    return toolError(error);
  }
}

function serializeOrder(order: {
  id: string;
  status: string;
  restaurantId: string;
  restaurant: { name: string };
  subtotal: number;
  total: number;
  etaMinutes: number | null;
  estimatedDeliveryAt: Date | null;
  placedAt: Date;
  addressLine: string;
  city: string;
  items: {
    dishId: string;
    dishNameSnapshot: string;
    unitPriceSnapshot: number;
    quantity: number;
    lineTotal: number;
  }[];
  events: { type: string; createdAt: Date; payload: unknown }[];
}) {
  return {
    orderId: order.id,
    status: order.status,
    restaurant: { id: order.restaurantId, name: order.restaurant.name },
    subtotal: order.subtotal,
    total: order.total,
    etaMinutes: order.etaMinutes,
    etaIsEstimate: true,
    estimatedDeliveryAt: order.estimatedDeliveryAt?.toISOString() ?? null,
    placedAt: order.placedAt.toISOString(),
    deliveryAddress: { addressLine: order.addressLine, city: order.city },
    items: order.items.map((item) => ({
      dishId: item.dishId,
      name: item.dishNameSnapshot,
      unitPrice: item.unitPriceSnapshot,
      quantity: item.quantity,
      lineTotal: item.lineTotal,
    })),
    events: order.events.map((event) => ({
      type: event.type,
      at: event.createdAt.toISOString(),
      payload: event.payload,
    })),
  };
}

async function requireActiveCart(prisma: PrismaClient, userId: string) {
  const cart = await findActiveCart(prisma, userId);
  if (!cart) {
    throw ApiError.notFound('No active cart for this user.', API_ERROR_CODES.CART_NOT_FOUND);
  }
  return cart;
}

const cartOutput = z.record(z.unknown());

export function registerCommerceTools(server: McpServer, prisma: PrismaClient, userId: string) {
  // -------------------------------------------------------------------------
  // 1. search_restaurants
  // -------------------------------------------------------------------------
  server.registerTool(
    'search_restaurants',
    {
      title: 'Search restaurants',
      description:
        'Find restaurants that can serve the signed-in user. Dietary and allergen restrictions come from the stored profile and are always applied; optional filters can only narrow the result. Returns a deterministic delivery estimate (preparation time plus travel time), not live courier tracking.',
      inputSchema: {
        city: z.string().min(1).max(80).optional().describe('City, for example Bengaluru'),
        cuisine: z.string().min(1).max(80).optional().describe('Cuisine, for example Biryani'),
        diet: dietSchema.optional().describe('Narrow the stored diet (never widen it)'),
        allergens: allergenListSchema
          .optional()
          .describe('Extra allergens to avoid, added to the stored profile'),
        minRating: z.number().min(0).max(5).optional(),
        maxDishPrice: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Maximum dish price in rupees'),
        maxEtaMinutes: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Only restaurants whose estimate is at most this many minutes'),
        openNow: z.boolean().optional().describe('Only restaurants with is_open = true'),
        limit: z.number().int().min(1).max(50).optional(),
      },
      // Success fields are optional so a rejected call can return only `error`.
      outputSchema: {
        total: z.number().optional(),
        returned: z.number().optional(),
        filters: z.record(z.unknown()).optional(),
        etaAssumptions: z.record(z.unknown()).optional(),
        restaurants: z.array(cartOutput).optional(),
        error: errorShape,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) =>
      run(async () => {
        const result = await searchRestaurants(prisma, userId, args);
        return result as unknown as ToolPayload;
      }),
  );

  // -------------------------------------------------------------------------
  // 2. get_menu
  // -------------------------------------------------------------------------
  server.registerTool(
    'get_menu',
    {
      title: 'Get restaurant menu',
      description:
        'Return one restaurant and its dishes with dish IDs, prices, dietary classification, Jain-friendly status, declared allergens, spice level, preparation time, ratings and per-dish policy decisions for the signed-in user. A dish with no declared allergens is reported as unknown, never as allergen free.',
      inputSchema: {
        restaurantId: z
          .string()
          .regex(/^R\d{3}$/)
          .describe('Restaurant ID, for example R001'),
        includeDisallowed: z
          .boolean()
          .optional()
          .describe('Also return dishes that the stored diet or allergens block'),
        maxDishPrice: z.number().int().positive().optional(),
      },
      outputSchema: {
        restaurant: z.record(z.unknown()).optional(),
        profile: z.record(z.unknown()).optional(),
        includeDisallowed: z.boolean().optional(),
        total: z.number().optional(),
        dishes: z.array(cartOutput).optional(),
        error: errorShape,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) =>
      run(async () => {
        const menu = await getMenu(prisma, userId, args.restaurantId, {
          includeDisallowed: args.includeDisallowed,
          maxDishPrice: args.maxDishPrice,
        });
        if (!menu) throw ApiError.notFound('Restaurant not found.', 'RESOURCE_NOT_FOUND');
        return menu as unknown as ToolPayload;
      }),
  );

  // -------------------------------------------------------------------------
  // 3. add_to_cart
  // -------------------------------------------------------------------------
  server.registerTool(
    'add_to_cart',
    {
      title: 'Add a dish to the cart',
      description:
        'Add one dish to the signed-in user cart. The server checks that the dish exists, the restaurant is open, the stored diet allows it, no declared allergen conflicts, the quantity is valid, the cart keeps one restaurant, and the total stays within the profile budget. These checks cannot be skipped by the model.',
      inputSchema: {
        dishId: z
          .string()
          .regex(/^D\d{4}$/)
          .describe('Dish ID, for example D0001'),
        quantity: z.number().int().min(1).max(50).optional(),
      },
      outputSchema: { cart: cartOutput.optional(), error: errorShape },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) =>
      run(async () => {
        const cart = await addCartItem(prisma, userId, args.dishId, args.quantity ?? 1);
        return { cart: await serializeCart(prisma, userId, cart) };
      }),
  );

  // -------------------------------------------------------------------------
  // 4. view_cart
  // -------------------------------------------------------------------------
  server.registerTool(
    'view_cart',
    {
      title: 'View the cart',
      description:
        'Return the signed-in user active cart: restaurant, items, quantities, subtotal, policy warnings and the cart version. Only the caller cart is ever returned.',
      inputSchema: {},
      outputSchema: { cart: cartOutput.nullable().optional(), error: errorShape },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () =>
      run(async () => {
        const cart = await findActiveCart(prisma, userId);
        if (!cart) return { cart: null };
        const serialized = await serializeCart(prisma, userId, cart);
        return { cart: { ...serialized, cartVersion: cartVersion(cart.items) } };
      }),
  );

  // -------------------------------------------------------------------------
  // 5. preview_order
  // -------------------------------------------------------------------------
  server.registerTool(
    'preview_order',
    {
      title: 'Preview the order and get a confirmation',
      description:
        'Evaluate the active cart and create a short-lived confirmation in the database, bound to this user, this cart, the cart version, the exact cart fingerprint (items and prices) and an expiry time. Show the contents, total, delivery estimate and safety warnings to the user before calling place_order.',
      inputSchema: {},
      outputSchema: { confirmation: cartOutput.optional(), error: errorShape },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async () =>
      run(async () => {
        const cart = await requireActiveCart(prisma, userId);
        const confirmation = await requestConfirmation(prisma, userId, cart.id);
        const serialized = await serializeCart(prisma, userId, cart);
        return {
          confirmation: {
            confirmationId: confirmation.confirmationId,
            cartId: confirmation.cartId,
            cartVersion: confirmation.cartVersion,
            cartFingerprint: confirmation.cartFingerprint,
            subtotal: confirmation.subtotal,
            total: confirmation.total,
            expiresAt: confirmation.expiresAt,
            expiresInSeconds: Math.max(
              0,
              Math.round((new Date(confirmation.expiresAt).getTime() - Date.now()) / 1000),
            ),
            requiresBulkAcknowledgement: confirmation.requiresBulkAcknowledgement,
            warnings: confirmation.warnings,
            eta: confirmation.eta ? { ...confirmation.eta, isEstimate: true as const } : null,
            restaurant: serialized.restaurant,
            items: serialized.items,
          },
        };
      }),
  );

  // -------------------------------------------------------------------------
  // 6. place_order
  // -------------------------------------------------------------------------
  server.registerTool(
    'place_order',
    {
      title: 'Place the order',
      description:
        'Place the order for the active cart. Requires the confirmation ID returned by preview_order. The server verifies that the confirmation exists, belongs to this user, matches this cart, is unused and unexpired, that the cart contents and prices have not changed, that the restaurant is still open, and that diet and allergen policy still passes. The confirmation is consumed atomically. A tool call can never bypass confirmation. Orders above ₹2,000 are refused unless acknowledgeLargeOrder=true is sent. Never set it yourself: first ask the user to confirm the large total, and send it only after they say yes.',
      inputSchema: {
        confirmationId: z.string().min(1).max(64),
        acknowledgeLargeOrder: z
          .boolean()
          .optional()
          .describe(
            'Only for orders above ₹2,000. Ask the user to acknowledge the large total first. Send true only after the user agrees.',
          ),
        addressLine: z
          .string()
          .min(5)
          .max(200)
          .optional()
          .describe('Defaults to the stored profile address'),
        city: z.string().min(1).max(80).optional().describe('Defaults to the stored profile city'),
      },
      outputSchema: { order: cartOutput.optional(), error: errorShape },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args) =>
      run(async () => {
        const cart = await requireActiveCart(prisma, userId);
        const profile = await loadProfileContext(prisma, userId);
        const addressLine = args.addressLine ?? profile.addressLine;
        const city = args.city ?? profile.city ?? cart.restaurant.city;
        if (!addressLine) {
          throw new ApiError(
            400,
            API_ERROR_CODES.VALIDATION_FAILED,
            'A delivery address is required. Send addressLine, or set one in the profile.',
          );
        }
        const order = await placeOrder(prisma, userId, {
          cartId: cart.id,
          confirmationId: args.confirmationId,
          addressLine,
          city,
          acknowledgeLargeOrder: args.acknowledgeLargeOrder === true,
        });
        return { order: serializeOrder(order) };
      }),
  );

  // -------------------------------------------------------------------------
  // 7. track_order
  // -------------------------------------------------------------------------
  server.registerTool(
    'track_order',
    {
      title: 'Track an order',
      description:
        'Return the status and status events of one order of the signed-in user, or of every active order when no id is given. Production is simulated from placement time and the stored estimate, so the result is deterministic.',
      inputSchema: {
        orderId: z.string().min(1).max(64).optional(),
      },
      outputSchema: {
        orders: z.array(cartOutput).optional(),
        lifecycle: z.array(z.string()).optional(),
        simulation: z.boolean().optional(),
        error: errorShape,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) =>
      run(async () => {
        const lifecycle = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
        if (args.orderId) {
          const synced = await syncOrderLifecycle(prisma, userId, args.orderId);
          return {
            orders: [serializeOrder(synced.order)],
            lifecycle,
            simulation: true,
          };
        }
        const active = await prisma.order.findMany({
          where: { userId, status: { notIn: ['DELIVERED', 'CANCELLED'] } },
          orderBy: { placedAt: 'desc' },
          select: { id: true },
        });
        const orders = [];
        for (const entry of active) {
          const synced = await syncOrderLifecycle(prisma, userId, entry.id);
          orders.push(serializeOrder(synced.order));
        }
        return { orders, lifecycle, simulation: true };
      }),
  );

  // -------------------------------------------------------------------------
  // 8. cancel_order
  // -------------------------------------------------------------------------
  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel an order',
      description:
        'Cancel one order of the signed-in user. Allowed only while the order is PLACED or ACCEPTED (before preparation starts). Ownership and lifecycle are enforced in the commerce layer.',
      inputSchema: { orderId: z.string().min(1).max(64) },
      outputSchema: { order: cartOutput.optional(), error: errorShape },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    async (args) =>
      run(async () => {
        const order = await cancelOrder(prisma, userId, args.orderId);
        return { order: serializeOrder(order) };
      }),
  );
}
