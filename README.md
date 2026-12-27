# NDR Rescue

[![CI](https://github.com/Thumulavamshi/Acciojob/actions/workflows/ci.yml/badge.svg)](https://github.com/Thumulavamshi/Acciojob/actions/workflows/ci.yml)

When a delivery fails, this messages the customer in their own language, agrees a new slot, a corrected address, a prepaid switch or a return, and writes the result into the TMS. The ops desk sees every conversation and can take over at any point.

Speaks English, Hindi, Hinglish and Tamil, in either script.

## See it in two minutes

**[Open the lab](https://ndr-rescue-0yee.onrender.com/lab)**: no sign-in. Chat as the customer, make the TMS lose a response just before you say "yes", and watch the booking still happen exactly once. Then book 100 deliveries against a plain retry and compare. It runs on a free server, so if it has gone to sleep the first load can take a minute.

## Test logins

| Where | How to get in |
|---|---|
| **[Ops console](https://ndr-rescue-0yee.onrender.com)** | Click **Look around as a guest**. No password |
| **[Lab](https://ndr-rescue-0yee.onrender.com/lab)** | Open to everyone |
| **Test hooks** | No sign-in. They use the TMS key you send |
| **Running it yourself** | Any name, with the `OPS_PASSWORD` you set. Leave it empty locally and there is no sign-in |

As a guest: create a **Test NDR**, open **Customer's chat** beside it, then **Take over**. Guests can't ring a phone or change settings, because the calling account rings the author's own phone. **Simulate call** runs the same conversation in the browser. All data comes from the TMS sandbox.

## Feature status

| Feature | Status | Limits |
|---|---|---|
| M1 Discovery note | Done | |
| M2 TMS integration | Done | |
| M3 Conversation agent | Done | A web chat in WhatsApp's style, not WhatsApp itself |
| M4 Write-back and timeline | Done | The TMS can't change a booked slot, so those requests go to a person |
| M5 Ops console | Done | One shared desk password |
| M6 Safety | Done | |
| G1 Eval and cost per rescue | Done | 300 of 300 with rules alone. The rules were written with these samples in view, so this shows coverage, not accuracy on new customers. Message and call prices are assumed |
| G2 Settings per brand | Done | |
| Bonus: voice call to customers who don't reply | Done, tried on real calls in English, Hindi and Tamil | On the free calling plan it only rings phones verified in advance. The caller can't interrupt the opening message |
| Bonus: pincode check | Done | |
| Bonus: Hindi and Tamil script | Done | |
| Re-attempt success, RTO rate | **Not measured** | The sandbox doesn't say what was delivered |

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

## AI usage log

**How this was built.** I worked with Claude Code throughout. We worked out what to build and how it should behave together: I set the direction and the limits, it proposed designs, and I questioned, changed or approved them. Claude Code then wrote the code, the automated tests and the documents. I did the manual testing, on the live site and on real phone calls, and I decided what went live.

| Stage | What I did | What Claude Code did |
|---|---|---|
| Planning | Set the goals and the limits: cover every requirement in depth, spend nothing to run it, keep a working version to fall back on | Read the brief and the data, probed the TMS, proposed the design |
| AI provider | Asked for a free AI service instead of a paid one | Set up Groq, with a fallback when its free quota runs out |
| Voice calls | Challenged the first choice because its Hindi and Tamil support wasn't confirmed, compared the options, and chose Bolna after a test call on my own phone | Built the calls so our own rules choose every word |
| Going beyond the brief | Pushed for more than the listed requirements, on a separate branch, and decided to keep it | Suggested and built the lab, **What happened?** and Friday's note |
| Manual testing | Two written test rounds on the live site, partly scripted, covering 40 steps, then real calls in English, Hindi and Tamil | Wrote the test guide and fixed what I found |
| Automated testing | Asked for proof on the live site, not only locally | Wrote over 500 tests and played simulated customers against the live site |
| Release | Set up Render, Groq and Bolna, decided what went live, and chose guest access so reviewers aren't stopped by a password | Prepared each release and checked it once it was live |

**What my testing found**, all fixed:

- Replying AGENT, as our own message suggested, didn't reach a person.
- The desk could book a time that had already passed.
- The simulated call accepted an address, which a real call must not.
- The chat didn't show what was really said on a call.
- On a real call, "nothing, actually" lost the agreed slot, and "No, I told you right" led to an offer to return the parcel.
- The opening of a call was too long, and nobody can interrupt it.

**What Claude Code's testing found**, all fixed:

- "I'm not sure" booked a delivery, because it contains "sure".
- The AI model moved a day that our rules had read correctly.
- A customer who said "nobody came" was offered a return.

**Inside the product.** AI never writes a message to a customer.

| Tool | Used for | What it sees |
|---|---|---|
| `gpt-oss-120b` and `gpt-oss-20b` on Groq | Labelling a message when our rules are unsure | Masked text. Never a message with an address in it |
| Gemini (optional, off without a key) | The same, if Groq is unavailable | The same |
| Sarvam, through Bolna | Turning speech into text and back on calls | Everything said on the call |

## Read more

- [Discovery note](docs/discovery.md): users, metrics, scope, risks
- [Architecture](ARCHITECTURE.md): how it works and why
- [TMS behaviour](docs/tms-contract.md): what we found by probing
- [Runbook](docs/runbook.md): deploy and operate
- [Manual test guide](docs/manual-test.md)

Pincode data: India Post, via the `india-pincode` package (MIT).
