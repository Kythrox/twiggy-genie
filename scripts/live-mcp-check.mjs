/**
 * Live MCP walk-through against a deployed instance.
 *
 *   node scripts/live-mcp-check.mjs https://<host>
 *
 * Gets an evaluation token, then calls add_to_cart, preview_order and place_order over
 * Streamable HTTP MCP. With --bulk it also proves the ₹2,000 gate: a plain place_order is
 * refused, and the same confirmation is accepted only with acknowledgeLargeOrder=true.
 */
const base = (process.argv[2] ?? 'http://127.0.0.1:5050').replace(/\/$/, '');
const bulk = process.argv.includes('--bulk');
let sessionId = null;
let nextId = 1;

async function rpc(token, method, params) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${token}`,
  };
  if (sessionId) headers['mcp-session-id'] = sessionId;
  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  });
  sessionId ??= response.headers.get('mcp-session-id');
  const text = await response.text();
  const dataLine = text.split('\n').find((line) => line.startsWith('data: '));
  const body = dataLine ? JSON.parse(dataLine.slice(6)) : JSON.parse(text || '{}');
  return { status: response.status, body };
}

async function tool(token, name, args = {}) {
  const reply = await rpc(token, 'tools/call', { name, arguments: args });
  const result = reply.body.result ?? {};
  const data = result.structuredContent ?? JSON.parse(result.content?.[0]?.text ?? '{}');
  return { status: reply.status, isError: Boolean(result.isError), data };
}

const auth = await fetch(`${base}/api/eval/token`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    diet: 'veg',
    allergens: ['peanut'],
    city: 'Bengaluru',
    budget: bulk ? 6000 : 900,
  }),
});
const created = await auth.json();
const token = created.token;
console.log('POST /api/eval/token ->', auth.status);
console.log(
  JSON.stringify(
    {
      token: token ? `${token.slice(0, 32)}…` : null,
      tokenType: created.tokenType,
      profile: created.user?.profile,
    },
    null,
    1,
  ),
);

const init = await rpc(token, 'initialize', {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'live-check', version: '1.0.0' },
});
console.log('\ninitialize ->', init.status, init.body.result?.serverInfo);

const search = await tool(token, 'search_restaurants', { city: 'Bengaluru' });
const restaurant = search.data.restaurants?.[0]?.restaurant;
console.log('\nsearch_restaurants ->', search.status, search.data.total, 'restaurants');
const menu = await tool(token, 'get_menu', { restaurantId: restaurant.id });
const allowed = (menu.data.dishes ?? []).filter(
  (d) => d.policy?.allowed && d.policy.rejectionCodes.length === 0,
);
// Prefer a dish whose allergen data is declared, so the order is not on unknown data.
const dish = allowed.find((d) => d.hasDeclaredAllergens) ?? allowed[0] ?? menu.data.dishes?.[0];
console.log('get_menu ->', menu.status, menu.data.total, 'dishes; picking', dish.name, `(${dish.id})`, `₹${dish.price}`);

const quantity = bulk ? Math.min(50, Math.ceil(2100 / dish.price) + 1) : 1;
const added = await tool(token, 'add_to_cart', { dishId: dish.id, quantity });
console.log('\nadd_to_cart ->', added.status, added.isError ? added.data.error : {
  lines: added.data.cart?.items?.length,
  total: added.data.cart?.total,
});

const preview = await tool(token, 'preview_order');
const confirmationId = preview.data.confirmation?.confirmationId;
console.log('\npreview_order ->', preview.status, preview.isError ? preview.data.error : {
  confirmationId,
  total: preview.data.confirmation?.total,
  requiresBulkAcknowledgement: preview.data.confirmation?.requiresBulkAcknowledgement,
  warnings: preview.data.confirmation?.warnings,
});

if (bulk) {
  const refused = await tool(token, 'place_order', { confirmationId });
  console.log('\nplace_order (no acknowledgement) ->', refused.status, refused.isError, refused.data.error);
}

const placed = await tool(token, 'place_order', {
  confirmationId,
  ...(bulk ? { acknowledgeLargeOrder: true } : {}),
});
console.log('\nplace_order ->', placed.status, placed.isError ? placed.data.error : {
  orderId: placed.data.order?.orderId,
  status: placed.data.order?.status,
  total: placed.data.order?.total,
  deliveryAddress: placed.data.order?.deliveryAddress,
});
