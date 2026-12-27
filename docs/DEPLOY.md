# Deploy Twiggy Genie on Render

One Docker image serves the web app at `/`, the MCP endpoint at `/mcp` and the evaluation token
at `/api/eval/token`. Postgres is a managed Render database. The image downloads the dataset at
build time, because the dataset is not in git.

You need: a Render account, the GitHub account that owns `Kythrox/twiggy-genie`, and the model
key.

## Option A — Blueprint (about 5 clicks)

1. Sign in at <https://dashboard.render.com>.
2. Click **New +** (top right), then **Blueprint**.
3. Connect GitHub if asked, and choose the repository **Kythrox/twiggy-genie**.
4. Render reads `render.yaml` and shows one web service and one database. Click **Apply**.
5. When the service page opens, click **Environment**, then fill the three empty values:
   - `LLM_API_KEY` — your model key.
   - `LLM_BASE_URL` — `https://generativelanguage.googleapis.com/v1beta/openai/` for Gemini.
   - `LLM_MODEL` — the model name, for example `gemini-3.8-flash`.
     Click **Save Changes**. Render redeploys.
6. Wait for the log line `[serve] public app on http://0.0.0.0:...`. Open the URL shown at the top
   of the service page (for example `https://twiggy-genie.onrender.com`).

## Option B — Manual, every click

### 1. Create the database

1. Dashboard → **New +** → **Postgres**.
2. Name: `twiggy-db`. Region: **Oregon (US West)**. Plan: **Free**. Click **Create Database**.
3. Wait for **Available**. Keep this tab open.

### 2. Create the web service

1. Dashboard → **New +** → **Web Service**.
2. Choose **Build and deploy from a Git repository** → **Next**.
3. Connect GitHub, select **Kythrox/twiggy-genie** → **Connect**.
4. Name: `twiggy-genie`. Region: **Oregon (US West)** (same as the database).
5. Language: **Docker**. Branch: **main**. Dockerfile path: `./Dockerfile`.
6. Instance type: **Free**. Leave the start command empty; the image runs
   `scripts/start.sh` (Prisma generate → migrate → import → serve).
7. Scroll to **Environment Variables** and add:

   | Key                                | Value                                                               |
   | ---------------------------------- | ------------------------------------------------------------------- |
   | `DATABASE_URL`                     | On the database page, copy **Internal Database URL**, then paste it |
   | `NODE_ENV`                         | `production`                                                        |
   | `JWT_SECRET`                       | Click **Generate** (or paste 48 random characters)                  |
   | `EVAL_TOKEN_ENABLED`               | `true`                                                              |
   | `EVAL_TOKEN_RATE_LIMIT_PER_MINUTE` | `30`                                                                |
   | `LLM_API_KEY`                      | your key                                                            |
   | `LLM_BASE_URL`                     | `https://generativelanguage.googleapis.com/v1beta/openai/`          |
   | `LLM_MODEL`                        | your model name                                                     |

8. Health check path: `/healthz`.
9. Click **Deploy Web Service**.

The first build takes about 5–10 minutes: `npm ci`, Prisma generate, dataset download and the
image export. The first start also runs the migrations and imports 3,000 dishes.

### 3. Check the deployment

Replace `<host>` with your service URL.

```bash
curl -s https://<host>/healthz
curl -s https://<host>/api/healthz
curl -s -X POST https://<host>/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","city":"Bengaluru"}'
```

- `/healthz` returns `{"status":"ok"}`.
- `/api/healthz` shows the agent mode, for example `AI agent · gemini-3.8-flash`.
- The token call returns `201` with a bearer token. The third call in a minute from one address
  may return `429`; that is the rate limit.

Open `https://<host>/` in a browser, click **Try the demo**, and place an order.

### 4. Use the MCP endpoint

The MCP endpoint is `https://<host>/mcp` (Streamable HTTP, stateless).

```bash
TOKEN=$(curl -s -X POST https://<host>/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","city":"Bengaluru"}' | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).token')

curl -s https://<host>/mcp \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

In an MCP client that accepts a remote HTTP server, add:

- URL: `https://<host>/mcp`
- Header: `Authorization: Bearer <token from /api/eval/token>`

There is no user id parameter. The token decides the user.

### 5. Free-plan notes

- The free web service sleeps after 15 minutes without traffic. The next request takes about a
  minute to wake.
- The free Render Postgres plan has a limited lifetime. For a longer demo, create a Neon database
  and paste its direct (non-pooled) connection string as `DATABASE_URL`; keep `sslmode=require`.
- The dataset download runs at image build. A build without network access fails, by design.

### 6. Update the code

Push to `main`. Render redeploys automatically (`autoDeploy: true` in the blueprint). Migrations and
the import run again on start; both are safe to repeat.
