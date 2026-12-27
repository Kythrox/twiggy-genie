# Phase 5 — Twiggy Genie, living experience

Status: proposal, pending the first implementation milestone.
Scope: frontend and interaction only. The API, database, commerce services, MCP server, the eight
MCP tools and the agent runtime stay as they are.

## 1. What exists today

| Part      | File                                          | Size       | Notes                                             |
| --------- | --------------------------------------------- | ---------- | ------------------------------------------------- |
| Markup    | `services/agent/public/index.html`            | 343 lines  | Auth screen, three chat panels, orders, profile   |
| Styles    | `services/agent/public/styles.css`            | 1940 lines | Design tokens at `:root`; cream, charcoal, tomato |
| Client    | `services/agent/public/app.js`                | 1247 lines | One plain ES module, no framework, no build step  |
| Events in | SSE: `text`, `tool`, `state`, `error`, `done` |            | Every fact already arrives from the server        |
| Identity  | CSS `.orb` (a gradient circle)                |            | Temporary, as the brief says                      |

The client already has exactly the signals a character needs: which MCP tool is running, when the
cart changes, when a summary is awaiting approval, when an order is placed, when a turn fails.
Nothing new has to come from the server. That is the central integration insight: **the mascot is a
view of existing state, not a new data source.**

## 2. Visual direction — "Saffron lamp, warm paper"

Keep the calm paper canvas that makes the tool log readable, and replace the tomato identity with a
warmer, more premium palette drawn from Indian food and brass lamps:

| Token            | Value     | Use                          |
| ---------------- | --------- | ---------------------------- |
| `--canvas`       | `#f7f1e6` | Paper, unchanged in spirit   |
| `--panel`        | `#fffcf6` | Panels                       |
| `--ink`          | `#1d1712` | Text                         |
| `--saffron`      | `#e08700` | Primary accent, mascot light |
| `--saffron-deep` | `#b4620a` | Buttons, links               |
| `--brass`        | `#c9a227` | Hairlines, small ornaments   |
| `--leaf`         | `#3f7d52` | Veg tags, success            |
| `--plum`         | `#3b2233` | Reserved, dark surfaces      |
| `--tomato`       | `#c2452a` | Warnings only                |

Type: keep the serif display face for headings (premium, warm) and use a single humanist sans for
UI. Depth comes from soft shadows and one-pixel brass hairlines instead of heavy borders. Corners
stay generous (20–24 px). Motion is slow at rest and quick on response, never bouncy loops.

## 3. The mascot — Zaffi, the lamp spirit

**Concept.** A palm-sized kitchen genie: a rounded teardrop of warm saffron light, two curling twig
antennae with a tiny leaf each (the Twiggy cue), two crescent eyes, and a lower body that dissolves
into rising spice vapour. It carries a small copper cloche. Silhouette test: teardrop + cloche +
antennae reads at 32 px, so the same character works as a header mark, in the chat avatar, in the
empty state and as the success screen.

**Why not a 3D model yet.** The page is a static ES-module document with no build step, served by
the agent with `no-cache` from a local host. Shipping Three.js plus a rigged glTF would add about
150 KB of runtime and several hundred KB of assets, need a Blender pipeline, and give a worse first
paint on a mid-range phone. Phase 5 gets more character from a hand-built 2.5D rig: layered SVG
with independent transforms, a spring solver, blinking, eye tracking toward the cursor, squash and
stretch, and particle vapour.

**Rig structure** (one SVG, roughly 6 KB):

```
.zaffi
  .zaffi-glow      radial light, breathes at 0.25 Hz
  .zaffi-body      main teardrop, scale/skew springs
  .zaffi-vapour    three smoke curls, opacity waves
  .zaffi-antennae  two twigs, overshoot on state change
  .zaffi-face      eyes (blink via scaleY), brows, mouth path morph
  .zaffi-cloche    tilts when food is added
  .zaffi-sparks    short-lived particles (add-to-cart, success)
```

