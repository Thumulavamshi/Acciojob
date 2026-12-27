# NDR Rescue

[![CI](https://github.com/Thumulavamshi/Acciojob/actions/workflows/ci.yml/badge.svg)](https://github.com/Thumulavamshi/Acciojob/actions/workflows/ci.yml)

When a delivery fails, this messages the customer in their own language, agrees a new slot, a corrected address, a prepaid switch or a return, and writes the result into the TMS. The ops desk sees every conversation and can take over at any point.

Speaks English, Hindi, Hinglish and Tamil, in either script.

## See it in two minutes

**[Open the lab](https://ndr-rescue-0yee.onrender.com/lab)**: no sign-in. Chat as the customer, make the TMS lose a response just before you say "yes", and watch the booking still happen exactly once. Then book 100 deliveries against a plain retry and compare. The free server sleeps, so the first load can take a minute.

## Open the ops console

**[Open the site](https://ndr-rescue-0yee.onrender.com)** and click **Look around as a guest**. No password needed. Create a **Test NDR**, open **Customer's chat** beside it, and take over the conversation. Guests can't ring a phone or change settings. All data is from the TMS sandbox.

## Where each requirement lives

| Requirement | Code | Proof |
|---|---|---|
| M1 Discovery | [`docs/discovery.md`](docs/discovery.md) | |
| M2 TMS client: retries, limits, pages, idempotency | [`src/tms/client.ts`](src/tms/client.ts), [`src/lib/rateLimiter.ts`](src/lib/rateLimiter.ts) | [`test/foundation.test.ts`](test/foundation.test.ts), [`test/writeback.test.ts`](test/writeback.test.ts) |
| M3 Conversation agent | [`src/agent/`](src/agent), [`src/nlu/`](src/nlu) | [`test/samples.test.ts`](test/samples.test.ts), [`test/adversarial.test.ts`](test/adversarial.test.ts), [`test/consent.test.ts`](test/consent.test.ts), [`test/disputed.test.ts`](test/disputed.test.ts) |
| M4 Write-back and timeline | [`src/tms/writeback.ts`](src/tms/writeback.ts), [`src/core/timeline.ts`](src/core/timeline.ts) | [`test/writeback.test.ts`](test/writeback.test.ts) |
| M5 Ops console | [`web/src/`](web/src), [`src/core/console.ts`](src/core/console.ts) | [`test/app.test.ts`](test/app.test.ts) |
| M6 Safety: masking, no promises, STOP | [`src/safety/`](src/safety), [`src/agent/messages.ts`](src/agent/messages.ts) | [`test/privacy.test.ts`](test/privacy.test.ts), [`test/insight.test.ts`](test/insight.test.ts) |
| G1 Eval and cost per rescue | [`eval/`](eval) | [`docs/eval-report.md`](docs/eval-report.md) |
| G2 Per-brand settings | [`src/core/brands.ts`](src/core/brands.ts) | [`test/app.test.ts`](test/app.test.ts) |
| Bonus: calls in three languages, pincode check, Hindi and Tamil script | [`src/http/voice.ts`](src/http/voice.ts), [`src/voice`](src/voice), [`src/geo/pincode.ts`](src/geo/pincode.ts) | [`test/voice.test.ts`](test/voice.test.ts), [`test/app.test.ts`](test/app.test.ts) |

## Beyond the brief

| What | Why |
|---|---|
| **Only a clear yes books.** "I'm not sure", "ok wait" and "yes but not evening" hold a yes-word but change nothing ([54 such replies tested](test/consent.test.ts)) | A courier trip nobody agreed to is the worst outcome here. We found this by attacking our own confirmation step |
| **Friday's note.** Writes the week's result for finance: cost per rescue, why it is over ₹10 when it is, what would fix it, and what isn't known yet | Asked for on the kick-off call: "If it's more than ten rupees I need a story for finance" |
| **What happened?** Rebuilds a booking from stored evidence, says where it went wrong, finds other customers hit by the same mistake, and drafts the message to the ops head | A wrong reschedule will happen. The first question is always "who else?" |
| **Must stay at zero.** Counts double bookings, messages after STOP and promises of money from what was actually sent, and checks the latest bookings against the TMS | In week 1, these decide whether to carry on |
| **The desk can't promise money either.** An offer of a discount or refund is stopped before it is sent | The kick-off call says the 10% offer came from a person, not a bot |
| **"The courier never came."** Such a customer gets an apology and a new slot, and the console counts these by city | It's a complaint, not a refusal. It may also point to deliveries that were never tried |
| **The lab** | Shows the hardest part working instead of asking you to trust the tests |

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
| `npm test` | Over 500 tests, including responses lost after a successful write |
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
