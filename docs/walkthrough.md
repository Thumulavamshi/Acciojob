# Walkthrough notes

## Video, about 4½ minutes

Open the site a minute early so the server is awake. Have the lab and the signed-in console in two tabs. For the call, create a Hindi Test NDR about 4 minutes before you start recording and leave it alone; keep your phone near.

| Time | Show | Say |
|---|---|---|
| 0:00 | The lab | "18% of cash-on-delivery parcels fail first time. The desk reaches a third of those customers, usually too late" |
| 0:20 | Click **I was home all day, nobody came** | "It's a complaint, not a refusal. A simple bot hears 'no' and offers to return the parcel. Mine did, until I tested it" |
| 0:45 | **tomorrow evening**, then **Lose the next response**, then **yes** | "The TMS saved it, but we never heard back. Same key, so it's booked once" |
| 1:20 | **Run it** | "Same lost responses, 100 parcels. A plain retry books couriers twice. Ours never does" |
| 1:45 | Switch to Hindi or Tamil, book again | "Same agent, their script" |
| 2:00 | Your phone rings: a Test NDR you ignored 6 minutes ago. Answer on speaker, in Hindi | "He never replied, so it calls him. Bolna carries the voice; my own code picks every word, with the same rules as chat" |
| 2:10 | Console: **Desk**, open a chat, **Take over**, type an offer of 10% off | "Last year a person offered 10% and the brand billed for it. So the desk is covered too" |
| 2:40 | **What happened?** on a booked chat | "When a booking is wrong, this shows where, and who else it hit. Then it drafts the message to Ritu" |
| 3:15 | **Metrics**, then **Check bookings in the TMS** | "Three numbers must stay at zero. If one moves, we stop. And this is the cost per rescue against the ₹10 limit" |
| 3:35 | **Write Friday's note** | "Ritu said: if it's over ten rupees, I need a story for finance. This writes it, bad news included" |
| 3:50 | Metrics footnote | "Rescued means booked, not delivered. For that I need the courier's results, and that's my first request to Karan" |

## Role-play: explaining a wrong reschedule to Ritu

**Before the call**, open the shipment and click **What happened?** It finds which of these happened and who else was affected:

| Timeline shows | Cause |
|---|---|
| Read-back had the right slot, customer said yes, TMS has another slot | Our bug, or someone changed it in the TMS |
| Read-back had the wrong slot and the customer said yes | We misread them and they missed it. Still ours |
| "Ops requested write" | The desk booked it |
| Read-back and TMS agree with what they asked | The courier came at the wrong time |

**What to say.** The mistake below is real: our testing on the live site caught it, on a sandbox parcel. The customer's name and the counts are made up for the role-play.

> "Ritu, we booked Mr Rao for Tuesday and he had asked for Monday. That's our mistake. He wrote 'परसों', the day after tomorrow. Our own rules read it correctly, but we also asked an AI model, it said Tuesday, and we trusted the model. He said yes to our summary without noticing. The courier made one wasted trip.
>
> Here is what I've done. Fatima's team has called him and fixed the slot. I checked every booking this week that used that word: there were 14, and two more were wrong. Both are fixed.
>
> From today the model can't move a day the customer named plainly, and we only ask it when our rules are unsure. That message is now a test. I'll send you the count of wrong bookings every Friday, including when it's zero."

- Start with what happened to the customer, not the system.
- Own it. "The customer confirmed" is true, and it isn't a defence.
- Say how many others were affected. That is her next question.
- Give one change and one number she can check.
- Don't promise it can't happen again.


## Trade-offs

| We chose | Over | Because | Cost |
|---|---|---|---|
| Templates | AI-written replies | One invented discount already cost a brand 10% | Replies sound less natural |
| AI only when our rules are unsure | AI on every message | On the live site the model moved a day the rules had read correctly, and the free quota ran out in minutes | We maintain language rules |
| Read-back before every write | Booking straight away | A wrong trip costs more than one message | One extra turn |
| One service | Queue and workers | The TMS allows 30 calls a minute | Needs splitting at much larger volume |
| "Rescued" = slot booked, stated on screen | A bigger number | Finance will check it | The number looks smaller |
| Web chat | WhatsApp now | Approval takes weeks | Real open and reply rates are unknown |

**With one more week:** delivery results from the courier, a labelled set from real chats, and a way to change a booked slot safely.

## Week 1 of a real rollout

Start with two or three brands, desk watching, and a similar group of shipments left on the old process.

**Every day: stop if any of these is above zero**
1. Shipments booked twice
2. Messages sent after STOP
3. Replies that promise money

**Every day: is it working?**
1. First contact within 30 minutes
2. Reply rate, by brand, language and hour. The desk reaches 35% by phone, so this is the first real test
3. Share handed to the desk, and why
4. Wrong outcomes, from Fatima's team reading 50 chats a day. This gives the first honest accuracy figure
5. TMS updates waiting over 15 minutes

**End of the week**
1. Rescued, against the comparison group
2. Re-attempts actually delivered, for those already due
3. Cost per rescue

RTO rate will not move in week 1, because returns take days to close. Tell Ritu that before launch.

## Likely questions

- **"Is 100% on the samples real?"** The rules were written with those samples in view, so it proves coverage, not accuracy on new customers. So we also played 89 conversations against the live site with the AI on: 39 of the client's samples and 50 new ones. No booking landed on a day the customer hadn't agreed to. The round before that did find one, which is the story above.
- **"What did testing change?"** The biggest find: "I'm not sure" booked a delivery, because it contains "sure". Now a yes counts only if nothing in the message holds it back.
- **"What if the AI is down?"** Rules carry on alone. After repeated failures we stop calling it for a while.
- **"What if you crash mid-booking?"** The write was saved first with a fixed key. The next process repeats the same write, and the TMS treats it as the same booking.
- **"Two servers at once?"** The unique index and the key are in the database, so they hold for both.
