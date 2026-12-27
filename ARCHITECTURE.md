# Architecture

One Node service and one Postgres database. A queue broker or separate workers would add moving parts without helping at pilot size: 30 TMS calls a minute is the bottleneck.

```
            poll (tail page + resumable sweep)      webhook (hint only)
 TMS  ───────────────────────────────┬──────────────────┘
  ▲                                  ▼
  │                              ndrs table ──► outreach (newest first, 8am–9pm)
  │                                                   │
  │   outbox (write_ops)                              ▼
  └──── retries, one per ◄──── agent engine ◄──► chat page / voice / eval hooks
        minute budget              │  ▲
                                   ▼  └── model (masked text, classification only)
                     conversations, messages, timeline ──► ops console (SSE)
```

| Part | Code |
|---|---|
| Agent: understanding, policy, templates | `src/agent`, `src/nlu` |
| TMS client and outbox | `src/tms` |
| Conversations, poller, metrics | `src/core` |
| HTTP routes | `src/app.ts`, `src/http` |
| Calls | `src/http/voice.ts`, `src/voice` |
| Console and chat | `web/src` |

## Data model

Postgres. The schema is in [`src/db/schema.ts`](src/db/schema.ts).

```mermaid
erDiagram
    tenants ||--o{ ndrs : "has"
    ndrs ||--o{ conversations : "one live chat each"
    conversations ||--o{ messages : "contains"
    ndrs ||--o{ write_ops : "changes to the TMS"
    ndrs ||--o{ timeline : "every event, by AWB"
    conversations ||--o{ llm_calls : "AI use and cost"
    tenants ||--o{ brands : "settings per brand"
    tenants ||--o{ opt_outs : "who said STOP"
```

| Table | Holds | Rule the database enforces |
|---|---|---|
| `tenants` | One row per TMS key, encrypted. `pilot` or `eval` (test hooks) | |
| `ndrs` | Each failed delivery as last seen in the TMS | One row per NDR, so polling and the webhook can both report it |
| `conversations` | Status, language, outcome, and the agent's state as JSON | One live chat per NDR |
| `messages` | Every message, and whether it was said on a call | A retried message is stored once |
| `write_ops` | The outbox: every change sent to the TMS, its key, attempts and result | One row per key, and **one pending or confirmed re-attempt per NDR** |
| `timeline` | Every event for a shipment, in order | |
| `opt_outs` | A hash of the phone number, or the AWB for test shipments | One row per number or AWB |
| `llm_calls` | Model, tokens, time and cost. Never the message text | |
| `brands` | Tone, languages and allowed actions | |
| `kv` | Small state: the polling position, the background worker's lease, Bolna agent ids | |

## Decisions worth explaining

**The model proposes, code decides.** Understanding runs local rules first. Only messages the rules can't settle go to the model, which returns a fixed set of fields. A deterministic policy picks the next step and a template supplies the words. A promise of money can't be generated because no generated text is ever sent. The cost: replies are less varied.

**Confirm, then write.** Every TMS change except STOP is read back to the customer first.

**Exactly one booking.** The TMS doesn't prevent double booking; two different keys book two re-attempts. Three layers handle it:

1. The write is stored in `write_ops` before the first HTTP call. Its key is NDR + operation + payload hash, so any retry by any process is the same write.
2. A partial unique index allows one pending or confirmed re-attempt per NDR, whatever the slot.
3. The shipment is read before each booking attempt, in case the desk or another system got there first.

There is still a gap of a few hundred milliseconds between that read and the write. Closing it needs a conditional write in the TMS.

**The payload is part of the key.** Reusing a key with a different body returns 200 and the *old* booking. We also compare the returned state with what we asked for.

**A slow TMS never blocks an honest answer.** A write gets 20 seconds in the chat. After that the customer is told it isn't confirmed yet, the outbox keeps retrying, and the agent messages again when it settles. A slot that depends on an address change waits for that change.

**Polling is primary, webhooks are a hint.** Karan said the webhook drops events. New NDRs land on the last page, so each tick reads that first. A full sweep every 30 minutes walks backwards, because rows only move towards page 1. It saves its place and yields when under half the rate budget is left.

**STOP by phone, not parcel.** In the pilot, STOP covers every shipment to that number. Test shipments (test hooks and **Test NDR**) use shipment-level STOP, because the sandbox gives them all the same phone.

**What the model may not do.** It is asked only when the rules are unsure, it can add to their reading but not overrule it, and it can't move a day the customer named plainly. A booking also needs a clear yes from the text itself (`src/nlu/consent.ts`), whatever the model says.

