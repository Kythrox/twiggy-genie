/**
 * The single deterministic policy engine for diet, allergen and availability rules.
 *
 * Every service (API route, agent tool, future MCP tool) calls these functions. None of them
 * touch the database, read environment variables, or consult a language model: the same input
 * always produces the same decision. Rejection reasons are machine-readable codes so the agent
 * layer can explain a refusal without re-implementing the rule.
 */

import { findAllergenConflicts, allergenMetadataIsIncomplete } from './allergens.ts';
import { dishMatchesDiet, type Diet, type VegType } from './diet.ts';

export const REJECTION_CODES = {
  RESTAURANT_CLOSED: 'RESTAURANT_CLOSED',
  RESTAURANT_MISMATCH: 'RESTAURANT_MISMATCH',
  DISH_NOT_FOUND: 'DISH_NOT_FOUND',
  DISH_NOT_ON_MENU: 'DISH_NOT_ON_MENU',
  DIET_NOT_ALLOWED: 'DIET_NOT_ALLOWED',
  ALLERGEN_CONFLICT: 'ALLERGEN_CONFLICT',
  QUANTITY_INVALID: 'QUANTITY_INVALID',
  EMPTY_CART: 'EMPTY_CART',
  CONFIRMATION_REQUIRED: 'CONFIRMATION_REQUIRED',
  CONFIRMATION_INVALID: 'CONFIRMATION_INVALID',
} as const;

export type RejectionCode = (typeof REJECTION_CODES)[keyof typeof REJECTION_CODES];

export const POLICY_WARNINGS = {
  ALLERGEN_METADATA_EMPTY: 'ALLERGEN_METADATA_EMPTY',
  BULK_ORDER_CONFIRMATION_REQUIRED: 'BULK_ORDER_CONFIRMATION_REQUIRED',
} as const;

export type PolicyWarning = (typeof POLICY_WARNINGS)[keyof typeof POLICY_WARNINGS];

export interface Rejection {
  code: RejectionCode;
  message: string;
  details?: Record<string, unknown>;
}

export interface PolicyDecision {
  allowed: boolean;
  reasons: Rejection[];
  warnings: PolicyWarning[];
}

export interface ProfileLike {
  diet: Diet;
  allergens: readonly string[];
}

export interface DishLike {
  id: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  allergens: readonly string[];
}

export interface RestaurantLike {
  id: string;
  isOpen: boolean;
}

function decision(reasons: Rejection[] = [], warnings: PolicyWarning[] = []): PolicyDecision {
  return { allowed: reasons.length === 0, reasons, warnings };
}

/**
 * Availability uses `is_open` only. `open_hours` is display text; deriving availability from
 * the clock would make results depend on wall-clock time and contradict the dataset flag.
 */
export function evaluateRestaurantAvailability(
  restaurant: Pick<RestaurantLike, 'isOpen'>,
): PolicyDecision {
  if (!restaurant.isOpen) {
    return decision([
      {
        code: REJECTION_CODES.RESTAURANT_CLOSED,
        message: 'This restaurant is closed and cannot accept orders.',
      },
    ]);
  }
  return decision();
}

export function evaluateDishForProfile(dish: DishLike, profile: ProfileLike): PolicyDecision {
  const reasons: Rejection[] = [];
  const warnings: PolicyWarning[] = [];

  if (!dishMatchesDiet(profile.diet, dish)) {
    reasons.push({
      code: REJECTION_CODES.DIET_NOT_ALLOWED,
      message: `"${dish.name}" is not allowed for a ${profile.diet} diet.`,
      details: {
        diet: profile.diet,
        vegType: dish.vegType,
        jainFriendly: dish.jainFriendly,
      },
    });
  }

  const conflicts = findAllergenConflicts(profile.allergens, dish.allergens);
  if (conflicts.length > 0) {
    reasons.push({
      code: REJECTION_CODES.ALLERGEN_CONFLICT,
      message: `"${dish.name}" contains a declared allergen on your profile.`,
      details: { allergens: conflicts },
    });
  }

  if (allergenMetadataIsIncomplete(dish)) {
    // Not a rejection: the dataset has no allergen data for this dish. It must never be
    // presented as "allergen free".
    warnings.push(POLICY_WARNINGS.ALLERGEN_METADATA_EMPTY);
  }

  return decision(reasons, warnings);
}

export interface CartLineLike {
  dish: DishLike & { price: number };
  quantity: number;
}

export interface CartEvaluationInput {
  restaurant: RestaurantLike;
  lines: readonly CartLineLike[];
  profile: ProfileLike;
}

export interface LineEvaluation {
  dishId: string;
  quantity: number;
  decision: PolicyDecision;
}

export interface CartEvaluation extends PolicyDecision {
  lines: LineEvaluation[];
  subtotal: number;
}

/**
 * Evaluate a whole cart: availability first, then every line, then quantity sanity.
 * Prices come from the caller (the dish rows) so the total can never be taken from the client.
 */
export function evaluateCart(input: CartEvaluationInput): CartEvaluation {
  const reasons: Rejection[] = [];
  const warnings = new Set<PolicyWarning>();

  const availability = evaluateRestaurantAvailability(input.restaurant);
  reasons.push(...availability.reasons);

  if (input.lines.length === 0) {
    reasons.push({ code: REJECTION_CODES.EMPTY_CART, message: 'The cart is empty.' });
  }

  const lineEvaluations: LineEvaluation[] = [];
  let subtotal = 0;

  for (const line of input.lines) {
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
      reasons.push({
        code: REJECTION_CODES.QUANTITY_INVALID,
        message: 'Quantity must be a positive whole number.',
        details: { dishId: line.dish.id, quantity: line.quantity },
      });
    }
    const lineDecision = evaluateDishForProfile(line.dish, input.profile);
    lineDecision.warnings.forEach((warning) => warnings.add(warning));
    reasons.push(...lineDecision.reasons);
    lineEvaluations.push({
      dishId: line.dish.id,
      quantity: line.quantity,
      decision: lineDecision,
    });
  }

  // Totals always come from stored dish prices, never from client input.
  subtotal = input.lines.reduce((total, line) => {
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) return total;
    return total + line.dish.price * line.quantity;
  }, 0);

  return {
    allowed: reasons.length === 0,
    reasons,
    warnings: [...warnings],
    lines: lineEvaluations,
    subtotal,
  };
}

export function cartSubtotal(lines: readonly { price: number; quantity: number }[]): number {
  return lines.reduce((total, line) => total + line.price * line.quantity, 0);
}
