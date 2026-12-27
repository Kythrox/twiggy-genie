/** Read-only views and the state snapshot sent to the browser. */
import type { Emit } from './events.ts';
import type { McpConnection } from './mcp.ts';
import type { ChatTurn, PendingOrder, Session } from './sessions.ts';

export interface CartDishView {
  id: string;
  name: string;
  price: number;
  vegType: string;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  hasDeclaredAllergens: boolean;
  prepMinutes: number;
  rating: number;
  restaurantId?: string;
}

export interface CartLineView {
  dish: CartDishView;
  quantity: number;
  lineTotal: number;
}

export interface CartView {
  id: string;
  status: string;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    rating: number;
    isOpen: boolean;
    description?: string;
    flags?: { hasPromptInjection: boolean };
  };
  items: CartLineView[];
  subtotal: number;
  total: number;
  orderable: boolean;
  policy: { rejectionCodes: string[]; warnings: string[] };
  cartVersion?: string | null;
}

/** Fields the browser must never receive. */
const PRIVATE_KEYS = new Set([
  'confirmationId',
  'cartFingerprint',
  'priceFingerprint',
  'cartId',
  'cartVersion',
]);

/** Recursively drop server-side identifiers before sending a payload to the browser. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => redact(entry));
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (PRIVATE_KEYS.has(key)) continue;
      result[key] = redact(entry);
    }
    return result;
  }
  return value;
}

export type PublicPending = Omit<PendingOrder, 'confirmationId' | 'cartId' | 'cartVersion'>;

export interface StateSnapshot {
  user: Session['user'];
  cart: CartView | null;
  pending: PublicPending | null;
  turns: ChatTurn[];
}

export function publicPending(pending: PendingOrder | null): PublicPending | null {
  return pending ? (redact(pending) as PublicPending) : null;
}

/** Current cart from the MCP `view_cart` tool. Never a direct database read. */
export async function fetchCart(mcp: McpConnection): Promise<CartView | null> {
  const data = await mcp.call('view_cart');
  return (data.cart as CartView | null | undefined) ?? null;
}

export async function buildState(session: Session, mcp: McpConnection): Promise<StateSnapshot> {
  let cart: CartView | null = null;
  try {
    cart = await fetchCart(mcp);
  } catch {
    cart = null;
  }
  return {
    user: session.user,
    cart,
    pending: publicPending(session.pending),
    turns: redact(session.turns) as ChatTurn[],
  };
}

export interface StateDeps {
  session: Session;
  mcp: McpConnection;
  emit: Emit;
}

export async function emitState(deps: StateDeps): Promise<StateSnapshot> {
  const snapshot = await buildState(deps.session, deps.mcp);
  deps.emit('state', snapshot);
  return snapshot;
}