**States** — every state is triggered by a real event, never by a timer alone:

| State                 | Trigger                                                | Motion                                                       |
| --------------------- | ------------------------------------------------------ | ------------------------------------------------------------ |
| Idle                  | No turn running                                        | Slow breath, look around every 6–9 s, blink                  |
| Greeting              | Session starts, first paint of an empty chat           | Rise from below, one wave of the cloche                      |
| Listening             | Mic active                                             | Leans forward, eyes wide, vapour gathers toward the mic icon |
| Thinking              | User message sent                                      | Tilt, eyes up-left, two small orbiting sparks                |
| Searching restaurants | `tool` `search_restaurants` running                    | Scanning sweep, antennae twitch                              |
| Recommendations       | `tool` `get_menu` success / assistant text with dishes | Nods, cloche lifts, three-slot "plating" gesture             |
| Adding to cart        | `tool` `add_to_cart` running/success                   | Cloche spins, food particle flies into cart, cart badge pops |
| Preparing summary     | `tool` `preview_order` running                         | Hands together, vapour condenses into a ticket               |
| Awaiting confirmation | `state.pending` set                                    | Holds the ticket, steady gaze, no idle distraction           |
| Placed                | Order success modal                                    | Confetti sparks, jump, cloche rings                          |
| Alert                 | `error` event or policy warning                        | One sharp dip, brows down, then back to idle                 |

A small reducer, `mascot.setState(name, payload)`, owns transitions; the app calls it from the SSE
handlers it already has (`tool`, `state`, `done`, `error`) and from the cart and modal actions. No
mascot state is invented locally that the server did not report.

**Technology choice.** Hand-written SVG + a 40-line spring/rAF engine. No GSAP, no Framer Motion, no
Rive, no Three.js in this milestone. Each of those would either duplicate the spring engine or add a
runtime the page cannot justify. If a later milestone wants authored character animation, Rive is
the one to add, because one `.riv` file replaces many CSS keyframes and stays under 100 KB.

## 4. Food discovery cards

The agent already returns restaurant and dish data through `search_restaurants` and `get_menu`. The
frontend will stop rendering that only as prose and start rendering it as cards:

- **Restaurant card**: illustration hero, name, cuisine, area, rating pill, delivery estimate,
  open/closed, and a "why this one" line taken from the tool result (budget fit, diet fit).
- **Dish card**: category illustration, name, price, spice meter, diet tag, allergen state, and an
  "Add" control that sends a real `add_to_cart` intent through the existing chat path.
- **Honest imagery**: 8 generated category illustrations (curry, biryani, dosa, chaat, pizza,
  dessert, shake, thali), stored as local WebP under `public/img/`, about 40–70 KB each, lazy
  loaded. Dish photos do not exist in the dataset, so a card shows a category illustration and the
  category name — never a photo of a different dish.
- Cards appear inside the assistant turn (a "recommendation strip") and, in a larger form, in the
  cart and order detail. They are built from the same tool payloads already streamed today; the
  tool result cache is extended to keep the last menu payload for rendering.
- Adding from a card uses the same route as typing: the chat endpoint with a short intent
  ("Add 1 Paneer Tikka"), so policy, diet and allergen checks still run on the server. No new API.

## 5. Component architecture

Stay with native ES modules, no build step, split by responsibility:

```
public/
  index.html          shell, SVG sprite, mascot markup
  styles.css          tokens + primitives (keep), imported partials inline
  app.js              boot, SSE, session, routing (shrinks to orchestration)
  js/
    mascot.js         SVG rig, state reducer, springs, particles
    motion.js         shared rAF ticker, reduced-motion gate, view transitions
    voice.js          SpeechRecognition + wake phrase + speech synthesis
    cards.js          restaurant and dish card renderers
    cart.js           cart panel (moved out of app.js)
    orders.js         order history and timeline (moved out of app.js)
    dom.js            escape, money, time, small helpers
```

