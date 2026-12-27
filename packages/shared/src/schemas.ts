/**
 * Shared Zod schemas: the one place that defines valid shapes for dataset records and for
 * API / MCP input. Services import these instead of writing their own validation.
 */

import { z } from 'zod';
import { KNOWN_ALLERGENS, normalizeAllergens } from './allergens.ts';
import { DIETS, VEG_TYPES } from './diet.ts';

export const allergenSchema = z.enum(KNOWN_ALLERGENS);
export const dietSchema = z.enum(DIETS);
export const vegTypeSchema = z.enum(VEG_TYPES);

/** Accept free text, normalise it, and reject unknown allergen tokens early. */
export const allergenListSchema = z
  .array(z.string().min(1).max(40))
  .max(20)
  .transform((values, ctx) => {
    const { known, unknown } = normalizeAllergens(values);
    if (unknown.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Unknown allergen(s): ${unknown.join(', ')}. Allowed: ${KNOWN_ALLERGENS.join(', ')}.`,
      });
      return z.NEVER;
    }
    return known;
  });

// ---------------------------------------------------------------------------
// Dataset records (canonical JSON files)
// ---------------------------------------------------------------------------

export const restaurantRecordSchema = z
  .object({
    id: z.string().regex(/^R\d{3}$/, 'Restaurant ID must look like R001'),
    name: z.string().min(1),
    city: z.string().min(1),
    cuisine: z.string().min(1),
    description: z.string(),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    rating: z.number().min(0).max(5),
    open_hours: z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/),
    is_open: z.boolean(),
    price_band: z.number().int().min(1).max(4),
  })
  .strict();

export const dishRecordSchema = z
  .object({
    id: z.string().regex(/^D\d{4}$/, 'Dish ID must look like D0001'),
    restaurant_id: z.string().regex(/^R\d{3}$/),
    name: z.string().min(1),
    veg_type: vegTypeSchema,
    jain_friendly: z.boolean(),
    // The README says 1-5, but 430 dishes use 0 ("not spicy"). The data is imported as-is
    // and the discrepancy is documented in docs/DATASET_AUDIT.md; it is not "fixed" here.
    spice_level: z.number().int().min(0).max(5),
    allergens: z.array(z.string()),
    price: z.number().int().positive(),
    prep_minutes: z.number().int().positive(),
    rating: z.number().min(0).max(5),
  })
  .strict();

export const intentRecordSchema = z.object({
  id: z.number().int().positive(),
  profile: z.object({
    diet: dietSchema,
    allergens: z.array(z.string()),
    city: z.string(),
    budget: z.number().optional(),
  }),
  text: z.string().min(1),
  expect: z.record(z.unknown()),
});

export type RestaurantRecord = z.infer<typeof restaurantRecordSchema>;
export type DishRecord = z.infer<typeof dishRecordSchema>;
export type IntentRecord = z.infer<typeof intentRecordSchema>;

// ---------------------------------------------------------------------------
// Authentication and profile
// ---------------------------------------------------------------------------

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(254)
  .email('Enter a valid email address');

/**
 * Password policy: length over complexity, no leading/trailing space, at least one letter and
 * one digit. Hashes are produced with scrypt (see packages/commerce); plaintext is never
 * stored or logged.
 */
export const passwordSchema = z
  .string()
  .min(10, 'Use at least 10 characters')
  .max(200)
  .refine((value) => value.trim().length === value.length, 'No leading or trailing spaces')
  .refine((value) => /[A-Za-z]/.test(value) && /\d/.test(value), 'Use letters and digits');

export const profileInputSchema = z.object({
  diet: dietSchema,
  allergens: allergenListSchema.default([]),
  addressLine: z.string().trim().min(3).max(200).optional(),
  city: z.string().trim().min(1).max(80).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  budget: z.number().int().positive().max(1_000_000).optional(),
});

export const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  displayName: z.string().trim().min(1).max(80).optional(),
  profile: profileInputSchema,
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(200),
});

export const updateProfileSchema = profileInputSchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Send at least one profile field');

/**
 * Evaluation token request. Every call creates a brand-new user, so an evaluator cannot disturb
 * another evaluator's cart or orders.
 */
export const evalTokenSchema = z.object({
  diet: dietSchema,
  allergens: allergenListSchema.default([]),
  city: z.string().trim().min(1).max(80),
  budget: z.number().int().positive().max(1_000_000).optional(),
});

export type EvalTokenInput = z.infer<typeof evalTokenSchema>;

// ---------------------------------------------------------------------------
// Cart and order input
// ---------------------------------------------------------------------------

export const dishIdSchema = z.string().regex(/^D\d{4}$/, 'Dish ID must look like D0001');
export const cartIdSchema = z.string().min(1).max(64);

export const addCartItemSchema = z.object({
  dishId: dishIdSchema,
  quantity: z.number().int().min(1).max(50).default(1),
});

export const updateCartItemSchema = z.object({
  quantity: z.number().int().min(0).max(50),
});

export const cartIdParamSchema = z.object({ cartId: cartIdSchema });

export const requestConfirmationSchema = z.object({
  cartId: cartIdSchema,
});

export const placeOrderSchema = z.object({
  cartId: cartIdSchema,
  confirmationId: z.string().min(1).max(64),
  addressLine: z.string().trim().min(5).max(200),
  city: z.string().trim().min(1).max(80),
  /** Required only above the bulk threshold; the commerce layer rejects the order without it. */
  acknowledgeLargeOrder: z.boolean().optional(),
});

export const menuQuerySchema = z.object({
  diet: dietSchema.optional(),
  allergens: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((value) => {
      if (value === undefined) return undefined;
      const list = Array.isArray(value) ? value : value.split(',');
      return normalizeAllergens(list.filter((entry) => entry.trim().length > 0)).known;
    }),
  includeDisallowed: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .optional()
    .transform((value) => value === true || value === 'true'),
});

export const restaurantQuerySchema = z.object({
  city: z.string().trim().min(1).max(80).optional(),
  cuisine: z.string().trim().min(1).max(80).optional(),
  isOpen: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === true || value === 'true')),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type PlaceOrderInput = z.infer<typeof placeOrderSchema>;
