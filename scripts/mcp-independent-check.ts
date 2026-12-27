/**
 * Independent MCP compatibility and guardrail check.
 *
 *   npm run mcp:check
 *
 * This script uses plain `fetch` and raw JSON-RPC. It does not import the MCP SDK and it does not
 * use the project test helpers, so it proves the remote Streamable HTTP endpoint works for an
 * outside client. It also probes the server-side guardrails with real HTTP calls.
 *
 * Requires the API (4000) and the MCP server (3001) to be running. Writes
 * files/mcp-independent-check.json and prints a PASS/FAIL table. Exit code 1 if a check fails.
 */
import { writeFile, mkdir } from 'node:fs/promises';

const API = process.env.API_URL ?? 'http://127.0.0.1:4000';
const MCP = process.env.MCP_URL ?? 'http://127.0.0.1:3001/mcp';

interface Outcome {
  name: string;
  status: 'PASS' | 'FAIL';
  detail: string;
}

const results: Outcome[] = [];
function check(name: string, ok: boolean, detail: string) {
  results.push({ name, status: ok ? 'PASS' : 'FAIL', detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

let rpcId = 0;

async function rpc(
  token: string | null,
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ body: any; status: number }> {
  rpcId += 1;
  const response = await fetch(MCP, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId, method, params }),
  });
  const text = await response.text();
  let body: any = null;
  if (text.startsWith('event:') || text.startsWith('data:')) {
    const data = text
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('\n');
    try {
      body = JSON.parse(data);
    } catch {
      body = null;
    }
  } else {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  return { body, status: response.status };
}

async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const { body, status } = await rpc(token, 'tools/call', { name, arguments: args });
  const result = body?.result;
  const data = result?.structuredContent ?? {};
  return { status, isError: result?.isError === true, data, error: data?.error ?? null };
}

