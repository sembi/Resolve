/** Idempotent schema. Run from the protected /setup page ("Migrate database"). */
export const SCHEMA_VERSION = 1;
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
`;
