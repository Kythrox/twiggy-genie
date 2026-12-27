# Phase 5 — experience, discovery, voice and mobile

Status: M1 approved. M2 complete and verified in a browser. M3 has not started.

## What changed

| Area      | File                                      | Change                                                                                                                      |
| --------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Tokens    | `services/agent/public/styles.css`        | Saffron, brass, copper and leaf tokens replace the tomato accent; orange is kept in the identity as a deeper saffron-orange |
| Character | `services/agent/public/js/mascot.js`      | Zaffi rig, state API, gaze spring, celebration sparks                                                                       |
| Motion    | `services/agent/public/js/motion.js`      | One shared rAF ticker, damped spring, particle burst, reduced-motion gate                                                   |
| Mapping   | `services/agent/public/js/genie-state.js` | Pure event-to-state reducer and status copy                                                                                 |
| Page      | `index.html`, `app.js`                    | Character dock in the chat panel, Zaffi on the sign-in card and in the success dialog, message avatars, event wiring        |
| Tests     | `services/agent/test/genie-state.test.js` | 15 tests for the mapping, precedence and copy                                                                               |

The API, database, commerce services, MCP server, the eight MCP tools and the agent runtime are
unchanged. `vitest.config.ts` now also collects `*.test.js` under `services`, because the state
mapping is a browser module.

## Character states and their real triggers

| State             | Trigger in the running app                                                 |
| ----------------- | -------------------------------------------------------------------------- |
| `idle`            | No turn running, no pending summary                                        |
| `greeting`        | Sign-in card render, first paint after sign-in                             |
| `listening`       | Reserved for the voice milestone; not wired yet                            |
| `thinking`        | A turn starts, before the first tool trace                                 |
| `searching`       | `tool` event for `search_restaurants` or `get_menu` with status `running`  |
| `recommendations` | The same tools with status `success`                                       |
| `adding`          | `add_to_cart` running or successful, and a successful cart quantity change |
| `summary`         | `preview_order` running or successful                                      |
| `awaiting`        | `state` event carries a pending summary                                    |
| `placed`          | `place_order` succeeded, or the success dialog is open                     |
| `alert`           | Any tool trace with status `error`, or an SSE error event                  |

Precedence is fixed in one place: `alert` > `placed` > `awaiting` > running tool state > `idle`. A
test covers each rule, so the character cannot show success before the backend reports it.

## Animation and accessibility

- Springs for gaze, CSS keyframes for expression, SVG transform boxes for squash and stretch.
- Celebration sparks use the Web Animations API and are removed when they finish.
- The ticker stops when the tab is hidden and when springs settle.
- `prefers-reduced-motion: reduce` removes all Zaffi animation and keeps the status text, which
  reports every state in words. The status line is a `role="status"` live region.
- The rig is `aria-hidden`; no action depends on seeing it.

## Verification

