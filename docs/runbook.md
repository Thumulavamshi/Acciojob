# Runbook

## Deploy on Render

1. Get a TMS key. Run one of these and copy `api_key` from the reply.

   Mac, Linux or Git Bash:

   ```bash
   curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants -H 'content-type: application/json' -d '{"name":"my-pilot"}'
   ```

   Windows PowerShell:

   ```powershell
   Invoke-RestMethod -Method Post -Uri https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants -ContentType application/json -Body '{"name":"my-pilot"}'
   ```

2. Get a free AI key at https://console.groq.com/keys. Optional: without it the agent runs on rules alone.
3. In Render, choose **New → Blueprint**, connect GitHub and pick this repository. `render.yaml` creates the web service and the database.
4. Fill in the values it asks for:
   - `TMS_API_KEY`: from step 1.
   - `OPS_PASSWORD`: any strong password you choose. The desk signs in with it.
   - `GROQ_API_KEY`: from step 2, or leave it empty.
   - `GEMINI_API_KEY`: optional backup. On Google's free tier, reviewers may read what is sent.
5. When the deploy finishes, open the service's address and sign in. The TMS webhook registers itself.

**Free plan limits.** The service sleeps after 15 minutes without visitors and takes about a minute to wake. While it sleeps, polling, reminders and calls stop. So the app opens its own `/healthz` every 5 minutes, which counts as a visit (`KEEP_AWAKE_MIN`, 0 turns it off). In Render's **Logs**, search for `healthz` to see each one. The free database is deleted 30 days after it is created.

The pinger can't wake a service that is already asleep, for example after a crash. For more certainty:

| Choice | Cost | Result |
|---|---|---|
| Only the built-in pinger | Free | Stays awake. The free plan's 750 hours a month cover one service all month, but not two |
| An outside monitor such as UptimeRobot on `/healthz` as well | Free | Also wakes it if it ever falls asleep, and emails you |
| Paid web service | About $7 a month | Never sleeps |
| Paid database as well | About $6 a month more | Not deleted after 30 days |

**Letting reviewers in.** `GUEST_ACCESS=true` adds **Look around as a guest** to the sign-in page. Guests see the whole console and can create and take over chats. They can't ring a phone or change settings, and a guest's test never triggers a call. This is for the sandbox only: remove it before real customers.

**Is the AI working?** Send a vague message such as "whenever I'm back from office". On the Metrics page, "AI, messages read" should go up. If it stays at 0, look for "llm" in Render's logs.

## Turn on calls (optional)

Calls go through [Bolna](https://platform.bolna.ai) in English, Hindi and Tamil. Bolna handles the phone line and the speech; this server decides every word it says.

1. In Bolna, verify your own phone: open any agent, click **Get a call from agent**, and enter the SMS code. On the free credits, Bolna only calls verified phones.
2. In Bolna, create an API key under **Developers**.
3. In Render, open the service → **Environment**, add these two and save. Render redeploys by itself.

| Variable | Value |
|---|---|
| `BOLNA_API_KEY` | The key from step 2 |
| `VOICE_TEST_NUMBER` | Your verified phone, with country code. **Every call rings this number** |

The app creates its own agents in Bolna on the first call. There is nothing else to set up there.

**Try it**

- **By hand:** open any chat in the console and click **Call test number**.
- **By itself:** create a **Test NDR** and ignore it. After about 3 minutes the chat gets its one reminder; about 3 minutes later the phone rings. This only happens between 8 am and 9 pm IST, and only for Test NDRs.

**Good to know**

- Addresses are not taken on a call. The caller is asked to reply in chat instead.
- After the goodbye, the line closes by itself after about 12 seconds of silence.
- At most 20 calls go out in 24 hours (`VOICE_MAX_PER_DAY`), so a mistake can't use up the credit.
- If a call is refused, the console shows Bolna's reason. The usual ones are an unverified phone and an empty balance.
- **Leave `VOICE_CALL_CUSTOMERS` off.** With it on, `BOLNA_FROM` set and no test number, the app phones customers who never reply, and sandbox numbers may belong to real people. A real pilot needs its own number on Bolna, and an Indian number needs business KYC.

## Check the test hooks

```bash
curl -X POST "$URL/api/eval/conversations" -H 'content-type: application/json' -d '{"awb":"<AWB>","tms_api_key":"<KEY>"}'
```

`EVAL_HOOKS_ENABLED=true` turns these on. They accept any TMS key without signing in, so switch them off for a real pilot.

## When something goes wrong

| Sign | Meaning | Action |
|---|---|---|
| "updates retrying" in the header | TMS slow or down | Nothing. They are saved and retried. Tell Karan if it lasts over 15 minutes |
| Header time stops moving | Polling failing | Hover over it for the error. `401` means the key is wrong |
| Wrong messages going out | | Switch off **Auto outreach**. Open chats keep working |
| Agent confused in one chat | | **Take over**, reply, then give it back |
| Customer booked for the wrong day | | Take over. The agent won't book twice, so change it with the courier in the TMS |

Everything known about a shipment is in its timeline in the console, or:

```sql
SELECT at, type, actor, detail FROM timeline WHERE awb = '...' ORDER BY id;
SELECT type, status, attempts, error, idem_key FROM write_ops WHERE awb = '...';
```

## Settings

Every setting and its default is in `.env.example`.
