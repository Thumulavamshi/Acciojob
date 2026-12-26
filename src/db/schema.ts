export const MIGRATIONS = [{ id: '001_init', sql: `
CREATE TABLE tenants (
  id text PRIMARY KEY, name text NOT NULL, kind text NOT NULL CHECK (kind IN ('pilot','eval')), key_enc text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE ndrs (
  tenant_id text NOT NULL REFERENCES tenants(id), ndr_id text NOT NULL, awb text NOT NULL, brand text NOT NULL, reason_code text NOT NULL, remark text NOT NULL DEFAULT '',
  attempt_no int NOT NULL DEFAULT 1, attempted_at timestamptz NOT NULL, payment_mode text NOT NULL DEFAULT 'COD', cod_amount numeric NOT NULL DEFAULT 0,
  customer_name text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT '', phone_hash text NOT NULL DEFAULT '', preferred_language text,
  line1 text NOT NULL DEFAULT '', landmark text, city text NOT NULL DEFAULT '', pincode text NOT NULL DEFAULT '', item text NOT NULL DEFAULT '',
  tms_status text NOT NULL DEFAULT 'open', source text NOT NULL DEFAULT 'poll', first_seen_at timestamptz NOT NULL DEFAULT now(), last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, ndr_id));
CREATE INDEX ndrs_awb ON ndrs(tenant_id, awb);
CREATE INDEX ndrs_open ON ndrs(tenant_id, tms_status, attempted_at DESC);
CREATE TABLE conversations (
  id text PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id), ndr_id text NOT NULL, awb text NOT NULL, channel text NOT NULL, chat_token text NOT NULL UNIQUE,
  status text NOT NULL, outcome text, lang text NOT NULL, state jsonb NOT NULL, ops_reason text, assignee text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), last_customer_at timestamptz, last_agent_at timestamptz,
  reminded_at timestamptz, next_nudge_at timestamptz, resolved_at timestamptz, unread int NOT NULL DEFAULT 0,
  FOREIGN KEY (tenant_id, ndr_id) REFERENCES ndrs(tenant_id, ndr_id));
CREATE UNIQUE INDEX one_live_conversation_per_ndr ON conversations(tenant_id, ndr_id) WHERE channel <> 'eval';
CREATE INDEX conversations_status ON conversations(tenant_id, status, updated_at DESC);
CREATE INDEX conversations_nudge ON conversations(next_nudge_at) WHERE next_nudge_at IS NOT NULL;
CREATE TABLE messages (
  id bigserial PRIMARY KEY, conversation_id text NOT NULL REFERENCES conversations(id), sender text NOT NULL CHECK (sender IN ('customer','agent','ops')),
  text text NOT NULL, client_id text, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (conversation_id, client_id));
CREATE INDEX messages_conv ON messages(conversation_id, id);
CREATE TABLE write_ops (
  id text PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id), ndr_id text NOT NULL, awb text NOT NULL, conversation_id text, type text NOT NULL, payload jsonb NOT NULL,
  idem_key text NOT NULL, status text NOT NULL CHECK (status IN ('pending','ok','rejected')), attempts int NOT NULL DEFAULT 0, next_try_at timestamptz NOT NULL DEFAULT now(), lease_until timestamptz, depends_on text,
  announce boolean NOT NULL DEFAULT false, http_status int, error_code text, error text, result jsonb, actor text NOT NULL DEFAULT 'agent', created_at timestamptz NOT NULL DEFAULT now(), settled_at timestamptz,
  UNIQUE (tenant_id, idem_key));
CREATE UNIQUE INDEX one_reattempt_per_ndr ON write_ops(tenant_id, ndr_id) WHERE type = 'reattempt' AND status IN ('pending','ok');
CREATE INDEX write_ops_due ON write_ops(next_try_at) WHERE status = 'pending';
CREATE TABLE timeline (
  id bigserial PRIMARY KEY, tenant_id text NOT NULL, awb text NOT NULL, conversation_id text, at timestamptz NOT NULL DEFAULT now(), type text NOT NULL, actor text NOT NULL, detail jsonb NOT NULL DEFAULT '{}');
CREATE INDEX timeline_awb ON timeline(tenant_id, awb, id);
CREATE TABLE opt_outs (tenant_id text NOT NULL, scope_key text NOT NULL, awb text NOT NULL, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant_id, scope_key));
CREATE TABLE llm_calls (
  id bigserial PRIMARY KEY, conversation_id text NOT NULL, model text NOT NULL, input_tokens int NOT NULL, output_tokens int NOT NULL, cache_read_tokens int NOT NULL, cache_write_tokens int NOT NULL,
  latency_ms int NOT NULL, cost_inr numeric NOT NULL, at timestamptz NOT NULL DEFAULT now());
CREATE INDEX llm_calls_conv ON llm_calls(conversation_id);
CREATE TABLE brands (tenant_id text NOT NULL, brand text NOT NULL, config jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant_id, brand));
CREATE TABLE kv (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())
` }, { id: '002_message_via', sql: `
-- 'call' for words spoken on a phone call; null for chat.
ALTER TABLE messages ADD COLUMN via text;
` }];
