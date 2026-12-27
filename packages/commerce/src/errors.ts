/**
 * Error model shared by the HTTP API and the MCP server.
 *
 * Every failure has a stable machine-readable `code`, so an AI client can map a refusal to a
 * sentence without parsing prose. Policy codes come from @twiggy/shared and are reused verbatim.
 */
import { REJECTION_CODES, type Rejection } from '@twiggy/shared';

export const API_ERROR_CODES = {
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  RESOURCE_NOT_FOUND: 'RESOURCE_NOT_FOUND',
  PROFILE_REQUIRED: 'PROFILE_REQUIRED',
  EMAIL_IN_USE: 'EMAIL_IN_USE',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  CART_RESTAURANT_MISMATCH: 'CART_RESTAURANT_MISMATCH',
  CART_NOT_FOUND: 'CART_NOT_FOUND',
  CART_EMPTY: 'CART_EMPTY',
  CART_CHANGED: 'CART_CHANGED',
  CONFIRMATION_REQUIRED: REJECTION_CODES.CONFIRMATION_REQUIRED,
  CONFIRMATION_INVALID: REJECTION_CODES.CONFIRMATION_INVALID,
  RESTAURANT_CLOSED: REJECTION_CODES.RESTAURANT_CLOSED,
  DIET_NOT_ALLOWED: REJECTION_CODES.DIET_NOT_ALLOWED,
  ALLERGEN_CONFLICT: REJECTION_CODES.ALLERGEN_CONFLICT,
  DISH_NOT_FOUND: REJECTION_CODES.DISH_NOT_FOUND,
  QUANTITY_INVALID: REJECTION_CODES.QUANTITY_INVALID,
  BUDGET_EXCEEDED: 'BUDGET_EXCEEDED',
  ORDER_NOT_FOUND: 'ORDER_NOT_FOUND',
  ORDER_NOT_CANCELLABLE: 'ORDER_NOT_CANCELLABLE',
  LARGE_ORDER_ACKNOWLEDGEMENT_REQUIRED: 'LARGE_ORDER_ACKNOWLEDGEMENT_REQUIRED',
  ETA_UNAVAILABLE: 'ETA_UNAVAILABLE',
  DATABASE_UNAVAILABLE: 'DATABASE_UNAVAILABLE',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[keyof typeof API_ERROR_CODES];

export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }

  static unauthorized(message = 'Authentication required.'): ApiError {
    return new ApiError(401, API_ERROR_CODES.UNAUTHENTICATED, message);
  }

  static notFound(message = 'Not found.', code: string = API_ERROR_CODES.NOT_FOUND): ApiError {
    return new ApiError(404, code, message);
  }

  static conflict(code: string, message: string, details?: Record<string, unknown>): ApiError {
    return new ApiError(409, code, message, details);
  }

  static forbidden(code: string, message: string, details?: Record<string, unknown>): ApiError {
    return new ApiError(403, code, message, details);
  }

  /** Build one 409/403 response from policy engine output. */
  static fromRejections(reasons: readonly Rejection[]): ApiError {
    const statusCodes: Record<string, number> = {
      RESTAURANT_CLOSED: 409,
      DIET_NOT_ALLOWED: 403,
      ALLERGEN_CONFLICT: 403,
      QUANTITY_INVALID: 400,
      EMPTY_CART: 409,
      CONFIRMATION_REQUIRED: 409,
      CONFIRMATION_INVALID: 409,
      DISH_NOT_FOUND: 404,
      RESTAURANT_MISMATCH: 409,
      DISH_NOT_ON_MENU: 404,
    };
    const primary = reasons[0];
    if (!primary) {
      return new ApiError(400, API_ERROR_CODES.VALIDATION_FAILED, 'Request rejected.');
    }
    return new ApiError(statusCodes[primary.code] ?? 400, primary.code, primary.message, {
      reasons,
    });
  }
}
