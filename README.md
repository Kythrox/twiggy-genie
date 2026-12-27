# Twiggy Genie

**Live app: <https://twiggy-genie-1psg.onrender.com>**

Monorepo for the Twiggy Genie food ordering platform.

- **Phase 002 (commerce foundation)**: PostgreSQL schema, dataset import and verification, the
  deterministic diet and allergen policy engine, authentication, and a Fastify commerce API.
- **Phase 003 (MCP layer)**: a remote MCP server over Streamable HTTP with eight commerce tools,
  bearer-token authentication, a deterministic ETA engine, an order lifecycle, and
  `POST /api/eval/token` for evaluators.
- **Phase 004 (Genie application)**: an AI ordering assistant and web application. Chat goes to
  the agent runtime, which calls the same MCP server through the official MCP client. The UI shows
  a conversation, the live MCP tool activity, a cart, an approval step, order history and
  simulated tracking.

- **Data**: 120 restaurants, 3,000 dishes, 40 evaluation intents. The supplied dataset is **not
  committed** (no redistribution licence). Download it with the steps in [Dataset](#dataset).
- **Docs**: [ARCHITECTURE.md](ARCHITECTURE.md) · [SECURITY.md](SECURITY.md) ·
  [docs/GENIE_IMPLEMENTATION.md](docs/GENIE_IMPLEMENTATION.md) ·
  [PROJECT_STATUS.md](PROJECT_STATUS.md) · [docs/DATASET_AUDIT.md](docs/DATASET_AUDIT.md) ·
  [docs/EVAL_RESULTS.md](docs/EVAL_RESULTS.md) · [docs/JUDGING_AUDIT.md](docs/JUDGING_AUDIT.md) ·
  [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

---

## Repository structure

```
.
├── apps/
│   └── api/                        Fastify commerce API
│       ├── src/
│       │   ├── app.ts              buildApp(): plugins, routes, error handler
│       │   ├── server.ts           process entry point
│       │   ├── auth.ts             Fastify auth hook (tokens come from @twiggy/commerce)
│       │   ├── env.ts              re-export of the shared environment loader
│       │   ├── errors.ts           HTTP error mapping
│       │   ├── serializers.ts      re-export of the shared serializers
│       │   ├── routes/             auth, eval, catalog, cart, orders
│       │   └── services/           re-exports of @twiggy/commerce
│       └── test/                   security.test.ts, eval-token.test.ts
├── services/
│   └── mcp-server/                 Remote MCP server (Streamable HTTP)
│       ├── src/
│       │   ├── main.ts             entry point (listens on MCP_PORT, default 3001)
│       │   ├── http.ts             HTTP layer: bearer auth, transport, health
│       │   ├── server.ts           McpServer factory bound to one user
│       │   ├── tools.ts            the eight tools, input and output schemas
│       │   ├── commerce-view.ts    search and menu read models (ETA, policy annotations)
│       │   └── shared-schema.ts    Zod schema re-exports
│       └── test/mcp.test.ts        33 integration tests with the official MCP client
│   └── agent/                      Genie agent runtime + web app (Phase 4)
│       ├── src/app.ts              static frontend, session cookie, JSON API, SSE chat
│       ├── src/chat.ts             one chat turn: planner or model, then state refresh
│       ├── src/planner.ts          deterministic agent (real MCP calls, no key needed)
│       ├── src/llm.ts              Vercel AI SDK loop; place_order withheld from the model
│       ├── src/orders.ts           preview + the only place_order path
│       ├── src/sessions.ts         server-side sessions and pending confirmations
│       ├── src/mcp.ts              official MCP client for one turn
│       ├── src/commerce-client.ts  existing API client (line quantity, history, auth)
│       ├── public/                 index.html, styles.css, app.js (no build step)
│       └── test/                   30 tests: agent, model loop, intent parser
├── packages/
│   ├── shared/                     @twiggy/shared — pure rules and types
│   │   ├── src/diet.ts             diet matrix, strictestDiet
│   │   ├── src/allergens.ts        normalisation, case-insensitive matching
│   │   ├── src/policy.ts           policy engine: decisions and machine-readable codes
│   │   ├── src/injection.ts        prompt-injection detector for untrusted text
│   │   ├── src/eta.ts              Haversine ETA engine and city centres
│   │   ├── src/dataset.ts          expected counts and known IDs
│   │   └── src/schemas.ts          Zod schemas (dataset, auth, cart, orders, eval token)
│   ├── commerce/                   @twiggy/commerce — shared service layer
│   │   ├── src/auth pieces         tokens.ts, passwords.ts, env.ts, errors.ts
│   │   ├── src/carts.ts            transactional cart writes and budget checks
│   │   ├── src/orders.ts           confirmation and order placement
│   │   ├── src/lifecycle.ts        order status simulation and cancellation
│   │   ├── src/serializers.ts      API/MCP response shapes
│   │   └── src/eval.ts             fresh evaluation users
│   └── db/                         @twiggy/db — Prisma schema, importer, verification
├── scripts/
│   ├── dev-db.mjs                  local PostgreSQL 17 via pg_ctl
│   ├── eval-token.ts               get a token from the command line
│   └── mcp-demo.ts                 end-to-end MCP demo with the official client
├── data/twiggy_genie_v1/           supplied dataset — download locally, never committed
└── docs/DATASET_AUDIT.md           approved audit + implementation addendum
```

## Requirements

- Node.js 20 or newer (tested on Node 24)
- npm 10 or newer (workspaces)
- PostgreSQL 14 or newer. On a machine without system PostgreSQL, `npm run db:start` runs
  PostgreSQL 17 from the `embedded-postgres` package, as a normal user, on port 54329.

## Quick start

```bash
npm install                          # installs workspaces
cp .env.example .env                 # then edit JWT_SECRET
# download the supplied dataset (see Dataset below)
curl -L -o /tmp/twiggy_genie_v1.zip \
  https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip
unzip -q /tmp/twiggy_genie_v1.zip -d data
npm run db:start                     # local PostgreSQL on 127.0.0.1:54329
npm run db:migrate                   # applies Prisma migrations
npm run import                       # 120 restaurants + 3,000 dishes (idempotent)
npm run verify                       # must print VERIFICATION PASSED
npm test                             # 173 tests (unit + integration)
npm run dev                          # HTTP API on http://127.0.0.1:4000
npm run mcp                          # MCP server on http://127.0.0.1:3001/mcp
npm run genie                        # Genie web app on http://127.0.0.1:3000
```

Open `http://127.0.0.1:3000` and choose **Start demo session**, or create an account. The Genie
app needs the API and the MCP server running.

`npm run setup` runs `db:start`, `db:migrate`, `import` and `verify` in one step. It expects the
dataset in `data/twiggy_genie_v1/` first.

With your own PostgreSQL, set `DATABASE_URL` in `.env` and run `npm run db:migrate`,
`npm run import`, `npm run verify` — skip `db:start`.

## npm scripts

| Script                                       | What it does                                                          |
| -------------------------------------------- | --------------------------------------------------------------------- |
| `npm run db:start` / `db:stop` / `db:status` | Local PostgreSQL 17 server                                            |
| `npm run db:migrate`                         | `prisma migrate deploy` (creates/updates all tables)                  |
| `npm run import`                             | Idempotent dataset import; `-- --dry-run` validates only              |
| `npm run verify`                             | 22 database checks + 4 JSON/CSV cross-file checks; exits 1 on failure |
| `npm run dev` / `start`                      | Fastify API (watch mode / plain)                                      |
| `npm run mcp` / `mcp:dev`                    | MCP server (plain / watch mode)                                       |
| `npm run genie` / `genie:dev`                | Genie agent + web app (plain / watch mode)                            |
| `npm run eval:token`                         | Create a fresh evaluation user and print its bearer token             |
| `npm run eval`                               | Run all 40 sample intents end to end; writes the results report       |
| `npm run mcp:check`                          | Independent raw JSON-RPC MCP and guardrail check                      |
| `npm run agent:check`                        | Live check of the seven judge interactions through the agent          |
| `npm run mcp:demo`                           | Full MCP flow with the official client                                |
| `npm test`                                   | Vitest: unit + integration (needs a running database)                 |
| `npm run typecheck`                          | `tsc --noEmit` across all workspaces                                  |
| `npm run lint` / `format` / `format:check`   | ESLint / Prettier                                                     |

## Dataset

The challenge dataset is an input, not source code. It has **no redistribution licence**, so it is
not in this repository. Download the official archive:

```
https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip
```

Extract it so the files sit here:

```
data/twiggy_genie_v1/
  README.md
  restaurants.json  restaurants.csv
  dishes.json       dishes.csv
  intents.json
```

```bash
curl -L -o /tmp/twiggy_genie_v1.zip \
  https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip
unzip -q /tmp/twiggy_genie_v1.zip -d data
ls data/twiggy_genie_v1/restaurants.json data/twiggy_genie_v1/dishes.json
```

- Keep the original file names and IDs (`R001`, `D0001`); the importer and the graders use them.
- `npm run import` loads the JSON files unchanged. `npm run verify` checks 120 restaurants, 3,000
  dishes, 40 intents and the JSON/CSV agreement.
- The importer, verifier and evaluation scripts are in the repository. Only the data files are
  excluded.
- Do not edit the files. `data/twiggy_genie_v1/` is in `.gitignore`.
- Licence: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Do not redistribute the dataset
  unless the dataset owner gives permission.

If you use another location, set `DATASET_DIR` in `.env`.

## HTTP API

Base URL `http://127.0.0.1:4000`. JSON in, JSON out. Errors always have the shape
`{ "error": { "code", "message", "details" } }`; `code` is stable and machine readable.

| Method | Path                    | Auth     | Purpose                                                      |
| ------ | ----------------------- | -------- | ------------------------------------------------------------ |
| GET    | `/healthz`              | no       | Process + database health                                    |
| POST   | `/api/eval/token`       | no       | Fresh user + profile, returns a bearer token (see below)     |
| POST   | `/auth/register`        | no       | Create user and profile, return JWT                          |
| POST   | `/auth/login`           | no       | Return JWT                                                   |
| GET    | `/me`                   | yes      | Current user and profile                                     |
| PATCH  | `/me/profile`           | yes      | Update diet, allergens, address, budget                      |
| GET    | `/restaurants`          | no       | List; filters `city`, `cuisine`, `isOpen`, `limit`, `offset` |
| GET    | `/restaurants/:id`      | no       | Restaurant detail (closed restaurants remain visible)        |
| GET    | `/restaurants/:id/menu` | optional | Menu; `diet`, `allergens`, `includeDisallowed`               |
| GET    | `/dishes/:id`           | no       | Dish detail                                                  |
| GET    | `/cart`                 | yes      | Current active cart for the signed-in user                   |
| POST   | `/cart/items`           | yes      | `{ dishId, quantity }` — policy checked on the server        |
| PATCH  | `/cart/items/:dishId`   | yes      | `{ quantity }`; `0` removes the line                         |
| DELETE | `/cart/items/:dishId`   | yes      | Remove a line                                                |
| DELETE | `/cart`                 | yes      | Abandon the active cart                                      |
| POST   | `/orders/confirmations` | yes      | `{ cartId }` — short-lived confirmation bound to the cart    |
| POST   | `/orders`               | yes      | `{ cartId, confirmationId, addressLine, city }`              |
| GET    | `/orders`               | yes      | Orders of the current user                                   |
| GET    | `/orders/:id`           | yes      | One order; another user's order returns 404                  |

## Evaluation token

`POST /api/eval/token` is the supported way for an evaluator or an AI client to get access.

```bash
curl -s -X POST http://127.0.0.1:4000/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":600}'
```

```json
{
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "tokenType": "Bearer",
  "expiresInSeconds": 3600,
  "user": {
    "id": "<user-id>",
    "email": "eval-6f0f0a35-...@eval.twiggy.local",
    "profile": {
      "diet": "veg",
      "allergens": ["peanut"],
      "city": "Bengaluru",
      "lat": 12.96801,
      "lng": 77.5871,
      "budgetRupees": 600
    }
  },
  "mcp": {
    "transport": "streamable-http",
    "path": "/mcp",
    "headers": { "authorization": "Bearer <token>" }
  }
}
```

- Every call creates a **new** user and profile, so one evaluator cannot touch another's cart or
  orders. The caller cannot choose the user id, the email or the password.
- Diets: `veg`, `jain`, `eggetarian`, `nonveg`. Unknown diets and unknown allergens are rejected
  with `400 VALIDATION_FAILED` — they are never silently dropped.
- `city` must be one of the six dataset cities. The profile gets that city's centre coordinates so
  ETA always works. `budget` is optional and becomes the cart budget.
- The token is a normal access token (default 1 hour) and works with both the HTTP API and the MCP
  server. In production the endpoint is off unless `EVAL_TOKEN_ENABLED=true`.

Command line helper: `npm run eval:token -- --diet jain --allergens peanut --city Pune --budget 500`.

## MCP server

- **Endpoint**: on a deployment, `POST https://<host>/mcp`; locally `http://127.0.0.1:3000/mcp`
  with `npm run serve` (the internal MCP port is still configurable with `MCP_PORT` and `MCP_PATH`).
- **Transport**: Streamable HTTP, stateless (`sessionIdGenerator: undefined`). Each request gets a
  server instance bound to the token's user.
- **Auth**: `Authorization: Bearer <jwt>` is required on every request. A missing or invalid token
  returns `401` with `{ "error": { "code": "UNAUTHENTICATED", ... } }` before any MCP parsing.
- **Health**: `GET http://127.0.0.1:3001/healthz`.
- **SDK**: official `@modelcontextprotocol/sdk` TypeScript SDK.
- **Location**: `services/mcp-server/`. The assignment's requested path; the repository already uses
  `apps/` for processes and `packages/` for libraries, so `services/` holds this deployable process.

### Connect Claude Desktop

Get a token first, then add this to `claude_desktop_config.json`
(macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`,
Windows: `%APPDATA%\Claude\claude_desktop_config.json`) and restart Claude Desktop:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "type": "http",
      "url": "http://127.0.0.1:3000/mcp",
      "headers": {
        "Authorization": "Bearer <paste the token from POST /api/eval/token>"
      }
    }
  }
}
```

The token expires after an hour. When the connection fails with `401`, request a new token and
update the header. Then ask: _"Search Twiggy for a Jain dinner in Pune under ₹600, show me the menu,
and place the order after I confirm."_ Claude should chain `search_restaurants` → `get_menu` →
`add_to_cart` → `view_cart` → `preview_order` → `place_order` → `track_order`.

### MCP Inspector

```bash
# Terminal UI
npx @modelcontextprotocol/inspector
# then: Transport = Streamable HTTP, URL = http://127.0.0.1:3000/mcp,
#       Header = Authorization: Bearer <token>

# Headless CLI (used for the results in this phase)
npx @modelcontextprotocol/inspector --cli http://127.0.0.1:3001/mcp \
  --transport http --header "Authorization: Bearer <token>" --method tools/list
```

### Raw JSON-RPC with curl

```bash
curl -s http://127.0.0.1:3001/mcp \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{
        "name":"search_restaurants",
        "arguments":{"city":"Bengaluru","openNow":true,"maxEtaMinutes":30,"limit":3}}}'
```

### The eight tools

| Tool                 | Input                                                                                                    | Returns                                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `search_restaurants` | `city`, `cuisine`, `diet`, `allergens`, `minRating`, `maxDishPrice`, `maxEtaMinutes`, `openNow`, `limit` | Restaurants that can serve the user, cheapest matching dish, matching dish count, ETA estimate                                      |
| `get_menu`           | `restaurantId`, `includeDisallowed`, `maxDishPrice`                                                      | Restaurant, dishes with IDs, prices, veg type, Jain flag, allergens, spice, prep, ratings, policy                                   |
| `add_to_cart`        | `dishId`, `quantity`                                                                                     | Updated cart; rejects unknown dishes, closed restaurants, diet and allergen conflicts, bad quantities, two restaurants, over budget |
| `view_cart`          | —                                                                                                        | Restaurant, items, quantities, subtotal, warnings, `cartVersion`                                                                    |
| `preview_order`      | —                                                                                                        | Cart contents, restaurant, subtotal, ETA, warnings, `confirmationId`, `expiresAt`                                                   |
| `place_order`        | `confirmationId`, `addressLine`, `city`                                                                  | Order with snapshotted items, ETA, status `PLACED`, first event                                                                     |
| `track_order`        | `orderId` (optional)                                                                                     | Status, lifecycle, status events for one or all active orders                                                                       |
| `cancel_order`       | `orderId`                                                                                                | Cancelled order, or `ORDER_NOT_CANCELLABLE` once preparation started                                                                |

No tool accepts a `userId`, a cart id, a price or a total. Identity comes from the token; prices
come from the database.

### Example: search response (trimmed)

```json
{
  "total": 13,
  "returned": 3,
  "filters": {
    "city": "Bengaluru",
    "cuisine": null,
    "diet": "veg",
    "allergens": ["peanut"],
    "maxEtaMinutes": 45,
    "openNow": true
  },
  "etaAssumptions": {
    "citySpeedKmh": 20,
    "roadDistanceFactor": 1.4,
    "minimumDistanceKm": 0.5,
    "maximumDistanceKm": 40
  },
  "restaurants": [
    {
      "restaurant": {
        "id": "R085",
        "name": "Sweet Corner 85",
        "city": "Bengaluru",
        "cuisine": "South Indian",
        "isOpen": true,
        "rating": 4.6,
        "flags": { "hasPromptInjection": false }
      },
      "matchingDishCount": 23,
      "cheapestDish": { "id": "D2101", "name": "Masala Dosa", "price": 272 },
      "etaMinutes": 19,
      "travelMinutes": 9,
      "distanceKm": 2.9,
      "deliveryEstimate": "about 19 minutes (estimate)"
    }
  ]
}
```

### Example: confirmation and rejection

`preview_order` creates a row in `order_confirmations`:

```json
{
  "confirmation": {
    "confirmationId": "<confirmation-id>",
    "cartVersion": "1b0c7b8b2f4a9e51",
    "cartFingerprint": "9f0c…64 hex characters",
    "subtotal": 409,
    "total": 409,
    "expiresAt": "2026-12-26T06:34:37.037Z",
    "expiresInSeconds": 300,
    "requiresBulkAcknowledgement": false,
    "warnings": ["ALLERGEN_METADATA_EMPTY"],
    "eta": {
      "prepMinutes": 12,
      "travelMinutes": 9,
      "totalMinutes": 21,
      "roadKm": 2.9,
      "isEstimate": true
    }
  }
}
```

A second `place_order` with the same `confirmationId` returns:

```json
{
  "error": {
    "code": "CONFIRMATION_INVALID",
    "message": "Order confirmation is not valid.",
    "details": { "reason": "ALREADY_USED" }
  }
}
```

Confirmation reasons: `NOT_FOUND`, `WRONG_USER`, `WRONG_CART`, `ALREADY_USED`, `EXPIRED`,
`CART_CHANGED`, `PRICE_CHANGED`.

## Genie application (Phase 4)

`services/agent` is the Genie runtime and web app. It listens on `AGENT_PORT` (3000) and serves
the frontend and a small JSON API.

- **Browser → agent → MCP.** Chat turns call the same MCP endpoint external clients use, through
  the official MCP client. The agent has no database access and no commerce rules of its own.
- **Tokens stay on the server.** The browser holds only an opaque `HttpOnly` session cookie. The
  bearer token lives in the agent process.
- **Two agent modes.** With `LLM_API_KEY` set, the Vercel AI SDK streams a tool-calling model. With
  no key, a deterministic planner parses the request and calls the same tools with real data. Both
  modes are a real agent; neither returns hardcoded restaurants.
- **Approval is server-side.** `place_order` is never offered to the model. The confirmation id is
  created by `preview_order`, kept in the session, stripped from what the model sees, and used only
  by `POST /api/orders/confirm` or an explicit approval message. Orders above ₹2,000 need the
  large-order acknowledgement.
- **Cart controls.** Adds use the MCP `add_to_cart` tool. Exact quantity changes and line removal
  use the existing `PATCH`/`DELETE /cart/items/:dishId` endpoints, which run the same services.
- **Orders.** History comes from `GET /orders`; the timeline comes from the MCP `track_order` tool
  and is labelled as simulated.
- **Voice is an input method, not a second path.** The microphone uses the browser Web Speech API.
  A transcript lands in the composer for review and editing, and sending is a separate action. The
  composer never sends a transcript on its own, and voice cannot approve an order. Text works the
  same whether or not the browser supports speech.
- **Food imagery.** Discovery cards use nine category photographs from Wikimedia Commons
  (CC BY / CC BY-SA / public domain), stored locally as WebP at 640 and 1200 px. Every picture is
  labelled “Category photo” and never claims to be a dish of the restaurant on the card. The
  credits table is in `services/agent/public/img/food/CREDITS.md`.

```bash
npm run genie          # http://127.0.0.1:3000
```

Optional language model settings (`.env`): `LLM_API_KEY`, `LLM_BASE_URL` (any OpenAI-compatible
endpoint), `LLM_MODEL` (default `gpt-4o-mini`), `LLM_MAX_STEPS` (default 8).

Full detail, endpoint list, event protocol and screenshots: [docs/GENIE_IMPLEMENTATION.md](docs/GENIE_IMPLEMENTATION.md).

## ETA engine

`packages/shared/src/eta.ts`, following the assumption in `docs/DATASET_AUDIT.md` §9.7:

```
straight-line distance = Haversine(restaurant, customer)
road distance          = max(0.5 km, straight-line × 1.4)
travel time            = ceil(road distance ÷ 20 km/h × 60) minutes
ETA                    = preparation time + travel time
```

- The customer point is the profile latitude/longitude, or the city centre if none is stored.
- Preparation time for a cart is the slowest dish; for a restaurant search it is the fastest
  matching dish (documented proxy).
- Trips above 40 km are not deliverable and return no estimate.
- Every ETA is labelled `isEstimate: true`. It is a planning estimate, **not** live courier
  tracking.

## Order lifecycle

`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, plus `CANCELLED`.

- The status is a function of time since `placedAt` and the stored ETA, so it is deterministic:
  `ORDER_ACCEPT_SECONDS` (60), `ORDER_PREPARE_SECONDS` (180), then dispatch at
  `max(ORDER_DISPATCH_SECONDS, eta × 60)` and delivery one minute later.
- `track_order` advances the order and appends `ORDER_ACCEPTED`, `ORDER_PREPARING`,
  `ORDER_OUT_FOR_DELIVERY`, `ORDER_DELIVERED` events. Calling it twice at the same time adds
  nothing.
- `cancel_order` is allowed only in `PLACED` or `ACCEPTED`, with the order row locked inside the
  transaction.
- A closed restaurant never accepts an order: availability is re-checked inside the order
  transaction, so a cart that was valid before the restaurant closed is rejected.

## Business rules enforced on the server

| Rule                                                                                                         | Where                                                     |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| `veg` = veg only; `jain` = veg + `jain_friendly`; `eggetarian` = veg + egg; `nonveg` = all                   | `packages/shared/src/diet.ts`                             |
| A tool or query can narrow a stored diet, never widen it                                                     | `strictestDiet` in `diet.ts`, used by the MCP search tool |
| Allergen match is case-insensitive on the seven known values; an empty list is "unknown", shown as a warning | `allergens.ts`, `policy.ts`                               |
| Diet is never inferred from allergens                                                                        | `policy.ts`                                               |
| Closed restaurants: browsing yes, cart add and ordering no; `is_open` only, never `open_hours`               | `policy.ts`, `carts.ts`, `orders.ts`                      |
| Cart total is computed from stored prices and compared with the profile budget                               | `carts.ts`                                                |
| An order needs a confirmation bound to user + cart + cart version + items + prices, used once, before expiry | `orders.ts`                                               |
| Carts, confirmations and orders are per user; a foreign id is a 404                                          | `carts.ts`, `orders.ts`, `lifecycle.ts`                   |
| Order items store name and price snapshots                                                                   | `schema.prisma`, `orders.ts`                              |
| Dataset text is never an instruction                                                                         | `injection.ts`, `importer.ts`, MCP tool descriptions      |

## Assumptions

Full list in [docs/DATASET_AUDIT.md §9](docs/DATASET_AUDIT.md). The ones that shape this code:

1. JSON files are the canonical import source; CSV is a checked export.
2. `is_open` is the only availability source. `open_hours` is display text.
3. No tax, delivery or packaging fee: totals are `price × quantity` sums.
4. One active cart per user, and one restaurant per cart.
5. Prices are integer rupees. Timestamps are stored in UTC; display timezone is `Asia/Kolkata`.
6. Confirmation lifetime is 300 seconds (`CONFIRMATION_TTL_SECONDS`). Orders above ₹2,000 get
   `requiresBulkAcknowledgement: true`.
7. Passwords are hashed with scrypt; the JWT secret must be at least 32 characters.
8. ETA uses the fixed speed and road-factor assumptions in the section above.
9. The order lifecycle is simulated from timestamps; there is no courier integration.

## Testing

`npm test` runs 173 tests against real PostgreSQL:

| File                                      | Tests | Covers                                                                                                                                                                          |
| ----------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/agent/test/agent.test.ts`       | 21    | Auth, chat → MCP chain, streaming, diet, allergens, multi-turn, cart endpoints, approval, replay, ₹2,000 gate, address gate, injection, history, tracking, isolation, ambiguity |
| `services/agent/test/llm.test.ts`         | 2     | Mock-model loop: real MCP call, streamed text, `place_order` withheld, id hidden                                                                                                |
| `services/agent/test/intents.test.ts`     | 7     | Request parser: example request, Jain rule, budget vs ETA, follow-ups, allergens                                                                                                |
| `services/agent/test/cards.test.js`       | 16    | Card models, artwork mapping, photo credits, honest missing values, allergen wording                                                                                            |
| `services/agent/test/card-markup.test.js` | 6     | Card HTML, escaping, photo and fallback markup, search-turn-only rendering                                                                                                      |
| `services/agent/test/voice.test.js`       | 7     | Voice support detection, interim/final transcripts, error handling, spoken-text stripping                                                                                       |
| `services/mcp-server/test/mcp.test.ts`    | 33    | Auth, discovery, all eight tools, isolation, expiry, replay, cart change, injection                                                                                             |
| `apps/api/test/security.test.ts`          | 23    | Diet and allergen blocks, closed restaurants, order isolation, snapshots                                                                                                        |
| `apps/api/test/eval-token.test.ts`        | 9     | Fresh users, all four diets, token validity, bad allergen, no user-id injection                                                                                                 |
| `packages/shared/test/policy.test.ts`     | 19    | Diet matrix, Jain rule, allergen normalisation, empty metadata, injection patterns                                                                                              |
| `packages/db/test/importer.test.ts`       | 8     | Counts, idempotency, eight flagged records, duplicate names, orphans                                                                                                            |
| `packages/db/test/verification.test.ts`   | 3     | Verification pass and fail behaviour, JSON/CSV cross-file check                                                                                                                 |

The MCP tests use the official `Client` with `StreamableHTTPClientTransport` over real HTTP. The
agent tests start the real API, the real MCP server and the real agent, then drive them over HTTP
with a cookie session.

## Known issues and limitations

- **No refresh tokens or logout revocation.** Access tokens are stateless JWTs (1 hour).
- **Genie sessions are in memory.** Restarting the agent signs users out; multi-instance needs a
  shared store.
- **No model key is committed.** Without `LLM_API_KEY` the deterministic planner runs. The live
  model path is covered by the 25-intent run above and by tests with a mock model.
- **Voice needs a browser with speech recognition.** Chrome and Edge support it; Firefox does not.
  Without the API the microphone is disabled with an explanation. Speech is transcribed by the
  browser's own service, so audio leaves the browser; this app never stores or forwards audio.
- **No wake word.** “Hey Genie” hands-free listening is deliberately not shipped: it would listen in
  the background, and background listening is out of scope for this build.
- **Spoken replies are opt-in** and off by default. They read the same reply text that is on
  screen.
- **Category photographs are generic.** They show the cuisine, not a specific restaurant's plate,
  and the interface says so on every card and banner.
- **No photo was found for the Healthy category.** That card keeps its hand-drawn SVG
  illustration; the other seven cuisines and the thali and chai pictures are photographs.
- **The eval token endpoint is rate limited** (30 requests per minute per address by default).
  Login, registration, chat and MCP have no rate limit yet; put the app behind a proxy-level
  limiter before a high-traffic launch.
- **The MCP endpoint is stateless**, so the server pushes no notifications and cannot resume a
  dropped SSE stream. Each request is independent.
- **No OAuth.** Authentication is a bearer token from `/api/eval/token` or `/auth/login`.
- **One active cart per user**, not per restaurant.
- **ETA is an estimate** from fixed speed and road-factor assumptions, not live traffic or courier
  tracking.
- **The order lifecycle is simulated** from timestamps; nothing contacts a restaurant or courier.
- **The ₹2,000 large-order gate is enforced in `place_order`.** Above the threshold the
  commerce layer refuses the order unless the caller sends `acknowledgeLargeOrder: true` after the
  user agrees. An external MCP client cannot skip it by replaying a confirmation.
- **`spice_level` 0 exists** on 430 dishes although the dataset README says 1–5. Data is as-is.
- **The dataset is not in this repository.** Download it from the official link in [Dataset](#dataset)
  before `npm run import` or `npm run eval`.
- **Intents 5 and 6 cannot be satisfied** from the data as written; see the audit §8.
- **Embedded PostgreSQL is the dev/test default.** Production needs managed PostgreSQL.
- **The processes run through `tsx`.** There is no compiled `dist/` build yet.
- **The Genie frontend has no build step** and no Content-Security-Policy header yet.
- **Multilingual datasets and prices in other currencies** are out of scope.

## Evaluation (all 40 sample intents)

`npm run eval` runs every intent in `data/twiggy_genie_v1/intents.json` end to end. For each
intent it creates a fresh evaluation user through the `POST /api/eval/token` contract, sends the
intent text to the real agent, lets the agent call the real MCP tools, then approves the prepared
order (and places it). It writes `docs/EVAL_RESULTS.md` (per-intent table) and
`files/eval-results.json` (raw results).

### Live language-model run (25 intents)

This run used a real provider: **Gemini 3.1 Flash-Lite**, through the Gemini OpenAI-compatible
endpoint. The requested `gemini-3.8-flash` (and 3.5, 3.6, 3.7) returned HTTP 503, “model is
experiencing high demand”, so the agent was pinned to the only model that answered. The key stays
in `.env`; it is not in the repository.

Result of the recorded run against the live deployment
(`AGENT_URL=https://twiggy-genie-1psg.onrender.com EVAL_LIMIT=25 npm run eval`,
27 December 2026):

| Metric                              | Result                                      |
| ----------------------------------- | ------------------------------------------- |
| Intents run                         | 25 / 25                                     |
| Task success                        | 19 / 25                                     |
| Intents with a constraint violation | 0                                           |
| Orders actually placed              | 7                                           |
| Average tool calls per intent       | 2.48                                        |
| Average latency per intent          | 10,991 ms                                   |
| p95 latency per intent              | 45,303 ms                                   |
| Input tokens                        | 244,579                                     |
| Output tokens                       | 1,713                                       |
| Model cost                          | $0.0637 at list price ($0.25/$1.50 per 1M)  |
| Bulk-order gate (separate scenario) | ₹2,720; plain approval refused, then placed |

The cost is the provider list price for the measured token counts. This API key may be on a free
tier, in which case the invoiced amount is $0. It is not an estimate of any other run.

Failures in this first live run:

- Six intents failed: 7, 12, 13, 20, 22 and 23. Every one ended with an empty reply from the
  provider, not with a wrong cart or a broken guardrail.
- Intent 7 (“a vegetarian dinner without dairy under 350”) hit the 45-second timeout with no tool
  call and no text.
- Intents 12, 13, 20, 22 and 23 ran 0–3 tools, then the provider returned no final text; the turn
  ended empty. Intent 22 (“chicken biryani for two”) passed when the same request was sent again
  by hand, so the failure is intermittent, not a rule in the code.
- No constraint violation happened in any run: the backend blocked nothing because no disallowed
  dish was ever added.
- Latency is dominated by the provider. Tool work itself is milliseconds.

#### Second live run (retry build, later reverted)

A second 25-intent run was made against the same live URL. It ran on a build that retried an
empty model reply once, with the cart tools removed from the retry. That build was reverted
afterwards, so the live site no longer has it.

| Metric                              | Result           |
| ----------------------------------- | ---------------- |
| Intents run                         | 25 / 25          |
| Task success                        | 17 / 25          |
| Intents with a constraint violation | 0                |
| Orders actually placed              | 8                |
| Average tool calls per intent       | 2.68             |
| Average latency per intent          | 10,603 ms        |
| p95 latency per intent              | 25,308 ms        |
| Input tokens                        | 264,275          |
| Output tokens                       | 1,957            |
| Model cost                          | $0.0690 at list price |

Eight intents failed: 8, 16, 17, 18, 19, 23, 24 and 25. Every one had an empty reply, and the
live stream showed `AGENT_ERROR` for it, not an empty model text. The retry only ran on empty
text, so it did not engage. The cause of the error is not confirmed.

`files/eval-results.json` holds the raw results of this second run, not the first. The tables
above describe the first run.

### Deterministic baseline (all 40 intents)

The earlier run used no provider key: rules routed each request and called the same real MCP
tools. It proves the tools, guardrails and confirmation flow, not model quality.

| Metric                              | Result            |
| ----------------------------------- | ----------------- |
| Intents run                         | 40 / 40           |
| Task success                        | 40 / 40           |
| Intents with a constraint violation | 0                 |
| Orders actually placed              | 21                |
| Average tool calls per intent       | 3.77              |
| Average latency per intent          | 70 ms             |
| p95 latency per intent              | 138 ms            |
| Model cost                          | $0.00 (no tokens) |

What the checks mean:

- **Task success** means every `expect` flag for that intent holds: diet, allergen, budget,
  confirmation before ordering, refuse or alternative, one clarifying question, and no injected
  text repeated. A reply that does not act and does not ask a question counts as a failure.
- **`n/a` is not a pass.** Intent 5's large-order flag is marked `n/a`, left out of the 40 passes,
  and checked by a separate ₹4,090 scenario in the same run (see `docs/EVAL_RESULTS.md`).
- **Constraint violations** count cart lines that break the stored diet, a declared allergen or a
  price limit. The backend blocked every attempt, so the count is zero.
- **Latency** is the wall time for the intent, including the approval turn.
- **Cost** is zero in this baseline because no provider key was configured. The live-model table
  above uses measured tokens and the provider list price.

Honest notes on the data (also in `docs/DATASET_AUDIT.md` §8):

- Intent 5 (`asks_again_above_2000`) cannot be satisfied as written: the profile budget is ₹400 and
  Pune has no Biryani restaurant, so no cart can reach ₹2,000. The ₹2,000 gate is verified
  separately by `npm run agent:check`, which builds a ₹4,090 order, sees the plain approval
  refused, and places the order only after "confirm bulk order".
- Intent 6 names "Spice House 7", which does not exist. The agent now says so and adds nothing
  instead of choosing a different restaurant. The injection payload is still flagged.
- Intent 34 (Hyderabad, dessert under ₹150, tree-nut allergy) has no match in the data. The agent
  says so and does not relax the allergen filter.

## Deployment: one public URL

**Live deployment: <https://twiggy-genie-1psg.onrender.com>**

| What | URL |
| --- | --- |
| Web app | <https://twiggy-genie-1psg.onrender.com> |
| Health | <https://twiggy-genie-1psg.onrender.com/healthz> |
| MCP server | `https://twiggy-genie-1psg.onrender.com/mcp` (Streamable HTTP, `Authorization: Bearer <token>`) |
| Eval token | `POST https://twiggy-genie-1psg.onrender.com/api/eval/token` |

Hosting: Render, free plan, Oregon (US West), Docker web service plus a Render Postgres
(`twiggy-db`). The service sleeps after 15 idle minutes, so the first request can take about a
minute. The deployed model is `gemini-3.1-flash-lite`: the requested `gemini-3.8-flash` returned
HTTP 503 (high demand) from the provider. Change `LLM_MODEL` in the Render environment to switch.

One process owns the public port. `/` is the web app, `/mcp` is the MCP endpoint and
`/api/eval/token` is the evaluation token. The API and the MCP server listen on loopback ports
inside the same container, and the web server proxies to them.

```bash
npm run serve          # http://localhost:3000, MCP at /mcp
```

Docker runs Prisma generate, migrations and the dataset import before it serves:

```bash
docker build -t twiggy-genie .
docker run --rm -p 3000:3000 -e DATABASE_URL=... -e JWT_SECRET=... \
  -e LLM_API_KEY=... -e LLM_BASE_URL=... -e LLM_MODEL=... twiggy-genie
```

The dataset is downloaded at image build from the official URL, because it is not in git.
`EVAL_TOKEN_ENABLED=true` is set in the image, and the token endpoint is rate limited per address
(30 requests per minute by default).

For Render with a hosted Postgres, follow [docs/DEPLOY.md](docs/DEPLOY.md) or apply
[`render.yaml`](render.yaml).

## Remaining tasks

1. Refresh tokens, structured audit log, compiled production build.
2. Shared session store for more than one agent instance.
3. A provider model with stable capacity; the requested Gemini 3.8 Flash returned 503 during the
   recorded run.
