import { loadRootEnv } from '@twiggy/db';

loadRootEnv();
process.env.NODE_ENV = 'test';
