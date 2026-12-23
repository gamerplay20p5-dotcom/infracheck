/** Migrações em SQL puro, compatíveis com PostgreSQL 14+ e PGlite. */

const TENANT_TABLES = [
  'users', 'invites', 'locations', 'observations', 'equipment_models', 'documents', 'document_pages',
  'requirements', 'extraction_jobs', 'procurement_requests', 'request_events', 'evaluations',
  'opinions', 'pending_items', 'audit_events',
];

const tenant = `org_id uuid NOT NULL REFERENCES organizations(id)`;
const ref = (column: string, table: string) => `FOREIGN KEY (org_id, ${column}) REFERENCES ${table} (org_id, id)`;

const initial = `
CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  kind text NOT NULL,
  ai_external_opt_in boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ${tenant},
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin','gestor','engenharia','vistoriador','compras','leitor')),
  professional_registration text,
  password_hash text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id)
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  csrf_token text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ${tenant},
  purpose text NOT NULL CHECK (purpose IN ('invite','reset')),
  email text NOT NULL,
  role text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id)
);

CREATE TABLE locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ${tenant},
  parent_id uuid,
  kind text NOT NULL CHECK (kind IN ('facility','building','floor','department','room')),
  name text NOT NULL,
  notes text,
  responsible_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  ${ref('parent_id', 'locations')},
  ${ref('responsible_id', 'users')}
);

CREATE TABLE equipment_models (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ${tenant},
  family text NOT NULL CHECK (family IN ('autoclave','analisador')),
  manufacturer text NOT NULL,
  model text NOT NULL,
  variant text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id)
);

CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ${tenant},
  kind text NOT NULL,
  title text NOT NULL,
  filename text NOT NULL,
  mime text NOT NULL,
  size_bytes integer NOT NULL,
  sha256 text NOT NULL,
  version_label text,
  document_date date,
  equipment_model_id uuid,
  location_id uuid,
  page_count integer NOT NULL DEFAULT 0,
  text_status text NOT NULL CHECK (text_status IN ('ok','partial','none','not_applicable','failed')),
  injection_warning boolean NOT NULL DEFAULT false,
  uploaded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  ${ref('equipment_model_id', 'equipment_models')},
  ${ref('location_id', 'locations')},
  ${ref('uploaded_by', 'users')}
);

CREATE TABLE document_pages (
  ${tenant},
  document_id uuid NOT NULL,
  page_no integer NOT NULL,
  content text NOT NULL,
  PRIMARY KEY (document_id, page_no),
  ${ref('document_id', 'documents')}
);

CREATE TABLE observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ${tenant},
  room_id uuid NOT NULL,
  attribute_key text NOT NULL,
  value jsonb NOT NULL,
  unit text,
  method text NOT NULL,
  observed_at date NOT NULL,
  valid_until date,
  notes text,
  evidence_document_id uuid,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded','retired')),
  supersedes_id uuid,
  retired_reason text,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  verified_by uuid,
  verified_at timestamptz,
  UNIQUE (org_id, id),
  ${ref('room_id', 'locations')},
  ${ref('evidence_document_id', 'documents')},
  ${ref('supersedes_id', 'observations')},
  ${ref('created_by', 'users')},
  ${ref('verified_by', 'users')}
);

CREATE TABLE requirements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ${tenant},
  equipment_model_id uuid NOT NULL,
  attribute_key text NOT NULL,
  operator text NOT NULL,
  value jsonb,
  value_max double precision,
  unit text,
  tolerance_pct double precision,
  condition text,
  condition_resolved boolean NOT NULL DEFAULT false,
  variant text,
  criticality text NOT NULL DEFAULT 'a_definir',
  jurisdiction text,
  document_id uuid,
  page integer,
  quote text,
  justification text,
  origin text NOT NULL CHECK (origin IN ('manual','ia','padrao')),
  verification text NOT NULL,
  status text NOT NULL CHECK (status IN ('candidate','approved','rejected','superseded')),
  version integer NOT NULL DEFAULT 1,
  previous_id uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text,
  reviewer_registration text,
  UNIQUE (org_id, id),
  ${ref('equipment_model_id', 'equipment_models')},
  ${ref('document_id', 'documents')},
  ${ref('previous_id', 'requirements')},
  ${ref('created_by', 'users')},
  ${ref('reviewed_by', 'users')}
);

CREATE TABLE extraction_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ${tenant},
  document_id uuid NOT NULL,
  equipment_model_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('ia','padrao')),
  model text,
  status text NOT NULL CHECK (status IN ('running','done','failed')),
  candidates integer NOT NULL DEFAULT 0,
  flagged integer NOT NULL DEFAULT 0,
  messages jsonb NOT NULL DEFAULT '[]',
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (org_id, id),
  ${ref('document_id', 'documents')},
  ${ref('equipment_model_id', 'equipment_models')}
);

CREATE TABLE procurement_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ${tenant},
  title text NOT NULL,
  equipment_model_id uuid NOT NULL,
  room_id uuid NOT NULL,
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_price numeric(14,2),
  stage text NOT NULL DEFAULT 'necessidade',
  owner_id uuid NOT NULL,
  target_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  concluded_at timestamptz,
  UNIQUE (org_id, id),
  ${ref('equipment_model_id', 'equipment_models')},
  ${ref('room_id', 'locations')},
  ${ref('owner_id', 'users')}
);

CREATE TABLE request_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ${tenant},
  request_id uuid NOT NULL,
  from_stage text,
  to_stage text NOT NULL,
  is_exception boolean NOT NULL DEFAULT false,
  justification text,
  blockers jsonb NOT NULL DEFAULT '[]',
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  ${ref('request_id', 'procurement_requests')},
  ${ref('user_id', 'users')}
);

CREATE TABLE evaluations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ${tenant},
  request_id uuid NOT NULL,
  seq integer NOT NULL,
  engine_version text NOT NULL,
  inputs_hash text NOT NULL,
  result jsonb NOT NULL,
  context jsonb NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (request_id, seq),
  ${ref('request_id', 'procurement_requests')},
  ${ref('created_by', 'users')}
);

CREATE TABLE opinions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ${tenant},
  request_id uuid NOT NULL,
  evaluation_id uuid NOT NULL,
  decision text NOT NULL,
  justification text NOT NULL,
  user_id uuid NOT NULL,
  registration text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  ${ref('request_id', 'procurement_requests')},
  ${ref('evaluation_id', 'evaluations')},
  ${ref('user_id', 'users')}
);

CREATE TABLE pending_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ${tenant},
  request_id uuid NOT NULL,
  attribute_key text,
  kind text NOT NULL,
  title text NOT NULL,
  description text NOT NULL,
  critical boolean NOT NULL DEFAULT false,
  owner_id uuid,
  due_date date,
  estimated_cost numeric(14,2),
  status text NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta','em_andamento','resolvida','dispensada')),
  resolution_note text,
  resolved_by uuid,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  ${ref('request_id', 'procurement_requests')},
  ${ref('owner_id', 'users')},
  ${ref('resolved_by', 'users')}
);

CREATE TABLE audit_events (
  id bigserial PRIMARY KEY,
  ${tenant},
  user_id uuid,
  action text NOT NULL,
  entity text NOT NULL,
  entity_id text,
  details jsonb NOT NULL DEFAULT '{}',
  at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reference_sources (
  id text PRIMARY KEY,
  category text NOT NULL,
  type text NOT NULL,
  priority text NOT NULL,
  title text NOT NULL,
  url text NOT NULL,
  purpose text NOT NULL
);

CREATE INDEX ON observations (org_id, room_id);
CREATE INDEX ON requirements (org_id, equipment_model_id);
CREATE INDEX ON procurement_requests (org_id, stage);
CREATE INDEX ON pending_items (org_id, request_id);
CREATE INDEX ON audit_events (org_id, id DESC);

CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'registro imutável';
END $$;
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER evaluation_immutable BEFORE UPDATE OR DELETE ON evaluations FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER opinion_immutable BEFORE UPDATE OR DELETE ON opinions FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER event_immutable BEFORE UPDATE OR DELETE ON request_events FOR EACH ROW EXECUTE FUNCTION forbid_change();
`;

