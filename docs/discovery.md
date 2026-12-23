# Discovery: failed-delivery rescue at Dellivery

Sources: the client brief, the kickoff call, the 2,000 sample NDRs and 300 sample conversations, and our own probing of the TMS sandbox.

## Who is involved

| Person | Needs |
|---|---|
| **Customer** | Fix a missed delivery in a minute, in their own language, without a call |
| **Fatima's NDR desk** (40 people, Gurugram) | See every conversation, step into the hard ones, stop working from spreadsheets |
| **Ritu**, Head of Last-Mile Ops | Lower RTO, and a Friday screen: rescued shipments and cost per rescue |
| **Karan**, TMS engineer | Nothing that overloads the TMS or books a courier twice |
| **Legal, finance, 2,000 brands** | No customer data in AI logs, no invented discounts, cost under ₹10 per rescue |

## Today

1. A delivery fails (18% of COD first attempts) and the TMS records an NDR with a reason.
2. The desk exports NDRs to a spreadsheet and calls customers one at a time.
3. They reach about 35%, usually after the courier has already marked a return.
4. The parcel goes back. Two-way freight costs ₹150–200, and the brand loses the sale.

The root problem is **delay and reach**, not persuasion: most of these customers still want the order. So the first goal is speed (contact within 30 minutes), and the second is making the fix possible inside the chat.

## What the agent does for each failure reason

| Reason | Opening question | Usual outcome |
|---|---|---|
| Not reachable | Do you want it, and when? | New slot |
| Asked for later | Which day and time? | New slot |
| Address issue | House number, landmark, pincode | Address checked and corrected, then a slot |
| Cash not ready | Pay online, or another day? | Payment link, then a slot |
| Refused | Send again or return? | Slot, or a confirmed return. We don't argue |

## Success, four weeks in

| Metric | Now | Target | How we measure it |
|---|--:|--:|---|
| RTO rate, pilot brands | 31% | < 24% | Courier outcome, against brands not in the pilot |
| Re-attempt success | not given | > 70% | Delivered ÷ re-attempts we booked |
| Median time to resolve | not given | < 2 h | First message to confirmed TMS update |
| First contact | after RTO | < 30 min | NDR received to first message |
| Cost per rescue | – | < ₹10 | AI + messages ÷ rescued |

**"Rescued" means the TMS accepted a new slot. It does not mean delivered.** The console says so. The first two metrics need the courier's final result, which the sandbox doesn't provide. Getting that feed is our first request to Karan.

Guardrails that must stay at zero: double bookings, messages after STOP, and promises of money.

## Scope

**In:** the five reasons above; English, Hindi, Hinglish and Tamil (either script); one reminder; TMS write-back; ops console with takeover; per-brand settings; optional voice call to customers who never reply.

**Out, and why:**

- **Real WhatsApp sending.** Business verification and template approval take weeks. The web chat uses the same agent, so only the channel adapter changes.
- **Refund, damage and product complaints.** These go to the desk. The agent has no authority over money.
- **Choosing a courier or route, and predicting NDRs.** Useful later. Neither fixes reach.
- **Other languages.** Marathi, Bengali and Telugu are likely next. Pilot data should decide.

## Risks

| Risk | What we do |
|---|---|
| **Double booking after a lost response.** It happened with a previous vendor | Each write is saved before it is sent, with a fixed idempotency key. The database allows one live re-attempt per NDR. We read the shipment before booking |
| **Wrong slot booked from a misunderstanding** | The customer confirms a read-back before every write. If it stays unclear, a person takes over |
| **AI makes a promise** | AI never writes messages. It only classifies; every sentence is a fixed template |
| **Customer data reaches an AI vendor** | Messages with an address never go to the model; our own code reads them. Names, phones and AWBs are masked in the rest |
| **TMS slow or down** | Shared rate limit, retries, saved queue. The customer is told "not confirmed yet", then told when it is |
| **Customers think it's a scam** | Brand and item named in the first message, no payment asked for up front. Verified sender name needed at launch |
| **STOP missed in another language** | Matched by rules in every language we support, even while a person has the chat |
| **Desk sees it as a replacement** | Start with the calls they never get to. Fatima's team owns the "needs you" queue and reviews transcripts weekly |

## Open questions for the client

1. Can we get final delivery results, daily at least? Without them we can't prove the RTO target.
2. Which 10–20 brands join, and which similar brands stay out for comparison?
3. How late can a same-day slot be booked? We assumed 9 am, 1 pm and 6 pm.
4. STOP currently covers every parcel to that phone number. Does Legal agree?
