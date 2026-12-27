/**
 * Start the API, the MCP server and the agent web app together on one public port.
 *
 * The agent process owns `$PORT` (or 3000). The API and the MCP server listen on loopback
 * ports inside the same machine or container. The agent proxies `/mcp` to the MCP server and
 * `/api/eval/` to the API, so one URL serves the app, the MCP endpoint and the eval token.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tsx = resolve(root, 'node_modules/.bin/tsx');
const publicPort = String(process.env.PORT ?? process.env.AGENT_PORT ?? 3000);
const apiPort = String(process.env.API_INTERNAL_PORT ?? 4000);
const mcpPort = String(process.env.MCP_PORT ?? 3001);
const mcpPath = process.env.MCP_PATH ?? '/mcp';

const baseEnv = {
  ...process.env,
  HOST: process.env.HOST ?? '0.0.0.0',
  API_URL: `http://127.0.0.1:${apiPort}`,
  MCP_URL: `http://127.0.0.1:${mcpPort}${mcpPath}`,
  PORT: apiPort,
  MCP_PORT: mcpPort,
  AGENT_PORT: publicPort,
};

const children = [];

function start(name, script, env) {
  const file = resolve(root, script);
  if (!existsSync(file)) throw new Error(`Missing ${file}`);
  const child = spawn(tsx, [file], { cwd: root, env, stdio: 'inherit' });
  child.on('exit', (code, signal) => {
    if (stopping) return;
    console.error(`[serve] ${name} exited (code ${code ?? 'null'}, signal ${signal ?? 'none'})`);
    shutdown(1);
  });
  children.push(child);
  return child;
}

let stopping = false;

function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => {
    for (const child of children) child.kill('SIGKILL');
    process.exit(code);
  }, 5000).unref();
}

async function waitFor(url, label) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 500));
  }
  throw new Error(`${label} did not become healthy in time`);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => shutdown(0));
}

start('api', 'apps/api/src/server.ts', { ...baseEnv });
start('mcp', 'services/mcp-server/src/main.ts', { ...baseEnv });
await waitFor(`http://127.0.0.1:${apiPort}/healthz`, 'API');
await waitFor(`http://127.0.0.1:${mcpPort}/healthz`, 'MCP server');
start('agent', 'services/agent/src/main.ts', { ...baseEnv });
console.log(`[serve] public app on http://0.0.0.0:${publicPort} (MCP at ${mcpPath})`);
