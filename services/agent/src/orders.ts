/**
 * Order confirmation helpers for the agent runtime.
 *
 * The confirmation id is created by `preview_order` on the MCP server and kept in the session
 * on this server. It is never sent to the browser and never shown to a language model. Placing
 * an order is only possible through `placePendingOrder`, which the approval button and an
 * explicit "confirm" message both use.
 */
import { AgentError } from './errors.ts';
import { startTool, type Emit, type ToolTrace } from './events.ts';
import type { McpConnection } from './mcp.ts';
import type { PendingOrder, Session } from './sessions.ts';

export interface OrderItemView {
  dishId: string;
  name: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
}

export interface OrderView {
  orderId: string;
  status: string;
  restaurant: { id: string; name: string };
  subtotal: number;
  total: number;
  etaMinutes: number | null;
  etaIsEstimate: boolean;
  estimatedDeliveryAt: string | null;
  placedAt: string;
  deliveryAddress: { addressLine: string; city: string };
  items: OrderItemView[];
  events: { type: string; at: string; payload: unknown }[];
}

interface PreviewConfirmation {
  confirmationId: string;
  cartId: string;
  cartVersion: string;
  total: number;
  expiresAt: string;
  requiresBulkAcknowledgement: boolean;
  warnings: string[];
  eta: { totalMinutes: number } | null;
  restaurant: { name: string };
  items: {
    dish: { name: string };
    quantity: number;
    lineTotal: number;
  }[];
}

/** Build the server-side pending order from a `preview_order` result. */
export function pendingFromPreview(confirmation: PreviewConfirmation): PendingOrder {
  return {
    confirmationId: confirmation.confirmationId,
    cartId: confirmation.cartId,
    cartVersion: confirmation.cartVersion,
    total: confirmation.total,
    requiresBulkAcknowledgement: confirmation.requiresBulkAcknowledgement,
    etaMinutes: confirmation.eta?.totalMinutes ?? null,
    warnings: confirmation.warnings ?? [],
    restaurantName: confirmation.restaurant.name,
    items: confirmation.items.map((item) => ({
      name: item.dish.name,
      quantity: item.quantity,
      lineTotal: item.lineTotal,
    })),
    expiresAt: confirmation.expiresAt,
    createdAt: new Date().toISOString(),
  };
}

export interface OrderToolDeps {
  session: Session;
  mcp: McpConnection;
  emit: Emit;
}

/** Create a fresh confirmation with the MCP `preview_order` tool and remember it. */
export async function requestPreviewWithTool(
  deps: OrderToolDeps,
): Promise<{ pending: PendingOrder; trace: ToolTrace }> {
  const run = startTool(deps.emit, 'preview_order', 'Preparing the order summary', {});
  try {
    const data = await deps.mcp.call('preview_order');
    const confirmation = data.confirmation as PreviewConfirmation | undefined;
    if (!confirmation?.confirmationId) {
      throw new AgentError(502, 'PREVIEW_FAILED', 'The MCP server returned no confirmation.');
    }
    const pending = pendingFromPreview(confirmation);
    deps.session.pending = pending;
    const trace = run.success(
      `${pending.restaurantName} · ${pending.items.length} line${pending.items.length === 1 ? '' : 's'} · total ₹${pending.total}`,
      { result: confirmation },
    );
    return { pending, trace };
  } catch (error) {
    if (error instanceof AgentError) run.fail(error.code, error.message);
    else run.fail('PREVIEW_FAILED', 'Could not prepare the order summary.');
    throw error;
  }
}

export interface PlaceResult {
  order: OrderView;
  trace: ToolTrace;
}

/**
 * Place the pending order. The only code path that calls the MCP `place_order` tool.
 * Throws AgentError with code BULK_ACKNOWLEDGEMENT_REQUIRED, NO_PENDING_ORDER,
 * DELIVERY_ADDRESS_REQUIRED or CONFIRMATION_EXPIRED before calling the tool when applicable.
 */
export async function placePendingOrder(
  deps: OrderToolDeps,
  options: { acknowledgeBulk?: boolean } = {},
): Promise<PlaceResult> {
  const session = deps.session;
  const pending = session.pending;

  if (!pending) {
    throw AgentError.conflict('NO_PENDING_ORDER', 'There is no order waiting for approval.');
  }
  if (new Date(pending.expiresAt).getTime() <= Date.now()) {
    session.pending = null;
    throw AgentError.conflict(
      'CONFIRMATION_EXPIRED',
      'The order summary expired before it was approved.',
    );
  }
  if (pending.requiresBulkAcknowledgement && !options.acknowledgeBulk) {
    throw AgentError.conflict(
      'BULK_ACKNOWLEDGEMENT_REQUIRED',
      'This order is above ₹2,000. A second confirmation for large orders is required.',
      { total: pending.total },
    );
  }
  const addressLine = session.user.profile?.addressLine;
  const city = session.user.profile?.city;
  if (!addressLine || !city) {
    throw new AgentError(
      409,
      'DELIVERY_ADDRESS_REQUIRED',
      'Add a delivery address and city in your profile before placing the order.',
    );
  }

  const run = startTool(deps.emit, 'place_order', 'Placing the order', {
    addressLine,
    city,
    // The confirmation id is server-side; the UI and the model never see it.
    confirmationId: 'held by the runtime',
  });
  try {
    const data = await deps.mcp.call('place_order', {
      confirmationId: pending.confirmationId,
      addressLine,
      city,
      // The commerce layer requires this separate flag above ₹2,000. The runtime sets it only
      // after the approval path recorded the user's explicit bulk acknowledgement.
      acknowledgeLargeOrder: options.acknowledgeBulk === true,
    });
    const order = data.order as OrderView;
    session.pending = null;
    session.memory = { lastAddedDishIds: [] };
    const trace = run.success(
      `Order ${order.orderId.slice(-6)} placed at ${order.restaurant.name} · ₹${order.total}`,
      { result: order },
    );
    return { order, trace };
  } catch (error) {
    session.pending = null;
    if (error instanceof AgentError) run.fail(error.code, error.message);
    else run.fail('ORDER_FAILED', 'The order could not be placed.');
    throw error;
  }
}
