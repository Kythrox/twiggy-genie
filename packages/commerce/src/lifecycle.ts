/**
 * Order lifecycle.
 *
 * PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
 *
 * The status is a function of the time since `placedAt` and the stored ETA, so the same order
 * always reaches the same status at the same time. Tests can pass `now` to jump forward without
 * sleeping. Status changes are appended to `order_events`, so the trail is auditable.
 *
 * A closed restaurant never accepts an order: an order from a restaurant that is closed now is
 * cancelled instead of being accepted.
 */
import type { PrismaClient, OrderStatus } from '@prisma/client';
import { env } from './env.ts';
import { API_ERROR_CODES, ApiError } from './errors.ts';
import { getOrder, orderInclude } from './orders.ts';

export const LIFECYCLE_ORDER: readonly OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

export const CANCELLABLE_STATUSES: readonly OrderStatus[] = ['PLACED', 'ACCEPTED'];

const EVENT_FOR_STATUS = {
  ACCEPTED: 'ORDER_ACCEPTED',
  PREPARING: 'ORDER_PREPARING',
  OUT_FOR_DELIVERY: 'ORDER_OUT_FOR_DELIVERY',
  DELIVERED: 'ORDER_DELIVERED',
} as const;

function dispatchDelaySeconds(etaMinutes: number | null): number {
  return Math.max(env.orderDispatchSeconds, (etaMinutes ?? 0) * 60);
}

/** All status timestamps for one order, as offsets from `placedAt`. */
export function lifecycleSchedule(placedAt: Date, etaMinutes: number | null) {
  const at = (seconds: number) => new Date(placedAt.getTime() + seconds * 1000);
  const dispatchSeconds = dispatchDelaySeconds(etaMinutes);
  return {
    PLACED: placedAt,
    ACCEPTED: at(env.orderAcceptSeconds),
    PREPARING: at(env.orderPrepareSeconds),
    OUT_FOR_DELIVERY: at(dispatchSeconds),
    DELIVERED: at(dispatchSeconds + 60),
  } as const;
}

/** Status that should be recorded at `now` for an order placed at `placedAt`. */
export function statusAt(placedAt: Date, etaMinutes: number | null, now: Date): OrderStatus {
  const schedule = lifecycleSchedule(placedAt, etaMinutes);
  if (now < schedule.ACCEPTED) return 'PLACED';
  if (now < schedule.PREPARING) return 'ACCEPTED';
  if (now < schedule.OUT_FOR_DELIVERY) return 'PREPARING';
  if (now < schedule.DELIVERED) return 'OUT_FOR_DELIVERY';
  return 'DELIVERED';
}

export interface StatusEvent {
  type: string;
  at: string;
}

export interface OrderTracking {
  orderId: string;
  status: OrderStatus;
  placedAt: string;
  etaMinutes: number | null;
  estimatedDeliveryAt: string | null;
  isEstimate: true;
  lifecycle: readonly OrderStatus[];
  events: StatusEvent[];
}

const TERMINAL_STATUSES: readonly OrderStatus[] = ['DELIVERED', 'CANCELLED'];

/**
 * Advance one order to the status its schedule says it should have now, and record the events.
 * Idempotent: calling it twice at the same time adds nothing.
 */
export async function syncOrderLifecycle(
  client: PrismaClient,
  userId: string,
  orderId: string,
  now: Date = new Date(),
) {
  const order = await getOrder(client, userId, orderId);
  if (TERMINAL_STATUSES.includes(order.status)) {
    return { order, advanced: false as const };
  }

  const target = statusAt(order.placedAt, order.etaMinutes, now);
  const currentIndex = LIFECYCLE_ORDER.indexOf(order.status);
  const targetIndex = LIFECYCLE_ORDER.indexOf(target);
  if (targetIndex <= currentIndex) return { order, advanced: false as const };

  const schedule = lifecycleSchedule(order.placedAt, order.etaMinutes);
  const events = LIFECYCLE_ORDER.slice(currentIndex + 1, targetIndex + 1).map((status) => ({
    type: EVENT_FOR_STATUS[status as keyof typeof EVENT_FOR_STATUS],
    at: schedule[status as keyof typeof schedule],
  }));

  const updated = await client.$transaction(async (tx) => {
    await tx.order.update({ where: { id: order.id }, data: { status: target } });
    for (const event of events) {
      await tx.orderEvent.create({
        data: {
          orderId: order.id,
          type: event.type,
          createdAt: event.at,
          payload: { status: event.type, simulated: true },
        },
      });
    }
    return tx.order.findUniqueOrThrow({ where: { id: order.id }, include: orderInclude });
  });

  return { order: updated, advanced: true as const };
}

/**
 * Cancel an order. Only the owning user can cancel, and only before preparation starts.
 * The row is locked so two concurrent cancels cannot both succeed.
 */
export async function cancelOrder(
  client: PrismaClient,
  userId: string,
  orderId: string,
  now: Date = new Date(),
) {
  const existing = await getOrder(client, userId, orderId);
  const synced = await syncOrderLifecycle(client, userId, existing.id, now);
  const order = synced.order;

  if (!CANCELLABLE_STATUSES.includes(order.status)) {
    throw ApiError.conflict(
      API_ERROR_CODES.ORDER_NOT_CANCELLABLE,
      `An order in status ${order.status} cannot be cancelled.`,
      { status: order.status, cancellableStatuses: CANCELLABLE_STATUSES },
    );
  }

  return client.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string; status: string }[]>`
      SELECT id, status::text AS status FROM orders
      WHERE id = ${order.id} AND "userId" = ${userId}
      FOR UPDATE
    `;
    const row = locked[0];
    if (!row) throw ApiError.notFound('Order not found.', API_ERROR_CODES.ORDER_NOT_FOUND);
    if (!CANCELLABLE_STATUSES.includes(row.status as OrderStatus)) {
      throw ApiError.conflict(
        API_ERROR_CODES.ORDER_NOT_CANCELLABLE,
        `An order in status ${row.status} cannot be cancelled.`,
        { status: row.status, cancellableStatuses: CANCELLABLE_STATUSES },
      );
    }

    await tx.order.update({
      where: { id: order.id },
      data: { status: 'CANCELLED', cancelledAt: now },
    });
    await tx.orderEvent.create({
      data: {
        orderId: order.id,
        type: 'ORDER_CANCELLED',
        payload: { previousStatus: row.status },
      },
    });
    return tx.order.findUniqueOrThrow({ where: { id: order.id }, include: orderInclude });
  });
}
