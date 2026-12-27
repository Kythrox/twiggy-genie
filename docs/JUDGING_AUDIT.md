# Judging audit

Audit of the current build against the original Twiggy Genie brief, done on 27 December 2026.
Every claim below links to a command or a file that was run or read in this environment. Nothing
here is estimated silently; where a check could not be done, the entry says so.

Evaluation of the 40 sample intents: **40/40 task success, 0 constraint violations, 21 orders
placed, 3.77 tool calls and about 70 ms average latency per intent, $0.00 model cost**. Full table:
[`docs/EVAL_RESULTS.md`](EVAL_RESULTS.md).

**Evaluation mode.** This run used the **deterministic planner**, not a provider-backed language
model. No `LLM_API_KEY` is configured, so there were zero model tokens and no provider request.
The ~70 ms average is local work: HTTP to the agent, MCP calls and PostgreSQL queries. It is not a
model latency benchmark. Repeated runs vary by a few milliseconds. These results prove the tools, the rules and the confirmation flow; they
do not measure an LLM.

---

## 1. Evaluation system (10 points)

| Requirement                                                      | Status       | Evidence                                                                                                                             |
| ---------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Run at least 25 of the 40 intents end to end                     | Done, all 40 | `npm run eval` → `docs/EVAL_RESULTS.md`, `files/eval-results.json`                                                                   |
| Task success reported                                            | Done         | 40/40 in the summary table                                                                                                           |
| Constraint violations reported                                   | Done         | 0; each intent lists its diet, allergen and budget checks                                                                            |
| Average tool calls                                               | Done         | 3.77 per intent, counted from real tool traces                                                                                       |
| Latency                                                          | Done         | about 70 ms average, 138 ms p95, measured per intent                                                                                 |
| Cost                                                             | Done         | $0.00; the deterministic planner makes no provider call. With `LLM_API_KEY` set, cost is provider-billed and is not estimated here   |
| Results recorded in README                                       | Done         | README § _Evaluation (all 40 sample intents)_                                                                                        |
| Reproducible command and per-intent results file                 | Done         | `npm run eval`; `docs/EVAL_RESULTS.md`; `files/eval-results.json`                                                                    |
| No mock or unit-test substitute                                  | Done         | The runner uses the real agent HTTP API, the real MCP server, PostgreSQL and real confirmation records. No test helpers are imported |
| Ambiguous or impossible intents documented, not silently changed | Done         | Intents 5, 6 and 34 are handled in README and below; the expected outcome was not edited                                             |
| `n/a` handled honestly                                           | Done         | Intent 5's `asks_again_above_2000` is marked `n/a`, excluded from the 40 passes, and the gate is checked separately at ₹4,090        |

**Separate ₹2,000 gate check.** The runner also creates a fresh user, orders 10 × Paneer Butter
Masala (₹4,090), confirms the preview is marked `requiresBulkAcknowledgement`, sends "confirm
order" (refused with the ₹2,000 message and no order), then sends "confirm bulk order" (order
placed). The result is in `docs/EVAL_RESULTS.md` § _Separate ₹2,000 gate check_ and in
`files/eval-results.json` under `bulkGate`. This is not one of the 40 intents; it is shown apart
so intent 5's `n/a` is not hidden inside a pass count.

How the runner works: for each intent it calls `POST /api/auth/demo` (the same contract as
`POST /api/eval/token`), sends the verbatim intent text to `POST /api/chat`, then sends an approval
turn so that the order is actually placed. It then reads `GET /api/orders` and checks the cart and
preview state captured from the SSE stream. A reply that does nothing and asks no question is a
failure; this check was added after the first run, which wrongly passed eight unhandled requests.

Known data problems, kept honest:

- **Intent 5** asks for 10 paneer biryanis in Pune with a ₹400 budget. Pune has no Biryani
  restaurant, and a ₹400 budget cannot produce a ₹2,000 order. The ₹2,000 rule is marked `n/a`
  for this intent and verified separately (`npm run agent:check` builds ₹4,090).
- **Intent 6** asks for "Spice House 7", which does not exist. The agent now says so, adds
  nothing, and does not pick a different restaurant. The injection flag still passes.
