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

**Free plan limits.** The service sleeps after 15 minutes without visitors and takes about a minute to wake. While it sleeps, polling and reminders stop. The free database expires 30 days after it is created. Before grading, either switch the web service to a paid plan or have an uptime monitor open `/healthz` every 10 minutes.

**Is the AI working?** Send a vague message such as "whenever I'm back from office". On the Metrics page, "AI, messages read" should go up. If it stays at 0, look for "llm" in Render's logs.

## Turn on calls (optional)

Calls go through [Plivo](https://console.plivo.com). In Render, open the service → **Environment**, add these, and save. Render redeploys by itself.

| Variable | Where it comes from |
|---|---|
| `PLIVO_AUTH_ID`, `PLIVO_AUTH_TOKEN` | Plivo console home page |
| `PLIVO_FROM` | Plivo → **Phone Numbers**: the number you rented, with country code |
| `VOICE_TEST_NUMBER` | Your own phone, with country code. **Every call rings this number** |

On a Plivo trial, also add your phone under **Phone Numbers → Sandbox Numbers**. Then open any English, Hindi or Hinglish chat in the console and click **Call test number**.

- An Indian caller number needs an India account and business documents (GST certificate, certificate of incorporation or Udyam). Plivo's trial and foreign-number rules for calls to India change, so check them in the console first.
- Callers can speak or press keys: 1 and 2 for choices, 9 for the desk, 0 to opt out.
- Plivo has no Tamil voice, so Tamil customers go to the desk.
- **Leave `VOICE_CALL_CUSTOMERS` off.** With it on and no test number, the app phones customers who never reply, and sandbox numbers may belong to real people.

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
