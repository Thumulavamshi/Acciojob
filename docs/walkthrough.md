# Walkthrough notes

## Role-play: explaining a wrong reschedule to Ritu

**Before the call**, open the shipment's timeline and find which of these happened:

| Timeline shows | Cause |
|---|---|
| Read-back had the right slot, customer said yes, TMS has another slot | Our bug, or someone changed it in the TMS |
| Read-back had the wrong slot and the customer said yes | We misread them and they missed it. Still ours |
| "Ops requested write" | The desk booked it |
| Read-back and TMS agree with what they asked | The courier came at the wrong time |

**What to say** (example: the customer wrote "parso", we read back Thursday, they said yes):

> "Ritu, we booked Mr Rao for Thursday and he wanted Friday. That's our mistake. He wrote 'parso', we read it as Thursday, and he said yes to our summary without noticing. The courier made one wasted trip.
>
> Here is what I've done. Fatima's team has called him and fixed the slot. I checked every booking this week that used that word: there were 14, and two more were wrong. Both are fixed.
>
> From today that word is a test case, and the summary shows the weekday and the date. I'll send you the count of wrong bookings every Friday, including when it's zero."

- Start with what happened to the customer, not the system.
- Own it. "The customer confirmed" is true, and it isn't a defence.
- Say how many others were affected. That is her next question.
- Give one change and one number she can check.
- Don't promise it can't happen again.

The names and counts above are invented for the role-play.

## Trade-offs

| We chose | Over | Because | Cost |
|---|---|---|---|
| Templates | AI-written replies | One invented discount already cost a brand 10% | Replies sound less natural |
| Rules first, then AI | AI for everything | Cheaper, faster, and it works when the AI is down | We maintain language rules |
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

- **"Is 100% on the samples real?"** The rules were written with those samples in view, so it proves coverage, not accuracy on new customers.
- **"What if the AI is down?"** Rules carry on alone. After repeated failures we stop calling it for a while.
- **"What if you crash mid-booking?"** The write was saved first with a fixed key. The next process repeats the same write, and the TMS treats it as the same booking.
- **"Two servers at once?"** The unique index and the key are in the database, so they hold for both.
