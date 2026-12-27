#!/bin/sh
# Container start: prepare Prisma, apply migrations, import the dataset, then serve.
set -eu

npm run db:generate
npm run db:migrate
npm run import
exec node scripts/serve.mjs
