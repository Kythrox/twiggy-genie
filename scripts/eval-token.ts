/**
 * Get an evaluation token without curl.
 *
 *   npm run eval:token -- --diet veg --allergens peanut --city Bengaluru --budget 600
 *
 * Calls POST /api/eval/token on a running API (default http://127.0.0.1:4000) and prints the
 * bearer token, the new user id and a ready-to-use MCP curl command.
 */
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    diet: { type: 'string', default: 'veg' },
    allergens: { type: 'string', default: '' },
    city: { type: 'string', default: 'Bengaluru' },
    budget: { type: 'string' },
    api: { type: 'string', default: process.env.API_URL ?? 'http://127.0.0.1:4000' },
  },
});

const payload = {
  diet: values.diet,
  allergens: (values.allergens ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean),
  city: values.city,
  ...(values.budget ? { budget: Number(values.budget) } : {}),
};

const response = await fetch(new URL('/api/eval/token', values.api), {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(payload),
});
const body = (await response.json()) as Record<string, unknown>;

if (!response.ok) {
  console.error(JSON.stringify(body, null, 2));
  process.exit(1);
}

console.log(JSON.stringify(body, null, 2));
const token = String(body.token);
const mcpUrl = String(process.env.MCP_URL ?? 'http://127.0.0.1:3001/mcp');
console.log('\nMCP request:\n');
console.log(
  `curl -s ${mcpUrl} -H "authorization: Bearer ${token}" -H 'content-type: application/json' \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1.0.0"}}}'`,
);
