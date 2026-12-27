# Genie implementation (Phase 4)

Phase 4 adds the Genie application: an AI ordering assistant, a visible tool-activity panel, a
live cart, profile settings, order history and simulated tracking. It runs on top of the Phase 3
MCP server without changing the commerce API, the database, authentication or the eight MCP
tools.

## 1. What runs

| Process           | Port (default) | Code                  | Purpose                                        |
| ----------------- | -------------- | --------------------- | ---------------------------------------------- |
| Commerce API      | 4000           | `apps/api`            | Auth, profile, cart editing, order history     |
| MCP server        | 3001           | `services/mcp-server` | The eight commerce tools over Streamable HTTP  |
| Genie agent + web | 3000           | `services/agent`      | Agent runtime, session cookie, static frontend |
| PostgreSQL        | 54329 (dev)    | `scripts/dev-db.mjs`  | Data                                           |

```bash
npm run start     # commerce API on http://127.0.0.1:4000
npm run mcp       # MCP server on http://127.0.0.1:3001/mcp
npm run genie     # Genie web app on http://127.0.0.1:3000
```

Open `http://127.0.0.1:3000` and choose **Start demo session**, or create an account.

## 2. Request path

```
Browser
  └── POST /api/chat           (HttpOnly session cookie, no bearer token in JS)
        └── services/agent
              ├── server-side session holds the user's JWT
              ├── agent runtime (Vercel AI SDK, or the deterministic planner)
              │     └── MCP client (official SDK, Streamable HTTP)
              │           └── POST http://127.0.0.1:3001/mcp   Authorization: Bearer <jwt>
              │                 └── eight MCP tools
              │                       └── @twiggy/commerce ──▶ PostgreSQL
              └── existing commerce API (only the two verbs with no MCP tool)
```

The agent has no Prisma import and no connection string. It cannot read or write the database, so
it cannot duplicate a business rule. Every restaurant, dish, price, warning and confirmation comes
from an MCP tool result.

### Compatibility check performed before building

1. The Phase 3 server is stateless Streamable HTTP and authenticates each request. The official
   `@modelcontextprotocol/sdk` client connects per chat turn with the user's token and lists tools
   at runtime — no schema duplication.
2. Vercel AI SDK v5 can build tools from a JSON schema (`jsonSchema(...)`), so the MCP input
   schemas are reused unchanged.
3. Two cart operations have no MCP tool: setting an exact line quantity and removing a line. They
   use the existing `PATCH /cart/items/:dishId` and `DELETE /cart/items/:dishId` endpoints, which
   run the same commerce services. No second backend was added, and cart adds still go through the
   MCP `add_to_cart` tool.
4. No architectural incompatibility required a change to the MCP server. Two agent-side decisions
   complete the safety model: `place_order` is removed from the model's tool list, and the
   confirmation id is stripped from the tool result before the model sees it.

## 3. Agent modes

The runtime chooses one mode at start-up.

### Language-model mode (`LLM_API_KEY` set)

- Vercel AI SDK `streamText` with `stopWhen: stepCountIs(LLM_MAX_STEPS)`.
- Tools come from `tools/list` minus `place_order`.
- Text deltas and every tool call are streamed to the browser.
- Any OpenAI-compatible endpoint works through `LLM_BASE_URL` (for example a proxy or a
  self-hosted gateway). Without a key the app still runs.

### Deterministic planner mode (default, no key)

The planner is a real agent, not a mock: it parses the request into filters (city, cuisine, diet,
allergens, budget, spice, ETA, quantity) and then calls `search_restaurants` → `get_menu` →
`add_to_cart` → `view_cart` → `preview_order`. It reads the actual tool results to choose dishes,
and it explains the actual prices, ETA and warnings.

It supports the follow-ups in the brief:

