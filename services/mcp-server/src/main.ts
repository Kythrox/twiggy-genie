import { prisma } from '@twiggy/db';
import { env } from '@twiggy/commerce';
import { startMcpServer } from './http.ts';

const { server, port } = await startMcpServer(prisma);

console.log(`Twiggy Genie MCP server listening on http://${env.host}:${port}${env.mcpPath}`);
console.log('Transport: Streamable HTTP (stateless). Authentication: Authorization: Bearer <jwt>');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void (async () => {
      server.close();
      await prisma.$disconnect();
      process.exit(0);
    })();
  });
}
