# NDR Rescue

[![CI](https://github.com/Thumulavamshi/Acciojob/actions/workflows/ci.yml/badge.svg)](https://github.com/Thumulavamshi/Acciojob/actions/workflows/ci.yml)

When a delivery fails, this messages the customer in their own language, agrees a new slot, a corrected address, a prepaid switch or a return, and writes the result into the TMS. The ops desk sees every conversation and can take over at any point.

Speaks English, Hindi, Hinglish and Tamil, in either script.

## Open the ops console

**[Open the site](https://ndr-rescue-0yee.onrender.com)** and click **Look around as a guest**. No password needed. Create a **Test NDR**, open **Customer's chat** beside it, and take over the conversation. Guests can't ring a phone or change settings. All data is from the TMS sandbox.

## Run it

Needs Node 22. No database to install: it uses an embedded Postgres unless `DATABASE_URL` is set.

```bash
npm ci && npm run build
```
```bash
cp .env.example .env
```

Create a sandbox key and put it in `.env` as `TMS_API_KEY`:

```bash
curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants -H 'content-type: application/json' -d '{"name":"local"}'
```
```bash
node --env-file=.env dist/main.js
```

Open http://localhost:8080. **Test NDR** creates a failed delivery and opens its chat; **Customer's chat** is what the customer sees. To fill the console with simulated customers:

```bash
npm run demo -- --count 30
```

## Test hooks

On when `EVAL_HOOKS_ENABLED=true`.

| Call | Body | Returns |
|---|---|---|
| `POST /api/eval/conversations` | `{"awb","tms_api_key"}` | `{"conversation_id","messages":[{"text"}]}` |
| `POST /api/eval/conversations/{id}/messages` | `{"text"}` | `{"messages":[{"text"}]}` once TMS writes are done |

If the TMS stays down for 75 seconds, the reply says the change isn't confirmed yet and retries continue in the background.

## Checks

| Command | What it does |
|---|---|
| `npm test` | 247 tests, including responses lost after a successful write |
| `npm run eval` | Scores the 300 sample conversations ([report](docs/eval-report.md)) |
| `npm run eval -- --llm` | The same with the model on. Needs `GROQ_API_KEY` or `GEMINI_API_KEY` |
| `npm run smoke -- --url https://…` | Plays 10 customers against a running server and checks the TMS after each |
| `npm run typecheck` | Server and web |

## Read more

- [Discovery note](docs/discovery.md): users, metrics, scope, risks
- [Architecture](docs/architecture.md): how it works and why
- [TMS behaviour](docs/tms-contract.md): what we found by probing
- [Runbook](docs/runbook.md): deploy and operate
- [Manual test guide](docs/manual-test.md)
- [Walkthrough notes](docs/walkthrough.md)

Pincode data: India Post, via the `india-pincode` package (MIT).
