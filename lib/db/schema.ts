/** Idempotent schema. Run from the protected /setup page ("Migrate database"). */
export const SCHEMA_VERSION = 7;
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_meta (id int PRIMARY KEY, version int NOT NULL, migrated_at timestamptz NOT NULL DEFAULT now());

-- Raw source records, one row per native record, original values preserved in data.
CREATE TABLE IF NOT EXISTS src_rows (
  source text NOT NULL,
  row_key text NOT NULL,
  scope_key text,
  data jsonb NOT NULL,
  record_version text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, row_key)
);
CREATE INDEX IF NOT EXISTS src_rows_scope ON src_rows (source, scope_key);

CREATE TABLE IF NOT EXISTS setup_state (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS cases (
  id text PRIMARY KEY,
  invoice_ref text NOT NULL,
  seller text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('live','simulation')),
  label text NOT NULL,
  status text NOT NULL,
  revision int NOT NULL DEFAULT 0,
  parent_case_id text,
  buyer_seen_at timestamptz,
  buyer_seen_state text,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS case_events (
  case_id text NOT NULL REFERENCES cases(id),
  event_id text NOT NULL,
  seq bigserial,
  type text NOT NULL,
  source text NOT NULL,
  at text NOT NULL,
  payload jsonb NOT NULL,
  delivered_by text NOT NULL,
  delivered_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (case_id, event_id)
);

CREATE TABLE IF NOT EXISTS case_results (
  case_id text NOT NULL REFERENCES cases(id),
  revision int NOT NULL,
  result jsonb NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (case_id, revision)
);

-- Versioned relationships per case revision (proposed / verified / retracted / superseded).
CREATE TABLE IF NOT EXISTS relationships (
  case_id text NOT NULL REFERENCES cases(id),
  revision int NOT NULL,
  link_key text NOT NULL,
  version int NOT NULL,
  from_type text NOT NULL, from_id text NOT NULL,
  to_type text NOT NULL, to_id text NOT NULL,
  rel_type text NOT NULL,
  status text NOT NULL,
  source text NOT NULL,
  source_record text NOT NULL,
  source_version text NOT NULL,
  effective_from text, effective_through text,
  confirmed_by text,
  note text NOT NULL,
  PRIMARY KEY (case_id, revision, link_key, version)
);

CREATE TABLE IF NOT EXISTS ai_runs (
  id bigserial PRIMARY KEY,
  case_id text NOT NULL REFERENCES cases(id),
  revision int NOT NULL,
  kind text NOT NULL,
  model text,
  status text NOT NULL,
  output jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS approvals (
  case_id text NOT NULL REFERENCES cases(id),
  revision int NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  approved_by text NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  action text NOT NULL,
  amount_minor bigint NOT NULL,
  status text NOT NULL,           -- pending | applied | failed | simulated_applied
  credit_note_id text,
  detail jsonb,
  PRIMARY KEY (case_id, revision)
);

CREATE TABLE IF NOT EXISTS stripe_objects (
  logical_key text PRIMARY KEY,
  object_type text NOT NULL,
  stripe_id text NOT NULL,
  account_id text NOT NULL,
  livemode boolean NOT NULL,
  data jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS meter_reports (
  batch_key text PRIMARY KEY,
  identifier text NOT NULL,
  units int NOT NULL,
  emission_ids_first text, emission_ids_last text,
  status text NOT NULL,
  reported_at timestamptz
);

CREATE TABLE IF NOT EXISTS webhook_events (
  event_id text PRIMARY KEY,
  type text NOT NULL,
  livemode boolean NOT NULL,
  object_id text,
  received_at timestamptz NOT NULL DEFAULT now(),
  outcome jsonb
);

CREATE TABLE IF NOT EXISTS payments (
  id bigserial PRIMARY KEY,
  invoice_id text NOT NULL,
  case_id text,
  status text NOT NULL,           -- succeeded | failed
  amount_minor bigint,
  payment_ref text,
  verified boolean NOT NULL,
  via text NOT NULL,              -- webhook | refetch
  event_id text,
  detail jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS payments_dedupe ON payments (invoice_id, status, COALESCE(payment_ref, event_id, ''), via);

CREATE TABLE IF NOT EXISTS buyer_links (token text PRIMARY KEY, case_id text NOT NULL REFERENCES cases(id), created_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS messages (
  id bigserial PRIMARY KEY,
  case_id text NOT NULL REFERENCES cases(id),
  role text NOT NULL CHECK (role IN ('buyer','analyst')),
  subject text,
  body text NOT NULL,
  event_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_log (
  id bigserial PRIMARY KEY,
  case_id text,
  actor text NOT NULL,
  action text NOT NULL,
  detail jsonb,
  at timestamptz NOT NULL DEFAULT now()
);

-- ===== v2: buyer conversation, assistant turns, reviewed memory, per-thread Stripe binding =====
ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_role_check;
ALTER TABLE messages ADD CONSTRAINT messages_role_check CHECK (role IN ('buyer','analyst','assistant','system'));
ALTER TABLE messages ADD COLUMN IF NOT EXISTS client_msg_id text;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS turn_id bigint;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'buyer';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS meta jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS messages_client_id ON messages (case_id, client_msg_id) WHERE client_msg_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS assistant_turns (
  id bigserial PRIMARY KEY,
  case_id text NOT NULL REFERENCES cases(id),
  buyer_message_id bigint NOT NULL UNIQUE,
  model text,
  by text NOT NULL,                -- openai | template
  status text NOT NULL,            -- answered | clarifying | held_identity | needs_review
  question text NOT NULL,
  plan jsonb,
  evidence jsonb,
  reply text,
  checks jsonb,
  revision int,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE cases ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'thread';
ALTER TABLE cases ADD COLUMN IF NOT EXISTS stripe_binding jsonb;
ALTER TABLE cases ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE cases ADD COLUMN IF NOT EXISTS memory_mode text;
ALTER TABLE cases ADD COLUMN IF NOT EXISTS thread_role text;
UPDATE cases SET thread_role='primary' WHERE id IN ('case-relaydesk-live','case-tideway-gp') AND thread_role IS NULL;
UPDATE cases SET kind='whatif' WHERE parent_case_id IS NOT NULL AND kind <> 'whatif';
UPDATE cases c SET stripe_binding = jsonb_build_object('invoice_id', o.stripe_id, 'account_id', o.account_id) || COALESCE(o.data, '{}'::jsonb)
  FROM stripe_objects o WHERE o.logical_key = 'invoice:INV-NQ-11' AND c.id = 'case-relaydesk-live' AND c.stripe_binding IS NULL;

-- Reviewed, reusable facts (one per seller, debtor, agreement version, workspace and effective period).
CREATE TABLE IF NOT EXISTS reviewed_facts (
  id bigserial PRIMARY KEY,
  seller text NOT NULL,
  debtor_id text NOT NULL,
  agreement_id text NOT NULL,
  agreement_version text NOT NULL,
  scope_field text NOT NULL,
  scope_value text NOT NULL,
  scope_label text,
  effective_from text,
  effective_through text,
  source_record text NOT NULL,
  source_version text NOT NULL,
  link_key text NOT NULL,
  origin_case text NOT NULL REFERENCES cases(id),
  reviewer text NOT NULL,
  status text NOT NULL DEFAULT 'active',   -- active | revoked
  revoked_by text, revoked_at timestamptz, revoke_reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- (v2 unique index reviewed_facts_key was replaced by reviewed_facts_key_v3 below; not re-created so re-running the migration stays safe)

CREATE TABLE IF NOT EXISTS fact_uses (
  fact_id bigint NOT NULL REFERENCES reviewed_facts(id),
  case_id text NOT NULL REFERENCES cases(id),
  revision int NOT NULL,
  outcome text NOT NULL,           -- reused | invalidated | revoked_hold
  checks jsonb,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (fact_id, case_id, revision)
);

-- ===== v3: judge accounts, private vendor workspaces, sandbox invoice pool, learning findings, model comparisons =====
CREATE TABLE IF NOT EXISTS judges (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  pw_hash text NOT NULL,
  last_vendor text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS judge_sessions (
  token_sha256 text PRIMARY KEY,
  judge_id text NOT NULL REFERENCES judges(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS workspaces (
  id text PRIMARY KEY,
  judge_id text NOT NULL REFERENCES judges(id) ON DELETE CASCADE,
  vendor text NOT NULL CHECK (vendor IN ('relaydesk','tideway')),
  connections jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_step text NOT NULL DEFAULT 'connect',
  experiment jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (judge_id, vendor)
);
ALTER TABLE cases ADD COLUMN IF NOT EXISTS workspace_id text REFERENCES workspaces(id);
CREATE INDEX IF NOT EXISTS cases_workspace ON cases (workspace_id);

ALTER TABLE reviewed_facts ADD COLUMN IF NOT EXISTS workspace_id text REFERENCES workspaces(id);
ALTER TABLE reviewed_facts ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'customer_match';
ALTER TABLE reviewed_facts ADD COLUMN IF NOT EXISTS detail jsonb;
DROP INDEX IF EXISTS reviewed_facts_key;
CREATE UNIQUE INDEX IF NOT EXISTS reviewed_facts_key_v3 ON reviewed_facts (COALESCE(workspace_id,''), kind, seller, debtor_id, agreement_id, agreement_version, scope_value, COALESCE(effective_from,''));

-- One prepared, verified open sandbox invoice per slot; a judge's Relaydesk thread claims one atomically.
CREATE TABLE IF NOT EXISTS sandbox_pool (
  slot text PRIMARY KEY,
  status text NOT NULL DEFAULT 'preparing',   -- preparing | ready | claimed | failed
  invoice_id text UNIQUE,
  binding jsonb,
  claimed_case text REFERENCES cases(id),
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Frozen, read-only model comparisons (never re-run on refresh).
CREATE TABLE IF NOT EXISTS comparisons (
  id bigserial PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id),
  case_id text NOT NULL REFERENCES cases(id),
  buyer_message_id bigint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('answer','agent')),
  client_key text NOT NULL UNIQUE,
  frozen jsonb NOT NULL,
  arms jsonb,
  status text NOT NULL DEFAULT 'running',     -- running | done | failed
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ===== v4: closure-sync learning experiment runs (stored; a refresh never re-runs) =====
CREATE TABLE IF NOT EXISTS experiment_runs (
  id bigserial PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id),
  case_key text NOT NULL CHECK (case_key IN ('A','B')),
  arm text NOT NULL CHECK (arm IN ('single','off','on')),
  pair_key text,
  client_key text NOT NULL UNIQUE,
  question text NOT NULL,
  controls jsonb NOT NULL DEFAULT '{}'::jsonb,
  result jsonb,
  status text NOT NULL DEFAULT 'running',    -- running | done | failed
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS experiment_runs_ws ON experiment_runs (workspace_id, created_at);

CREATE TABLE IF NOT EXISTS collection_events (
  id bigserial PRIMARY KEY, workspace_id text NOT NULL REFERENCES workspaces(id),
  key text NOT NULL, detail text NOT NULL, UNIQUE(workspace_id,key)
);
CREATE TABLE IF NOT EXISTS resolve_pack_orders (
  id text PRIMARY KEY, workspace_id text NOT NULL REFERENCES workspaces(id),
  session_id text UNIQUE, fulfilled boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS investigation_usage (
  case_id text PRIMARY KEY REFERENCES cases(id), workspace_id text NOT NULL REFERENCES workspaces(id),
  kind text NOT NULL CHECK (kind IN ('demo','prepaid')), revision integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS resolve_meter_plans (
  workspace_id text PRIMARY KEY REFERENCES workspaces(id), account_id text NOT NULL,
  customer_id text UNIQUE, subscription_id text UNIQUE, price_id text NOT NULL, meter_id text NOT NULL,
  evidence jsonb, updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE investigation_usage DROP CONSTRAINT IF EXISTS investigation_usage_kind_check;
ALTER TABLE investigation_usage ADD CONSTRAINT investigation_usage_kind_check CHECK(kind IN ('prepaid','demo','metered'));
ALTER TABLE investigation_usage ADD COLUMN IF NOT EXISTS attempted_at timestamptz;
ALTER TABLE investigation_usage ADD COLUMN IF NOT EXISTS reported_at timestamptz;
CREATE TABLE IF NOT EXISTS resolve_cash_demo (
 workspace_id text PRIMARY KEY REFERENCES workspaces(id), account_id text NOT NULL,
 customer_id text UNIQUE, invoice_id text UNIQUE, funding_started timestamptz,
 funding_id text, evidence jsonb, checked_at timestamptz
);
CREATE TABLE IF NOT EXISTS resolve_enrollments (
  id text PRIMARY KEY, vendor text NOT NULL, email text NOT NULL, simulated boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), session_id text UNIQUE, paid boolean NOT NULL DEFAULT false, claimed_by text REFERENCES judges(id)
);
ALTER TABLE comparisons DROP CONSTRAINT IF EXISTS comparisons_kind_check;
ALTER TABLE comparisons ADD CONSTRAINT comparisons_kind_check CHECK(kind IN ('answer','agent','context'));
CREATE TABLE IF NOT EXISTS collection_ledgers (
  case_id text PRIMARY KEY REFERENCES cases(id), snapshot jsonb NOT NULL
);
`;
