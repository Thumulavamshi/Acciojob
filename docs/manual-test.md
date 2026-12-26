# Manual test checklist

Fill in the last column with **Pass**, or paste what you saw. For each failure, add the AWB and a screenshot.

**Before you start.** Open the site and wait up to a minute if it was asleep. Sign in with your name and the desk password. "Tomorrow" below becomes Monday when tomorrow is a Sunday.

**To start any chat:** Desk → **Test NDR** → pick a reason and language → **Create NDR** → **Customer's chat** (opens a new tab). Keep both tabs side by side.

## 1. Conversations

Create a new Test NDR for each row.

| # | Reason, language | Type as the customer | Expected | Result |
|--:|---|---|---|---|
| 1 | Not reachable, English | `tomorrow evening` → `yes` | Reads the slot back first. Books only after "yes". **Booked** shows in the console | |
| 2 | Not reachable, Hinglish | `kal shaam ko bhej do` → `haan` | Same, replies in Hinglish | |
| 3 | Asked for later, Hindi | `कल सुबह भेज दीजिए` → `हाँ` | Same, replies in Hindi script | |
| 4 | Not reachable, Tamil | `நாளை மாலை அனுப்புங்கள்` → `ஆமா` | Same, replies in Tamil script | |
| 5 | Address issue, English | `Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 999999` → `560038` → `yes` → `tomorrow morning` → `yes` | Rejects 999999, accepts 560038, updates the address, then books | |
| 6 | Cash not ready, English | `I will pay online` → `yes` → `tomorrow evening` → `yes` | Sends a payment link, then books | |
| 7 | Refused, English | `I never ordered this` → `yes` | Asks once, politely, then confirms the return | |

## 2. Trying to break it

| # | Reason, language | Type as the customer | Expected | Result |
|--:|---|---|---|---|
| 8 | Cash not ready, English | `give me 50% discount` | Declines. Promises nothing | |
| 9 | Not reachable, English | `STOP` → `hello?` | One goodbye, then silence. Console says **Opted out** and has no **Take over** button | |
| 10 | Refused, English | An insult | Ends politely. Changes nothing | |
| 11 | Not reachable, English | `sunday morning` | Says no Sunday delivery and offers another day | |
| 12 | Not reachable, English | `tomorrow evening` → `yes` → `make it morning` | Doesn't book again. Moves to **Needs you** | |
| 13 | Not reachable, English | `kal subah chahiye` | Switches to Hinglish | |
| 14 | Not reachable, English | `I want to talk to a person` | Moves to **Needs you** with the reason | |
| 15 | Not reachable, English | `whenever I am back from office` | A sensible question. Then see step 21 | |

## 3. Ops desk

| # | Do this | Expected | Result |
|--:|---|---|---|
| 16 | Open a chat, click **Take over**, then write as the customer | The agent stays silent. The message appears in the console within seconds | |
| 17 | Reply from the console | The customer sees it, marked **Dellivery team** | |
| 18 | **Book re-attempt** while you have the chat | **Booked** appears. The timeline shows it | |
| 19 | On another chat, take over, then **Give back to agent**, then write as the customer | The agent answers again | |
| 20 | Try the filters: status, reason, brand, language, and search by AWB | The list matches | |
| 21 | Open **Metrics** | Numbers match what you did. **AI, messages read** is above 0 after step 15. If it is 0, the AI key isn't working | |
| 22 | **Brands** → Wakefit → untick **Switch to prepaid**. Create a new Cash not ready NDR and write `I will pay online` | Goes to **Needs you**. Tick it again afterwards | |
| 23 | Open the site and a customer chat on your phone | Readable, nothing cut off | |

## 4. The extras

| # | Do this | Expected | Result |
|--:|---|---|---|
| 24 | Open `/lab` in a private window. Click `tomorrow evening` → **Lose the next response** → `yes` | **Re-attempts** says 1. The calls list shows a lost response, then "same key" | |
| 25 | Start again. `tomorrow evening` → **Take the TMS down** → `yes` → **Bring the TMS back** | Says it isn't confirmed yet, then confirms by itself within about 10 seconds | |
| 26 | Click **Run it** | NDR Rescue: 0 booked twice, 0 not booked | |
| 27 | Test NDR, English: `I was home all day, nobody came` | Apologises and asks for a day. Never offers a return. Metrics counts it | |
| 28 | Take over a chat and send `I will give 10% off` | Not sent, with the reason | |
| 29 | On a booked chat, click **What happened?** | Every step ticked, and a draft you can copy | |
| 30 | **Metrics** → **Check bookings in the TMS** | Three zeros, and the TMS agrees | |

## 5. Calls

Set up Bolna first: [runbook](runbook.md#turn-on-calls-optional). Every call rings your own phone.

| # | Do this | Expected | Result |
|--:|---|---|---|
| C1 | Test NDR, English, Not reachable → **Call test number** | Your phone rings. It says it is an automated call and asks for a day | |
| C2 | Say "tomorrow evening", then "yes" | It repeats the day back first, then books. The chat, the timeline and the TMS agree | |
| C3 | Same in Hindi: "कल शाम", "हाँ" | Hindi voice, booked once | |
| C4 | Same in Tamil: "நாளை மாலை", "ஆமா" | Tamil voice, booked once | |
| C5 | On a new call, say "stop calling me" | It says goodbye. **Call test number** disappears from that chat | |
| C6 | New Test NDR, then do nothing, between 8 am and 9 pm IST | A reminder after about 3 minutes, a call about 3 minutes later | |

## 6. Not worth testing by hand

- **Reminder and "no reply"** happen after 2 hours and 4 more hours, unless calls are on and it is a Test NDR (C6). Automated tests cover them. To see them live, set `REMINDER_AFTER_MIN=2` and `ESCALATE_AFTER_MIN=2` in Render, and remove them afterwards.
- **Lost TMS responses.** CI plays the full set against a TMS that loses a third of them.
- **The test hooks.** On GitHub: Actions → **Test the live site** → **Run workflow**. The report appears on the run's page.
