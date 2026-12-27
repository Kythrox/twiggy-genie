import { env } from './env.ts';
import { prisma } from '@twiggy/db';
import { buildApp } from './app.ts';

const app = await buildApp({ prisma, logger: !env.isProduction });

try {
  await app.listen({ port: env.port, host: env.host });
  app.log.info(
    { port: env.port, host: env.host, env: env.nodeEnv },
    'Twiggy Genie commerce API is listening',
  );
} catch (error) {
  app.log.error(error, 'Failed to start the API');
  process.exitCode = 1;
  await prisma.$disconnect();
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void (async () => {
      app.log.info({ signal }, 'Shutting down');
      await app.close();
      await prisma.$disconnect();
      process.exit(0);
    })();
  });
}
