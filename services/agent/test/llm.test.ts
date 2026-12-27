/**
 * Language-model path tests.
 *
 * A mock model issues real MCP tool calls. This proves the model loop, streaming and the
 * confirmation hand-off work without a provider key, and that `place_order` is never offered to
 * the model.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV2 } from 'ai/test';
import type { LanguageModelV2StreamPart } from '@ai-sdk/provider';
import { prisma } from '@twiggy/db';
import { buildApp } from '../../../apps/api/src/app.ts';
import { startMcpServer } from '../../mcp-server/src/http.ts';
import { buildAgentApp, type AgentApp } from '../src/app.ts';

type Api = Awaited<ReturnType<typeof buildApp>>;

let api: Api;
let apiUrl: string;
let mcpServer: Server;
let mcpUrl: string;

const USAGE = { inputTokens: 20, outputTokens: 8, totalTokens: 28 };

function streamOf(chunks: LanguageModelV2StreamPart[]) {
  return { stream: simulateReadableStream({ chunks }) };
}

function toolCallModel(toolName: string, input: Record<string, unknown>, reply: string) {
  return new MockLanguageModelV2({
    doStream: [
      streamOf([
        { type: 'stream-start', warnings: [] },
        {
          type: 'tool-call',
          toolCallId: `call-${toolName}`,
          toolName,
          input: JSON.stringify(input),
        },
        { type: 'finish', finishReason: 'tool-calls', usage: USAGE },
      ]),
      streamOf([
        { type: 'stream-start', warnings: [] },
        { type: 'text-start', id: 'text-1' },
        { type: 'text-delta', id: 'text-1', delta: reply },
        { type: 'text-end', id: 'text-1' },
        { type: 'finish', finishReason: 'stop', usage: USAGE },
      ]),
    ],
  });
}

class Browser {
  cookie = '';

  async raw(path: string, init: RequestInit = {}, base = ''): Promise<Response> {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        ...(this.cookie ? { cookie: this.cookie } : {}),
      },
    });
    for (const cookie of response.headers.getSetCookie?.() ?? []) {
      const [pair] = cookie.split(';');
      if (pair?.startsWith('genie_sid=')) this.cookie = pair;
    }
    return response;
  }

  async json(
    path: string,
    init: RequestInit = {},
    base = '',
  ): Promise<{ status: number; body: any }> {
    const response = await this.raw(path, init, base);
    return { status: response.status, body: await response.json().catch(() => null) };
  }

  async chat(base: string, message: string) {
    const response = await this.raw(
      '/api/chat',
      { method: 'POST', body: JSON.stringify({ message }) },
      base,
    );
    const text = await response.text();
    const events: { event: string; data: any }[] = [];
    for (const block of text.split('\n\n')) {
      if (!block.trim() || block.startsWith(':')) continue;
      let event = 'message';
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).trim());
      }
      if (data.length > 0) events.push({ event, data: JSON.parse(data.join('\n')) });
    }
    return events;
  }
}

async function startAgent(model: MockLanguageModelV2): Promise<{ app: AgentApp; url: string }> {
  const app = await buildAgentApp({ mcpUrl, apiUrl, model });
  const { port } = await app.listen(0, '127.0.0.1');
  return { app, url: `http://127.0.0.1:${port}` };
}

beforeAll(async () => {
  api = await buildApp({ prisma });
  await api.listen({ port: 0, host: '127.0.0.1' });
  apiUrl = `http://127.0.0.1:${(api.server.address() as AddressInfo).port}`;
  const started = await startMcpServer(prisma, 0);
  mcpServer = started.server;
  mcpUrl = `http://127.0.0.1:${started.port}/mcp`;
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE order_events, order_items, orders, order_confirmations,
      cart_items, carts, user_profiles, users RESTART IDENTITY CASCADE
  `);
});

afterAll(async () => {
  await new Promise<void>((resolve) => mcpServer.close(() => resolve()));
  await api.close();
  await prisma.$disconnect();
});

describe('language-model agent', () => {
  it('runs a real MCP tool call and streams the model text', async () => {
    const model = toolCallModel(
      'search_restaurants',
      { city: 'Pune', openNow: true, limit: 3 },
      'I found open restaurants in Pune.',
    );
    const { app, url } = await startAgent(model);

    try {
      const browser = new Browser();
      const demo = await browser.json(
        '/api/auth/demo',
        {
          method: 'POST',
          body: JSON.stringify({ diet: 'veg', city: 'Pune', addressLine: '9 FC Road' }),
        },
        url,
      );
      expect(demo.status).toBe(201);

      const events = await browser.chat(url, 'Show me restaurants in Pune');
      const traces = new Map<string, any>();
      for (const entry of events) {
        if (entry.event === 'tool') traces.set(entry.data.trace.id, entry.data.trace);
      }
      const search = [...traces.values()].find((trace) => trace.name === 'search_restaurants');
      expect(search).toBeDefined();
      expect(search.status).toBe('success');
      expect(search.detail.result.total).toBeGreaterThan(0);

      const reply = events
        .filter((entry) => entry.event === 'text')
        .map((entry) => entry.data.delta)
        .join('');
      expect(reply).toBe('I found open restaurants in Pune.');

      // The model is never offered the ordering tool.
      const offered = (model.doStreamCalls[0]?.tools ?? []).map((tool) => tool.name);
      expect(offered).toContain('search_restaurants');
      expect(offered).not.toContain('place_order');
      expect(offered).toHaveLength(7);
    } finally {
      await app.close();
    }
  });

  it('retries once when the model returns no text, without the cart tools', async () => {
    const model = new MockLanguageModelV2({
      doStream: [
        streamOf([
          { type: 'stream-start', warnings: [] },
          {
            type: 'tool-call',
            toolCallId: 'call-search',
            toolName: 'search_restaurants',
            input: JSON.stringify({ city: 'Pune' }),
          },
          { type: 'finish', finishReason: 'tool-calls', usage: USAGE },
        ]),
        // First answer comes back empty.
        streamOf([
          { type: 'stream-start', warnings: [] },
          { type: 'finish', finishReason: 'stop', usage: USAGE },
        ]),
        // The retry answers in words.
        streamOf([
          { type: 'stream-start', warnings: [] },
          { type: 'text-start', id: 'text-2' },
          { type: 'text-delta', id: 'text-2', delta: 'I found restaurants in Pune for you.' },
          { type: 'text-end', id: 'text-2' },
          { type: 'finish', finishReason: 'stop', usage: USAGE },
        ]),
      ],
    });
    const { app, url } = await startAgent(model);

    try {
      const browser = new Browser();
      await browser.json(
        '/api/auth/demo',
        { method: 'POST', body: JSON.stringify({ diet: 'veg', city: 'Pune' }) },
        url,
      );
      const events = await browser.chat(url, 'Show me restaurants in Pune');
      const reply = events
        .filter((entry) => entry.event === 'text')
        .map((entry) => entry.data.delta)
        .join('');
      expect(reply).toBe('I found restaurants in Pune for you.');

      // Three provider calls: first turn, empty answer, retry.
      expect(model.doStreamCalls).toHaveLength(3);
      const firstTools = (model.doStreamCalls[0]?.tools ?? []).map((tool) => tool.name);
      const retryTools = (model.doStreamCalls[2]?.tools ?? []).map((tool) => tool.name);
      expect(firstTools).toHaveLength(7);
      expect(retryTools).not.toContain('add_to_cart');
      expect(retryTools).not.toContain('place_order');
      expect(retryTools).toHaveLength(6);
    } finally {
      await app.close();
    }
  });

  it('answers from the tool results when both replies are empty', async () => {
    const model = new MockLanguageModelV2({
      doStream: [
        streamOf([
          { type: 'stream-start', warnings: [] },
          {
            type: 'tool-call',
            toolCallId: 'call-search',
            toolName: 'search_restaurants',
            input: JSON.stringify({ city: 'Pune' }),
          },
          { type: 'finish', finishReason: 'tool-calls', usage: USAGE },
        ]),
        streamOf([
          { type: 'stream-start', warnings: [] },
          { type: 'finish', finishReason: 'stop', usage: USAGE },
        ]),
        streamOf([
          { type: 'stream-start', warnings: [] },
          { type: 'finish', finishReason: 'stop', usage: USAGE },
        ]),
      ],
    });
    const { app, url } = await startAgent(model);

    try {
      const browser = new Browser();
      await browser.json(
        '/api/auth/demo',
        { method: 'POST', body: JSON.stringify({ diet: 'veg', city: 'Pune' }) },
        url,
      );
      const events = await browser.chat(url, 'Show me restaurants in Pune');
      const reply = events
        .filter((entry) => entry.event === 'text')
        .map((entry) => entry.data.delta)
        .join('');
      expect(reply).toContain('restaurants can serve you');
      expect(reply).toContain('Tell me which dish');
    } finally {
      await app.close();
    }
  });

  it('keeps the confirmation id away from the model and never places an order', async () => {
    const model = toolCallModel(
      'preview_order',
      {},
      'Here is the summary. Approve it in the cart panel to place the order.',
    );
    const { app, url } = await startAgent(model);

    try {
      const browser = new Browser();
      await browser.json(
        '/api/auth/demo',
        {
          method: 'POST',
          body: JSON.stringify({
            diet: 'veg',
            city: 'Pune',
            addressLine: '9 FC Road',
            budget: 900,
          }),
        },
        url,
      );

      const dish = await prisma.dish.findFirst({
        where: { vegType: 'VEG', restaurant: { isOpen: true, city: 'Pune' } },
        orderBy: { id: 'asc' },
      });
      expect(dish).not.toBeNull();
      await browser.json(
        '/api/cart/items',
        { method: 'POST', body: JSON.stringify({ dishId: dish!.id, quantity: 1 }) },
        url,
      );

      const events = await browser.chat(url, 'Review my order');
      const state = [...events].reverse().find((entry) => entry.event === 'state')?.data;
      expect(state.pending).not.toBeNull();
      expect(state.pending.total).toBeGreaterThan(0);
      expect(JSON.stringify(state)).not.toContain('confirmationId');
      expect(await prisma.order.count()).toBe(0);

      // The tool result the model received carries no confirmation id either.
      const secondPrompt = JSON.stringify(model.doStreamCalls[1]?.prompt ?? []);
      expect(secondPrompt).not.toContain('confirmationId');
      expect(secondPrompt).toContain('heldByServer');
    } finally {
      await app.close();
    }
  });
});
