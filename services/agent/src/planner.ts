/**
 * Deterministic planner: the agent mode used when no language-model key is configured.
 *
 * It is still a real agent: every restaurant, dish, price and confirmation comes from an MCP
 * tool call. The planner only decides which tool to call and how to explain the result. It never
 * places an order without an explicit approval, and it never invents food data.
 */
import { strictestDiet, type Diet } from '@twiggy/shared';
import { categoryHints, CITIES } from './catalog.ts';
import type { CommerceClient } from './commerce-client.ts';
import { AgentError, ToolError } from './errors.ts';
import { startTool, type Emit } from './events.ts';
import { kolkataTime, rupees, statusLabel, warningTexts } from './format.ts';
import { parseIntent, type ParsedIntent } from './intents.ts';
import type { McpConnection } from './mcp.ts';
import { placePendingOrder, requestPreviewWithTool, type OrderView } from './orders.ts';
import type { Session } from './sessions.ts';
import { emitState, fetchCart, type CartLineView, type CartView } from './state.ts';

export interface TurnDeps {
  session: Session;
  mcp: McpConnection;
  commerce: CommerceClient;
  emit: Emit;
}

interface RestaurantMatch {
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    rating: number;
    isOpen: boolean;
  };
  matchingDishCount: number;
  cheapestDish: { id: string; name: string; price: number } | null;
  etaMinutes: number | null;
}

interface SearchData {
  total: number;
  returned?: number;
  restaurants: RestaurantMatch[];
}

interface DishView {
  id: string;
  name: string;
  price: number;
  vegType: string;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  hasDeclaredAllergens: boolean;
  prepMinutes: number;
  rating: number;
  policy: { allowed: boolean; rejectionCodes: string[]; warnings: string[] };
}

interface MenuData {
  restaurant: { id: string; name: string; city: string; cuisine: string; rating: number };
  total: number;
  dishes: DishView[];
}

/** Stream text to the browser in small pieces so the reply appears as it is produced. */
function say(deps: TurnDeps, text: string): string {
  const chunks = text.match(/[\s\S]{1,140}(?:\s|$)|[\s\S]+/g) ?? [text];
  for (const chunk of chunks) deps.emit('text', { delta: chunk });
  return text;
}

async function callTool<T>(
  deps: TurnDeps,
  name: string,
  title: string,
  args: Record<string, unknown>,
  summarize: (data: T) => string,
): Promise<T> {
  const run = startTool(deps.emit, name, title, args);
  try {
    const data = (await deps.mcp.call(name, args)) as T;
    run.success(summarize(data), { result: data });
    return data;
  } catch (error) {
    if (error instanceof ToolError) run.fail(error.code, error.message);
    else run.fail('TOOL_FAILED', error instanceof Error ? error.message : 'The tool failed.');
    throw error;
  }
}

/** Trace an action that uses the existing commerce API rather than an MCP tool. */
async function callApi<T>(
  deps: TurnDeps,
  name: string,
  title: string,
  inputs: unknown,
  action: () => Promise<T>,
  summarize: (data: T) => string,
): Promise<T> {
  const run = startTool(deps.emit, name, title, inputs);
  try {
    const data = await action();
    run.success(summarize(data));
    return data;
  } catch (error) {
    if (error instanceof AgentError) run.fail(error.code, error.message);
    else run.fail('API_FAILED', error instanceof Error ? error.message : 'The request failed.');
    throw error;
  }
}

function invalidatePending(deps: TurnDeps): void {
  deps.session.pending = null;
}

function matchCartLine(items: CartLineView[], target?: string): CartLineView | undefined {
  if (!target) return undefined;
  const words = target
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 2);
  if (words.length === 0) return undefined;
  const find = (terms: readonly string[]) =>
    items.find((line) => {
      const name = line.dish.name.toLowerCase();
      return terms.some((term) => name.includes(term));
    });
  const direct = find(words);
  if (direct) return direct;
  for (const word of words) {
    const hints = categoryHints(word);
    if (hints.length > 0) {
      const hit = find(hints);
      if (hit) return hit;
    }
  }
  return undefined;
}