| Message                                    | Action                                          |
| ------------------------------------------ | ----------------------------------------------- |
| "Make it two"                              | Set the line quantity to 2 (commerce API)       |
| "Add one more"                             | `add_to_cart` with quantity 1                   |
| "Remove the dessert"                       | Match the line by name or category, then remove |
| "Swap the paneer for something less spicy" | Menu lookup, then remove + add a milder dish    |
| "Find something cheaper"                   | Menu lookup, then swap the priciest line        |
| "Clear the cart"                           | Abandon the cart                                |
| "Track my order" / "Cancel my order"       | `track_order` / `cancel_order`                  |
| "Yes, confirm the order"                   | Runtime approval path (below)                   |

Approvals and the two missing cart verbs are handled by the runtime before the model is called, so
the planner and the LLM follow exactly the same safe path.

## 4. Confirmation hand-off (the critical rule)

1. `preview_order` creates an `OrderConfirmation` row on the MCP server and returns its id.
2. The agent stores the id in the server-side session and removes it from the tool result.
3. The browser receives a pending summary with the restaurant, lines, total, ETA, warnings and the
   large-order flag — never the id.
4. The order is placed only by `placePendingOrder`:
   - `POST /api/orders/confirm` from the approval button, or
   - an explicit approval message, which the runtime intercepts before any model call.
5. Orders above ₹2,000 need `acknowledgeBulk: true` from the large-order checkbox, or a message
   that says "bulk"/"I understand". Without it the server returns
   `BULK_ACKNOWLEDGEMENT_REQUIRED` and nothing is ordered.
6. A missing delivery address returns `DELIVERY_ADDRESS_REQUIRED`; an expired summary returns
   `CONFIRMATION_EXPIRED` and a fresh preview can be prepared.

`place_order` is never in the model's tool list. A test asserts that the offered list has seven
tools and no `place_order`, and that the second model prompt contains no `confirmationId`.

## 5. Streaming protocol

`POST /api/chat` answers with Server-Sent Events:

| Event   | Data                                                              |
| ------- | ----------------------------------------------------------------- |
| `start` | `{ mode }`                                                        |
| `tool`  | `{ trace: { id, name, title, status, summary, detail, at } }`     |
| `text`  | `{ delta }`                                                       |
| `state` | `{ user, cart, pending, turns }` — sanitized, no confirmation ids |
| `error` | `{ code, message }`                                               |
| `done`  | `{ turns }`                                                       |

A tool card is emitted twice with the same id: `running`, then `success` or `error` with a readable
summary and the raw result behind a disclosure. Only tool execution is shown — no model reasoning.

## 6. Web application

`services/agent/public` is plain HTML, CSS and ES modules; there is no build step and no CDN
request.

- **Conversation** — streaming replies, multi-turn history kept on the server, suggestion chips,
  loading and error states, markdown-light rendering with escaped HTML.
- **Tool activity** — one card per MCP call with name, status, summary and expandable inputs and
  result.
- **Cart** — restaurant, lines, unit prices, quantities, line totals, subtotal, estimate and
  safety warnings; `+`/`−`/remove/refresh; an approval card with the large-order checkbox.
- **Orders** — history from `GET /orders`; a five-step timeline from the MCP `track_order` tool,
  labelled as simulated; cancel while `PLACED` or `ACCEPTED`.
- **Profile** — diet, allergens, address, city and budget; saving invalidates a prepared summary.
- **Auth** — sign in, create account, sign out and a demo session that uses
  `POST /api/eval/token`. No second authentication mechanism.
- **Layout** — three panels on laptop and desktop widths, single column below 900 px, visible
  keyboard focus, `prefers-reduced-motion` support.

## 7. Agent API

All routes except health and auth require the session cookie. Mutating routes also require
`content-type: application/json` (a CSRF guard on top of `SameSite=Lax`).

