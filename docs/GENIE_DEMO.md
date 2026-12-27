# Genie — demonstration guide and evidence

This page is the short path through Twiggy Genie for a reviewer: how to start it, what to click,
and which screenshot shows each step. Every screenshot was taken from a running application; no
image is a mock.

## 1. Start the complete application

```bash
npm install
npm run db:start          # embedded PostgreSQL on 127.0.0.1:5432
npm run db:migrate
npm run import            # 120 restaurants, 3,000 dishes
npm run verify            # database and dataset checks

npm run start             # commerce API, port 4000
npm run mcp               # MCP server, port 3001
npm run genie             # Genie app, port 3000  ← open http://127.0.0.1:3000
```

Three terminals, or one terminal with background jobs. Health check:

```bash
curl -s http://127.0.0.1:3000/api/health
```

Checks: `npm test` (173 tests), `npm run typecheck`, `npm run lint`, `npm run format:check`.
End-to-end intent evaluation: `npm run eval` (40/40, see `docs/EVAL_RESULTS.md`).

## 2. Recommended demonstration sequence

| Step | What to do                                                                             | What to say                                                                                           | Evidence                             |
| ---- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------ |
| 1    | Open the app. Choose diet Vegetarian, city Pune, address, then **Start demo session**. | "The demo user is created through the real auth API; no seeded password."                             | `files/genie-19-welcome.png`         |
| 2    | Type: `Jain dinner in Pune under ₹600`                                                 | "The agent calls the MCP tools; the panel on the right shows the real calls."                         | `files/genie-41-photo-discovery.png` |
| 3    | Point at the restaurant cards and the menu banner.                                     | "The photographs are labelled category photos from Wikimedia Commons, not this restaurant's dish."    | `files/genie-42-photo-menu.png`      |
| 4    | Press **Add · ₹…** on two dishes.                                                      | "The add goes back through the chat path, so the server still checks diet, allergens and budget."     | `files/genie-32-add-from-card.png`   |
| 5    | Change a quantity with **+**, then **Remove** a line.                                  | "The cart is live from the MCP `view_cart` tool. Any change discards the old summary."                | `files/genie-43-cart-preview.png`    |
| 6    | Press **Review order**.                                                                | "The preview lists the lines, the total, the estimate and a live expiry countdown."                   | `files/genie-43-cart-preview.png`    |
| 7    | Raise one line so the total passes ₹2,000 and press **Place order** without the tick.  | "The large-order confirmation is required. The order is refused."                                     | same panel, amber tick box           |
| 8    | Tick the box, press **Place order**.                                                   | "The order is placed by the MCP `place_order` tool. Zaffi celebrates only after the server confirms." | `files/genie-44-order-placed.png`    |
| 9    | Press **Track order**.                                                                 | "Progress is simulated from the placement time. There is no courier feed."                            | `files/genie-45-orders-tracking.png` |
| 10   | Press **Cancel order** while it is still Placed.                                       | "Cancellation is allowed only before preparation, and the database keeps the new status."             | order detail, status Cancelled       |
| 11   | Hold the microphone, speak, release.                                                   | "The transcript waits in the composer. Nothing is sent until Enter. Edit it if a word is wrong."      | `files/genie-46-voice.png`           |
| 12   | Resize to phone width.                                                                 | "The rail becomes a bottom bar, cards go full width, and the composer stays on screen."               | `files/genie-48-mobile-430.png`      |

## 3. What to point out as engineering, not decoration

- **No mock data.** Restaurants, dishes, prices, allergen flags and totals come from PostgreSQL
  through the commerce API and the MCP server. The tool panel shows the actual calls.
- **Safety.** Diet, allergens, budget, restaurant open state and the ₹2,000 gate are enforced on
  the server. An order cannot be placed from the browser without a server-side confirmation that is
  bound to the cart, used once and expires after 300 seconds.
- **Unknown allergens are not safe.** A dish with an empty allergen list is shown as unknown and
  carries a warning.
- **Dataset text is data.** Two restaurant descriptions contain prompt-injection text. They are
  detected, never followed, and cannot change the address or the rules.
- **Voice cannot bypass anything.** It is a text input method. Approval is still a click.

## 4. Honest limits to state out loud

- No signed-in LLM provider key in this environment: the deterministic planner runs. The model path
  is tested against a mock model only.
- No wake word, no background listening.
- Speech recognition is browser-provided; Firefox has no support and shows the microphone disabled.
- Delivery progress is simulated; there is no courier integration.
- Category photographs are generic cuisine pictures, not restaurant dishes. One category (Healthy)
  still uses its drawn illustration.
- Sessions live in the agent process memory; a restart signs users out.

## 5. Screenshot index

| File                                 | Shows                                                        |
| ------------------------------------ | ------------------------------------------------------------ |
| `files/genie-01-signin.png`          | Sign-in and demo panel                                       |
| `files/genie-40-photo-cards.png`     | Conversation with photograph cards, tool activity, live cart |
| `files/genie-41-photo-discovery.png` | Restaurant cards with category photographs                   |
| `files/genie-42-photo-menu.png`      | Menu banner, category-photo label and dish cards             |
| `files/genie-43-cart-preview.png`    | Cart, order preview, ₹2,000 tick box and expiry              |
| `files/genie-44-order-placed.png`    | Order success dialog with Zaffi                              |
| `files/genie-45-orders-tracking.png` | Order history and simulated tracking timeline                |
| `files/genie-46-voice.png`           | Microphone, voice status line and spoken-replies switch      |
| `files/genie-48-mobile-430.png`      | Phone layout at 430 px                                       |
| `files/genie-49-mobile-360.png`      | Phone layout at 360 px                                       |
| `files/genie-50-laptop-1024.png`     | Laptop layout at 1024 px                                     |
