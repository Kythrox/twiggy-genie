/**
 * Server-side sessions.
 *
 * The browser only holds an opaque session id in an HttpOnly cookie. The bearer token that
 * authenticates against the MCP server stays in this process, so no token and no provider key
 * ever reaches browser code.
 */
import { randomUUID } from 'node:crypto';
import type { ToolTrace } from './events.ts';
import type { ParsedIntent } from './intents.ts';

export interface ProfileView {
  diet: string;
  allergens: string[];
  addressLine: string | null;
  city: string | null;
  lat: number | null;
  lng: number | null;
  budgetRupees: number | null;
}

export interface SessionUser {
  id: string;
  email: string;
  displayName: string | null;
  profile: ProfileView | null;
}

export interface PendingOrder {
  confirmationId: string;
  cartId: string;
  cartVersion: string;
  total: number;
  requiresBulkAcknowledgement: boolean;
  etaMinutes: number | null;
  warnings: string[];
  restaurantName: string;
  items: { name: string; quantity: number; lineTotal: number }[];
  expiresAt: string;
  createdAt: string;
}

export interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  tools: ToolTrace[];
  createdAt: string;
}

export interface PlannerMemory {
  lastRestaurantId?: string;
  lastRestaurantName?: string;
  lastAddedDishIds: string[];
  lastCity?: string;
  awaitingClear?: { restaurantId: string; restaurantName: string };
  pendingRequest?: ParsedIntent;
}

export interface Session {
  id: string;
  token: string;
  user: SessionUser;
  createdAt: number;
  lastSeenAt: number;
  turns: ChatTurn[];
  pending: PendingOrder | null;
  memory: PlannerMemory;
}

const MAX_TURNS = 60;

export class SessionStore {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly ttlSeconds: number) {}

  create(user: SessionUser, token: string): Session {
    const now = Date.now();
    const session: Session = {
      id: randomUUID(),
      token,
      user,
      createdAt: now,
      lastSeenAt: now,
      turns: [],
      pending: null,
      memory: { lastAddedDishIds: [] },
    };
    this.sessions.set(session.id, session);
    return session;
  }

  get(id: string | undefined): Session | null {
    if (!id) return null;
    const session = this.sessions.get(id);
    if (!session) return null;
    if (Date.now() - session.lastSeenAt > this.ttlSeconds * 1000) {
      this.sessions.delete(id);
      return null;
    }
    session.lastSeenAt = Date.now();
    return session;
  }

  delete(id: string): void {
    this.sessions.delete(id);
  }

  sweep(): void {
    const cutoff = Date.now() - this.ttlSeconds * 1000;
    for (const [id, session] of this.sessions) {
      if (session.lastSeenAt < cutoff) this.sessions.delete(id);
    }
  }

  get size(): number {
    return this.sessions.size;
  }

  addTurn(session: Session, turn: Omit<ChatTurn, 'id' | 'createdAt'>): ChatTurn {
    const record: ChatTurn = {
      ...turn,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
    };
    session.turns.push(record);
    if (session.turns.length > MAX_TURNS) session.turns.splice(0, session.turns.length - MAX_TURNS);
    return record;
  }
}