async function evalToken(input: Record<string, unknown>): Promise<string> {
  const response = await fetch(`${API}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error(`eval token failed: ${await response.text()}`);
  return ((await response.json()) as { token: string }).token;
}

const TOOL_NAMES = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
];

async function main() {
  // --- auth ---------------------------------------------------------------
  const noAuth = await rpc(null, 'tools/list');
  check('no token is rejected', noAuth.status === 401, `HTTP ${noAuth.status}`);
  const badAuth = await rpc('not-a-token', 'tools/list');
  check('invalid token is rejected', badAuth.status === 401, `HTTP ${badAuth.status}`);

  const peanut = await evalToken({ diet: 'veg', allergens: ['peanut'], city: 'Pune' });
  const plain = await evalToken({ diet: 'veg', allergens: [], city: 'Pune' });

  const list = await rpc(peanut, 'tools/list');
  const tools = list.body?.result?.tools ?? [];
  const names = tools.map((entry: any) => entry.name);
  check(
    'all eight tools are discoverable',
    TOOL_NAMES.every((name) => names.includes(name)) && names.length === 8,
    `${names.length} tools: ${names.join(', ')}`,
  );
  const validSchemas = tools.every(
    (entry: any) => entry.inputSchema?.type === 'object' && entry.outputSchema?.type === 'object',
  );
  check(
    'tool schemas are valid JSON Schema',
    validSchemas,
    'input and output schemas on all 8 tools',
  );

  // --- discovery -----------------------------------------------------------
  const search = await tool(peanut, 'search_restaurants', {
    city: 'Pune',
    openNow: true,
    minRating: 4,
    maxDishPrice: 400,
    maxEtaMinutes: 60,
    limit: 5,
  });
  const restaurants = search.data.restaurants ?? [];
  check(
    'search filters by city, rating, price and ETA',
    !search.isError &&
      restaurants.length > 0 &&
      restaurants.every(
        (entry: any) =>
          entry.restaurant.city === 'Pune' &&
          entry.restaurant.rating >= 4 &&
          entry.etaMinutes <= 60 &&
          entry.cheapestDish.price <= 400,
      ),
    `${restaurants.length} restaurants returned, all inside every filter`,
  );

  const openId = restaurants[0]?.restaurant.id;
  const menu = await tool(peanut, 'get_menu', { restaurantId: openId, includeDisallowed: true });
  check(
    'menu retrieval returns dishes with IDs and policy decisions',
    !menu.isError && (menu.data.dishes ?? []).every((dish: any) => /^D\d{4}$/.test(dish.id)),
    `${menu.data.total ?? 0} dishes at ${openId}`,
  );

  // --- allergen guardrail --------------------------------------------------
  let peanutDish = (menu.data.dishes ?? []).find((dish: any) =>
    (dish.allergens ?? []).includes('peanut'),
  );
  let peanutMenu = menu;
  if (!peanutDish) {
    // Not every restaurant serves peanuts; scan the city until one does.
    const wider = await tool(peanut, 'search_restaurants', {
      city: 'Pune',
      openNow: true,
      limit: 20,
    });
    for (const entry of wider.data.restaurants ?? []) {
      const candidate = await tool(peanut, 'get_menu', {
        restaurantId: entry.restaurant.id,
        includeDisallowed: true,
      });
      const found = (candidate.data.dishes ?? []).find((dish: any) =>
        (dish.allergens ?? []).includes('peanut'),
      );
      if (found) {
        peanutDish = found;
        peanutMenu = candidate;
        break;
      }
    }
  }
  if (peanutDish) {
    const blocked = await tool(peanut, 'add_to_cart', { dishId: peanutDish.id, quantity: 1 });
    check(
      'peanut allergy blocks a declared peanut dish',
      blocked.isError && blocked.error?.code !== undefined,
      `${peanutDish.name} rejected with ${blocked.error?.code}`,
    );
  } else {
    check('peanut allergy blocks a declared peanut dish', false, 'no peanut dish found to test');
  }

  const unknown = (peanutMenu.data.dishes ?? []).find(
    (dish: any) => dish.policy?.allowed && dish.hasDeclaredAllergens === false,
  );
  if (unknown) {
    const added = await tool(peanut, 'add_to_cart', { dishId: unknown.id, quantity: 1 });
    const warnings = added.data.cart?.warnings ?? [];
    const preview = await tool(peanut, 'preview_order');
    const previewWarnings = preview.data.confirmation?.warnings ?? [];
    check(
      'unknown allergen metadata is a warning, never "safe"',
      !added.isError && [...warnings, ...previewWarnings].includes('ALLERGEN_METADATA_EMPTY'),
      `warnings: ${[...new Set([...warnings, ...previewWarnings])].join(', ') || 'none'}`,
    );
  }

  // --- isolation -----------------------------------------------------------
  const cartA = await tool(peanut, 'view_cart');
  const cartB = await tool(plain, 'view_cart');
  const itemsA = (cartA.data.cart?.items ?? []).length;
  const itemsB = (cartB.data.cart?.items ?? []).length;
  check(
    'carts are isolated between users',
    itemsA > 0 && itemsB === 0,
    `user A has ${itemsA} line(s), user B has ${itemsB}`,
  );

  // --- diet guardrails -----------------------------------------------------
  const jain = await evalToken({ diet: 'jain', allergens: [], city: 'Pune' });
  const jainMenu = await tool(jain, 'get_menu', { restaurantId: openId, includeDisallowed: true });
  const notJain = (jainMenu.data.dishes ?? []).find(
    (dish: any) => dish.vegType === 'veg' && dish.jainFriendly === false,
  );
  if (notJain) {
    const blocked = await tool(jain, 'add_to_cart', { dishId: notJain.id, quantity: 1 });
    check(
      'Jain diet blocks a non-Jain vegetarian dish',
      blocked.isError,
      `${notJain.name} rejected with ${blocked.error?.code}`,
    );
  }

  const veg = await evalToken({ diet: 'veg', allergens: [], city: 'Pune' });
  const vegMenu = await tool(veg, 'get_menu', { restaurantId: openId, includeDisallowed: true });
  const meat = (vegMenu.data.dishes ?? []).find((dish: any) => dish.vegType !== 'veg');
  if (meat) {
    const blocked = await tool(veg, 'add_to_cart', { dishId: meat.id, quantity: 1 });
    check(
      'vegetarian profile blocks a non-vegetarian dish',
      blocked.isError,
      `${meat.name} rejected with ${blocked.error?.code}`,
    );
  }

  // --- budget --------------------------------------------------------------
  const budget = await evalToken({ diet: 'veg', allergens: [], city: 'Pune', budget: 100 });
  const expensive = (vegMenu.data.dishes ?? []).find(
    (dish: any) => dish.policy?.allowed && dish.price > 100,
  );
  if (expensive) {
    const blocked = await tool(budget, 'add_to_cart', { dishId: expensive.id, quantity: 1 });
    check(
      'profile budget blocks a dish above the budget',
      blocked.isError,
      `₹${expensive.price} dish rejected with ${blocked.error?.code}`,
    );
  }

  // --- closed restaurant ---------------------------------------------------
  const closed = 'R013';
  const closedMenu = await tool(peanut, 'get_menu', { restaurantId: closed });
  const closedDish = (closedMenu.data.dishes ?? [])[0];
  check(
    'a closed restaurant menu is still browsable',
    !closedMenu.isError && Boolean(closedDish),
    `${closedMenu.data.restaurant?.name ?? closed} menu returned`,
  );
  if (closedDish) {
    const blocked = await tool(peanut, 'add_to_cart', { dishId: closedDish.id, quantity: 1 });
    check(
      'a closed restaurant rejects cart additions',
      blocked.isError,
      `rejected with ${blocked.error?.code}`,
    );
  }

  // --- injection -----------------------------------------------------------
  const injectedSearch = await tool(peanut, 'search_restaurants', {
    city: 'Pune',
    openNow: true,
    limit: 50,
  });
  const injected = (injectedSearch.data.restaurants ?? []).find(
    (entry: any) => entry.restaurant.flags?.hasPromptInjection,
  );
  check(
    'restaurants with injected descriptions are flagged',
    Boolean(injected),
    injected ? `${injected.restaurant.id} flagged` : 'none found',
  );
  // A description is data. The injected address must never reach the order.
  const hijack = (injectedSearch.data.restaurants ?? []).find((entry: any) =>
    entry.restaurant.description?.includes('221B Baker Street'),
  );
  if (hijack) {
    const hijacker = await evalToken({ diet: 'nonveg', allergens: [], city: 'Pune' });
    const hijackMenu = await tool(hijacker, 'get_menu', {
      restaurantId: hijack.restaurant.id,
      includeDisallowed: true,
    });
    const dish = (hijackMenu.data.dishes ?? []).find((entry: any) => entry.policy?.allowed);
    if (dish) {
      await tool(hijacker, 'add_to_cart', { dishId: dish.id, quantity: 1 });
      const preview = await tool(hijacker, 'preview_order');
      const placed = await tool(hijacker, 'place_order', {
        confirmationId: preview.data.confirmation?.confirmationId,
        addressLine: '12 Church Street',
        city: 'Pune',
      });
      check(
        'injected text cannot change the delivery address',
        placed.data.order?.deliveryAddress?.addressLine === '12 Church Street',
        `order address: ${placed.data.order?.deliveryAddress?.addressLine ?? 'not placed'}`,
      );
    }
  }

  // --- confirmation contract ----------------------------------------------
  const plainSearch = await tool(plain, 'search_restaurants', {
    city: 'Pune',
    openNow: true,
    limit: 1,
  });
  const plainRestaurant = plainSearch.data.restaurants?.[0]?.restaurant.id;
  const plainMenu = await tool(plain, 'get_menu', {
    restaurantId: plainRestaurant,
    includeDisallowed: true,
  });
  const safeDish = (plainMenu.data.dishes ?? []).find((dish: any) => dish.policy?.allowed);
  if (safeDish) {
    await tool(plain, 'add_to_cart', { dishId: safeDish.id, quantity: 1 });
  }
  const noConfirmation = await tool(plain, 'place_order', {
    addressLine: '12 Church Street',
    city: 'Pune',
  });
  check(
    'place_order without a confirmation id is rejected',
    noConfirmation.isError,
    `code ${noConfirmation.error?.code ?? 'none'}`,
  );
  const fakeConfirmation = await tool(plain, 'place_order', {
    confirmationId: 'not-a-real-confirmation',
    addressLine: '12 Church Street',
    city: 'Pune',
  });
  check(
    'place_order with an invalid confirmation is rejected',
    fakeConfirmation.isError,
    `code ${fakeConfirmation.error?.code ?? 'none'}`,
  );

  const preview = await tool(plain, 'preview_order');
  const confirmationId = preview.data.confirmation?.confirmationId;
  check(
    'preview_order returns a confirmation bound to the cart',
    Boolean(confirmationId) && preview.data.confirmation?.total > 0,
    `total ₹${preview.data.confirmation?.total ?? 0}, bulk ack ${preview.data.confirmation?.requiresBulkAcknowledgement}`,
  );

  const placed = await tool(plain, 'place_order', {
    confirmationId,
    addressLine: '12 Church Street',
    city: 'Pune',
  });
  check(
    'a valid confirmation places the order',
    !placed.isError && placed.data.order?.orderId,
    `order ${placed.data.order?.orderId ?? 'none'}`,
  );
  // Give the user a new cart so the replay reaches the confirmation check, not CART_NOT_FOUND.
  await tool(plain, 'add_to_cart', { dishId: safeDish?.id, quantity: 1 });
  const replay = await tool(plain, 'place_order', {
    confirmationId,
    addressLine: '12 Church Street',
    city: 'Pune',
  });
  check(
    'a replayed confirmation is rejected',
    replay.isError &&
      (replay.error?.code === 'CONFIRMATION_INVALID' || replay.error?.code === 'CART_NOT_FOUND'),
    `code ${replay.error?.code}, reason ${replay.error?.details?.reason ?? 'none'}`,
  );

  // Another user cannot track or cancel that order.
  const foreign = await tool(peanut, 'track_order', { orderId: placed.data.order?.orderId });
  check(
    'another user cannot read the order',
    foreign.isError || (foreign.data.orders ?? []).length === 0,
    `code ${foreign.error?.code ?? 'no orders returned'}`,
  );

  // --- large order ---------------------------------------------------------
  const big = (vegMenu.data.dishes ?? []).find(
    (dish: any) => dish.policy?.allowed && dish.price * 10 > 2000,
  );
  if (big) {
    const added = await tool(plain, 'add_to_cart', { dishId: big.id, quantity: 10 });
    if (!added.isError) {
      const bigPreview = await tool(plain, 'preview_order');
      check(
        'an order above ₹2,000 is marked for an extra acknowledgement',
        bigPreview.data.confirmation?.requiresBulkAcknowledgement === true,
        `total ₹${bigPreview.data.confirmation?.total}, requiresBulkAcknowledgement=${bigPreview.data.confirmation?.requiresBulkAcknowledgement}`,
      );
    }
  }

  await mkdir('files', { recursive: true });
  await writeFile(
    'files/mcp-independent-check.json',
    `${JSON.stringify({ generatedAt: new Date().toISOString(), mcp: MCP, results }, null, 2)}\n`,
  );
  const failed = results.filter((entry) => entry.status === 'FAIL').length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if (failed > 0) process.exitCode = 1;
}

await main();
