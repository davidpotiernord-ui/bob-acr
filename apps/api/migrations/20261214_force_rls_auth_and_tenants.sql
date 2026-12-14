BEGIN;

ALTER TABLE public.tenant_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_api_keys FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_tenant_api_keys ON public.tenant_api_keys;
DROP POLICY IF EXISTS api_key_hash_lookup_policy ON public.tenant_api_keys;
CREATE POLICY tenant_isolation_tenant_api_keys ON public.tenant_api_keys AS PERMISSIVE FOR ALL TO PUBLIC
  USING ((current_setting('app.provider_mode', true) = 'on') OR (tenant_id = (NULLIF(current_setting('app.current_tenant_id', true), ''))::uuid))
  WITH CHECK ((current_setting('app.provider_mode', true) = 'on') OR (tenant_id = (NULLIF(current_setting('app.current_tenant_id', true), ''))::uuid));
CREATE POLICY api_key_hash_lookup_policy ON public.tenant_api_keys AS PERMISSIVE FOR SELECT TO PUBLIC
  USING ((key_hash IS NOT NULL) AND (length(key_hash) = 64) AND (revoked_at IS NULL));

ALTER TABLE public.user_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_user_sessions ON public.user_sessions;
DROP POLICY IF EXISTS session_token_lookup_policy ON public.user_sessions;
CREATE POLICY tenant_isolation_user_sessions ON public.user_sessions AS PERMISSIVE FOR ALL TO PUBLIC
  USING ((current_setting('app.provider_mode', true) = 'on') OR (tenant_id = (NULLIF(current_setting('app.current_tenant_id', true), ''))::uuid))
  WITH CHECK ((current_setting('app.provider_mode', true) = 'on') OR (tenant_id = (NULLIF(current_setting('app.current_tenant_id', true), ''))::uuid));
CREATE POLICY session_token_lookup_policy ON public.user_sessions AS PERMISSIVE FOR SELECT TO PUBLIC
  USING ((token_hash IS NOT NULL) AND (length(btrim(token_hash)) = 64) AND (revoked_at IS NULL) AND (expires_at > now()));

ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_tenants ON public.tenants;
DROP POLICY IF EXISTS tenant_discovery_lookup_policy ON public.tenants;
CREATE POLICY tenant_isolation_tenants ON public.tenants AS PERMISSIVE FOR ALL TO PUBLIC
  USING ((current_setting('app.provider_mode', true) = 'on') OR (id = (NULLIF(current_setting('app.current_tenant_id', true), ''))::uuid))
  WITH CHECK ((current_setting('app.provider_mode', true) = 'on') OR (id = (NULLIF(current_setting('app.current_tenant_id', true), ''))::uuid));
CREATE POLICY tenant_discovery_lookup_policy ON public.tenants AS PERMISSIVE FOR SELECT TO PUBLIC
  USING ((slug IS NOT NULL) OR (allowed_email_domains IS NOT NULL));

ALTER TABLE public.tenant_domains FORCE ROW LEVEL SECURITY;

COMMIT;