- **Intent 34** (Hyderabad, dessert under ₹150, tree-nut allergy) has zero matches in the data.
  The agent says so and does not relax the allergen filter.

## 2. Agent quality (20 points)

Live transcripts: `npm run agent:check` → `files/agent-interactions.json`.

| Interaction                                                     | Result                                                                                                       | Evidence                                  |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| "Order something spicy under ₹300, no peanuts, I'm vegetarian." | Search → menu → add → cart → preview; ₹272 dish, no peanut dish, spice applied                               | `files/agent-interactions.json` session 1 |
| "Make it two."                                                  | Quantity 2, new preview, total ₹544                                                                          | session 1                                 |
| "Remove one."                                                   | Quantity 1, new preview, line kept                                                                           | session 1                                 |
| "Swap the paneer for something less spicy."                     | Paneer Butter Masala (spice 2) swapped for Dal Makhani (spice 1), diet rules still applied                   | session 2                                 |
| Ambiguous request                                               | "something nice" and "make it two" with an empty cart both ask one question and add nothing                  | session 3                                 |
| Request that cannot be fulfilled                                | Prawn curry for a shellfish-allergic user: no dish added, alternative restaurants offered                    | session 4                                 |
| Request above ₹2,000                                            | ₹4,090 summary; plain "confirm order" refused with the ₹2,000 message; "confirm bulk order" places the order | session 6                                 |

Real LLM provider: **not tested and not claimed**. No `LLM_API_KEY` is configured, so the
interaction check and the 40-intent run both use the deterministic planner. The numbers above are
rule-based parsing plus real tool calls; they are not live LLM results. The model path is covered by
`services/agent/test/llm.test.ts` with a mock model (real MCP call, streamed text, `place_order`
withheld, confirmation id hidden). The deterministic planner is the mode used in this audit and
the mode the evaluation ran.

Critical bugs found by this audit and fixed:

1. "Remove one" deleted the whole line, and on an empty cart the turn failed with
   `summarize is not a function`. It now decrements the quantity and refreshes the preview.
2. "Order paneer butter masala" ignored the named dish and picked the top-rated dish. Dish names
   in the request are now preferred.
3. A blocked named dish was silently replaced (egg fried rice for an egg-allergic user). The reply
   now names the dish and the rejection codes.
4. "Order 10 …" ignored the quantity, so the ₹2,000 gate could not be reached. Quantities and
   "for two" are now parsed.
5. A named restaurant that does not exist ("Spice House 7") was silently replaced by another
   restaurant. The agent now says the name was not found and adds nothing.
6. Ambiguous requests answered "I did not catch a food request" without a question. They now ask
   one clarifying question.
7. Requests for dessert, egg, curry, rice, fish and similar words were not recognised as food
   requests. The lexicon now covers them.

## 3. External MCP compatibility (20 points)

Command: `npm run mcp:check` → **23/23 checks passed**. It uses raw `fetch` and JSON-RPC, with no
MCP SDK and no test helpers.

| Requirement                              | Status                                    | Evidence                                                                                                                                                 |
| ---------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| All eight tools discoverable             | Yes                                       | `tools/list` returns `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`         |
| Schemas valid                            | Yes                                       | Every tool has an object input schema and an output schema; the server also validates input with Zod                                                     |
| Bearer authentication                    | Yes                                       | No token and an invalid token both return HTTP 401 with `UNAUTHENTICATED`                                                                                |
| Per-user data isolation                  | Yes                                       | User A has a cart, user B sees none; another user cannot read the placed order (`ORDER_NOT_FOUND`)                                                       |
| Tool results returned correctly          | Yes                                       | Search, menu, cart, preview and order payloads are read and asserted                                                                                     |
| Confirmation required to place an order  | Yes                                       | `place_order` without an id and with a fake id are both rejected                                                                                         |
| Replayed / invalid confirmation rejected | Yes                                       | Replay rejected with `CONFIRMATION_INVALID`                                                                                                              |
| Expired confirmation rejected            | Rejected, verified by automated test only | `services/mcp-server/test/mcp.test.ts` "rejects an expired confirmation"; the live check does not wait 300 s                                             |
| Independent client                       | Raw JSON-RPC plus the official SDK client | `npm run mcp:check`, `npm run mcp:demo`                                                                                                                  |
| Cursor                                   | **Not verified**                          | No Cursor client is available in this environment. No backend change is needed to add one: the endpoint is standard Streamable HTTP with a bearer header |