| Check                     | Result                                                                                                                                                                                               |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npx vitest run`          | 10 files, **140 passed** (125 baseline + 15 new)                                                                                                                                                     |
| `npm run typecheck`       | exit 0                                                                                                                                                                                               |
| `npm run lint`            | 0 errors, 20 pre-existing `any` warnings                                                                                                                                                             |
| `npm run format:check`    | clean                                                                                                                                                                                                |
| Browser, desktop 1440×900 | Demo sign-in, one chat turn with five real MCP calls, cart ₹272, approval, order placed; mascot sequence `thinking > searching > searching > adding > thinking > summary > awaiting > placed > idle` |
| Browser, mobile 430×932   | Chat dock fits, mascot 60 px, composer usable                                                                                                                                                        |

Screenshots: `files/genie-10-zaffi-auth.png`, `genie-11-zaffi-closeup.png`,
`genie-12-zaffi-idle.png`, `genie-14-zaffi-awaiting.png`, `genie-15-zaffi-dock-awaiting.png`,
`genie-16-zaffi-placed.png`, `genie-17-zaffi-mobile.png`, `genie-18-zaffi-modal.png`.

## M2 — interaction and tool theatre

- **Character presence.** Dock Zaffi is 104×124 px (78×94 on laptops, 70×84 on phones). The
  welcome state shows a 136×160 Zaffi, and the success dialog a 118×140 one. All three reuse the
  same `viewBox`, so proportions never change with size.
- **Rig readability.** Larger eyes with fixed catchlights, longer twig antennae with veined leaves,
  a wider copper cloche with a rim line and rim highlight, and a soft vapour base instead of
  separate curls that read as legs.
- **Success moment.** The dialog pops in with a soft overshoot, a brass ring expands behind Zaffi,
  Zaffi jumps with the `placed` state, and 26 sparks fly from the character. The dialog only opens
  after `POST /api/orders/confirm` returns a placed order, so the celebration follows the backend.
- **Messages.** User messages slide in from the right, assistant messages rise 8 px, both under
  0.3 s. No per-token animation, so long replies are never slowed down.
- **Tool cards.** Status badge with three real states: a spinning ring while the call runs, a green
  check on success, a red mark on failure. Running cards get a soft shimmer and a warm border;
  cards enter with a short rise. Panels still show real tool names and results.
- **Cart.** A new line fades and rises, an edited line flashes warm and its number pops, and Zaffi
  flashes the `adding` state. All from real `add_to_cart`, `PATCH` and `DELETE` results.
- **First-message fix.** The empty welcome block is now removed when the first live message is
  appended, so the welcome text no longer stays above the conversation.
- **Mobile.** Composer placeholder shortened so it does not clip at 320–430 px.

### M2 verification

| Check                  | Result                                                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npx vitest run`       | 10 files, 140 passed                                                                                                                              |
| `npm run typecheck`    | exit 0                                                                                                                                            |
| `npm run lint`         | 0 errors, 20 old warnings                                                                                                                         |
| `npm run format:check` | clean                                                                                                                                             |
| Browser 1440×900       | clear cart, one turn, 5 tool cards all `success`, quantity 1→2 (total ₹272→₹544), approval, order placed, 28 spark elements in the success dialog |
| Browser 430×932        | stacked layout, dock Zaffi 70 px, single user turn rendered                                                                                       |

## M3 — visual food discovery

- **Cards from tool payloads.** `public/js/cards-data.js` reads the last `search_restaurants` and
  `get_menu` results in a turn. Restaurant cards show name, cuisine, city, rating, open state, the
  number of matching dishes, the delivery estimate and the cheapest matching dish. Dish cards show
  name, real price, veg/egg/non-veg, spice pips, allergen state and an Add button. Missing fields
  render as “Cuisine not listed”, “Not rated”, “Estimate unavailable” or “Diet not stated”.
- **Category artwork, honestly labelled.** M3 first shipped eight hand-drawn SVG cuisine
  illustrations. The M3 image revision below replaced seven of them and added two more pictures
  with licensed photographs. The SVGs stay in `public/img/cuisine/` as the fallback artwork and
  remain the only artwork for the Healthy category. No dish ever borrows another dish's picture.
- **One banner per menu.** Dish cards are text-first; a single labelled cuisine banner sits above
  the grid, so six dishes from one kitchen do not repeat the same picture six times.
- **Add uses the real path.** A card button sends “Add 1 <dish> to my cart” to the existing chat
  endpoint. The agent gained an `addDish` intent: it reads the current restaurant menu through
  `get_menu`, finds the dish, and adds it through `add_to_cart`. Diet, allergen, budget and cart
  rules still run on the MCP server, and the order summary is refreshed with a new confirmation.
- **No menu spam.** Cards render only on a turn that contains a restaurant search, so follow-up
  turns such as “add one paratha” do not repeat the menu.
- **Feedback.** The button shows “Adding…”, Zaffi shows `adding`, the cart line animates, and a
  toast reports whether the dish reached the cart.

### M3 verification