function chooseDishes(
  dishes: DishView[],
  intent: ParsedIntent,
  remaining?: number,
): { dishes: DishView[]; relaxedSpice: boolean } {
  const affordable = (dish: DishView) => remaining === undefined || dish.price <= remaining;
  let pool = dishes.filter((dish) => dish.policy.allowed && affordable(dish));
  let relaxedSpice = false;

  if (intent.spiceMin !== undefined) {
    const spicy = pool.filter((dish) => dish.spiceLevel >= (intent.spiceMin ?? 0));
    if (spicy.length > 0) pool = spicy;
    else relaxedSpice = true;
  }
  if (intent.spiceMax !== undefined) {
    const mild = pool.filter((dish) => dish.spiceLevel <= (intent.spiceMax ?? 5));
    if (mild.length > 0) pool = mild;
    else relaxedSpice = true;
  }

  // If the user named a dish ("paneer butter masala"), prefer that dish over the top-rated one.
  const STOP_WORDS = new Set([
    'order',
    'want',
    'need',
    'some',
    'something',
    'nice',
    'under',
    'below',
    'with',
    'without',
    'please',
    'dinner',
    'lunch',
    'breakfast',
    'food',
    'office',
    'from',
    'that',
    'this',
    'meal',
    'quick',
    'light',
    'good',
    'best',
  ]);
  const requestWords = intent.raw
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 3 && !STOP_WORDS.has(word));
  const named = pool.filter((dish) => {
    const name = dish.name.toLowerCase();
    return requestWords.some((word) => name.includes(word));
  });
  if (named.length > 0) pool = named;

  const sorted = [...pool].sort(
    (a, b) => b.rating - a.rating || a.price - b.price || a.id.localeCompare(b.id),
  );
  const main = sorted[0];
  if (!main) return { dishes: [], relaxedSpice };

  const quantity = Math.max(1, intent.quantity ?? 1);
  const picked = [main];
  let spent = main.price * quantity;
  if (intent.meal && remaining !== undefined) {
    const dessertWords = categoryHints('dessert');
    const dessert = sorted.find(
      (dish) =>
        dish.id !== main.id &&
        dessertWords.some((word) => dish.name.toLowerCase().includes(word)) &&
        spent + dish.price <= remaining,
    );
    if (dessert) {
      picked.push(dessert);
      spent += dessert.price;
    }
  }
  return { dishes: picked, relaxedSpice };
}

const STARTING_POINTS = [
  'Something spicy under ₹300, no peanuts, vegetarian.',
  'Find a Jain dinner in Pune under ₹600.',
  'A quick lunch under 25 minutes.',
  'Track my last order.',
];

