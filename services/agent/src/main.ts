import { buildAgentApp } from './app.ts';
import { agentEnv, llmConfigured } from './env.ts';

const app = await buildAgentApp();
const { port } = await app.listen();

console.log(`Twiggy Genie is listening on http://127.0.0.1:${port}`);
console.log(`Agent mode: ${app.mode}`);
console.log(`MCP server: ${agentEnv.mcpUrl}`);
console.log(`Commerce API: ${agentEnv.apiUrl}`);
if (!llmConfigured) {
  console.log(
    'No LLM_API_KEY is set, so the deterministic planner runs. Every food fact still comes from real MCP tool calls.',
  );
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void (async () => {
      await app.close();
      process.exit(0);
    })();
  });
}