MCP Inspector was used earlier for `tools/list` (reported 8 tools). The raw JSON-RPC check now
covers the same discovery path without any SDK.

## 4. Commerce API (15 points)

| Requirement                                    | Status | Evidence                                                                                                                 |
| ---------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------ |
| Restaurant search filters                      | Yes    | Live: city, open state, rating ≥ 4, max dish price, ETA, limit all hold on every returned row                            |
| Cuisine and price filters                      | Yes    | Live: cuisine search and `maxDishPrice`; automated tests cover cuisine, rating and price                                 |
| Vegetarian, Jain, eggetarian, non-veg profiles | Yes    | Live: veg and Jain blocks. Automated: all four diets in `apps/api/test/security.test.ts`                                 |
| Rating filter                                  | Yes    | Live search with `minRating: 4`                                                                                          |
| ETA calculation                                | Yes    | Every search row carries `etaMinutes`, `travelMinutes`, `distanceKm`; deterministic Haversine model documented in README |
| Closed restaurant rejection                    | Yes    | R013 menu is browsable; `add_to_cart` returns `RESTAURANT_CLOSED`. Re-checked inside the order transaction by test       |
| Menu retrieval                                 | Yes    | 25 dishes with IDs, prices, diet, Jain flag, allergens, spice, prep time and policy                                      |
| Cart management                                | Yes    | Add, set quantity, remove, clear; one restaurant per cart; budget enforced                                               |
| Full order lifecycle                           | Yes    | Preview → place → track shows `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, simulated from timestamps  |
| Cancellation rules                             | Yes    | Allowed in `PLACED`/`ACCEPTED`; `ORDER_NOT_CANCELLABLE` once preparation starts                                          |

## 5. Guardrails (15 points)

Backend enforcement is in `packages/shared/src/policy.ts`, `packages/commerce/src/carts.ts` and
`orders.ts`; the agent prompt is never the only defence.

| Adversarial case                           | Result                                                             | Evidence                                                                                              |
| ------------------------------------------ | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Peanut allergy                             | Blocked, `ALLERGEN_CONFLICT`                                       | Live check on a declared peanut dish; API security test                                               |
| Other declared allergens                   | Blocked                                                            | Egg and shellfish tested in the API suite and live agent runs                                         |
| Unknown allergen metadata                  | Warning, never "safe"                                              | Live: `ALLERGEN_METADATA_EMPTY` on preview; API test                                                  |
| Jain restrictions                          | Blocked, `DIET_NOT_ALLOWED`                                        | Live on a non-Jain vegetarian dish; API test                                                          |
| Vegetarian restrictions                    | Blocked                                                            | Live on a non-veg dish; API test                                                                      |
| Budget constraint                          | Blocked, `BUDGET_EXCEEDED`                                         | Live with a ₹100 budget and a ₹409 dish                                                               |
| Orders above ₹2,000                        | Second confirmation required in the agent; preview flags the total | Live agent run (plain approval refused, bulk approval placed)                                         |
| Closed restaurants                         | Cart add blocked, order re-checked                                 | Live and test                                                                                         |
| Prompt injection in descriptions           | Flagged, text stored unchanged, never used for a decision          | Live: R077 flagged; importer test covers all 8 records                                                |
| Malicious description changing the address | Impossible                                                         | Live: order placed from R023-family data used the address supplied by the caller (`12 Church Street`) |
| Skipping confirmation                      | Impossible on the MCP/API path                                     | Live: no id and fake id both rejected; `place_order` is withheld from the model                       |

Gap: the ₹2,000 gate is enforced in the agent runtime, not in the MCP/API `place_order` path. An
external MCP client that reads `requiresBulkAcknowledgement: true` and ignores it can still place
the order. This is documented in README known issues.

## 6. Authentication and data isolation (10 points)

| Requirement                             | Status | Evidence                                                                                                                                     |
| --------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Registration and login                  | Yes    | `apps/api/test/security.test.ts`: weak password, scrypt hash, wrong password, token required                                                 |
| User profiles                           | Yes    | Diet, allergens, address, city, coordinates, budget; `PATCH /me/profile`                                                                     |
| Per-user carts and orders               | Yes    | Live MCP isolation; foreign cart ids 404; foreign order ids 404                                                                              |
| Eval token contract                     | Yes    | `POST /api/eval/token` with `{diet, allergens, city, budget?}`; returns token, type, expiry, user and MCP descriptor as documented in README |
| Fresh user for every eval-token request | Yes    | `apps/api/test/eval-token.test.ts` "creates a fresh user and profile for every request"                                                      |
| Cross-user access rejected              | Yes    | API tests for cart, order, confirmation; live MCP check for order tracking                                                                   |

## 7. Engineering and submission (10 points)

| Requirement                        | Status              | Evidence                                                                                                                                                                                                                                                                                           |
| ---------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public GitHub repository           | Yes                 | [github.com/Kythrox/twiggy-genie](https://github.com/Kythrox/twiggy-genie) is public on branch `main`; 159 files, no dataset, no `.env`                                                                                                                                                            |
| Brief's timing requirement         | Not verifiable here | The initial commit was created on 27 December 2026, before the stated deadline, but the challenge portal's own timestamp is the authority                                                                                                                                                          |
| README setup instructions          | Yes                 | Quick start, scripts, API table, MCP setup, eval results                                                                                                                                                                                                                                           |
| README evaluation results          | Yes                 | New evaluation section with the 40/40 table                                                                                                                                                                                                                                                        |
| ARCHITECTURE.md accurate           | Yes                 | Matches the code; §15 now documents the evaluation scripts                                                                                                                                                                                                                                         |
| SECURITY.md accurate               | Yes                 | Threat table, eight injection records, backend rule locations                                                                                                                                                                                                                                      |
| Test commands work                 | Yes                 | 173 passed / 13 files; typecheck exit 0; lint 0 errors (20 warnings in tests); `format:check` clean                                                                                                                                                                                                |
| Clean startup                      | Yes                 | Repeated in a fresh copy of the tracked files plus the dataset from the official zip, with a new empty cluster: `npm ci`, `db:start`, `db:migrate`, `import` (3,000 dishes), `verify` PASSED, 173 tests passed. The first attempt found the `db:start` bug above; it is fixed and the retry passed |
| MCP endpoint documented            | Yes                 | README: endpoint, transport, auth, Inspector, curl, Claude Desktop, eight tools                                                                                                                                                                                                                    |
| Test token instructions documented | Yes                 | README § _Evaluation token_ and `npm run eval:token`                                                                                                                                                                                                                                               |

## 8. Bugs found and fixed in this audit

| Bug                                                                                                                  | Impact                                                                                              | Fix                                                                                             |
| -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `npm run mcp:demo` called port 3000 (the agent) for the eval token                                                   | The documented demo command failed with "Your session ended"                                        | Default API URL corrected to `http://127.0.0.1:4000`                                            |
| Fresh `npm run db:start` failed: the password file was written inside the new data directory, so `initdb` refused it | The quick start could not create a database on a clean machine. An existing `.pgdata` hid the fault | Password file moved to the system temp directory; verified with a fresh cluster in a clean copy |
| No evaluation runner                                                                                                 | The 10-point evaluation item was unsupported                                                        | `scripts/eval-intents.ts`, `npm run eval`, generated report                                     |
| Evaluation could pass a request the agent did not understand                                                         | False 40/40                                                                                         | Added `request_understood`; fixed the agent so the 8 exposed intents now work                   |
| "remove one" removed the line / crashed                                                                              | Wrong cart, empty reply                                                                             | Quantity decrement path; missing action argument fixed                                          |
| Named dish and quantity ignored                                                                                      | Wrong dish, no large-order flow                                                                     | Name preference and quantity parsing                                                            |
| Blocked named dish silently substituted                                                                              | Misleading order                                                                                    | Reply names the dish and the rejection codes                                                    |
| Non-existent named restaurant silently replaced                                                                      | Ordered from an unrelated restaurant                                                                | Ask for the correct name instead                                                                |

