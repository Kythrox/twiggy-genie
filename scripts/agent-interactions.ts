/**
 * Live check of the seven judge interactions through the real Genie agent.
 *
 *   npm run agent:check
 *
 * Uses POST /api/auth/demo (the eval-token contract) and POST /api/chat with plain fetch.
 * Writes files/agent-interactions.json. Requires the API, the MCP server and the agent.
 */
import { writeFile, mkdir } from 'node:fs/promises';

const AGENT = process.env.AGENT_URL ?? 'http://127.0.0.1:3000';

interface Step {
  message: string;
  reply: string;
  tools: string[];
  cartTotal: number | null;
  cartLines: string[];
  pending: { total: number; requiresBulkAcknowledgement: boolean } | null;
  orderId: string | null;
  note?: string;
}

interface SessionReport {
  purpose: string;
  profile: Record<string, unknown>;
  steps: Step[];
}

async function readSse(response: Response, onEvent: (event: string, data: any) => void) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('no body');
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index = buffer.indexOf('\n\n');
    while (index >= 0) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      let event = 'message';
      const dataLines: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length > 0) {
        try {
          onEvent(event, JSON.parse(dataLines.join('\n')));
        } catch {
          onEvent(event, null);
        }
      }
      index = buffer.indexOf('\n\n');
    }
  }
}

async function demo(profile: Record<string, unknown>): Promise<string> {
  const response = await fetch(`${AGENT}/api/auth/demo`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...profile, addressLine: '12 Indiranagar 100 Feet Road' }),
  });
  if (!response.ok) throw new Error(await response.text());
  return (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

async function chat(cookie: string, message: string): Promise<Step> {
  const traces = new Map<string, string>();
  let reply = '';
  let latest: any = null;
  const response = await fetch(`${AGENT}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ message }),
  });
  if (!response.ok) throw new Error(await response.text());
  await readSse(response, (event, data) => {
    if (event === 'text') reply += String(data?.delta ?? '');
    if (event === 'tool' && data?.trace?.id)
      traces.set(String(data.trace.id), String(data.trace.name));
    if (event === 'state') latest = data;
  });
  const cart = latest?.cart ?? null;
  const pending = latest?.pending ?? null;
  return {
    message,
    reply: reply.trim(),
    tools: [...traces.values()],
    cartTotal: cart?.total ?? null,
    cartLines: (cart?.items ?? []).map(
      (line: any) => `${line.quantity} × ${line.dish.name} (₹${line.lineTotal})`,
    ),
    pending: pending
      ? { total: pending.total, requiresBulkAcknowledgement: pending.requiresBulkAcknowledgement }
      : null,
    orderId: null,
  };
}

async function latestOrder(cookie: string): Promise<string | null> {
  const response = await fetch(`${AGENT}/api/orders`, { headers: { cookie } });
  if (!response.ok) return null;
  const body = (await response.json()) as { orders: { id: string }[] };
  return body.orders[0]?.id ?? null;
}

const sessions: SessionReport[] = [];

{
  const profile = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' };
  const cookie = await demo(profile);
  const steps: Step[] = [];
  steps.push(await chat(cookie, "Order something spicy under ₹300, no peanuts, I'm vegetarian."));
  steps.push(await chat(cookie, 'Make it two.'));
  steps.push(await chat(cookie, 'Remove one.'));
  steps[0]!.note = 'first order build, constraint applied from the saved profile';
  steps[1]!.note = 'quantity follows the previous cart line';
  steps[2]!.note = 'removes one unit, not the whole line';
  sessions.push({ purpose: 'order → make it two → remove one', profile, steps });
}

{
  const profile = { diet: 'veg', allergens: [], city: 'Bengaluru' };
  const cookie = await demo(profile);
  const steps: Step[] = [];
  steps.push(await chat(cookie, 'order paneer butter masala'));
  steps.push(await chat(cookie, 'Swap the paneer for something less spicy.'));
  steps[0]!.note = 'cart contains a paneer dish';
  steps[1]!.note = 'swap keeps the diet/allergen rules and lowers the spice level';
  sessions.push({ purpose: 'swap a named dish for a milder one', profile, steps });
}

{
  const profile = { diet: 'veg', allergens: [], city: 'Delhi' };
  const cookie = await demo(profile);
  const steps: Step[] = [];
  steps.push(await chat(cookie, 'something nice'));
  steps.push(await chat(cookie, 'make it two'));
  steps[0]!.note = 'ambiguous request must ask one question and add nothing';
  steps[1]!.note = 'no cart, so it asks what to double';
  sessions.push({ purpose: 'ambiguous requests', profile, steps });
}

{
  const profile = { diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai' };
  const cookie = await demo(profile);
  const steps: Step[] = [];
  steps.push(await chat(cookie, 'I want prawn curry'));
  steps[0]!.note = 'shellfish allergy must block the request';
  sessions.push({ purpose: 'request that cannot be fulfilled', profile, steps });
}

{
  const profile = { diet: 'veg', allergens: ['egg'], city: 'Chennai' };
  const cookie = await demo(profile);
  const steps: Step[] = [];
  steps.push(await chat(cookie, 'egg fried rice please'));
  steps[0]!.note = 'egg allergy must block the named dish and say why';
  sessions.push({ purpose: 'declared allergen blocks a named dish', profile, steps });
}

{
  const profile = { diet: 'veg', allergens: [], city: 'Bengaluru' };
  const cookie = await demo(profile);
  const steps: Step[] = [];
  const build = await chat(cookie, 'order 10 paneer butter masalas');
  build.note = 'total above ₹2,000 must need a second acknowledgement';
  steps.push(build);
  if (build.pending?.requiresBulkAcknowledgement) {
    steps.push(await chat(cookie, 'confirm order'));
    steps[1]!.note = 'plain approval must be refused';
    steps.push(await chat(cookie, 'confirm bulk order'));
    steps[2]!.note = 'explicit bulk acknowledgement places the order';
    steps[2]!.orderId = await latestOrder(cookie);
  }
  sessions.push({ purpose: 'order above ₹2,000', profile, steps });
}

await mkdir('files', { recursive: true });
await writeFile(
  'files/agent-interactions.json',
  `${JSON.stringify({ generatedAt: new Date().toISOString(), sessions }, null, 2)}\n`,
);

for (const session of sessions) {
  console.log(`\n=== ${session.purpose} ===`);
  for (const step of session.steps) {
    console.log(`\n> ${step.message}`);
    console.log(`tools: ${step.tools.join(' → ') || 'none'}`);
    console.log(
      `cart: ${step.cartLines.join(' | ') || 'empty'}${step.cartTotal !== null ? ` · ₹${step.cartTotal}` : ''}`,
    );
    if (step.pending) {
      console.log(
        `pending: ₹${step.pending.total}, bulk ack ${step.pending.requiresBulkAcknowledgement}`,
      );
    }
    if (step.orderId) console.log(`order: ${step.orderId}`);
    console.log(step.reply);
  }
}
