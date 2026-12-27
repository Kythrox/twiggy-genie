/**
 * Agent runtime environment.
 *
 * The agent is a separate process from the API and the MCP server. It never opens a database
 * connection: every commerce action goes over the existing MCP endpoint or the existing API.
 */
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { env as commerceEnv, repoRoot } from '@twiggy/commerce';

config({ path: resolve(repoRoot, '.env') });

function integer(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
  return Math.floor(value);
}

export const agentEnv = {
  host: process.env.AGENT_HOST ?? commerceEnv.host,
  /** 3000 is the preview port used by the development app. */
  port: integer('AGENT_PORT', 3000),
  apiUrl: (process.env.API_URL ?? `http://127.0.0.1:${commerceEnv.port}`).replace(/\/$/, ''),
  mcpUrl: process.env.MCP_URL ?? `http://127.0.0.1:${commerceEnv.mcpPort}${commerceEnv.mcpPath}`,
  sessionTtlSeconds: integer('AGENT_SESSION_TTL_SECONDS', 12 * 3600),
  secureCookies: process.env.AGENT_SECURE_COOKIES === 'true',
  maxMessageChars: integer('AGENT_MAX_MESSAGE_CHARS', 2000),
  llm: {
    apiKey: process.env.LLM_API_KEY ?? process.env.OPENAI_API_KEY ?? null,
    baseUrl: process.env.LLM_BASE_URL ?? null,
    model: process.env.LLM_MODEL ?? 'gpt-4o-mini',
    maxSteps: integer('LLM_MAX_STEPS', 8),
    timeoutMs: integer('LLM_TIMEOUT_MS', 45_000),
  },
} as const;

/** True when a language model is configured. Otherwise the deterministic planner runs. */
export const llmConfigured = Boolean(agentEnv.llm.apiKey);