/**
 * O papel infracheck_app não é dono das tabelas, portanto sempre passa pelas políticas RLS.
 * Somente o código de autenticação usa a conexão dona do esquema.
 */
const security = `
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'infracheck_app') THEN
    CREATE ROLE infracheck_app NOLOGIN;
  END IF;
END $$;
GRANT infracheck_app TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO infracheck_app;

${TENANT_TABLES.map((t) => `
ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ${t}
  USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
`).join('')}
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON organizations
  USING (id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, UPDATE (name, ai_external_opt_in) ON organizations TO infracheck_app;
GRANT SELECT (id, org_id, email, name, role, professional_registration, active, created_at),
      UPDATE (name, role, professional_registration, active) ON users TO infracheck_app;
GRANT SELECT, INSERT, DELETE ON invites TO infracheck_app;
GRANT SELECT, INSERT, UPDATE ON locations, observations, equipment_models, requirements,
      extraction_jobs, procurement_requests, pending_items TO infracheck_app;
GRANT SELECT, INSERT ON documents, document_pages, request_events, evaluations, opinions, audit_events TO infracheck_app;
GRANT USAGE ON SEQUENCE audit_events_id_seq TO infracheck_app;
GRANT SELECT ON reference_sources TO infracheck_app;
`;

/** A autorização passa a valer para um provedor específico; e o texto de OCR é guardado à parte. */
const providersAndOcr = `
ALTER TABLE organizations ADD COLUMN ai_provider text CHECK (ai_provider IN ('anthropic','openai','gemini','local'));
UPDATE organizations SET ai_provider = 'anthropic' WHERE ai_external_opt_in;
GRANT UPDATE (ai_provider) ON organizations TO infracheck_app;

CREATE TABLE ocr_runs (
  ${tenant},
  document_id uuid PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('running','done','failed')),
  engine text NOT NULL,
  message text,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  ${ref('document_id', 'documents')},
  ${ref('created_by', 'users')}
);
CREATE TABLE ocr_pages (
  ${tenant},
  document_id uuid NOT NULL,
  page_no integer NOT NULL,
  content text NOT NULL,
  PRIMARY KEY (document_id, page_no),
  ${ref('document_id', 'documents')}
);
${['ocr_runs', 'ocr_pages'].map((t) => `
ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ${t}
  USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
`).join('')}
GRANT SELECT, INSERT, UPDATE ON ocr_runs TO infracheck_app;
GRANT SELECT, INSERT, DELETE ON ocr_pages TO infracheck_app;
`;

export const MIGRATIONS: { id: string; sql: string }[] = [
  { id: '001_initial', sql: initial },
  { id: '002_security', sql: security },
  { id: '003_providers_ocr', sql: providersAndOcr },
];
