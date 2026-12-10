-- ============================================================================
-- MIGRATION DE CONSOLIDATION & SÉCURISATION E2E — PROJET BOB (A.C.R.)
-- Idempotente : aligne statuts, tables référents/pushes, colonnes et RLS
-- ============================================================================

BEGIN;

-- 1. Harmonisation des statuts documentaires ('active' / 'published' / 'draft' / 'archived')
ALTER TABLE documents
  ADD COLUMN IF NOT EXISTS module_code VARCHAR(50) DEFAULT 'socle_ri';

UPDATE documents
SET status = 'active'
WHERE status = 'published';

-- 2. Colonnes de réponse référent sur query_logs
ALTER TABLE query_logs
  ADD COLUMN IF NOT EXISTS module_code VARCHAR(50) DEFAULT 'socle_ri',
  ADD COLUMN IF NOT EXISTS question_topic TEXT,
  ADD COLUMN IF NOT EXISTS unanswered_flag BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS was_escalated BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS referent_answer TEXT,
  ADD COLUMN IF NOT EXISTS referent_answer_sha256 VARCHAR(64),
  ADD COLUMN IF NOT EXISTS answered_by_role VARCHAR(50),
  ADD COLUMN IF NOT EXISTS answered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS referent_acknowledged_at TIMESTAMPTZ;

-- 3. Tables Référents & Pushes
CREATE TABLE IF NOT EXISTS tenant_referents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL,
  role VARCHAR(40) NOT NULL DEFAULT 'referent_metier',
  access_level VARCHAR(25) NOT NULL DEFAULT 'read_write',
  scopes TEXT[] NOT NULL DEFAULT ARRAY['socle_ri']::TEXT[],
  access_token VARCHAR(96),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE tenant_referents
  ADD COLUMN IF NOT EXISTS access_token VARCHAR(96);

UPDATE tenant_referents
SET access_token = encode(gen_random_bytes(24), 'hex')
WHERE access_token IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_referents_token
  ON tenant_referents (access_token);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_referents_tenant_email
  ON tenant_referents (tenant_id, LOWER(email));

CREATE TABLE IF NOT EXISTS referent_pushes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  referent_id UUID REFERENCES tenant_referents(id) ON DELETE SET NULL,
  referent_name TEXT NOT NULL,
  module_code VARCHAR(40) NOT NULL DEFAULT 'socle_ri',
  push_type VARCHAR(25) NOT NULL DEFAULT 'acknowledgment',
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  document_id UUID,
  options_json JSONB NOT NULL DEFAULT '[]'::JSONB,
  correct_option TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS referent_push_responses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  push_id UUID NOT NULL REFERENCES referent_pushes(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_identifier TEXT NOT NULL,
  selected_option TEXT,
  free_text TEXT,
  is_correct BOOLEAN,
  sha256_proof VARCHAR(64) NOT NULL,
  responded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_referent_push_responses_unique
  ON referent_push_responses (push_id, LOWER(user_identifier));

-- 4. Activation & forçage du Row-Level Security sur toutes les tables métier
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE acknowledgments ENABLE ROW LEVEL SECURITY;
ALTER TABLE query_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_referents ENABLE ROW LEVEL SECURITY;
ALTER TABLE referent_pushes ENABLE ROW LEVEL SECURITY;
ALTER TABLE referent_push_responses ENABLE ROW LEVEL SECURITY;

ALTER TABLE users FORCE ROW LEVEL SECURITY;
ALTER TABLE documents FORCE ROW LEVEL SECURITY;
ALTER TABLE document_chunks FORCE ROW LEVEL SECURITY;
ALTER TABLE acknowledgments FORCE ROW LEVEL SECURITY;
ALTER TABLE query_logs FORCE ROW LEVEL SECURITY;
ALTER TABLE admin_audit_logs FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_referents FORCE ROW LEVEL SECURITY;
ALTER TABLE referent_pushes FORCE ROW LEVEL SECURITY;
ALTER TABLE referent_push_responses FORCE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE tablename IN (
      'users',
      'documents',
      'document_chunks',
      'acknowledgments',
      'query_logs',
      'admin_audit_logs',
      'tenant_referents',
      'referent_pushes',
      'referent_push_responses'
    )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END $$;

CREATE POLICY tenant_isolation_users ON users
  FOR ALL
  USING (
    current_setting('app.provider_mode', true) = 'on'
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );

CREATE POLICY tenant_isolation_acknowledgments ON acknowledgments
  FOR ALL
  USING (
    current_setting('app.provider_mode', true) = 'on'
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );

CREATE POLICY tenant_isolation_query_logs ON query_logs
  FOR ALL
  USING (
    current_setting('app.provider_mode', true) = 'on'
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );

CREATE POLICY tenant_isolation_admin_audit ON admin_audit_logs
  FOR ALL
  USING (
    current_setting('app.provider_mode', true) = 'on'
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );

CREATE POLICY tenant_isolation_documents ON documents
  FOR ALL
  USING (
    current_setting('app.provider_mode', true) = 'on'
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    OR (
      is_shared_base = true
      AND EXISTS (
        SELECT 1 FROM tenants t
        WHERE t.id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
          AND COALESCE(t.use_shared_base, true) = true
      )
    )
  );

CREATE POLICY tenant_isolation_chunks ON document_chunks
  FOR ALL
  USING (
    current_setting('app.provider_mode', true) = 'on'
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    OR (
      is_shared_base = true
      AND EXISTS (
        SELECT 1 FROM tenants t
        WHERE t.id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
          AND COALESCE(t.use_shared_base, true) = true
      )
    )
  );

CREATE POLICY tenant_isolation_referents ON tenant_referents
  FOR ALL
  USING (
    current_setting('app.provider_mode', true) = 'on'
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );

CREATE POLICY tenant_isolation_referent_pushes ON referent_pushes
  FOR ALL
  USING (
    current_setting('app.provider_mode', true) = 'on'
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );

CREATE POLICY tenant_isolation_referent_push_responses ON referent_push_responses
  FOR ALL
  USING (
    current_setting('app.provider_mode', true) = 'on'
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );

COMMIT;

DROP POLICY IF EXISTS referent_token_lookup_policy ON tenant_referents;
CREATE POLICY referent_token_lookup_policy ON tenant_referents
  FOR SELECT
  USING (access_token_hash IS NOT NULL AND length(access_token_hash::text) = 64);
