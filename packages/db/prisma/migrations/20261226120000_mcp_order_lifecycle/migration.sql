-- Phase 003: order lifecycle, delivery estimate fields and confirmation preview metadata.

-- Order lifecycle states. Existing rows keep their current status.
ALTER TYPE "OrderStatus" ADD VALUE IF NOT EXISTS 'ACCEPTED';
ALTER TYPE "OrderStatus" ADD VALUE IF NOT EXISTS 'PREPARING';
ALTER TYPE "OrderStatus" ADD VALUE IF NOT EXISTS 'OUT_FOR_DELIVERY';
ALTER TYPE "OrderStatus" ADD VALUE IF NOT EXISTS 'DELIVERED';

-- Lifecycle event types.
ALTER TYPE "OrderEventType" ADD VALUE IF NOT EXISTS 'ORDER_ACCEPTED';
ALTER TYPE "OrderEventType" ADD VALUE IF NOT EXISTS 'ORDER_PREPARING';
ALTER TYPE "OrderEventType" ADD VALUE IF NOT EXISTS 'ORDER_OUT_FOR_DELIVERY';
ALTER TYPE "OrderEventType" ADD VALUE IF NOT EXISTS 'ORDER_DELIVERED';
ALTER TYPE "OrderEventType" ADD VALUE IF NOT EXISTS 'ORDER_CANCELLED';

-- Optional per-user budget (rupees).
ALTER TABLE "user_profiles" ADD COLUMN "budgetRupees" INTEGER;

-- Delivery estimate frozen at placement.
ALTER TABLE "orders" ADD COLUMN "etaMinutes" INTEGER;
ALTER TABLE "orders" ADD COLUMN "distanceKm" DOUBLE PRECISION;
ALTER TABLE "orders" ADD COLUMN "estimatedDeliveryAt" TIMESTAMP(3);
ALTER TABLE "orders" ADD COLUMN "cancelledAt" TIMESTAMP(3);

-- Confirmation preview metadata: price freshness and the cart version the user saw.
ALTER TABLE "order_confirmations" ADD COLUMN "priceFingerprint" TEXT;
ALTER TABLE "order_confirmations" ADD COLUMN "cartVersion" TEXT;
ALTER TABLE "order_confirmations" ADD COLUMN "etaMinutes" INTEGER;
