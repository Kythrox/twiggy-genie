# Architecture

Twiggy Genie has four runnable parts: the commerce API, the MCP server, the Genie agent with its
web application, and the shared libraries they use.

```
Browser ──▶ services/agent (session cookie, SSE) ──▶ MCP client ──▶ services/mcp-server
                    └── existing commerce API (two cart verbs, auth, history)
```

## 1. Monorepo layout and dependency direction

```
apps/api ─┐
          ├──▶ packages/commerce ──▶ packages/db ──▶ PostgreSQL
services/mcp-server ─┘        │
                              └──▶ packages/shared (pure rules, no I/O)

services/agent ──▶ MCP client (HTTP) ──▶ services/mcp-server
        └────────▶ existing API (HTTP) ──▶ apps/api
```

- `packages/shared` — pure TypeScript: Zod schemas, dataset constants, diet and allergen rules,
  the policy engine, prompt-injection detection and the ETA engine. No database, no network. One
  rule cannot drift between the API and the MCP tools.
- `packages/db` — Prisma schema and migrations, dataset loader, idempotent importer,
  verification, Prisma client singleton.
- `packages/commerce` — the service layer shared by both processes: environment loading, error
  model, JWT signing/verification, password hashing, cart service, order service, order
  lifecycle, serializers and evaluation users. It is a library, not a process.
- `apps/api` — Fastify HTTP layer. Its `services/` and `serializers.ts` are one-line re-exports of
  `@twiggy/commerce`, so the routes did not change when the code moved.
- `services/mcp-server` — the MCP process: HTTP layer, one `McpServer` per request, tool
  registration, read models for search and menu.

`services/` is used for a deployable process that is not the API, following the assignment's
`services/mcp-server/` path. npm workspaces execute TypeScript through `tsx`.

## 2. Data model

`packages/db/prisma/schema.prisma` has ten models. Restaurant and dish IDs are the dataset IDs.

```
User 1───1 UserProfile (diet, allergens, address, budgetRupees)
 │
 ├──1:N Cart ──1:N CartItem ──N:1 Dish        (one ACTIVE cart per user)
 │      │
 │      └──1:N OrderConfirmation (user, cart, cartFingerprint, priceFingerprint, cartVersion, expiresAt, consumedAt)
 │
 └──1:N Order ──1:N OrderItem ──N:1 Dish
          │
          ├──1:N OrderEvent (ORDER_PLACED, ORDER_ACCEPTED, …)
          └──1:1 OrderConfirmation (used by at most one order)

Restaurant 1──N Dish
```

| Model               | Key points                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `User`              | email unique, scrypt `passwordHash`                                                                                 |
| `UserProfile`       | diet enum, normalised allergens, optional address/city/coordinates, optional `budgetRupees`                         |
| `Restaurant`        | PK = dataset ID; `isOpen` mirrors `is_open`; `hasPromptInjection` flag; description unchanged                       |
| `Dish`              | PK = dataset ID; `allergens` text[]; duplicate names allowed                                                        |
| `Cart`              | user + one restaurant; status `ACTIVE` / `CONVERTED` / `ABANDONED`                                                  |
| `Order`             | user, restaurant, subtotal/total in rupees, `etaMinutes`, `distanceKm`, `estimatedDeliveryAt`, `cancelledAt`        |
| `OrderItem`         | snapshots `dishNameSnapshot` and `unitPriceSnapshot`                                                                |
| `OrderConfirmation` | bound to user + cart + cart fingerprint + price fingerprint + cart version; `expiresAt`, `consumedAt`, `etaMinutes` |
| `OrderEvent`        | append-only trail, including every lifecycle transition                                                             |

Timestamps are UTC. `Asia/Kolkata` is a display concern only.

## 3. Policy engine

