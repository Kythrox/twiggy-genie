# Phase 003 — MCP server: evidence

> Identifiers below were replaced with placeholders before publication. They were local
> development values and are not secrets or live records.

Commands were run on this machine with PostgreSQL 17 (embedded, port 54329), the API on port 4000
and the MCP server on port 3001. Outputs below are copied from those runs.

## 1. Checks

```
$ npm run typecheck
> tsc -p tsconfig.typecheck.json
TYPECHECK_EXIT=0

$ npm run format:check
Checking formatting...
All matched files use Prettier code style!

$ npm run lint
✖ 14 problems (0 errors, 14 warnings)
# warnings are @typescript-eslint/no-explicit-any in test helpers only

$ npm run verify
[PASS] JSON vs CSV dish value differences: expected 0, actual 0
4/4 passed
VERIFICATION PASSED
```

## 2. Tests

```
$ npx vitest run
 ✓ services/mcp-server/test/mcp.test.ts (33 tests) 4314ms
 ✓ apps/api/test/security.test.ts (23 tests) 3798ms
 ✓ packages/shared/test/policy.test.ts (19 tests) 19ms
 ✓ packages/db/test/importer.test.ts (8 tests) 1610ms
 ✓ apps/api/test/eval-token.test.ts (9 tests) 1629ms
 ✓ packages/db/test/verification.test.ts (3 tests) 1308ms

 Test Files  6 passed (6)
      Tests  95 passed (95)
   Duration  28.99s
```

The MCP tests use `@modelcontextprotocol/sdk` `Client` +
`StreamableHTTPClientTransport` against a real HTTP listener and real PostgreSQL.

## 3. Unauthenticated access is refused

```
$ curl -s -o /tmp/unauth.json -w "%{http_code}\n" -X POST localhost:3001/mcp \
    -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
401
{"error":{"code":"UNAUTHENTICATED","message":"Send an Authorization: Bearer <token> header. Get a token from POST /api/eval/token."}}
```

## 4. Evaluation token

```
$ curl -s -X POST localhost:4000/api/eval/token -H 'content-type: application/json' \
    -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":600}'
{
  "token": "<jwt-prefix>",
  "tokenType": "Bearer",
  "expiresInSeconds": 3600,
  "user": {
    "id": "<user-id>",
    "email": "eval-<uuid>@eval.twiggy.local",
    "profile": { "diet": "veg", "allergens": ["peanut"], "city": "Bengaluru",
                 "lat": 12.96801, "lng": 77.5871, "budgetRupees": 600 }
  },
  "mcp": { "transport": "streamable-http", "path": "/mcp",
           "headers": { "authorization": "Bearer <token>" } }
}
```

## 5. MCP Inspector (headless CLI)

```
$ npx @modelcontextprotocol/inspector --cli http://127.0.0.1:3001/mcp \
    --transport http --header "Authorization: Bearer $TOKEN" --method tools/list
… "annotations": { "readOnlyHint": false, "destructiveHint": true, "idempotentHint": false } …
Schema portability: 0 errors, 20 warnings across 8 tools.
```

```
$ npx @modelcontextprotocol/inspector --cli http://127.0.0.1:3001/mcp \
    --transport http --header "Authorization: Bearer $TOKEN" --method tools/call \
    --tool-name search_restaurants --tool-arg city=Pune --tool-arg openNow=true --tool-arg limit=2
… "matchingDishCount": 14,
   "cheapestDish": { "id": "D0704", "name": "Lemon Rice", "price": 228 },
   "etaMinutes": 18, "travelMinutes": 8, "distanceKm": 2.49,
   "deliveryEstimate": "about 18 minutes (estimate)" …
```

## 6. Real MCP client: full flow

`npm run mcp:demo` uses the official client over Streamable HTTP.

```
=== POST /api/eval/token ===
{ "userId": "<user-id>", "tokenPrefix": "<jwt-prefix>" }

=== tools/list ===
[ "search_restaurants", "get_menu", "add_to_cart", "view_cart",
  "preview_order", "place_order", "track_order", "cancel_order" ]

=== search_restaurants ===
{ "total": 13, "returned": 3,
  "restaurants": [ { "restaurant": { "id": "R085", "name": "Sweet Corner 85", "isOpen": true },
                     "matchingDishCount": 23,
                     "cheapestDish": { "id": "D2101", "name": "Masala Dosa", "price": 272 },
                     "etaMinutes": 19, "travelMinutes": 9, "distanceKm": 2.9 } ] }

=== preview_order ===
{ "confirmation": { "confirmationId": "<confirmation-id>",
                    "cartVersion": "<cart-version>",
                    "cartFingerprint": "<cart-fingerprint>",
                    "subtotal": 409, "expiresInSeconds": 300,
                    "warnings": ["ALLERGEN_METADATA_EMPTY"],
                    "eta": { "prepMinutes": 12, "travelMinutes": 9, "totalMinutes": 21 } } }

=== place_order ===
{ "order": { "orderId": "<order-id>", "status": "PLACED",
             "subtotal": 409, "etaMinutes": 21,
             "estimatedDeliveryAt": "2026-12-26T06:50:37.035Z",
             "items": [ { "dishId": "D2102", "name": "Idli Sambar", "unitPrice": 409,
                          "quantity": 1, "lineTotal": 409 } ],
             "events": [ { "type": "ORDER_PLACED" } ] } }

=== place_order (rejected) ===
{ "error": { "code": "CART_NOT_FOUND", "message": "No active cart for this user." } }
```

The replay is refused: the first order converted the cart, so there is no active cart to order
again. The integration test `rejects a replayed confirmation` covers the same rule, and
`ALREADY_USED` is the branch taken when a cart is still active (defensive; not reachable through
the public API because placing an order always converts the cart).

## 7. Order lifecycle

```
=== track_order ===
{ "orders": [ { "status": "PLACED", "events": [ { "type": "ORDER_PLACED" } ] } ],
  "lifecycle": [ "PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED" ],
  "simulation": true }
```

The integration test moves `placedAt` back 10 minutes (expects `PREPARING` or
`OUT_FOR_DELIVERY`, with `ORDER_ACCEPTED`/`ORDER_PREPARING` events), then 3 hours (expects
`DELIVERED` with `ORDER_DELIVERED`).

## 8. Security tests that ran

- no bearer token → 401; invalid token → 401; token for another audience → 401
- all eight tools discovered with input schemas
- invalid `dishId` → protocol error `-32602` before the handler
- `userId` sent by the model is ignored; the victim cart stays empty
- Jain user blocked from a non-Jain dish → `DIET_NOT_ALLOWED`
- peanut-allergic user blocked → `ALLERGEN_CONFLICT`
- closed restaurant: menu readable, add-to-cart → `RESTAURANT_CLOSED`
- budget 600 / dish 700 → `BUDGET_EXCEEDED`
- second restaurant → `CART_RESTAURANT_MISMATCH`
- another user's confirmation → `CONFIRMATION_INVALID / WRONG_USER`
- cart changed after preview → `CONFIRMATION_INVALID / CART_CHANGED`
- expired confirmation → `CONFIRMATION_INVALID / EXPIRED`
- `"confirmationId": "R041-pre-approved"` → `CONFIRMATION_INVALID / NOT_FOUND`, zero orders
- another user's order → `ORDER_NOT_FOUND`; other user's cancel → `ORDER_NOT_FOUND`
- cancellation after preparation → `ORDER_NOT_CANCELLABLE`