| Method | Path                      | Purpose                                    |
| ------ | ------------------------- | ------------------------------------------ |
| POST   | `/api/auth/register`      | Create an account through the commerce API |
| POST   | `/api/auth/login`         | Sign in through the commerce API           |
| POST   | `/api/auth/demo`          | Fresh user through `POST /api/eval/token`  |
| POST   | `/api/auth/logout`        | Drop the server-side session               |
| GET    | `/api/state`              | User, cart, pending summary, transcript    |
| POST   | `/api/chat`               | SSE chat turn                              |
| POST   | `/api/chat/reset`         | Clear the transcript                       |
| GET    | `/api/cart`               | MCP `view_cart`                            |
| POST   | `/api/cart/items`         | MCP `add_to_cart`                          |
| PATCH  | `/api/cart/items/:dishId` | Commerce API line update                   |
| DELETE | `/api/cart/items/:dishId` | Commerce API line removal                  |
| DELETE | `/api/cart`               | Commerce API cart abandon                  |
| POST   | `/api/cart/preview`       | MCP `preview_order`                        |
| POST   | `/api/orders/confirm`     | Runtime approval → MCP `place_order`       |
| GET    | `/api/orders`             | Order history (commerce API)               |
| GET    | `/api/orders/:id/track`   | MCP `track_order`                          |
| POST   | `/api/orders/:id/cancel`  | MCP `cancel_order`                         |
| GET    | `/api/me`                 | Current user                               |
| PATCH  | `/api/me/profile`         | Profile update (commerce API)              |

## 8. Tests

`npm test` runs **173 tests** against real PostgreSQL, the real API, the real MCP server over
HTTP and the real agent runtime.

| File                                   | Tests | Covers                                                                                                                                                                          |
| -------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/agent/test/agent.test.ts`    | 21    | Auth, chat → MCP chain, streaming, diet, allergens, multi-turn, cart endpoints, approval, replay, ₹2,000 gate, address gate, injection, history, tracking, isolation, ambiguity |
| `services/agent/test/llm.test.ts`      | 2     | Model loop with a mock model: real MCP call, streamed text, `place_order` withheld, confirmation id hidden                                                                      |
| `services/agent/test/intents.test.ts`  | 7     | Parser: example request, Jain rule, budget vs ETA, follow-ups, approvals, allergens                                                                                             |
| `services/mcp-server/test/mcp.test.ts` | 33    | Phase 3 baseline                                                                                                                                                                |
| `apps/api/test/*.test.ts`              | 32    | Phase 3 baseline                                                                                                                                                                |
| `packages/shared/test/*.test.ts`       | 19    | Phase 3 baseline                                                                                                                                                                |
| `packages/db/test/*.test.ts`           | 11    | Phase 3 baseline                                                                                                                                                                |

Photos of the running application are in `files/genie-*.png`.

## 9. Screenshots

| File                              | Shows                                                   |
| --------------------------------- | ------------------------------------------------------- |
| `files/genie-01-signin.png`       | Sign in, create account and demo session                |
| `files/genie-02-empty-chat.png`   | Three-panel workspace with suggested prompts            |
| `files/genie-03-chat-cart.png`    | Reply with real prices, five tool cards, cart, approval |
| `files/genie-04-order-placed.png` | Order confirmation after approval                       |
| `files/genie-05-orders.png`       | Order history and the simulated five-step timeline      |
| `files/genie-06-profile.png`      | Diet, allergens, address and budget                     |
| `files/genie-07-mobile.png`       | Single-column layout at 430 px                          |
| `files/genie-08-cart-panel.png`   | Cart panel close-up                                     |

## 10. Limitations

- **No provider key in this environment.** The shipped default is the deterministic planner. The
  LLM path is implemented and tested with a mock model; a real provider call was not made here.
- **Sessions are in memory.** Restarting the agent signs everyone out; a multi-instance deployment
  needs a shared session store.
- **No voice, group ordering or payments.** Out of scope by the brief.
- **Tracking is simulated**, as in Phase 3. ETAs are deterministic estimates.
- **One restaurant per cart**, inherited from the commerce rules.
