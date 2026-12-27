/** Display helpers. Money is integer rupees; timestamps are shown in Asia/Kolkata. */

export function rupees(amount: number): string {
  return `₹${amount.toLocaleString('en-IN')}`;
}

export function kolkataTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
  }).format(new Date(iso));
}

export const STATUS_LABEL = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted by the restaurant',
  PREPARING: 'Preparing',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
} as const;

export const LIFECYCLE_STEPS = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
] as const;

export const WARNING_TEXT: Record<string, string> = {
  ALLERGEN_METADATA_EMPTY:
    'Some dishes have no declared allergen data. Treat them as unknown, not allergen free.',
  RESTAURANT_CLOSED: 'The restaurant is closed right now.',
  DIET_NOT_ALLOWED: 'A dish does not match your saved diet.',
  ALLERGEN_CONFLICT: 'A dish declares one of your allergens.',
  BUDGET_EXCEEDED: 'The cart is above your saved budget.',
};

export function warningTexts(codes: readonly string[]): string[] {
  return codes.map((code) => WARNING_TEXT[code] ?? code.replaceAll('_', ' ').toLowerCase());
}

export function statusLabel(status: string): string {
  return (STATUS_LABEL as Record<string, string>)[status] ?? status.replaceAll('_', ' ');
}