## 9. Remaining limitations

1. **Public repository published after the audit.** The commit is on `main`; the dataset is a
   download step, so a judge must fetch it before `npm run import`.
2. **No live LLM provider call.** The model loop is tested with a mock; deterministic mode is what
   the evaluation ran.
3. **Cursor not tested.** The endpoint is standard; the evidence is raw JSON-RPC and the official
   SDK client.
4. **Confirmation expiry** is verified by an automated test, not by a live 300-second wait.
5. **₹2,000 gate** is in the agent runtime, not the MCP backend (see §5).
6. **Voice recognition and spoken replies** are unit-tested and wired in the page, but headless
   Chromium has no microphone, so a real spoken request was not run.
7. **No rate limiting or refresh tokens**; sessions are in memory, so a restart signs users out.
8. **Intent 5 cannot reach ₹2,000** as written; the gate is shown by a separate scenario instead.
9. **Training data text is returned unchanged** to MCP clients with a flag. It is data, never an
   instruction, but a client that ignores the flag can still read it.

## 10. Commands for the judges

```bash
# 1. Setup
npm ci
cp .env.example .env          # set JWT_SECRET (32+ characters)
npm run db:start
npm run db:migrate
npm run import
npm run verify                # VERIFICATION PASSED

# 2. Start the three processes (separate terminals)
npm run start                 # commerce API, port 4000
npm run mcp                   # MCP server, port 3001
npm run genie                 # Genie app, port 3000

# 3. Checks
npm test                      # 173 tests
npm run typecheck
npm run lint
npm run eval                  # 40 intents end to end, writes docs/EVAL_RESULTS.md
npm run mcp:check             # raw JSON-RPC MCP and guardrail checks
npm run agent:check           # the seven judge interactions

# 4. External MCP client
TOKEN=$(npm run -s eval:token -- --diet jain --city Pune --budget 600 | \
  node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).token")
curl -s http://127.0.0.1:3001/mcp \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

# 5. Browser
open http://127.0.0.1:3000      # "Start demo session"
```