function emptyCartText(): string {
  return [
    'I can help with that. Tell me what you feel like eating and I will search the open restaurants that match your saved diet and allergens.',
    '',
    'Try one of these:',
    ...STARTING_POINTS.map((prompt) => `- ${prompt}`),
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Order flow
// ---------------------------------------------------------------------------

async function startOrder(
  deps: TurnDeps,
  intent: ParsedIntent,
  options: { replacedCart?: boolean } = {},
): Promise<string> {
  const { session } = deps;
  const profile = session.user.profile;
  const storedDiet = profile?.diet as Diet | undefined;
  const city = intent.city ?? profile?.city ?? undefined;

  if (!city) {
    return say(
      deps,
      `Which city should I search in? I deliver in ${CITIES.join(', ')}. You can also save a city in Profile.`,
    );
  }

  let dietNote = '';
  if (intent.diet && storedDiet) {
    const result = strictestDiet(storedDiet, intent.diet);
    if (result !== intent.diet) {
      dietNote = `Your saved diet is ${storedDiet}, so I searched for ${result} dishes only. `;
    }
  }

  const budget = intent.budget ?? profile?.budgetRupees ?? undefined;
  const cartBefore = await fetchCart(deps.mcp);
  const remaining = budget !== undefined ? budget - (cartBefore?.subtotal ?? 0) : undefined;
  if (remaining !== undefined && remaining <= 0) {
    return say(
      deps,
      `Your cart already totals ${rupees(cartBefore?.subtotal ?? 0)}, which uses the whole ${rupees(budget ?? 0)} budget. Remove a line or ask me for something cheaper first.`,
    );
  }

  const searchArgs: Record<string, unknown> = {
    city,
    openNow: true,
    limit: intent.restaurantQuery ? 50 : 10,
  };
  if (intent.cuisine) searchArgs.cuisine = intent.cuisine;
  if (budget !== undefined) searchArgs.maxDishPrice = budget;
  if (intent.maxEtaMinutes !== undefined) searchArgs.maxEtaMinutes = intent.maxEtaMinutes;
  if (intent.diet) searchArgs.diet = intent.diet;
  if (intent.allergens.length > 0) searchArgs.allergens = intent.allergens;

  const searchTitle = `Searching ${city}${intent.cuisine ? ` for ${intent.cuisine}` : ''}`;
  let search = await callTool<SearchData>(
    deps,
    'search_restaurants',
    searchTitle,
    searchArgs,
    (data) => `${data.total} restaurant${data.total === 1 ? '' : 's'} can serve you`,
  );

  let cuisineDropped = false;
  if (search.total === 0 && intent.cuisine) {
    const fallbackArgs = { ...searchArgs };
    delete fallbackArgs.cuisine;
    search = await callTool<SearchData>(
      deps,
      'search_restaurants',
      `Searching ${city} without the ${intent.cuisine} filter`,
      fallbackArgs,
      (data) => `${data.total} restaurant${data.total === 1 ? '' : 's'} without the cuisine filter`,
    );
    cuisineDropped = search.total > 0;
  }

  if (search.total === 0) {
    const limits = [
      intent.cuisine ? `for ${intent.cuisine}` : '',
      budget !== undefined ? `under ${rupees(budget)} per dish` : '',
      intent.maxEtaMinutes !== undefined ? `within a ${intent.maxEtaMinutes}-minute estimate` : '',
    ].filter(Boolean);
    return say(
      deps,
      `I found no open restaurant in ${city} ${limits.join(' ')} that fits your saved diet and allergens. Try a higher budget, a longer delivery time, or another city.`,
    );
  }

  if (cuisineDropped) {
    const options = search.restaurants
      .slice(0, 4)
      .map((match) => `- ${match.restaurant.name} (${match.restaurant.cuisine})`)
      .join('\n');
    return say(
      deps,
      `${dietNote}No ${intent.cuisine} restaurant in ${city} matches those limits. These do:\n\n${options}\n\nTell me which one you want, or ask for a different budget.`,
    );
  }

  let best = search.restaurants[0];
  if (!best) return say(deps, 'I could not find an open restaurant for that request.');

  // A restaurant the user names must exist. Never replace it with a different restaurant
  // without saying so.
  if (intent.restaurantQuery) {
    const query = intent.restaurantQuery.toLowerCase();
    const named = search.restaurants.find((match) => {
      const name = match.restaurant.name.toLowerCase();
      return name.startsWith(query) || name.includes(query);
    });
    if (!named) {
      return say(
        deps,
        `I could not find a restaurant called **${intent.restaurantQuery}** in ${city} that matches your saved diet and allergens. Check the name, or tell me a cuisine and I will suggest open restaurants. Nothing has been added to your cart.`,
      );
    }
    best = named;
  }

  if (
    cartBefore &&
    cartBefore.items.length > 0 &&
    cartBefore.restaurant.id !== best.restaurant.id &&
    !options.replacedCart
  ) {
    session.memory.awaitingClear = {
      restaurantId: best.restaurant.id,
      restaurantName: best.restaurant.name,
    };
    session.memory.pendingRequest = intent;
    return say(
      deps,
      `Your cart already has items from ${cartBefore.restaurant.name}. Twiggy keeps one restaurant per cart. Should I clear the cart and build the ${best.restaurant.name} order instead?`,
    );
  }

  const perDishLimit = remaining ?? budget;
  let selected: {
    match: RestaurantMatch;
    menu: MenuData;
    dishes: DishView[];
    relaxed: boolean;
  } | null = null;

  const candidates = [
    best,
    ...search.restaurants.filter((match) => match.restaurant.id !== best.restaurant.id),
  ].slice(0, 3);

  for (const match of candidates) {
    const menu = await callTool<MenuData>(
      deps,
      'get_menu',
      `Reading the menu at ${match.restaurant.name}`,
      { restaurantId: match.restaurant.id, maxDishPrice: budget, includeDisallowed: true },
      (data) => `${data.total} dishes on the menu`,
    );
    const picked = chooseDishes(menu.dishes, intent, perDishLimit);
    if (picked.dishes.length > 0) {
      selected = { match, menu, dishes: picked.dishes, relaxed: picked.relaxedSpice };
      break;
    }
  }

  if (!selected) {
    return say(
      deps,
      `The restaurants I found have no dish left in your budget${intent.spiceMin ? ' at that spice level' : ''}. Raise the budget or ask me for something cheaper.`,
    );
  }

  const quantity = Math.max(1, intent.quantity ?? 1);
  for (const [index, dish] of selected.dishes.entries()) {
    const lineQuantity = index === 0 ? quantity : 1;
    await callTool(
      deps,
      'add_to_cart',
      `Adding ${dish.name}`,
      { dishId: dish.id, quantity: lineQuantity },
      () => `${lineQuantity} × ${dish.name} added to the cart`,
    );
  }

  const cartData = await callTool<{ cart: CartView | null }>(
    deps,
    'view_cart',
    'Checking the cart',
    {},
    (data) =>
      data.cart
        ? `${data.cart.items.length} line${data.cart.items.length === 1 ? '' : 's'} · ${rupees(data.cart.subtotal)}`
        : 'Cart is empty',
  );

  if (!cartData.cart) {
    return say(deps, 'The cart is empty, so I could not prepare an order summary.');
  }

  const { pending } = await requestPreviewWithTool(deps);

  if (deps.session.memory.awaitingClear) deps.session.memory.awaitingClear = undefined;
  deps.session.memory.lastRestaurantId = cartData.cart.restaurant.id;
  deps.session.memory.lastRestaurantName = cartData.cart.restaurant.name;
  deps.session.memory.lastAddedDishIds = selected.dishes.map((dish) => dish.id);
  deps.session.memory.lastCity = city;
  deps.session.memory.pendingRequest = undefined;

  await emitState(deps);

  // If the user named a dish that the saved diet or allergens block, say so instead of
  // silently substituting something else.
  const IGNORED_WORDS = new Set([
    'for',
    'and',
    'the',
    'you',
    'are',
    'not',
    'with',
    'please',
    'order',
    'want',
    'some',
    'this',
    'that',
    'from',
    'one',
    'two',
    'ten',
  ]);
  const requestWords = intent.raw
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length >= 3 && !IGNORED_WORDS.has(word));
  const overlap = (name: string) =>
    requestWords.filter((word) => name.toLowerCase().includes(word)).length;
  const chosenOverlap = Math.max(0, ...selected.dishes.map((dish) => overlap(dish.name)));
  const blockedNamed = selected.menu.dishes
    .filter((dish) => !dish.policy.allowed)
    .map((dish) => ({ dish, score: overlap(dish.name) }))
    .filter((entry) => entry.score > chosenOverlap && entry.score > 0)
    .sort((a, b) => b.score - a.score)[0]?.dish;
  const blockedNote = blockedNamed
    ? `I did not add **${blockedNamed.name}**: your saved diet and allergens block it (${blockedNamed.policy.rejectionCodes.join(', ')}).`
    : '';

  const lines = cartData.cart.items.map(
    (line) => `- ${line.quantity} × ${line.dish.name} — ${rupees(line.lineTotal)}`,
  );
  const warnings = warningTexts(pending.warnings);
  const restaurant = cartData.cart.restaurant;
  const etaLine =
    pending.etaMinutes !== null
      ? `Delivery estimate: about ${pending.etaMinutes} minutes. This is a deterministic estimate, not live tracking.`
      : 'Delivery estimate: not available for this distance.';

  return say(
    deps,
    [
      `${dietNote}${
        selected.relaxed
          ? 'I could not match the exact spice level, so I picked the closest dish your diet allows. '
          : ''
      }**${restaurant.name}** · ${restaurant.cuisine} · ${restaurant.city} · ★ ${restaurant.rating}`,
      lines.join('\n'),
      blockedNote,
      `Subtotal ${rupees(pending.total)}`,
      etaLine,
      warnings.length > 0 ? `Safety notes: ${warnings.join(' ')}` : '',
      pending.requiresBulkAcknowledgement
        ? 'This order is above ₹2,000, so I will ask for a second confirmation before placing it.'
        : '',
      'I have not placed the order. Review the summary in the cart panel and approve it when you are ready.',
    ]
      .filter(Boolean)
      .join('\n\n'),
  );
}

// ---------------------------------------------------------------------------
// Approval
// ---------------------------------------------------------------------------

export async function handleApproval(
  deps: TurnDeps,
  options: { acknowledgeBulk?: boolean } = {},
): Promise<string> {
  const { session } = deps;

  if (!session.pending) {
    return say(
      deps,
      'There is no order waiting for approval. Tell me what you would like and I will prepare a summary first. Nothing has been ordered.',
    );
  }

  if (new Date(session.pending.expiresAt).getTime() <= Date.now()) {
    session.pending = null;
    try {
      await requestPreviewWithTool(deps);
      await emitState(deps);
      return say(
        deps,
        'That summary expired before it was approved, so nothing was placed. I prepared a fresh summary — approve it again when you are ready.',
      );
    } catch {
      await emitState(deps);
      return say(
        deps,
        'That summary expired and the cart can no longer be previewed. Nothing was placed. Tell me what you would like and I will start again.',
      );
    }
  }

  if (session.pending.requiresBulkAcknowledgement && !options.acknowledgeBulk) {
    return say(
      deps,
      `This order totals ${rupees(session.pending.total)}, above ₹2,000. Tick the large-order box in the cart panel, or reply "confirm bulk order". Nothing has been ordered.`,
    );
  }

  if (!session.user.profile?.addressLine || !session.user.profile.city) {
    await emitState(deps);
    return say(
      deps,
      'I need a delivery address before I can place the order. Add your address and city in Profile, then approve again. Nothing has been ordered.',
    );
  }

  try {
    const { order } = await placePendingOrder(deps, options);
    await emitState(deps);
    return say(
      deps,
      [
        `Order placed: **${order.restaurant.name}** · ${rupees(order.total)}.`,
        `Order ID: ${order.orderId}`,
        `Status: ${statusLabel(order.status)}. Estimated delivery ${kolkataTime(order.estimatedDeliveryAt)} (Asia/Kolkata, estimate).`,
        'Tracking is simulated from the placement time, so the Orders tab shows each step as it happens.',
      ].join('\n\n'),
    );
  } catch (error) {
    await emitState(deps);
    if (error instanceof ToolError && error.code === 'CONFIRMATION_INVALID') {
      const reason = String((error.details as { reason?: string } | undefined)?.reason ?? '');
      const reasons: Record<string, string> = {
        EXPIRED: 'The confirmation expired. Ask me to review the order again.',
        ALREADY_USED: 'That confirmation was already used, so no second order was created.',
        CART_CHANGED: 'The cart changed after the summary was prepared. Ask me to review it again.',
        PRICE_CHANGED: 'A price changed after the summary was prepared. Ask me to review it again.',
        NOT_FOUND: 'The confirmation is not valid.',
        WRONG_USER: 'The confirmation does not belong to this account.',
        WRONG_CART: 'The confirmation belongs to a different cart.',
      };
      return say(
        deps,
        `I did not place the order: ${reasons[reason] ?? error.message} Nothing has been ordered.`,
      );
    }
    if (error instanceof AgentError) {
      return say(deps, `I did not place the order: ${error.message} Nothing has been ordered.`);
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Cart follow-ups
// ---------------------------------------------------------------------------

async function refreshPreviewAndExplain(deps: TurnDeps, lead: string): Promise<string> {
  const cart = await fetchCart(deps.mcp);
  if (!cart || cart.items.length === 0) {
    invalidatePending(deps);
    await emitState(deps);
    return say(deps, `${lead} Your cart is now empty.`);
  }
  await requestPreviewWithTool(deps);
  await emitState(deps);
  const lines = cart.items.map(
    (line) => `- ${line.quantity} × ${line.dish.name} — ${rupees(line.lineTotal)}`,
  );
  return say(
    deps,
    [
      lead,
      lines.join('\n'),
      `Subtotal ${rupees(cart.subtotal)}. I refreshed the order summary with a new confirmation; approve it when you are ready. Nothing has been placed yet.`,
    ].join('\n\n'),
  );
}

async function handleQuantity(deps: TurnDeps, intent: ParsedIntent): Promise<string> {
  const cart = await fetchCart(deps.mcp);
  if (!cart || cart.items.length === 0) {
    return say(
      deps,
      'Your cart is empty. What should I make two of? Tell me a dish, a cuisine or a budget and I will find it.',
    );
  }
  const line =
    matchCartLine(cart.items, intent.targetText) ??
    (cart.items.length === 1 ? cart.items[0] : cart.items[cart.items.length - 1]);
  if (!line) return say(deps, 'Which item should I change?');

  const delta = Math.max(1, intent.quantity ?? 1);
  const nextQuantity =
    intent.quantityMode === 'add' ? line.quantity + delta : Math.max(0, intent.quantity ?? 1);

  if (intent.quantityMode === 'add') {
    await callTool(
      deps,
      'add_to_cart',
      `Adding ${line.dish.name}`,
      { dishId: line.dish.id, quantity: delta },
      () => `${delta} more ${line.dish.name} added`,
    );
  } else {
    await callApi(
      deps,
      'set_cart_quantity',
      `Setting ${line.dish.name} to ${nextQuantity}`,
      { dishId: line.dish.id, quantity: nextQuantity },
      () => deps.commerce.setCartItem(line.dish.id, nextQuantity),
      () =>
        nextQuantity === 0
          ? `${line.dish.name} removed`
          : `${line.dish.name} set to ${nextQuantity}`,
    );
  }
  invalidatePending(deps);
  return refreshPreviewAndExplain(
    deps,
    nextQuantity === 0
      ? `Removed ${line.dish.name} from the cart.`
      : `${line.dish.name} is now ${nextQuantity} ×.`,
  );
}

const COUNT_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
};

async function handleRemove(deps: TurnDeps, intent: ParsedIntent): Promise<string> {
  const cart = await fetchCart(deps.mcp);
  if (!cart || cart.items.length === 0) {
    return say(deps, 'Your cart is empty, so there is nothing to remove.');
  }

  // "remove one" means take one off the quantity, not delete the whole line.
  const countText = (intent.targetText ?? '').trim().toLowerCase();
  const count = COUNT_WORDS[countText] ?? (/^\d{1,2}$/.test(countText) ? Number(countText) : 0);
  if (count > 0) {
    if (cart.items.length > 1) {
      return say(
        deps,
        `Which item should I take ${count} off? Your cart has ${cart.items.map((item) => `${item.quantity} × ${item.dish.name}`).join(', ')}.`,
      );
    }
    const only = cart.items[0];
    if (!only) return say(deps, 'Your cart is empty.');
    const nextQuantity = Math.max(0, only.quantity - count);
    await callApi(
      deps,
      'set_cart_quantity',
      `Setting ${only.dish.name} to ${nextQuantity}`,
      { dishId: only.dish.id, quantity: nextQuantity },
      () => deps.commerce.setCartItem(only.dish.id, nextQuantity),
      () =>
        nextQuantity === 0
          ? `${only.dish.name} removed`
          : `${only.dish.name} set to ${nextQuantity}`,
    );
    invalidatePending(deps);
    return refreshPreviewAndExplain(
      deps,
      nextQuantity === 0
        ? `Removed the last ${only.dish.name}.`
        : `Took ${count} off ${only.dish.name}; ${nextQuantity} left.`,
    );
  }

  const line = matchCartLine(cart.items, intent.targetText);
  if (!line) {
    if (cart.items.length === 1) {
      const only = cart.items[0];
      if (!only) return say(deps, 'Your cart is empty.');
      return removeLine(deps, only);
    }
    return say(
      deps,
      `Which item should I remove? Your cart has ${cart.items.map((item) => item.dish.name).join(', ')}.`,
    );
  }
  return removeLine(deps, line);
}

async function removeLine(deps: TurnDeps, line: CartLineView): Promise<string> {
  await callApi(
    deps,
    'remove_cart_item',
    `Removing ${line.dish.name}`,
    { dishId: line.dish.id },
    () => deps.commerce.removeCartItem(line.dish.id),
    () => `${line.dish.name} removed`,
  );
  invalidatePending(deps);
  return refreshPreviewAndExplain(deps, `Removed ${line.dish.name} from the cart.`);
}

async function handleCheaper(deps: TurnDeps, intent: ParsedIntent): Promise<string> {
  const cart = await fetchCart(deps.mcp);
  if (!cart || cart.items.length === 0) {
    return say(deps, 'Your cart is empty. Tell me your budget and I will find something cheaper.');
  }
  const priciest = [...cart.items].sort((a, b) => b.lineTotal - a.lineTotal)[0];
  if (!priciest) return say(deps, 'Your cart is empty.');

  const menu = await callTool<MenuData>(
    deps,
    'get_menu',
    `Looking for a cheaper dish at ${cart.restaurant.name}`,
    { restaurantId: cart.restaurant.id },
    (data) => `${data.total} allowed dishes on the menu`,
  );

  const alternative = menu.dishes
    .filter(
      (dish) =>
        dish.policy.allowed &&
        dish.price < priciest.dish.price &&
        (intent.spiceMax === undefined || dish.spiceLevel <= intent.spiceMax),
    )
    .sort((a, b) => b.rating - a.rating || b.price - a.price || a.id.localeCompare(b.id))[0];

  if (!alternative) {
    return say(
      deps,
      `Every allowed dish at ${cart.restaurant.name} costs at least ${rupees(priciest.dish.price)}. I can search a cheaper restaurant instead — say "find a cheaper restaurant" and I will start a new cart.`,
    );
  }

  const quantity = priciest.quantity;
  await callApi(
    deps,
    'remove_cart_item',
    `Removing ${priciest.dish.name}`,
    { dishId: priciest.dish.id },
    () => deps.commerce.removeCartItem(priciest.dish.id),
    () => `${priciest.dish.name} removed`,
  );
  await callTool(
    deps,
    'add_to_cart',
    `Adding ${alternative.name}`,
    { dishId: alternative.id, quantity },
    () => `${quantity} × ${alternative.name} added`,
  );
  invalidatePending(deps);
  return refreshPreviewAndExplain(
    deps,
    `Swapped ${priciest.dish.name} for ${alternative.name} at ${rupees(alternative.price)} each.`,
  );
}

/**
 * Add one named dish from a menu card. The dish is found in the current (or last) restaurant menu
 * through the real `get_menu` tool, then added through the real `add_to_cart` tool, so diet,
 * allergen and cart rules still run on the MCP server.
 */
async function handleAddDish(deps: TurnDeps, intent: ParsedIntent): Promise<string> {
  const target = (intent.targetText ?? '').trim();
  if (!target) return say(deps, 'Which dish should I add? Tell me its name from the menu.');

  const cart = await fetchCart(deps.mcp);
  const restaurantId = cart?.restaurant.id ?? deps.session.memory.lastRestaurantId;
  if (!restaurantId) {
    return say(
      deps,
      'I need a restaurant menu first. Ask me for something to eat and I will show the dishes.',
    );
  }

  const menu = await callTool<MenuData>(
    deps,
    'get_menu',
    `Finding ${target}`,
    { restaurantId },
    (data) => `${data.total} dishes on the menu`,
  );

  const normalized = target.toLowerCase();
  const allowed = menu.dishes.filter((dish) => dish.policy.allowed);
  const dish =
    allowed.find((entry) => entry.name.toLowerCase() === normalized) ??
    allowed.find((entry) => entry.name.toLowerCase().includes(normalized)) ??
    allowed.find((entry) => normalized.includes(entry.name.toLowerCase()));

  if (!dish) {
    return say(
      deps,
      `I could not find "${target}" among the dishes that match your saved diet and allergens at ${menu.restaurant.name}.`,
    );
  }

  const quantity = Math.max(1, intent.quantity ?? 1);
  await callTool(
    deps,
    'add_to_cart',
    `Adding ${dish.name}`,
    { dishId: dish.id, quantity },
    () => `${quantity} × ${dish.name} added to the cart`,
  );
  invalidatePending(deps);
  deps.session.memory.lastAddedDishIds = [dish.id];
  deps.session.memory.lastRestaurantId = menu.restaurant.id;
  deps.session.memory.lastRestaurantName = menu.restaurant.name;

  return refreshPreviewAndExplain(
    deps,
    `Added ${quantity} × ${dish.name} — ${rupees(dish.price * quantity)} to your cart.`,
  );
}

async function handleMilder(deps: TurnDeps, intent: ParsedIntent): Promise<string> {
  const cart = await fetchCart(deps.mcp);
  if (!cart || cart.items.length === 0) {
    return say(deps, 'Your cart is empty, so there is nothing to swap yet.');
  }
  const line =
    matchCartLine(cart.items, intent.targetText) ??
    (cart.items.length === 1 ? cart.items[0] : undefined);
  if (!line) {
    return say(
      deps,
      `Which item should I swap? Your cart has ${cart.items.map((item) => item.dish.name).join(', ')}.`,
    );
  }

  const menu = await callTool<MenuData>(
    deps,
    'get_menu',
    `Finding a milder dish at ${cart.restaurant.name}`,
    { restaurantId: cart.restaurant.id },
    (data) => `${data.total} allowed dishes on the menu`,
  );
  const alternative = menu.dishes
    .filter(
      (dish) =>
        dish.policy.allowed &&
        dish.id !== line.dish.id &&
        dish.spiceLevel < line.dish.spiceLevel &&
        dish.price <= line.dish.price * 1.25,
    )
    .sort((a, b) => b.spiceLevel - a.spiceLevel || b.rating - a.rating || a.price - b.price)[0];

  if (!alternative) {
    return say(
      deps,
      `${line.dish.name} is already the mildest matching dish at ${cart.restaurant.name}. I can search another restaurant instead if you like.`,
    );
  }

  await callApi(
    deps,
    'remove_cart_item',
    `Removing ${line.dish.name}`,
    { dishId: line.dish.id },
    () => deps.commerce.removeCartItem(line.dish.id),
    () => `${line.dish.name} removed`,
  );
  await callTool(
    deps,
    'add_to_cart',
    `Adding ${alternative.name}`,
    { dishId: alternative.id, quantity: line.quantity },
    () => `${line.quantity} × ${alternative.name} added`,
  );
  invalidatePending(deps);
  return refreshPreviewAndExplain(
    deps,
    `Swapped ${line.dish.name} (spice ${line.dish.spiceLevel}) for ${alternative.name} (spice ${alternative.spiceLevel}).`,
  );
}

async function handleClear(deps: TurnDeps): Promise<string> {
  const cart = await fetchCart(deps.mcp);
  if (!cart) return say(deps, 'Your cart is already empty.');
  await callApi(
    deps,
    'clear_cart',
    'Clearing the cart',
    {},
    () => deps.commerce.clearCart(),
    () => 'Cart cleared',
  );
  invalidatePending(deps);
  await emitState(deps);
  return say(deps, 'The cart is cleared. Nothing is left to order.');
}

async function handleCartView(deps: TurnDeps): Promise<string> {
  const cart = await fetchCart(deps.mcp);
  if (!cart || cart.items.length === 0) return say(deps, 'Your cart is empty.');
  const lines = cart.items.map(
    (line) => `- ${line.quantity} × ${line.dish.name} — ${rupees(line.lineTotal)}`,
  );
  return say(
    deps,
    [
      `**${cart.restaurant.name}** · ${cart.restaurant.city}`,
      lines.join('\n'),
      `Subtotal ${rupees(cart.subtotal)}. ${
        cart.orderable ? 'The cart passes every check.' : 'The cart cannot be ordered yet.'
      }`,
    ].join('\n\n'),
  );
}

async function handleTrack(deps: TurnDeps): Promise<string> {
  const data = await callTool<{ orders: OrderView[] }>(
    deps,
    'track_order',
    'Tracking your orders',
    {},
    (result) => `${result.orders.length} active order${result.orders.length === 1 ? '' : 's'}`,
  );
  if (data.orders.length === 0) {
    return say(
      deps,
      'You have no active orders right now. Your delivered and cancelled orders are in the Orders tab.',
    );
  }
  const lines = data.orders.map(
    (order) =>
      `- ${order.restaurant.name} · ${rupees(order.total)} · ${statusLabel(order.status)}${
        order.etaMinutes !== null ? ` · about ${order.etaMinutes} minutes` : ''
      }`,
  );
  return say(
    deps,
    [
      'Active orders:',
      lines.join('\n'),
      'Status progression is simulated from the placement time: Placed → Accepted → Preparing → Out for delivery → Delivered. Open the Orders tab for the full timeline.',
    ].join('\n\n'),
  );
}

async function handleCancel(deps: TurnDeps): Promise<string> {
  const data = await callTool<{ orders: OrderView[] }>(
    deps,
    'track_order',
    'Finding an active order',
    {},
    (result) => `${result.orders.length} active order${result.orders.length === 1 ? '' : 's'}`,
  );
  const latest = data.orders[0];
  if (!latest) return say(deps, 'You have no active order to cancel.');
  try {
    const cancelled = await callTool<{ order: OrderView }>(
      deps,
      'cancel_order',
      'Cancelling the order',
      { orderId: latest.orderId },
      (result) => result.order.status,
    );
    await emitState(deps);
    return say(
      deps,
      `Cancelled the order at ${cancelled.order.restaurant.name}. Status: ${statusLabel(cancelled.order.status)}.`,
    );
  } catch (error) {
    if (error instanceof ToolError && error.code === 'ORDER_NOT_CANCELLABLE') {
      return say(
        deps,
        'That order has already started preparation, so the restaurant cannot cancel it now.',
      );
    }
    throw error;
  }
}

function helpText(): string {
  return [
    'I am Genie. I search Twiggy, check your diet and allergens, build a cart and prepare the order summary. You approve the order — I never place one on my own.',
    '',
    'You can say things like:',
    ...STARTING_POINTS.map((prompt) => `- ${prompt}`),
    '',
    'Follow-ups work too: "make it two", "remove the dessert", "find something cheaper", "something less spicy".',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function runPlanner(deps: TurnDeps, message: string): Promise<string> {
  const intent = parseIntent(message);
  const { session } = deps;

  if (session.memory.awaitingClear) {
    const pendingRequest = session.memory.pendingRequest;
    const yes =
      intent.kind === 'approve' ||
      /^(?:yes|yeah|yep|ok|okay|sure|clear|do it|go ahead)\b/.test(message.toLowerCase());
    const no =
      intent.kind === 'cancel' ||
      /^(?:no|nope|cancel|keep|stop|never mind)\b/.test(message.toLowerCase());
    session.memory.awaitingClear = undefined;
    session.memory.pendingRequest = undefined;
    if (yes) {
      await callApi(
        deps,
        'clear_cart',
        'Clearing the previous cart',
        {},
        () => deps.commerce.clearCart(),
        () => 'Previous cart cleared',
      );
      session.pending = null;
      if (pendingRequest) return startOrder(deps, pendingRequest, { replacedCart: true });
      return say(deps, 'The previous cart is cleared. What would you like to order?');
    }
    if (no) return say(deps, 'Okay, I kept your current cart.');
  }

  try {
    switch (intent.kind) {
      case 'approve':
        return await handleApproval(deps, { acknowledgeBulk: intent.acknowledgeBulk });
      case 'order':
        return await startOrder(deps, intent);
      case 'quantity':
        return await handleQuantity(deps, intent);
      case 'addDish':
        return await handleAddDish(deps, intent);
      case 'remove':
        return await handleRemove(deps, intent);
      case 'cheaper':
        return await handleCheaper(deps, intent);
      case 'milder':
        return await handleMilder(deps, intent);
      case 'clear':
        return await handleClear(deps);
      case 'cart':
        return await handleCartView(deps);
      case 'track':
        return await handleTrack(deps);
      case 'cancel':
        return await handleCancel(deps);
      case 'help':
        return say(deps, helpText());
      case 'greeting':
        return say(
          deps,
          `Hello. ${session.user.displayName ?? 'Welcome back'}. Tell me what you would like to eat and I will find dishes that fit your saved diet and allergens.`,
        );
      case 'unknown':
      default:
        return say(
          deps,
          [
            'What would you like to eat? Tell me a dish, a cuisine or a budget, and I will search open restaurants that match your saved diet and allergens.',
            '',
            'For example: “Something spicy under ₹300, no peanuts, vegetarian.”',
          ].join('\n'),
        );
    }
  } catch (error) {
    if (error instanceof ToolError) {
      return say(deps, `The server rejected that: ${error.message} Nothing has been ordered.`);
    }
    if (error instanceof AgentError) {
      await emitState(deps).catch(() => undefined);
      return say(deps, `${error.message}`);
    }
    throw error;
  }
}

export { emptyCartText };
