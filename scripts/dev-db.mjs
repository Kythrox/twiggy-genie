#!/usr/bin/env node
/**
 * Local PostgreSQL for development and tests.
 *
 * The machine has no system PostgreSQL and no root access, so this script uses
 * real PostgreSQL 17 binaries from the `embedded-postgres` package and drives
 * them with `pg_ctl`. The cluster lives in `.pgdata/`, listens on PG_PORT
 * (default 54329) and uses password auth for the PG_USER role.
 *
 * Usage: node scripts/dev-db.mjs start|stop|status
 */
import { existsSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import pg from 'pg';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function loadEnvFile() {
  const path = resolve(root, '.env');
  if (!existsSync(path)) return;
  for (const rawLine of readFileSync(path, 'utf8').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile();

const port = Number(process.env.PG_PORT ?? 54329);
const user = process.env.PG_USER ?? 'twiggy';
const password = process.env.PG_PASSWORD ?? 'twiggy';
const database = process.env.PG_DATABASE ?? 'twiggy';
const dataDir = resolve(root, process.env.PG_DATA_DIR ?? '.pgdata');
const logFile = resolve(root, '.pglog');
const binDir = resolve(root, 'node_modules/@embedded-postgres/linux-x64/native/bin');
const pgCtl = resolve(binDir, 'pg_ctl');
const initdb = resolve(binDir, 'initdb');
const socketDir = '/tmp';

function exists(cmd, args) {
  try {
    execFileSync(cmd, args, { stdio: 'ignore' });
    return 0;
  } catch (error) {
    return error.status ?? 1;
  }
}

async function withClient(target, fn) {
  const client = new pg.Client({
    host: '127.0.0.1',
    port,
    user,
    password,
    database: target,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function start() {
  if (!existsSync(pgCtl)) {
    throw new Error(
      'PostgreSQL binaries are missing. Run `npm install` (and approve install scripts).',
    );
  }
  mkdirSync(dataDir, { recursive: true });

  if (exists(pgCtl, ['-D', dataDir, 'status']) === 0) {
    console.log(`PostgreSQL already running on port ${port}.`);
  } else {
    if (!existsSync(resolve(dataDir, 'PG_VERSION'))) {
      console.log(`Initialising cluster in ${dataDir} ...`);
      // initdb refuses a data directory that is not empty, so the password file stays outside it.
      const pwFile = resolve(tmpdir(), `.twiggy-initpw-${process.pid}`);
      writeFileSync(pwFile, `${password}\n`, { mode: 0o600 });
      execFileSync(
        initdb,
        ['-D', dataDir, '-U', user, `--pwfile=${pwFile}`, '--auth=password', '--encoding=UTF8'],
        { stdio: 'inherit' },
      );
      rmSync(pwFile, { force: true });
    }
    // Clear stale lock artefacts from a killed server process.
    rmSync(resolve(dataDir, 'postmaster.pid'), { force: true });
    rmSync(`${socketDir}/.s.PGSQL.${port}`, { force: true });
    rmSync(`${socketDir}/.s.PGSQL.${port}.lock`, { force: true });

    console.log(`Starting PostgreSQL on port ${port} ...`);
    execFileSync(
      pgCtl,
      ['-D', dataDir, '-l', logFile, '-o', `-p ${port} -k ${socketDir}`, '-w', '-t', '60', 'start'],
      { stdio: 'inherit' },
    );
  }

  const existsDb = await withClient('postgres', async (client) => {
    const result = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
    return result.rowCount === 1;
  });
  if (!existsDb) {
    await withClient('postgres', (client) => client.query(`CREATE DATABASE "${database}"`));
    console.log(`Created database "${database}".`);
  }
  console.log(`PostgreSQL ready: postgresql://${user}:***@127.0.0.1:${port}/${database}`);
}

function stop() {
  if (!existsSync(pgCtl)) return;
  if (exists(pgCtl, ['-D', dataDir, 'status']) !== 0) {
    console.log('PostgreSQL is not running.');
    return;
  }
  execFileSync(pgCtl, ['-D', dataDir, '-m', 'fast', 'stop'], { stdio: 'inherit' });
  console.log('PostgreSQL stopped.');
}

function status() {
  if (!existsSync(pgCtl) || exists(pgCtl, ['-D', dataDir, 'status']) !== 0) {
    console.log('PostgreSQL is not running.');
    process.exitCode = 1;
    return;
  }
  console.log(`PostgreSQL is running on port ${port}.`);
}

const command = process.argv[2];
if (command === 'start') {
  await start();
} else if (command === 'stop') {
  stop();
} else if (command === 'status') {
  status();
} else {
  console.error('Usage: node scripts/dev-db.mjs start|stop|status');
  process.exit(2);
}