| Check                  | Result                                                                                                                                                                                                            |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npx vitest run`       | 12 files, **160 passed** (140 baseline + 20 new)                                                                                                                                                                  |
| `npm run typecheck`    | exit 0                                                                                                                                                                                                            |
| `npm run lint`         | 0 errors, 20 old warnings                                                                                                                                                                                         |
| `npm run format:check` | clean                                                                                                                                                                                                             |
| Browser 1440×900       | Jain dinner search: 4 restaurant cards, 1 menu banner, 19 dish cards, 0 broken images, 19 Add buttons, 3 dishes with unknown allergen data; Add on Aloo Paratha put 2 lines in the cart and refreshed the summary |
| Reduced motion         | `data-motion=reduced`, Zaffi `animation-name: none`; tool shimmer and card entry disabled                                                                                                                         |
| Failure card           | Seen in a real run after the test suite removed the demo user: one red tool card, Zaffi `alert`                                                                                                                   |

## Known limits of this milestone

- Transient states (`searching`, `recommendations`, `adding`, `summary`) last a few hundred
  milliseconds with the deterministic planner, so they were observed in the state log but not
  photographed. The log order is in the verification table.
- `alert` is wired and unit-tested; no browser run produced a real backend failure to show it.
- Zaffi is 2.5D SVG. `createMascot` is the seam for a future real 3D character; nothing else in the
  page knows how the character is drawn.
- One category (Healthy) has no photograph and keeps its SVG illustration.
- A menu with 19 allowed dishes still produces a long card list. No collapse control was added.
- These limits describe M3; the sections below record what M4–M6 changed.

## M3 revision — real food photography

- **Nine licensed photographs.** Wikimedia Commons files were chosen for paneer curry, Hyderabadi
  biryani, masala dosa, aloo tikki chaat, gulab jamun, Goan fish curry, chilli paneer, an Indian
  thali and masala chai. Each is CC BY, CC BY-SA or public domain; the title, licence, author and
  page URL are in `public/img/food/CREDITS.md`.
- **Local, optimised assets.** `scripts/fetch-food-photos.mjs` crops each file to 3:2 and encodes
  WebP at 640 and 1200 px. Total size is about 1.5 MB for 18 files. Nothing is fetched from an
  image host at runtime.
- **Responsive and lazy.** Cards use `srcset` (640 px below 560 px viewport), `sizes`,
  `loading="lazy"`, `decoding="async"` and fixed `width`/`height` so the grid does not shift.
- **No false claims.** Each picture carries the tag “Category photo”, `alt` text that says it is a
  Wikimedia Commons category photograph and not a dish of this restaurant, and the menu header
  repeats that in words. Unknown cuisines still get no picture.
- **Fallback intact.** The SVG drawing for the same cuisine is kept in `data-fallback`; if a
  photograph fails to load, the card swaps to the drawing and changes its tag to “Illustration”.
- **Tests.** `cards.test.js` checks photo mapping, `srcset`, licence file coverage and that every
  referenced file exists on disk. `card-markup.test.js` checks the label, the fallback attribute and
  the illustration path for Healthy.

## M4 — cart, checkout and order experience

- **Cart hierarchy.** The cart panel names the restaurant with its cuisine, city, rating, open
  state and a cuisine photograph, then lists each line with unit price, spice level, diet and
  allergen tags, a line total and a quantity stepper.
- **Accurate money.** Item subtotal, taxes and fees and total all come from the cart payload
  (`total - subtotal` is shown as the fee, which is ₹0 because the commerce service adds none), with
  a note that says so. No number is invented.
- **Order preview.** The preview lists every line, the total, the delivery estimate, a warning that
  nothing is ordered yet, and a live expiry countdown that ticks from the real `expiresAt`.
- **Changed carts and expiry.** Any quantity change, removal or clear discards the server-side
  pending order; the panel returns to “Review order” and the user is told to review again. When the
  countdown reaches zero the panel clears itself and says the summary expired.
- **₹2,000 safeguard.** Above ₹2,000 the server marks the preview `requiresBulkAcknowledgement`.
  The panel shows an amber tick box; pressing Place without it is refused by both the client and
  the server (`BULK_ACKNOWLEDGEMENT_REQUIRED`).
- **Success and tracking.** After `POST /api/orders/confirm` succeeds (Zaffi reacts only then), a
  dialog shows the restaurant, the lines, the total, the order id and the estimate, with a Track
  order button. The order view adds a progress bar, real event times, a simulated-tracking note and
  the cancellation rule. Cancel stays available only while the order is `PLACED` or `ACCEPTED`.

### M4 verification (browser, 1440×900)

| Step                                               | Result                                                                                                                   |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Increase a quantity                                | Line went 1 → 2, toast “Cart changed. Review the order again before placing it.”, preview panel replaced by Review order |
| Raise one line to 20 units (₹2,126) → Review order | Preview listed 2 lines, total ₹2,126, `Expires in 5:00`, amber tick box present                                          |
| Place order without the tick                       | Refused with “Tick the large-order confirmation first.”, box focused and shook, no order created                         |
| Tick, then Place order                             | 201 from the server, dialog “Order placed” with items and order id, cart emptied                                         |
| Track order                                        | Status Placed, 5-step timeline with real placed time, progress bar at 0%, Cancel button present                          |
| Cancel order                                       | Status became Cancelled in the detail panel and the list, button removed, no fake success                                |

## M5 — voice

- **Push to talk.** A microphone button sits in the composer. Holding it (pointer or Space/Enter)
  opens recognition; releasing it stops. A pulse ring and an `aria-pressed` state show listening.
- **Transcript first, send second.** Interim words appear in a status line; the final transcript is
  inserted into the composer with the cursor at the end. The user edits it and presses Enter. There
  is no auto-send path in the code.
- **Clear states.** Listening, hearing, transcript added, permission blocked, no speech, no
  microphone, speech service unreachable and “nothing was sent” all have their own message.
- **Graceful degradation.** Without `SpeechRecognition` the button is disabled with an explanation
  and typing is unaffected.
- **Optional speech output.** A “Speak replies” switch is off by default, remembered in
  `localStorage`, and reads the same reply text after the turn finishes (markdown stripped, capped
  at 320 characters).
- **No bypass.** The recogniser is aborted when a message is sent, and approval remains a click.

### M5 verification

| Check            | Result                                                                                                                                                                             |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `voice.test.js`  | 7 tests: support detection, interim vs final, blocked microphone, stop/idle, spoken-text stripping, no synthesiser                                                                 |
| Browser          | Mic rendered enabled in Chromium, `aria-pressed=false`, typing and sending unaffected                                                                                              |
| Real recognition | **Not verified.** Headless Chromium has no microphone or speech backend, so holding the button ended the session at once with “Nothing was sent…”. No live dictation was observed. |
| Spoken replies   | Switch present and off by default; no audio device in the test browser, so playback was not heard                                                                                  |

## M6 — mobile, accessibility and responsiveness

- At 620 px and below the rail becomes a fixed bottom bar (full-width conversation), the chat panel
  takes a fixed viewport height so the composer stays on screen, and only the message list scrolls.
- Suggestion chips wrap instead of scrolling sideways; the voice row wraps and keeps its switch
  inside the panel; quantity buttons grow to 36 px and the approval buttons stack.
- Visible `:focus-visible` rings on light and dark surfaces; a polite live region announces cart
  changes, placement, cancellation and errors; cards keep explicit dimensions, lazy loading and
  reduction under reduced motion.
- Reduced motion disables Zaffi, card, tool, microphone and progress animations, and removes the
  photo zoom on hover.

### M6 verification

| Viewport       | Result                                                                                                                |
| -------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1440×900       | Three panels, no horizontal overflow, no clipped composer                                                             |
| 1024×768       | Three panels (348 / 218 / 316 px), no horizontal overflow, smallest control 30 px                                     |
| 430×860        | Bottom navigation, composer visible at y=690–752, cards 338 px, no horizontal overflow, voice switch inside the panel |
| 360×740        | No horizontal overflow, composer 303 px, microphone visible                                                           |
| Reduced motion | Card and microphone `animation-name: none`, Zaffi reduced mode                                                        |
| Keyboard       | Tab reaches rail buttons and composer with a 2 px focus ring                                                          |

## M7 — documentation and evidence

- `README.md`: voice and imagery behaviour, current test table (171), honest limitations.
- `ARCHITECTURE.md`: front-end modules, voice path, imagery pipeline, responsive behaviour.
- `SECURITY.md`: voice input rules and imagery licensing.
- `PROJECT_STATUS.md`: Phase 5 complete, current counts, remaining gaps.
- `docs/GENIE_DEMO.md`: start commands, 12-step demonstration sequence, screenshot index.
- `docs/GENIE_PHASE5.md`: this page.

### Final verification

| Check                  | Result                                                                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `npx vitest run`       | 13 files, **171 passed**                                                                                                               |
| `npm run typecheck`    | exit 0                                                                                                                                 |
| `npm run lint`         | 0 errors, 20 existing warnings                                                                                                         |
| `npm run format:check` | clean                                                                                                                                  |
| Browser flow           | demo session → search → cards → add → quantity change → remove → preview → bulk gate → place → track → cancel → voice attempt → mobile |
