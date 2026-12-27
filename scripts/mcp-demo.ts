/**
 * End-to-end MCP demo, using the official MCP TypeScript client over Streamable HTTP.
 *
 *   npm run mcp:demo
 *   npm run mcp:demo -- --diet jain --allergens peanut --city Pune --cuisine Biryani
 *
 * It gets a fresh token from POST /api/eval/token, then runs the real tool flow:
 * search_restaurants → get_menu → add_to_cart → view_cart → preview_order → place_order →
 * track_order. Every step prints the server response.
 */
import { parseArgs } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const { values } = parseArgs({
  options: {
    diet: { type: 'string', default: 'veg' },
    allergens: { type: 'string', default: 'peanut' },
    city: { type: 'string', default: 'Bengaluru' },
    cuisine: { type: 'string' },
    budget: { type: 'string' },
    api: { type: 'string', default: process.env.API_URL ?? 'http://127.0.0.1:4000' },
    mcp: { type: 'string', default: process.env.MCP_URL ?? 'http://127.0.0.1:3001/mcp' },
  },
});

function print(label: string, value: unknown) {
  console.log(`\n=== ${label} ===`);
  console.log(JSON.stringify(value, null, 2));
}

const tokenResponse = await fetch(new URL('/api/eval/token', values.api), {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    diet: values.diet,
    allergens: (values.allergens ?? '').split(',').filter(Boolean),
    city: values.city,
    ...(values.budget ? { budget: Number(values.budget) } : {}),
  }),
});
if (!tokenResponse.ok) {
  console.error('Could not get an evaluation token:', await tokenResponse.text());
  process.exit(1);
}
const auth = (await tokenResponse.json()) as { token: string; user: { id: string } };
print('POST /api/eval/token', { userId: auth.user.id, tokenPrefix: `${auth.token.slice(0, 24)}…` });

const transport = new StreamableHTTPClientTransport(new URL(values.mcp), {
  requestInit: { headers: { authorization: `Bearer ${auth.token}` } },
});
const client = new Client({ name: 'twiggy-demo', version: '1.0.0' });
await client.connect(transport);

const tools = (await client.listTools()).tools;
print(
  'tools/list',
  tools.map((tool) => tool.name),
);

async function callTool(name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    structuredContent?: Record<string, any>;
  };
  const data = result.structuredContent ?? {};
  print(`${name}${result.isError ? ' (rejected)' : ''}`, data);
  return data;
}

const search = await callTool('search_restaurants', {
  city: values.city,
  ...(values.cuisine ? { cuisine: values.cuisine } : {}),
  openNow: true,
  maxEtaMinutes: 45,
  limit: 3,
});
const restaurant = search.restaurants?.[0];
if (!restaurant) {
  console.error('No restaurant matches. Try another city or cuisine.');
  process.exit(1);
}

const menu = await callTool('get_menu', {
  restaurantId: restaurant.restaurant.id,
  maxDishPrice: 500,
});
const dish = menu.dishes?.[0];
const added = await callTool('add_to_cart', { dishId: dish.id, quantity: 1 });
await callTool('view_cart');
const preview = await callTool('preview_order');
await callTool('place_order', {
  confirmationId: preview.confirmation.confirmationId,
  addressLine: '12 Church Street',
  city: values.city,
});

// Prove that a replayed confirmation is rejected.
await callTool('place_order', { confirmationId: preview.confirmation.confirmationId });
await callTool('track_order');

print('subtotal check', {
  cartSubtotal: added.cart?.subtotal,
  previewSubtotal: preview.confirmation?.subtotal,
  confirmationWarnings: preview.confirmation?.warnings,
});

await client.close();
