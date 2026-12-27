/**
 * HTTP client for the existing commerce API.
 *
 * The agent uses the MCP server for every commerce capability that has an MCP tool. Two
 * operations have no MCP tool: setting a line quantity and removing a line. Those use the
 * existing API endpoints, which run the same commerce services, so there is no second backend
 * and no direct database write from browser code.
 */
import { AgentError } from './errors.ts';

export interface ApiProfile {
  diet: string;
  allergens: string[];
  addressLine: string | null;
  city: string | null;
  lat: number | null;
  lng: number | null;
  budgetRupees: number | null;
}

export interface ApiUser {
  id: string;
  email: string;
  displayName: string | null;
  profile: ApiProfile | null;
}

export interface ApiOrderItem {
  dishId: string;
  dishNameSnapshot: string;
  unitPriceSnapshot: number;
  quantity: number;
  lineTotal: number;
}

export interface ApiOrder {
  id: string;
  status: string;
  restaurantId: string;
  restaurant?: { id: string; name: string; city?: string; isOpen?: boolean };
  subtotal: number;
  total: number;
  etaMinutes: number | null;
  distanceKm: number | null;
  estimatedDeliveryAt: string | null;
  placedAt: string;
  cancelledAt: string | null;
  addressLine: string;
  city: string;
  items: ApiOrderItem[];
  events: { type: string; createdAt: string }[];
}

interface ErrorBody {
  error?: { code?: string; message?: string; details?: Record<string, unknown> };
}

async function parse<T>(response: Response): Promise<T> {
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  if (!response.ok) {
    const error = (body as ErrorBody | null)?.error;
    throw new AgentError(
      response.status,
      error?.code ?? 'API_ERROR',
      error?.message ?? `The commerce API returned ${response.status}.`,
      error?.details,
    );
  }
  return body as T;
}

export class CommerceClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token?: string,
  ) {}

  async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
    };
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, { ...init, headers });
    } catch (error) {
      throw new AgentError(
        503,
        'COMMERCE_UNAVAILABLE',
        `The commerce API is not reachable at ${this.baseUrl}. Start it with "npm start".`,
        { cause: error instanceof Error ? error.message : String(error) },
      );
    }
    return parse<T>(response);
  }

  async me(): Promise<ApiUser> {
    const body = await this.request<{ user: ApiUser }>('/me');
    return body.user;
  }

  async updateProfile(patch: Record<string, unknown>): Promise<ApiProfile> {
    const body = await this.request<{ profile: ApiProfile }>('/me/profile', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return body.profile;
  }

  async listOrders(): Promise<ApiOrder[]> {
    const body = await this.request<{ orders: ApiOrder[] }>('/orders');
    return body.orders;
  }

  async setCartItem(dishId: string, quantity: number): Promise<unknown> {
    return this.request(`/cart/items/${encodeURIComponent(dishId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ quantity }),
    });
  }

  async removeCartItem(dishId: string): Promise<unknown> {
    return this.request(`/cart/items/${encodeURIComponent(dishId)}`, { method: 'DELETE' });
  }

  async clearCart(): Promise<void> {
    try {
      await this.request('/cart', { method: 'DELETE' });
    } catch (error) {
      // No active cart is the desired end state.
      if (error instanceof AgentError && error.code === 'CART_NOT_FOUND') return;
      throw error;
    }
  }
}

export interface AuthResult {
  token: string;
  user: ApiUser;
}

export async function apiRegister(
  baseUrl: string,
  input: {
    email: string;
    password: string;
    displayName?: string;
    profile: Record<string, unknown>;
  },
): Promise<AuthResult> {
  return new CommerceClient(baseUrl).request<AuthResult>('/auth/register', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function apiLogin(
  baseUrl: string,
  input: { email: string; password: string },
): Promise<AuthResult> {
  return new CommerceClient(baseUrl).request<AuthResult>('/auth/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/** Uses the existing evaluation endpoint, so a demo account runs the real auth path. */
export async function apiEvalToken(
  baseUrl: string,
  input: { diet: string; allergens: string[]; city: string; budget?: number },
): Promise<AuthResult> {
  return new CommerceClient(baseUrl).request<AuthResult>('/api/eval/token', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}