The move is mechanical: functions keep their names and behaviour, only the file changes. This keeps
the diff reviewable and stops one 1200-line file becoming a 2500-line file.

## 6. Voice and text

- **Recognition**: Web Speech API (`webkitSpeechRecognition` where needed). Push-to-talk mic button
  next to the composer: press, speak, review the transcript in the textarea, then send. Nothing is
  auto-sent, so a misheard word cannot trigger an order.
- **Wake phrase**: an explicit toggle in the composer's mic menu, off by default. When on, the page
  shows a persistent "listening for Hey Genie" chip and a browser permission prompt. Phrase match is
  local, confidence-gated, requires a second utterance to act, and is suspended while a turn runs.
- **Speech output**: optional, off by default. When on, the assistant's text is spoken with
  `speechSynthesis`, cancelled on a new turn, and never speaks a confirmation ID.
- **Confirmation is untouched.** Voice produces text. Text goes through the same `POST /api/chat`.
  Approval still needs the button, or an explicit approval phrase that the runtime already
  recognises; above ₹2,000 the checkbox remains a pointer action. The mic is disabled while a
  pending summary is showing until the user looks at it, and a spoken "yes" is displayed as a
  transcript before it can be sent.
- **Fallback**: if the browser has no recognition API, the mic button is not rendered and the
  composer works exactly as now. Typing is never gated by voice state.

## 7. Implementation sequence

Each milestone ends with `npx vitest run` (125 baseline), `npm run typecheck`, `npm run lint`,
`npm run format:check`, and a manual order-through-approval run in the browser.

| #   | Milestone                     | Output                                                                                         |
| --- | ----------------------------- | ---------------------------------------------------------------------------------------------- |
| M1  | Visual foundation + mascot    | New tokens, Zaffi SVG, spring engine, all ten states wired to real events, reduced-motion path |
| M2  | Chat and tool theatre         | Message entry motion, tool card progress rings, mascot coupling, cart add animation            |
| M3  | Discovery cards + imagery     | 8 illustrations, restaurant and dish cards, add-from-card through chat                         |
| M4  | Cart and confirmation         | Approve panel, ₹2,000 gate styling, success screen with mascot, order timeline                 |
| M5  | Voice                         | Mic, transcript review, wake phrase toggle, optional speech output                             |
| M6  | Mobile and accessibility pass | 430 px layout, thumb composer, focus rings, contrast, aria live regions                        |
| M7  | Docs and evidence             | Screenshots, `docs/GENIE_PHASE5.md`, README, PROJECT_STATUS, measured paint cost               |

## 8. Performance and accessibility budget

- First contentful paint unchanged: the mascot is inline SVG, no new request before paint.
- New JS budget: under 25 KB uncompressed for M1–M2, under 60 KB total by M5.
- Images: WebP, 40–70 KB, `loading="lazy"`, `decoding="async"`, explicit dimensions.
- One shared rAF ticker; every animation stops when `document.hidden`; springs settle and sleep.
- `prefers-reduced-motion: reduce` swaps springs for 120 ms opacity and position steps, keeps state
  changes visible, and disables particles and idle motion.
- The mascot is `aria-hidden="true"` decoration; every state also appears as text (the existing
  tool cards, the cart panel, the live region). Nothing is conveyed by animation alone.
- Keyboard: mic and speak toggles are real buttons with visible focus; Escape closes overlays as
  today; the mascot never traps focus.
- Contrast: all text pairs at or above 4.5:1 on the new palette; saffron is used for fills and
  large text only, with `--saffron-deep` for text on paper.

## 9. Out of scope

No change to the API, schema, MCP server, tools, policy engine or agent modes. No new backend
endpoint for voice or cards. No group ordering, no voice ordering bypass, no mock tool results, no
removal of the tool activity panel.