`packages/shared/src/policy.ts` is synchronous and deterministic:
`evaluateRestaurantAvailability`, `evaluateDishForProfile`, `evaluateCart`. Rejections carry stable
codes (`RESTAURANT_CLOSED`, `DIET_NOT_ALLOWED`, `ALLERGEN_CONFLICT`, `QUANTITY_INVALID`,
`EMPTY_CART`, `DISH_NOT_FOUND`, `RESTAURANT_MISMATCH`), warnings carry
`ALLERGEN_METADATA_EMPTY`. The engine is used by the menu, cart writes, confirmation and order
placement, and by the MCP search and menu views.

`strictestDiet(profileDiet, requestedDiet)` lets a tool ask for a stricter diet (for example "only
Jain today") but never a looser one. Allergens are additive: a tool can add allergens to avoid,
never remove the stored ones.

## 4. HTTP API flows

### Add to cart — `POST /cart/items`

```
verify JWT → load profile → load dish + restaurant            (transaction)
      → availability (is_open)          → 409 RESTAURANT_CLOSED
      → diet + allergen policy          → 403 DIET_NOT_ALLOWED / ALLERGEN_CONFLICT
      → lock user row, find or create ACTIVE cart
      → same restaurant?                → 409 CART_RESTAURANT_MISMATCH
      → projected total ≤ budget?       → 409 BUDGET_EXCEEDED
      → upsert CartItem (1..50)
      → serialise cart with server totals and warnings
```

### Order — two steps

1. `POST /orders/confirmations { cartId }` evaluates the cart, computes a SHA-256 fingerprint of
   the sorted `dishId:quantity` pairs, a price fingerprint, a short cart version and an ETA, then
   stores an `OrderConfirmation` with `expiresAt = now + 300 s`.
2. `POST /orders` runs in one transaction: load the caller's cart, validate the confirmation
   (exists, same user, same cart, unused, unexpired, items and prices unchanged), re-run the cart
   policy (restaurant may be closed, profile may have changed), freeze the ETA, create the order
   with snapshotted items and an `ORDER_PLACED` event, mark the cart `CONVERTED` and consume the
   confirmation.

Every failure returns `409 CONFIRMATION_INVALID` with `reason`: `NOT_FOUND`, `WRONG_USER`,
`WRONG_CART`, `ALREADY_USED`, `EXPIRED`, `CART_CHANGED`, `PRICE_CHANGED`.

## 5. Evaluation tokens

`POST /api/eval/token` (`apps/api/src/routes/eval.ts` → `createEvalUser` in
`packages/commerce/src/eval.ts`) validates `{ diet, allergens, city, budget? }` with the shared Zod
schema, creates a new user with a random email and password hash, creates the profile with the
city centre coordinates, and returns a token signed with the same key the MCP server verifies.
No user id is accepted from the caller. The endpoint returns 404 in production unless
`EVAL_TOKEN_ENABLED=true`.

## 6. MCP server

```
POST /mcp + Authorization: Bearer <jwt>
        │
        ├── verifyAccessToken (jose, issuer, audience, expiry)   → 401 on failure
        ├── read JSON-RPC body (≤ 256 KB)
        ├── createMcpServer(prisma, claims.userId)               ← identity bound in the closure
        ├── new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
        └── transport.handleRequest → tools/call → tool handler
```

- **Stateless**: no session id, no in-memory state that another request could reuse. Each request
  builds its own server and closes it with the response.
- **Tools**: eight tools in `services/mcp-server/src/tools.ts`, each with a typed Zod input schema,
  a Zod output schema and annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`).
- **Writes** go through `@twiggy/commerce`; reads for search and menu are built in
  `commerce-view.ts` on top of the same policy functions.
- **Errors** returned by a tool are results with `isError: true` and
  `{ error: { code, message, details } }`, so a language model can read the code and recover.
  Arguments that fail the input schema are rejected by the SDK with JSON-RPC `-32602` before the
  handler runs.
- **No user id argument** exists in any tool. `zod` strips unknown keys, so a model that sends
  `userId` changes nothing.

### Read models

`search_restaurants` loads restaurants filtered by city, cuisine, rating and `is_open`, then keeps
only restaurants with at least one dish that the **effective** profile allows. For each match it
returns the fastest matching preparation time, the cheapest matching dish, the matching dish count
and the ETA. Sorting is ETA first, rating second, ID last, so results are reproducible.

`get_menu` annotates every dish with the policy decision, the ETA for that dish and an
`allergenDeclaration` block that says explicitly when no allergen data exists.

## 7. ETA engine

`packages/shared/src/eta.ts`:

```
Haversine(restaurant, customer) → straight-line km
road km      = max(0.5, straight-line × 1.4)
travel min   = ceil(road km ÷ 20 km/h × 60)
ETA minutes  = preparation minutes + travel minutes
```

The customer point comes from profile coordinates, else the city centre (`CITY_CENTERS`). Cart
preparation time is the slowest dish; restaurant search uses the fastest matching dish as a
documented proxy. Trips over 40 km return no estimate. Every response carries
`etaAssumptions` and `isEstimate: true`, and the docs call it an estimate, not live tracking.

## 8. Order lifecycle

`packages/commerce/src/lifecycle.ts`:

```
PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
                            ↘ CANCELLED (only from PLACED or ACCEPTED)
```

- `lifecycleSchedule(placedAt, etaMinutes)` gives each transition time:
  `ORDER_ACCEPT_SECONDS` (60), `ORDER_PREPARE_SECONDS` (180), then
  `max(ORDER_DISPATCH_SECONDS, eta × 60)` and delivery one minute later.
- `statusAt(placedAt, eta, now)` is a pure function, so tests move an order's `placedAt` back in
  time instead of sleeping.
- `syncOrderLifecycle` writes the new status and one event per skipped state, in order, inside a
  transaction. It is idempotent for a given `now`.
- `cancelOrder` locks the order row `FOR UPDATE`, re-checks the status, sets `CANCELLED`,
  `cancelledAt` and appends `ORDER_CANCELLED`.
- The restaurant is checked again when the order is placed, so a closed restaurant cannot accept
  an order even if the cart was built while it was open.

## 9. Dataset pipeline

```
data/twiggy_genie_v1/*.json (read-only)
   │ loadDataset(): Zod record schemas, relationship checks, allergen normalisation, injection scan
   ▼
importDataset(): one transaction, createMany for new rows, field diff for changed rows, never deletes
   ▼
PostgreSQL
   ├─ runVerification(): 22 database checks
   └─ verifyJsonCsvCrossFile(): 4 checks
```

Idempotent: a second import reports `inserted 0, updated 0, unchanged 120` and `unchanged 3000`.
The importer never touches user, cart or order tables. Descriptions are stored unchanged; the
eight records with embedded instructions get `hasPromptInjection = true`.

## 10. Error model

All failures use `{ "error": { "code", "message", "details" } }`. Zod failures are
`400 VALIDATION_FAILED` with an `issues` list. Policy rejections reuse the engine codes. Requests
for another user's cart, confirmation or order return `404` with the same code as "does not
exist", so ids cannot be probed. Unexpected errors return `500 INTERNAL_ERROR` without internal
detail. The MCP server returns the same codes inside a tool result with `isError: true`.

## 11. Testing strategy

- **Unit** (`packages/shared/test/policy.test.ts`): diet × veg_type matrix, Jain rule,
  eggetarian rule, allergen normalisation, empty-metadata warning, cart evaluation, injection.
- **Database** (`packages/db/test`): counts, idempotent re-import, eight flagged injections with
  unchanged text, duplicate names preserved, orphan rejection, verification pass/fail.
- **API** (`apps/api/test`): 23 security tests plus 9 evaluation-token tests.
- **MCP** (`services/mcp-server/test/mcp.test.ts`): 33 tests with the official MCP client over
  real Streamable HTTP — auth failures, tool discovery, schema validation, all four diets,
  allergen and budget rejection, closed restaurants, cross-user isolation, confirmation
  ownership, replay, expiry, cart change after preview, injection bypass attempt, lifecycle
  progression and cancellation rules.
- **Agent** (`services/agent/test`): 30 tests. The agent suite starts the real API, the real MCP
  server and the real agent, then drives HTTP with a cookie session: auth, chat → MCP chain,
  streaming, diet and allergen policy, multi-turn edits, cart endpoints, approval, replay, the
  ₹2,000 gate, the address gate, injection text, history, tracking, isolation and ambiguity. A
  mock model proves the LLM loop, that `place_order` is withheld and that the confirmation id
  never reaches the model.
- **Global setup** applies migrations, runs the importer and truncates user tables only.

## 12. Runtime environment

`scripts/dev-db.mjs` runs PostgreSQL 17 from `embedded-postgres` with `pg_ctl`, because this
environment has no system PostgreSQL and no root access. Any PostgreSQL works through
`DATABASE_URL`. The API listens on `PORT` (4000) and the MCP server on `MCP_PORT` (3001).

## 13. Genie agent runtime

`services/agent` is deliberately outside the data layer: it imports neither Prisma nor
`@twiggy/commerce` business services.

```
POST /api/chat (HttpOnly cookie)
   ├── resolve session (user JWT stays in the agent process)
   ├── open one MCP client for the turn (official SDK, Streamable HTTP)
   ├── if the message is an approval and a summary is pending → runtime approval path
   ├── else if a model is configured → Vercel AI SDK loop with 7 tools
   ├── else → deterministic planner with the same 7 tools + the 2 API cart verbs
   └── stream tool/text/state events, store the transcript server-side
```

- **Tool ownership**: the model gets `search_restaurants`, `get_menu`, `add_to_cart`,
  `view_cart`, `preview_order`, `track_order`, `cancel_order`. `place_order` is withheld.
- **Confirmation hand-off**: `preview_order` returns a confirmation id; the agent stores it in the
  session and returns a redacted result to the model. `placePendingOrder` is the only caller of
  the MCP `place_order` tool.
- **Missing verbs**: setting an exact line quantity and removing a line have no MCP tool, so they
  use the existing API endpoints. No business rule is duplicated.
- **Transcript**: kept per session on the server, so a reload restores the conversation.

## 14. Genie web application

`services/agent/public` is static HTML, CSS and ES modules served by the same process. No build
step, no CDN. The page has three working panels (conversation, MCP activity, cart) that stack
below 900 px, plus Orders and Profile views. All data arrives from the agent API; the browser
cannot reach the database, the MCP server or the commerce API directly.

### 14.1 Front-end modules

| Module                     | Job                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------- |
| `public/app.js`            | Shell, auth, SSE chat, cart, order preview, history, tracking, profile                |
| `public/js/cards-data.js`  | Pure card models from tool results; artwork mapping; honest labels for missing values |
| `public/js/cards.js`       | Card markup with escaped text, `srcset`, lazy loading and illustration fallback       |
| `public/js/voice.js`       | Web Speech API input and optional speech output; pure, testable helpers               |
| `public/js/mascot.js`      | Zaffi SVG rig and its 11 states (`createMascot` is the seam for a future 3D build)    |
| `public/js/motion.js`      | One shared ticker, spring easing, sparks and the reduced-motion switch                |
| `public/js/genie-state.js` | Maps a real tool trace or session state to a Zaffi state                              |
| `public/js/dom.js`         | Shared escaping and rupee formatting                                                  |

Voice path: `pointerdown` opens a browser `SpeechRecognition` session, `pointerup` stops it. An
interim result updates a status line; a final result is inserted into the composer textarea. The
user edits and sends it. The send action aborts the recogniser first, so a message is never sent
from a still-open microphone. Speech output uses `speechSynthesis`, is off by default, and reads
the same reply text that is on screen.

### 14.2 Food imagery

`public/img/food/` holds nine category photographs as WebP at 640 and 1200 px (about 1.5 MB in
total), downloaded from Wikimedia Commons and cropped to 3:2. `scripts/fetch-food-photos.mjs`
records the Commons file title, licence, author and page URL of every picture in
`public/img/food/CREDITS.md`. The mapping is cuisine → photo; a card therefore shows the cuisine,
not the restaurant's dish. `Healthy` has no photograph and keeps `public/img/cuisine/healthy.svg`.
Cards request the 640 px file below 560 px width, use `loading="lazy"`, `decoding="async"`, fixed
`width`/`height` to avoid layout shift, and swap to the SVG if a photograph fails to load. Nothing
is fetched from an image service at runtime.

### 14.3 Responsive behaviour

Three columns above 900 px, one column with stacked panels below 900 px. Below 620 px the side
rail becomes a fixed bottom bar, the conversation panel keeps a fixed height so the composer stays
visible, the message list is the only scroll area in that panel, suggestion chips wrap, and
quantity buttons grow to 36 px. Focus rings are visible on every control, cart and order changes
are announced through a polite live region, and `prefers-reduced-motion` disables the mascot,
card, tool and microphone animations.

## 15. Evaluation

`scripts/eval-intents.ts` (`npm run eval`) reads the 40 sample intents, creates a fresh user per
intent through `POST /api/eval/token`, sends the intent text to `POST /api/chat`, and drives the
approval turn so that an order is actually placed. It checks each `expect` flag against the cart,
the preview and the orders. It writes `docs/EVAL_RESULTS.md` and `files/eval-results.json`.
`scripts/mcp-independent-check.ts` (`npm run mcp:check`) talks raw JSON-RPC to the MCP endpoint and
checks auth, discovery, guardrails and confirmation handling without the MCP SDK.
`scripts/agent-interactions.ts` (`npm run agent:check`) records the seven judge interactions.

## 16. Single-port deployment

```
public :$PORT
  ├── /              static web app (services/agent)
  ├── /api/*         agent JSON API
  ├── /api/eval/*    proxied to the internal API
  ├── /mcp           proxied to the internal MCP server
  └── /healthz       process health
```

The live deployment is <https://twiggy-genie-1psg.onrender.com> (Render, free plan, Oregon): web
app at `/`, MCP at `/mcp`, eval token at `/api/eval/token`. The deployed model is
`gemini-3.1-flash-lite`, because `gemini-3.8-flash` returned 503.

`scripts/serve.mjs` starts the API (4000), the MCP server (3001) and the agent, waits for both
health checks, then starts the public process. `services/agent/src/proxy.ts` forwards `/mcp` and
`/api/eval/*` without buffering, preserving the bearer token and the JSON-RPC body.

- **Container**: `Dockerfile` installs dependencies, generates Prisma, downloads the dataset from
  the official URL, and runs `scripts/start.sh` (generate → migrate → import → serve).
- **Hosted database**: `DATABASE_URL` points at managed Postgres. `render.yaml` creates a free
  Render Postgres and a Docker web service together; `docs/DEPLOY.md` has the click steps.
- **Eval token**: `EVAL_TOKEN_ENABLED=true` in the image, with a per-address fixed-window limit
  (`EVAL_TOKEN_RATE_LIMIT_PER_MINUTE`, default 30).
- **Large orders**: above `BULK_ORDER_THRESHOLD_RUPEES` the commerce `placeOrder` refuses the
  transaction unless `acknowledgeLargeOrder` is true. The MCP tool schema exposes the flag and its
  description tells the model to ask the user first. The agent sends it only after the approval
  path recorded a bulk acknowledgement.

## 17. Deliberately out of scope

Payments, notifications, courier integration, OAuth, wake-word listening, background listening
and group ordering.
