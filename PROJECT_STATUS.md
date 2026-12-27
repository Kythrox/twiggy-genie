# Project status

Last verified: 26 December 2026.

## Phases

| Phase | Scope                                                                             | Status   |
| ----- | --------------------------------------------------------------------------------- | -------- |
| 002   | Commerce foundation: schema, import, policy engine, API                           | Complete |
| 003   | MCP server, eight tools, ETA, lifecycle, eval token                               | Complete |
| 004   | Genie agent, web application, profile, history, tracking                          | Complete |
| 005   | Zaffi, discovery cards, photographs, cart and checkout polish, voice, mobile pass | Complete |

## Verification snapshot

| Check                      | Result                                                             |
| -------------------------- | ------------------------------------------------------------------ |
| `npm test`                 | 173 passed, 13 files                                               |
| `npm run typecheck`        | exit 0                                                             |
| `npm run lint`             | 0 errors, 20 warnings (`no-explicit-any` in tests)                 |
| `npm run format:check`     | clean                                                              |
| `npm run verify`           | VERIFICATION PASSED (22/22 database, 4/4 files)                    |
| `npm run eval`             | 40/40 intents, 0 constraint violations, 3.77 tool calls, 70 ms avg |
| `npm run mcp:check`        | 23/23 raw JSON-RPC checks                                          |
| MCP Inspector `tools/list` | 8 tools                                                            |
| Browser flow               | demo login → search → cart → preview → approve → order → tracking  |

## What exists

1. PostgreSQL with 10 tables, Prisma migrations and 120 restaurants / 3,000 dishes.
2. Fastify commerce API with auth, profile, catalog, cart, confirmations and orders.
3. Shared policy engine (diet, allergens, prompt-injection detection, ETA).
4. Remote MCP server on Streamable HTTP with bearer auth and eight tools.
5. `POST /api/eval/token` for fresh evaluation users.
6. Genie agent runtime (`services/agent`): SSE chat, Vercel AI SDK loop, deterministic planner,
   server-side sessions, confirmation hand-off.
7. Genie web application: sign in, sign up, demo session, three-panel workspace, live cart,
   approval flow, order history, simulated tracking, profile settings.
8. 173 automated tests, including a real chat → MCP → database path and a mock-model tool loop.
9. Phase 5 experience layer: Zaffi mascot with event-driven states, tool theatre, discovery cards,
   nine licensed Wikimedia Commons category photographs served locally as WebP, a redesigned cart
   and order preview with a live expiry countdown, a signed-in order success dialog, a tracking
   progress bar, push-to-talk voice input with an editable transcript, optional spoken replies,
   and a mobile pass with a bottom navigation bar and visible focus rings.

## Not done (by design or by environment)

| Gap                                             | Reason / next step                                                                                                          |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Real LLM provider call                          | No key in this environment. Set `LLM_API_KEY` (and optional `LLM_BASE_URL`, `LLM_MODEL`).                                   |
| Shared session store                            | In-memory sessions; restart signs users out. Use Redis/Postgres for multi-instance.                                         |
| Rate limiting, refresh tokens, token revocation | Phase 3 gaps, unchanged.                                                                                                    |
| Compiled production build                       | Processes run through `tsx`. Add `tsc` build or a bundler.                                                                  |
| Payments, group ordering                        | Explicitly out of scope.                                                                                                    |
| Wake word and background listening              | Deliberately not shipped; listening must be explicit.                                                                       |
| Live speech-recognition run in this environment | Headless Chromium has no microphone or speech service. The logic is unit-tested and the microphone is verified in the page. |
| A photograph for the Healthy category           | No suitable reusable photograph was found, so that card keeps its SVG illustration.                                         |
| Live courier tracking                           | Simulated by design; ETA is deterministic.                                                                                  |

## How to run

```bash
npm install
npm run db:start && npm run db:migrate && npm run import
npm run start     # API, port 4000
npm run mcp       # MCP server, port 3001
npm run genie     # Genie, port 3000  ← open this
npm run eval      # all 40 intents end to end (see docs/EVAL_RESULTS.md)
```

Screenshot evidence and a reviewer walkthrough: [docs/GENIE_DEMO.md](docs/GENIE_DEMO.md).

See [README.md](README.md), [ARCHITECTURE.md](ARCHITECTURE.md),
[SECURITY.md](SECURITY.md) and [docs/GENIE_IMPLEMENTATION.md](docs/GENIE_IMPLEMENTATION.md).