**Free AI with failover.** Groq answers first, using two models with separate quotas. If both are out of quota or down, Gemini takes over when it has a key, then rules alone. An endpoint that refuses rests until its quota returns. We use one account per provider: Groq's policy bans extra accounts for more quota.

## Privacy

- A message that contains an address, a landmark or a pincode never goes to the model. Our own parser reads it.
- In other messages, names, phones, emails and AWBs become placeholders first. Logs go through the same redaction.
- Groq says it doesn't keep inputs by default. **Google's free tier lets reviewers read them**, so Gemini is off unless a key is set. Don't use the free tier for a real pilot.
- `test/privacy.test.ts` captures every prompt from the sample conversations and hard cases, and fails if any of this data appears.
- Test-hook API keys are encrypted at rest (AES-256-GCM).
- The console shows only the last four digits of a phone number.
- Guest access exists so the demo can be reviewed without sharing a password. It is off by default, and what a guest may do is an allow-list, so a new route is closed to them until someone opens it.
- With calls on, Bolna and its speech provider (Sarvam) receive the phone number called, the first name and order in the opening line, and everything said. Bolna also keeps a transcript, a recording and its own summary of each call. **Get Legal's approval before calling real customers.** We never ask for or read out an address on a call; the caller is sent back to chat.
- Calls ring a test number unless `VOICE_CALL_CUSTOMERS` is on, because sandbox phone numbers may belong to real people.

## Calls

Bolna normally runs a conversation with a language model. Here, its "custom LLM" is this server (`/voice/llm/chat/completions`), which answers in the OpenAI format with the same agent used in chat. So confirm-first, STOP, one booking and no promises hold on a call without new rules.

- **Who is speaking:** each request needs a shared key and a signed token for one call, valid for 30 minutes. The token is only read from our own system prompt, never from what the caller says.
- **Repeated turns:** Bolna re-sends a turn when the caller talks over it. The same turn with the same words gets the same answer and does nothing twice.
- **Interrupting:** Bolna never lets a caller cut into the first message, so ours is short and says how to stop near the start. After that, "stop" cuts in at once.
- **Slow TMS:** after 1.5 seconds the caller hears "One moment, please".
- **Speech-to-text:** English words in Hindi or Tamil script ("टुमॉरो इवनिंग") are mapped to forms the rules know (`src/nlu/spoken.ts`).
- **Hanging up:** Bolna can ask an AI model whether the call is over. In its public code that model is OpenAI's, which would share the transcript with one more company, so we use a silence timer instead.

## Trade-offs

| We chose | Over | Because | Cost |
|---|---|---|---|
| Fixed templates | AI-written replies | One invented discount already cost a brand 10% | Replies sound less natural |
| AI only when our rules are unsure | AI on every message | On the live site the model moved a day the rules had read correctly | We maintain language rules |
| Reading back before every write | Booking straight away | A wrong courier trip costs more than one message | One extra turn |
| One service and Postgres | A queue and separate workers | The TMS allows 30 calls a minute | Needs splitting at much larger volume |
| A web chat | Real WhatsApp | Business approval takes weeks | Real open and reply rates are unknown |
| "Rescued" means a slot is booked | Claiming deliveries | The sandbox doesn't report deliveries | The number says less than Ritu wants |

## Known limits

- The webhook payload is undocumented. We look for an `awb` anywhere in it and refetch from the TMS.
- One shared desk password, with names for the audit trail. Use single sign-on before a full rollout.
- Live updates are in-process, so a second instance would refresh its browsers only on reload. Background jobs are safe with several instances: one holds a lease.

## Investigation, checks and the lab

- **What happened?** (`src/core/investigate.ts`) reads the stored messages, timeline and write, then asks the TMS what it holds now. It reads the customer's words again with the current rules. If the original reading came from the same rules, the two agree until the rule is fixed; after the fix, the check finds everyone the old rule got wrong.
- **Must stay at zero** (`src/core/audit.ts`) counts from stored messages and writes. The check against the TMS reads the last 10 bookings at low priority, so it can't starve customers of rate limit.
- **The money guard** (`src/safety/promises.ts`) is a word list. It catches plain offers, not every possible phrasing.
- **The lab** (`src/lab/`) runs the real agent, outbox and TMS client against a simulated TMS. It uses a separate database schema (`ndr_lab`), which the pilot's workers never read, and it never calls an outside AI. Chats are deleted after 30 minutes. Turn it off with `LAB_ENABLED=false`.
