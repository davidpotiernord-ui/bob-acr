ALTER TABLE documents
  ADD COLUMN IF NOT EXISTS micro_question JSONB NOT NULL DEFAULT '{"enabled":false,"question":"","options":["","",""],"correct_index":0}'::jsonb;

CREATE TABLE IF NOT EXISTS document_question_states (
  id BIGSERIAL PRIMARY KEY,
  tenant_id UUID NOT NULL,
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_passed BOOLEAN,
  last_selected_index INTEGER,
  last_answered_at TIMESTAMPTZ,
  reminded_at TIMESTAMPTZ,
  reminder_message TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, document_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_doc_question_states_tenant_doc
  ON document_question_states (tenant_id, document_id);

ALTER TABLE document_question_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_question_states FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_doc_question_states ON document_question_states;
CREATE POLICY tenant_isolation_doc_question_states ON document_question_states
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
