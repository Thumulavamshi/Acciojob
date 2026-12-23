# Runbook

## Deploy on Render

1. Make the repository public.
2. In Render, choose **New → Blueprint** and pick this repository. `render.yaml` creates the web service and Postgres.
3. Fill in the values it asks for:
   - `TMS_API_KEY`: create one with the command below.
   - `OPS_PASSWORD`: the desk's sign-in password.
   - `PUBLIC_BASE_URL`: the service's https address. Turns on the TMS webhook.
   - `ANTHROPIC_API_KEY`: optional. Without it the agent runs on rules alone.
4. Open `/readyz`. It should return `{"ok":true}`.

```bash
curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants -H 'content-type: application/json' -d '{"name":"my-pilot"}'
```

Use a plan that doesn't sleep. On a sleeping instance, polling and reminders stop. Any host that runs a Dockerfile works too.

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