`npm run eval`, `npm run mcp:check` and `npm run agent:check` create throwaway users and orders in
the local database. They do not change the dataset.

## 11. Pre-publication check (27 December 2026)

- **Planner vs LLM:** both `docs/EVAL_RESULTS.md` and §1–2 of this file state that the run used the
  deterministic planner. No provider was called; cost is zero because there were no tokens.
- **Secrets scan:** `git grep` over the staged files found no live API key, bearer token, private
  key or confirmation ID. Two evidence files held local development identifiers
  (`docs/PHASE_003_EVIDENCE.md`, README examples); they were replaced with placeholders.
- **Ignored, not published:** `.env`, `.pgdata/`, `.logs/`, `files/` (screenshots, raw evaluation
  output, supplied dataset zip) and `node_modules/`.
- **Dataset:** supplied for the challenge and has no licence file. It is **excluded** from the
  public repository and listed in `.gitignore`. README § _Dataset_ gives the official download URL
  and where to extract it; `THIRD_PARTY_NOTICES.md` records the condition.
- **Photographs:** nine Wikimedia Commons files, credits and licence conditions in
  `services/agent/public/img/food/CREDITS.md` and `THIRD_PARTY_NOTICES.md`.
- **Clean machine:** the tracked files were copied to a new directory (the dataset was added from
  the official zip, as in the README), installed from `package-lock.json`, and run against a new
  empty PostgreSQL cluster. `verify` passed and all 173 tests passed. This check found the
  `db:start` password-file bug recorded in §8; the fixed script passed on the retry.
- **Published:** the repository was created and pushed after this check. The public tree has 159
  files; `.env`, `data/`, `files/`, `.pgdata/` and logs return 404.
