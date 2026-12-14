import React, { useEffect, useState } from 'react';
import DedicatedReferentPortal from "./DedicatedReferentPortal";
import LocalUsersManager from "./components/LocalUsersManager";
import CustomDomainsManager, { buildDomainCatalog } from "./components/CustomDomainsManager";
import {
  ShieldCheck,
  FileText,
  AlertTriangle,
  Settings,
  Download,
  Lock,
  CheckCircle2,
  PlusCircle,
  RefreshCw,
  FileCheck2,
  BarChart3,
  Users,
} from 'lucide-react';
import {
  useReferentGovernance,
  ScopeToolbar,
  PerimeterKpiGrid,
  ReferentTabContent,
} from './ReferentWorkspace';

const rawApiUrl = import.meta.env.VITE_API_URL || import.meta.env.VITE_BOB_API_URL || 'https://bob-acr-api.osc-fr1.scalingo.io';
const API_BASE = rawApiUrl.replace(/\/+$/, "").endsWith("/api") ? rawApiUrl.replace(/\/+$/, "") : `${rawApiUrl.replace(/\/+$/, "")}/api`;
const DEMO_TENANT_ID = '11111111-1111-1111-1111-111111111111';

const API_ORIGIN = API_BASE.replace(/\/api\/?$/, "");
const SESSION_TOKEN_KEY = "bob_session_token";
const SESSION_USER_KEY = "bob_session_user";

function getSessionToken() {
  if (typeof window === "undefined") return "";
  return window.localStorage?.getItem(SESSION_TOKEN_KEY) || "";
}

function setSessionToken(token) {
  if (typeof window === "undefined") return;
  if (token) window.localStorage?.setItem(SESSION_TOKEN_KEY, token);
  else window.localStorage?.removeItem(SESSION_TOKEN_KEY);
}

function getStoredSessionUser() {
  if (typeof window === "undefined") return null;
  try {
    return JSON.parse(window.localStorage?.getItem(SESSION_USER_KEY) || "null");
  } catch {
    return null;
  }
}

function setStoredSessionUser(user) {
  if (typeof window === "undefined") return;
  if (user) window.localStorage?.setItem(SESSION_USER_KEY, JSON.stringify(user));
  else window.localStorage?.removeItem(SESSION_USER_KEY);
}

function getAuthHeaders(extra = {}) {
  const token =
    getSessionToken() ||
    (typeof window !== "undefined" && window.localStorage?.getItem("bob_admin_key")) ||
    import.meta.env.VITE_BOB_ADMIN_KEY ||
    "";
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}


const PROVIDER_KEY_STORAGE = "bob_provider_key";

function ProviderConsoleView({ onExit }) {
  const [providerKey, setProviderKey] = useState(() =>
    typeof window !== "undefined" ? window.localStorage?.getItem(PROVIDER_KEY_STORAGE) || "" : ""
  );
  const [keyInput, setKeyInput] = useState(providerKey);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [overview, setOverview] = useState(null);
  const [tenants, setTenants] = useState([]);
  const [sharedDocs, setSharedDocs] = useState([]);
  const [errorLogs, setErrorLogs] = useState([]);
  const [selectedErrorTenant, setSelectedErrorTenant] = useState("all");
  const [errorStatusFilter, setErrorStatusFilter] = useState("open");
  const [newDocTitle, setNewDocTitle] = useState("");
  const [newDocModule, setNewDocModule] = useState("socle_ri");
  const [newDocVersion, setNewDocVersion] = useState("1.0");
  const [newDocContent, setNewDocContent] = useState("");
  const [creatingDoc, setCreatingDoc] = useState(false);

  const loadProviderData = async (keyToUse = providerKey) => {
    if (!keyToUse) return;
    setLoading(true);
    setError("");
    const headers = { "x-provider-key": keyToUse, "Content-Type": "application/json" };
    try {
      const errParams = new URLSearchParams({
        tenant_id: selectedErrorTenant,
        status: errorStatusFilter,
      });
      const [ovRes, tenRes, docRes, errRes] = await Promise.all([
        fetch(`${API_BASE}/provider/overview`, { headers }),
        fetch(`${API_BASE}/provider/tenants`, { headers }),
        fetch(`${API_BASE}/provider/shared-documents`, { headers }),
        fetch(`${API_BASE}/provider/errors?${errParams.toString()}`, { headers }),
      ]);
      if (!ovRes.ok) {
        const errData = await ovRes.json().catch(() => ({}));
        throw new Error(errData.error || `Erreur HTTP ${ovRes.status}`);
      }
      const [ovData, tenData, docData, errData] = await Promise.all([
        ovRes.json(),
        tenRes.json(),
        docRes.json(),
        errRes.ok ? errRes.json() : Promise.resolve({ errors: [] }),
      ]);
      setOverview(ovData);
      setTenants(tenData.tenants || []);
      setSharedDocs(docData.documents || []);
      setErrorLogs(errData.errors || []);
    } catch (err) {
      setError(err.message || "Impossible de charger la Console Provider");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (providerKey) loadProviderData(providerKey);
  }, [providerKey, selectedErrorTenant, errorStatusFilter]);

  const handleResolveErrorLog = async (item) => {
    try {
      const res = await fetch(`${API_BASE}/provider/errors/${item.id}/resolve`, {
        method: "PATCH",
        headers: { "x-provider-key": providerKey, "Content-Type": "application/json" },
        body: JSON.stringify({ resolved: !item.resolved_at }),
      });
      if (res.ok) await loadProviderData(providerKey);
    } catch (_) {}
  };

  const handleConnect = (e) => {
    e.preventDefault();
    const cleaned = keyInput.trim();
    if (typeof window !== "undefined") {
      if (cleaned) window.localStorage?.setItem(PROVIDER_KEY_STORAGE, cleaned);
      else window.localStorage?.removeItem(PROVIDER_KEY_STORAGE);
    }
    setProviderKey(cleaned);
    if (cleaned) loadProviderData(cleaned);
  };

  const handleCreateSharedDoc = async (e) => {
    e.preventDefault();
    if (!newDocTitle.trim() || !providerKey) return;
    setCreatingDoc(true);
    setError("");
    try {
      const res = await fetch(`${API_BASE}/provider/shared-documents`, {
        method: "POST",
        headers: { "x-provider-key": providerKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          title: newDocTitle.trim(),
          module_code: newDocModule,
          version: newDocVersion.trim() || "1.0",
          content: newDocContent,
          status: "published",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Erreur création document");
      setNewDocTitle("");
      setNewDocContent("");
      await loadProviderData(providerKey);
    } catch (err) {
      setError(err.message);
    } finally {
      setCreatingDoc(false);
    }
  };

  const handleToggleDocStatus = async (doc) => {
    const isActive = doc.status === "published" || doc.status === "active";
    const nextStatus = isActive ? "archived" : "published";
    try {
      const res = await fetch(`${API_BASE}/provider/shared-documents/${doc.id}/status`, {
        method: "PATCH",
        headers: { "x-provider-key": providerKey, "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (res.ok) await loadProviderData(providerKey);
    } catch (_) {}
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 bg-white border border-slate-200 rounded-xl p-5">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
              Opérateur A.C.R. • Données agrégées uniquement
            </div>
            <h1 className="text-xl font-bold text-slate-900">Console Provider — A.C.R. / BOB</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Zéro accès aux prompts, réponses ou identités salariés — Catalogue mutualisé &amp; télémétrie agrégée.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {providerKey && (
              <button
                type="button"
                onClick={() => loadProviderData(providerKey)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium hover:bg-slate-100"
              >
                Actualiser
              </button>
            )}
            <button
              type="button"
              onClick={onExit}
              className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800"
            >
              Retour Admin Client
            </button>
          </div>
        </div>

        <form onSubmit={handleConnect} className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center gap-3">
          <label className="text-xs font-medium text-slate-700">Clé Opérateur (BOB_PROVIDER_KEY) :</label>
          <input
            type="password"
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            placeholder="bob_prov_..."
            className="flex-1 min-w-[240px] px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
          />
          <button
            type="submit"
            className="px-4 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700"
          >
            {loading ? "Connexion..." : "Authentifier"}
          </button>
        </form>

        {error && (
          <div className="bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl p-4">
            {error}
          </div>
        )}

        {overview && (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-xs text-slate-500">Tenants actifs (Socle ON)</div>
                <div className="text-2xl font-bold mt-1">
                  {overview.totals?.shared_base_tenants_count ?? 0} / {overview.totals?.tenants_count ?? 0}
                </div>
                <div className="text-[11px] text-slate-400 mt-1">Latence DB : {overview.db_latency_ms} ms</div>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-xs text-slate-500">Docs socle mutualisé actifs</div>
                <div className="text-2xl font-bold mt-1">{overview.totals?.active_shared_docs_count ?? 0}</div>
                <div className="text-[11px] text-slate-400 mt-1">is_shared_base = true</div>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-xs text-slate-500">Requêtes agrégées</div>
                <div className="text-2xl font-bold mt-1">{overview.totals?.total_queries_count ?? 0}</div>
                <div className="text-[11px] text-slate-400 mt-1">
                  Sans réponse : {overview.totals?.unanswered_queries_count ?? 0} • Escalades : {overview.totals?.escalated_queries_count ?? 0}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-xs text-slate-500">Verrou RLS PostgreSQL</div>
                <div className="text-sm font-semibold text-emerald-700 mt-1">
                  {(overview.rls || []).every((r) => r.relrowsecurity && r.relforcerowsecurity) ? "FORCE RLS ACTIF" : "À VÉRIFIER"}
                </div>
                <div className="text-[11px] text-slate-400 mt-1">
                  {(overview.rls || []).map((r) => `${r.relname}:${r.relforcerowsecurity ? "FORCE" : "OFF"}`).join(" • ")}
                </div>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">Statistiques agrégées par tenant</h2>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-3">Organisation</th>
                      <th className="py-2 px-3">Offre</th>
                      <th className="py-2 px-3">Auth</th>
                      <th className="py-2 px-3">Socle commun</th>
                      <th className="py-2 px-3">Comptes actifs</th>
                      <th className="py-2 px-3">Docs privés</th>
                      <th className="py-2 px-3">Requêtes</th>
                      <th className="py-2 px-3">Escalades</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tenants.map((t) => (
                      <tr key={t.id} className="border-b border-slate-100">
                        <td className="py-2.5 pr-3 font-medium">{t.name}</td>
                        <td className="py-2.5 px-3">{t.plan_tier}</td>
                        <td className="py-2.5 px-3">{t.auth_mode}</td>
                        <td className="py-2.5 px-3">{t.use_shared_base ? "Activé" : "Désactivé"}</td>
                        <td className="py-2.5 px-3">{t.active_users_count}</td>
                        <td className="py-2.5 px-3">{t.private_active_docs_count}</td>
                        <td className="py-2.5 px-3">{t.queries_count}</td>
                        <td className="py-2.5 px-3">{t.escalated_count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>


            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Journal d'erreurs par tenant (Maintenance)</h2>
                  <p className="text-xs text-slate-500">
                    Incidents techniques isolés par organisation (zéro PII salarié, zéro contenu de prompt).
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <select
                    value={selectedErrorTenant}
                    onChange={(e) => setSelectedErrorTenant(e.target.value)}
                    className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="all">Tous les tenants</option>
                    {tenants.map((t) => (
                      <option key={t.id} value={t.id}>{t.name}</option>
                    ))}
                  </select>
                  <select
                    value={errorStatusFilter}
                    onChange={(e) => setErrorStatusFilter(e.target.value)}
                    className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="open">Incidents ouverts</option>
                    <option value="resolved">Acquittés</option>
                    <option value="all">Tout l'historique</option>
                  </select>
                </div>
              </div>

              {errorLogs.length === 0 ? (
                <div className="text-xs text-slate-500 py-4 text-center border border-dashed border-slate-200 rounded-lg">
                  Aucun incident technique sur ce filtre.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-2 pr-3">Dernière vue</th>
                        <th className="py-2 px-3">Organisation</th>
                        <th className="py-2 px-3">Catégorie</th>
                        <th className="py-2 px-3">Code / HTTP</th>
                        <th className="py-2 px-3">Diagnostic &amp; Remédiation</th>
                        <th className="py-2 pl-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {errorLogs.map((item) => (
                        <tr key={item.id} className="border-b border-slate-100">
                          <td className="py-2 pr-3 whitespace-nowrap text-slate-500">
                            <div>{new Date(item.last_seen_at || item.created_at).toLocaleString("fr-FR")}</div>
                            {(item.occurrences_count || 1) > 1 && (
                              <span className="inline-block mt-0.5 px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 font-semibold text-[10px]">
                                x{item.occurrences_count} occurrences
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 font-medium">{item.tenant_name}</td>
                          <td className="py-2 px-3">
                            <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 font-mono text-[11px]">
                              {item.category}
                            </span>
                          </td>
                          <td className="py-2 px-3 font-mono text-[11px] text-slate-600">
                            <div>{item.error_code || "ERR"} {item.http_status ? `(${item.http_status})` : ""}</div>
                            {item.endpoint && <div className="text-[10px] text-slate-400">{item.endpoint}</div>}
                          </td>
                          <td className="py-2 px-3 text-slate-700">
                            <div>{item.summary}</div>
                            {item.recommended_action && (
                              <div className="text-[11px] text-indigo-700 mt-0.5">
                                Action : {item.recommended_action}
                              </div>
                            )}
                          </td>
                          <td className="py-2 pl-3 text-right">
                            <button
                              type="button"
                              onClick={() => handleResolveErrorLog(item)}
                              className="px-2.5 py-1 rounded border border-slate-300 text-[11px] font-medium hover:bg-slate-100"
                            >
                              {item.resolved_at ? "Rouvrir" : "Acquitter"}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="grid md:grid-cols-2 gap-6">
              <form onSubmit={handleCreateSharedDoc} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <h2 className="text-sm font-semibold text-slate-900">Publier un document au socle mutualisé</h2>
                <input
                  type="text"
                  value={newDocTitle}
                  onChange={(e) => setNewDocTitle(e.target.value)}
                  placeholder="Ex. Socle Code du travail — Règlement intérieur (réf. 2026)"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
                <div className="grid grid-cols-2 gap-3">
                  <select
                    value={newDocModule}
                    onChange={(e) => setNewDocModule(e.target.value)}
                    className="px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  >
                    <option value="socle_ri">socle_ri</option>
                    <option value="rgpd">rgpd</option>
                    <option value="cyber">cyber</option>
                    <option value="sapin_ii">sapin_ii</option>
                    <option value="lcb_ft">lcb_ft</option>
                  </select>
                  <input
                    type="text"
                    value={newDocVersion}
                    onChange={(e) => setNewDocVersion(e.target.value)}
                    placeholder="Version (ex. 1.0)"
                    className="px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <textarea
                  rows={3}
                  value={newDocContent}
                  onChange={(e) => setNewDocContent(e.target.value)}
                  placeholder="Texte ou référence du texte réglementaire pour calcul d'empreinte SHA-256..."
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
                <button
                  type="submit"
                  disabled={creatingDoc}
                  className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 disabled:opacity-50"
                >
                  {creatingDoc ? "Publication..." : "Publier dans le socle mutualisé"}
                </button>
              </form>

              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <h2 className="text-sm font-semibold text-slate-900">Catalogue mutualisé ({sharedDocs.length})</h2>
                <div className="space-y-2 max-h-80 overflow-y-auto">
                  {sharedDocs.map((doc) => (
                    <div key={doc.id} className="border border-slate-200 rounded-lg p-3 flex items-start justify-between gap-3 text-xs">
                      <div className="space-y-1">
                        <div className="font-semibold text-slate-900">{doc.title}</div>
                        <div className="text-slate-500">
                          Module : <span className="font-mono">{doc.module_code}</span> • v{doc.version} • Segments RAG : <b>{doc.chunks_count ?? 0}</b> • Statut : <b>{doc.status}</b>
                        </div>
                        <div className="text-[11px] font-mono text-slate-400 break-all">
                          SHA-256 : {doc.sha256_hash}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleToggleDocStatus(doc)}
                        className="px-2.5 py-1 rounded border border-slate-300 text-[11px] font-medium hover:bg-slate-100 shrink-0"
                      >
                        {(doc.status === "published" || doc.status === "active") ? "Archiver" : "Publier"}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </>
        )}
        <div className="max-w-6xl mx-auto px-6 pb-6 flex justify-end">
          <button
            type="button"
            onClick={() => setProviderMode(true)}
            className="text-xs text-slate-500 hover:text-indigo-600 underline"
          >
            Ouvrir Console Provider (Opérateur A.C.R.)
          </button>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const referentToken = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("referent_token") : null;
const isReferentRoute = typeof window !== "undefined" && window.location.pathname.startsWith("/referent-console");
const [manualReferentToken, setManualReferentToken] = useState(() =>
typeof window !== "undefined" ? window.localStorage?.getItem("bob_referent_token") || "" : ""
);
const [referentTokenDraft, setReferentTokenDraft] = useState("");
  const [providerMode, setProviderMode] = useState(() =>
    typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("provider") === "1" : false
  );
  if (referentToken || isReferentRoute) {
const activeRefToken = referentToken || manualReferentToken;
if (!activeRefToken) {
  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-sm p-6 space-y-4">
        <div className="flex items-center gap-2 text-indigo-700 font-semibold">
          <ShieldCheck className="w-5 h-5" />
          <span>Espace Référent Conformité — A.C.R.</span>
        </div>
        <p className="text-sm text-slate-600">
          Saisissez votre jeton d&apos;accès Référent (ou ouvrez le lien transmis par votre administrateur) pour accéder à votre périmètre.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = referentTokenDraft.trim();
            if (!trimmed) return;
            window.localStorage?.setItem("bob_referent_token", trimmed);
            setManualReferentToken(trimmed);
          }}
          className="space-y-3"
        >
          <input
            type="password"
            value={referentTokenDraft}
            onChange={(e) => setReferentTokenDraft(e.target.value)}
            placeholder="Jeton Référent (referent_token)"
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          <button
            type="submit"
            className="w-full py-2 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium rounded-lg"
          >
            Ouvrir l&apos;espace Référent
          </button>
        </form>
        <div className="pt-2 border-t border-slate-100 flex justify-between text-xs text-slate-500">
          <a href="/admin-console/" className="hover:text-indigo-600 underline">Console Admin</a>
          <a href="/provider-console" className="hover:text-indigo-600 underline">Console Provider</a>
        </div>
      </div>
    </div>
  );
}
return <DedicatedReferentPortal token={activeRefToken} apiBase={API_BASE} />;
}
  if (providerMode) return <ProviderConsoleView onExit={() => setProviderMode(false)} />;
  const [tab, setTab] = useState('referent');
  const [useSharedBase, setUseSharedBase] = useState(true);
  const [authMode, setAuthMode] = useState('local_email');
  const [customDomains, setCustomDomains] = useState([]);
  const domainCatalog = buildDomainCatalog(customDomains);
  const [ssoProvider, setSsoProvider] = useState('microsoft_entra');
  const [ssoIssuerUrl, setSsoIssuerUrl] = useState('');
  const [ssoClientId, setSsoClientId] = useState('');
  const [ssoClientSecret, setSsoClientSecret] = useState('');
  const [hasClientSecret, setHasClientSecret] = useState(false);
  const [allowedDomainsInput, setAllowedDomainsInput] = useState('atelier-sud.fr');
  const [ssoSaving, setSsoSaving] = useState(false);
  const [ssoSaveFeedback, setSsoSaveFeedback] = useState('');

  const loadTenantSsoConfig = async () => {
    try {
      const res = await fetch(`${API_ORIGIN}/auth/tenant-config`, { headers: getAuthHeaders() });
      if (!res.ok) return;
      const data = await res.json();
      if (data.tenant) {
        setAuthMode(data.tenant.auth_mode || 'local_email');
        setSsoProvider(data.tenant.sso_provider || 'microsoft_entra');
        setSsoIssuerUrl(data.tenant.sso_issuer_url || '');
        setSsoClientId(data.tenant.sso_client_id || '');
        setHasClientSecret(Boolean(data.tenant.has_client_secret));
        setAllowedDomainsInput(Array.isArray(data.tenant.allowed_email_domains) ? data.tenant.allowed_email_domains.join(', ') : '');
        if (typeof data.tenant.use_shared_base === "boolean") setUseSharedBase(data.tenant.use_shared_base);
      }
    } catch (_) {}
  };

  const handleSaveTenantSsoConfig = async (e) => {
    e.preventDefault();
    setSsoSaving(true);
    setSsoSaveFeedback('');
    try {
      const res = await fetch(`${API_ORIGIN}/auth/tenant-config`, {
        method: 'PUT',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          auth_mode: authMode,
          sso_provider: ssoProvider,
          sso_issuer_url: ssoIssuerUrl,
          sso_client_id: ssoClientId,
          sso_client_secret: ssoClientSecret,
          allowed_email_domains: allowedDomainsInput,
          use_shared_base: useSharedBase,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erreur sauvegarde');
      setHasClientSecret(Boolean(data.tenant?.has_client_secret));
      setSsoClientSecret('');
      setSsoSaveFeedback('Configuration enregistrée avec succès.');
    } catch (err) {
      setSsoSaveFeedback(`Erreur : ${err.message}`);
    } finally {
      setSsoSaving(false);
    }
  };
  const [exported, setExported] = useState(false);
  const [sessionUser, setSessionUser] = useState(() => getStoredSessionUser());
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authDiscovery, setAuthDiscovery] = useState(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authFeedback, setAuthFeedback] = useState("");

  const [overview, setOverview] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [acknowledgments, setAcknowledgments] = useState([]);
  const [escalations, setEscalations] = useState([]);
  const [pushResponses, setPushResponses] = useState([]);
  const [replyDrafts, setReplyDrafts] = useState({});
  const [replySaving, setReplySaving] = useState({});
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [adminKeyInput, setAdminKeyInput] = useState(() =>
    (typeof window !== 'undefined' && window.localStorage?.getItem('bob_admin_key')) ||
    import.meta.env.VITE_BOB_ADMIN_KEY ||
    ''
  );

  const [title, setTitle] = useState('');
  const [moduleCode, setModuleCode] = useState('socle_ri');
  const [version, setVersion] = useState('1.0');
  const [requiresAck, setRequiresAck] = useState(true);
  const [microQuestionEnabled, setMicroQuestionEnabled] = useState(false);
  const [microQuestionPrompt, setMicroQuestionPrompt] = useState('');
  const [microQuestionOptions, setMicroQuestionOptions] = useState(['', '', '']);
  const [microQuestionCorrectIndex, setMicroQuestionCorrectIndex] = useState(0);
  const [content, setContent] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const gov = useReferentGovernance({ documents, acknowledgments, escalations, apiBase: API_BASE, getAuthHeaders, customDomains });

  const fetchAll = async () => {
    setLoading(true);
    setErrorMsg('');
    const headers = getAuthHeaders();
    try {
      const [ovRes, docRes, ackRes, escRes, pushRespRes] = await Promise.all([
        fetch(`${API_BASE}/admin/overview`, { headers }),
        fetch(`${API_BASE}/documents`, { headers }),
        fetch(`${API_BASE}/acknowledgments`, { headers }),
        fetch(`${API_BASE}/admin/escalations`, { headers }),
        fetch(`${API_BASE}/admin/pushes/responses`, { headers }),
      ]);

      if (!ovRes.ok || !docRes.ok || !ackRes.ok || !escRes.ok) {
        throw new Error(`HTTP ${ovRes.status}/${docRes.status}/${ackRes.status}/${escRes.status}`);
      }

      const [ovData, docData, ackData, escData] = await Promise.all([
        ovRes.json(),
        docRes.json(),
        ackRes.json(),
        escRes.json(),
      ]);

      setOverview(ovData.overview || null);
      setDocuments(docData.documents || []);
      setAcknowledgments(ackData.acknowledgments || []);
      setEscalations(escData.escalations || []);
      if (pushRespRes && pushRespRes.ok) {
        const prData = await pushRespRes.json();
        setPushResponses(Array.isArray(prData.responses) ? prData.responses : []);
      }
    } catch (err) {
      setErrorMsg(`Synchronisation API : ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  const hydrateFromToken = async (token) => {
    if (!token) return null;
    try {
      const res = await fetch(`${API_ORIGIN}/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (data.tenant?.authMode) setAuthMode(data.tenant.authMode);
      if (Array.isArray(data.customDomains)) setCustomDomains(data.customDomains);
      if (data.user) {
        setSessionUser(data.user);
        setStoredSessionUser(data.user);
      }
      return data;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    if (typeof window !== "undefined") {
      const hash = window.location.hash || "";
      const match = hash.match(/bob_token=([^&]+)/);
      if (match) {
        const tok = decodeURIComponent(match[1]);
        setSessionToken(tok);
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
        hydrateFromToken(tok).then(() => fetchAll());
        return;
      }
    }
    if (getSessionToken()) {
      hydrateFromToken(getSessionToken());
    }
    fetchAll();
    loadTenantSsoConfig();
  }, []);

  const handleDiscoverAuth = async (e) => {
    e.preventDefault();
    setAuthFeedback("");
    setAuthBusy(true);
    try {
      const redirectUri = typeof window !== "undefined" ? window.location.origin + window.location.pathname : undefined;
      const res = await fetch(`${API_ORIGIN}/auth/discover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: authEmail.trim().toLowerCase(), redirectUri }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Organisation introuvable");
      setAuthDiscovery(data);
    } catch (err) {
      setAuthFeedback(err.message);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLocalPasswordLogin = async (e) => {
    e.preventDefault();
    setAuthFeedback("");
    setAuthBusy(true);
    try {
      const res = await fetch(`${API_ORIGIN}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: authEmail.trim().toLowerCase(), password: authPassword }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Identifiants invalides");
      setSessionToken(data.token);
      setSessionUser(data.user);
      setStoredSessionUser(data.user);
      setAuthPassword("");
      setAuthModalOpen(false);
      await fetchAll();
    } catch (err) {
      setAuthFeedback(err.message);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSessionLogout = async () => {
    const tok = getSessionToken();
    if (tok) {
      await fetch(`${API_ORIGIN}/auth/logout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tok}` },
      }).catch(() => {});
    }
    setSessionToken("");
    setSessionUser(null);
    setStoredSessionUser(null);
    setAuthDiscovery(null);
    await fetchAll();
  };

  const handlePublish = async (e) => {
    e.preventDefault();
    if (!title.trim() || !content.trim() || submitting || !gov.roleMeta.canWrite) return;
    setSubmitting(true);
    setErrorMsg('');
    try {
      const res = await fetch(`${API_BASE}/documents`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders(),
        },
        body: JSON.stringify({
          title,
          module_code: moduleCode,
          version,
          requires_acknowledgment: requiresAck,
          micro_question: microQuestionEnabled
            ? {
                enabled: true,
                question: microQuestionPrompt.trim(),
                options: microQuestionOptions.map((o) => o.trim()),
                correct_index: Number(microQuestionCorrectIndex),
              }
            : { enabled: false, question: '', options: ['', '', ''], correct_index: 0 },
          content,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setTitle('');
      setContent('');
      setMicroQuestionEnabled(false);
      setMicroQuestionPrompt('');
      setMicroQuestionOptions(['', '', '']);
      setMicroQuestionCorrectIndex(0);
      await fetchAll();
    } catch (err) {
      setErrorMsg(`Erreur lors de l'ingestion : ${err.message}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReplyEscalation = async (queryId) => {
    const answerText = (replyDrafts[queryId] || '').trim();
    if (!answerText || replySaving[queryId] || !gov.roleMeta.canWrite) return;
    setReplySaving((prev) => ({ ...prev, [queryId]: true }));
    try {
      const res = await fetch(`${API_BASE}/admin/escalations/${queryId}/reply`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ answer: answerText, answeredBy: gov.activeReferent?.name }),
      });
      const data = await res.json();
      if (res.ok && data.escalation) {
        const targetEsc = escalations.find((item) => item.id === queryId);
        setEscalations((prev) =>
          prev.map((item) => (item.id === queryId ? { ...item, ...data.escalation } : item))
        );
        setReplyDrafts((prev) => ({ ...prev, [queryId]: '' }));
        if (gov.publishToKnowledgeBase[queryId] && targetEsc) {
          await fetch(`${API_BASE}/documents`, {
            method: 'POST',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              title: `Réponse référent — ${(targetEsc.question_topic || 'Conformité').slice(0, 80)}`,
              module_code: targetEsc.module_code || 'socle_ri',
              version: '1.0',
              requires_acknowledgment: false,
              content: `Question : ${targetEsc.question_topic || ''}\n\nRéponse officielle (${gov.activeReferent.name}) : ${answerText}`,
            }),
          }).catch(() => {});
          await fetchAll();
        }
      }
    } finally {
      setReplySaving((prev) => ({ ...prev, [queryId]: false }));
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'proof_type',
      'id',
      'acknowledged_at',
      'user_email',
      'full_name',
      'department',
      'document_id',
      'document_title',
      'document_version',
      'module_code',
      'sha256_hash',
    ];
    const escapeCsv = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';

    const docRows = (acknowledgments || []).map((a) => ({
      proof_type: 'document_acknowledgment',
      id: a.id,
      acknowledged_at: a.acknowledged_at,
      user_email: a.user_email ?? '',
      full_name: a.full_name ?? '',
      department: a.department ?? '',
      document_id: a.document_id ?? '',
      document_title: a.document_title ?? '',
      document_version: a.document_version ?? '',
      module_code: a.module_code ?? '',
      sha256_hash: a.sha256_hash ?? '',
    }));

    const refRows = (escalations || [])
      .filter((e) => e.referent_acknowledged_at)
      .map((e) => ({
        proof_type: 'referent_answer_acknowledgment',
        id: e.id,
        acknowledged_at: e.referent_acknowledged_at,
        user_email: '',
        full_name: e.answered_by_role || 'Référent Conformité',
        department: '',
        document_id: '',
        document_title: e.question_topic ? `Question : ${e.question_topic}` : '',
        document_version: '',
        module_code: e.module_code ?? '',
        sha256_hash: e.referent_answer_sha256 ?? '',
      }));

    const allRows = [...docRows, ...refRows];
    const csvLines = allRows.map((row) => headers.map((h) => escapeCsv(row[h])).join(','));
    const csv = '\uFEFF' + [headers.join(','), ...csvLines].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `bob-acr-emargements-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleExportPdf = () => {
    const win = window.open('', '_blank', 'width=1150,height=780');
    if (!win) {
      setErrorMsg('Fenêtre pop-up bloquée : autorisez les pop-ups pour générer le PDF.');
      return;
    }

    const escapeHtml = (v) =>
      String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const formatDate = (iso) => {
      if (!iso) return '';
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('fr-FR');
    };

    const dateStr = new Date().toLocaleString('fr-FR');

    const docRows = (documents || [])
      .map(
        (d) =>
          `<tr>
        <td class="col-mod">${escapeHtml(d.module_code || '')}</td>
        <td class="col-title">${escapeHtml(d.title || '')}</td>
        <td class="col-ver">${escapeHtml(d.version || '')}</td>
        <td class="col-hash"><code>${escapeHtml(d.sha256_hash || '')}</code></td>
      </tr>`
      )
      .join('');

    const docAckRows = (acknowledgments || []).map((a) => ({
      type: 'Document',
      subject: a.document_title || '',
      ackAt: formatDate(a.acknowledged_at),
      actor: a.user_email || a.full_name || 'Salarié',
      hash: a.sha256_hash || '',
    }));

    const refAckRows = (escalations || [])
      .filter((e) => e.referent_acknowledged_at)
      .map((e) => ({
        type: 'Question escaladée',
        subject: e.question_topic || 'Réponse référent',
        ackAt: formatDate(e.referent_acknowledged_at),
        actor: e.answered_by_role || 'Référent Conformité',
        hash: e.referent_answer_sha256 || '',
      }));

    const allAckRows = [...refAckRows, ...docAckRows];
    const ackRows = allAckRows
      .map(
        (r) =>
          `<tr>
        <td class="col-type"><span class="tag ${r.type === 'Question escaladée' ? 'tag-q' : 'tag-d'}">${escapeHtml(r.type)}</span></td>
        <td class="col-subject">${escapeHtml(r.subject)}</td>
        <td class="col-ack"><span class="badge-ok">ÉMARGÉ</span><div class="ack-time">${escapeHtml(r.ackAt)}</div></td>
        <td class="col-actor">${escapeHtml(r.actor)}</td>
        <td class="col-hash"><code>${escapeHtml(r.hash)}</code></td>
      </tr>`
      )
      .join('');

    win.document.write(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Preuve Art. R. 1321-1 — BOB</title>
    <style>
      @page { size: A4 landscape; margin: 12mm; }
      * { box-sizing: border-box; }
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 6px; color: #0f172a; margin: 0; }
      h1 { font-size: 17px; margin: 0 0 4px 0; }
      p.meta { font-size: 11.5px; color: #475569; margin: 0 0 14px 0; }
      h2 { font-size: 13.5px; margin: 16px 0 7px 0; color: #1e293b; page-break-after: avoid; }
      table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 10px; }
      th, td { border: 1px solid #cbd5e1; padding: 6px 7px; text-align: left; vertical-align: top; }
      th { background: #f1f5f9; font-weight: 600; color: #0f172a; }
      tr { break-inside: avoid; page-break-inside: avoid; }
      .col-mod { width: 10%; word-break: break-word; }
      .col-title { width: 42%; word-break: break-word; }
      .col-ver { width: 8%; }
      .col-type { width: 12%; }
      .col-subject { width: 28%; word-break: break-word; font-weight: 500; }
      .col-ack { width: 15%; }
      .col-actor { width: 17%; word-break: break-word; }
      .col-hash { width: 28%; }
      .badge-ok { display: inline-block; background: #dcfce7; color: #166534; border: 1px solid #86efac; font-weight: 700; font-size: 8.5px; padding: 1px 5px; border-radius: 4px; margin-bottom: 3px; }
      .ack-time { font-size: 9.5px; color: #334155; font-variant-numeric: tabular-nums; }
      .tag { display: inline-block; font-size: 8.5px; font-weight: 600; padding: 2px 5px; border-radius: 4px; }
      .tag-q { background: #e0e7ff; color: #3730a3; }
      .tag-d { background: #f1f5f9; color: #334155; }
      code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 8.5px; line-height: 1.3; display: block; word-break: break-all; overflow-wrap: anywhere; color: #1e293b; }
    </style></head><body>
      <h1>Dossier de preuve réglementaire — Code du travail Art. R. 1321-1</h1>
      <p class="meta">Atelier Métal &amp; Industrie du Sud SAS • Généré le ${escapeHtml(dateStr)}</p>
      <h2>Registre des émargements &amp; questions escaladées (${allAckRows.length})</h2>
      <table>
        <thead>
          <tr>
            <th class="col-type">Type</th>
            <th class="col-subject">Question / Document</th>
            <th class="col-ack">Émargement horodaté</th>
            <th class="col-actor">Signataire / Rôle</th>
            <th class="col-hash">Preuve SHA-256</th>
          </tr>
        </thead>
        <tbody>${ackRows}</tbody>
      </table>
      <h2>Documents &amp; empreintes SHA-256 (${(documents || []).length})</h2>
      <table>
        <thead><tr><th class="col-mod">Module</th><th class="col-title">Titre</th><th class="col-ver">Version</th><th class="col-hash">SHA-256</th></tr></thead>
        <tbody>${docRows}</tbody>
      </table>
      <script>window.onload=()=>setTimeout(()=>window.print(),250);</script>
    </body></html>`);
    win.document.close();
  };

  const handleExportProof = () => {
    const payload = {
      exported_at: new Date().toISOString(),
      legal_reference: 'Code du travail — Art. R. 1321-1 (Opposabilité & traçabilité)',
      tenant: 'Atelier Métal & Industrie du Sud SAS',
      tenant_id: DEMO_TENANT_ID,
      overview,
      documents: documents.map((d) => ({
        id: d.id,
        module_code: d.module_code,
        title: d.title,
        version: d.version,
        status: d.status,
        sha256_hash: d.sha256_hash,
        published_at: d.published_at,
      })),
      acknowledgments,
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bob-acr-dossier-preuve-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    setExported(true);
    setTimeout(() => setExported(false), 3500);
  };

  return (
    <>
      <div className="bg-slate-900 text-slate-100 px-4 py-2 text-xs flex flex-wrap items-center justify-between gap-2 border-b border-slate-800">
        <span className="font-medium text-slate-300">Clé Admin API (session) :</span>
        <div className="flex items-center gap-2 flex-1 max-w-xl">
          <input
            type="password"
            value={adminKeyInput}
            onChange={(e) => setAdminKeyInput(e.target.value)}
            placeholder="bob_admin_..."
            className="w-full rounded bg-slate-800 border border-slate-700 px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-sky-400"
          />
          <button
            type="button"
            onClick={() => {
              if (typeof window !== 'undefined') {
                window.localStorage?.setItem('bob_admin_key', adminKeyInput.trim());
              }
              fetchAll();
              gov.loadReferents();
            }}
            className="rounded bg-sky-600 hover:bg-sky-500 px-3 py-1 font-medium text-white shrink-0"
          >
            Appliquer
          </button>
          <button
            type="button"
            onClick={() => {
              setAdminKeyInput('');
              if (typeof window !== 'undefined') {
                window.localStorage?.removeItem('bob_admin_key');
              }
              fetchAll();
            }}
            className="rounded bg-slate-700 hover:bg-slate-600 px-2.5 py-1 text-slate-200 shrink-0"
          >
            Effacer
          </button>
          <button
            type="button"
            onClick={() => setAuthModalOpen((v) => !v)}
            className="rounded bg-emerald-600 hover:bg-emerald-500 px-3 py-1 font-medium text-white shrink-0"
          >
            {sessionUser ? `${sessionUser.email} (${sessionUser.role})` : "Connexion SSO / Email"}
          </button>
          {sessionUser && (
            <button
              type="button"
              onClick={handleSessionLogout}
              className="rounded bg-rose-700 hover:bg-rose-600 px-2.5 py-1 font-medium text-white shrink-0"
            >
              Déconnexion
            </button>
          )}
        </div>
      </div>

      {authModalOpen && (
        <div className="bg-slate-800 text-slate-100 px-6 py-4 border-b border-slate-700 text-xs">
          <div className="max-w-3xl mx-auto space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-sm text-white">Connexion utilisateur (SSO OIDC ou Email / Mot de passe)</span>
              <button type="button" onClick={() => setAuthModalOpen(false)} className="text-slate-400 hover:text-white">Fermer</button>
            </div>
            <form onSubmit={handleDiscoverAuth} className="flex flex-wrap gap-2 items-center">
              <input
                type="email"
                required
                value={authEmail}
                onChange={(e) => { setAuthEmail(e.target.value); setAuthDiscovery(null); }}
                placeholder="prenom.nom@organisation.fr"
                className="flex-1 min-w-[220px] rounded bg-slate-900 border border-slate-600 px-3 py-1.5 text-white"
              />
              <button type="submit" disabled={authBusy} className="rounded bg-sky-600 hover:bg-sky-500 px-3.5 py-1.5 font-medium text-white">
                {authBusy ? "Détection..." : "Détecter mode"}
              </button>
            </form>
            {authDiscovery?.mode === "sso" && (
              <div className="flex flex-wrap items-center justify-between gap-2 bg-indigo-950/60 border border-indigo-700/60 rounded-lg p-3">
                <span>Mode <strong>SSO ({authDiscovery.ssoProvider})</strong> détecté pour <strong>{authDiscovery.tenantName}</strong>.</span>
                <a href={authDiscovery.loginUrl} className="rounded bg-indigo-600 hover:bg-indigo-500 px-3.5 py-1.5 font-semibold text-white no-underline">
                  Continuer avec le SSO
                </a>
              </div>
            )}
            {authDiscovery?.mode === "local_email" && (
              <form onSubmit={handleLocalPasswordLogin} className="flex flex-wrap gap-2 items-center bg-slate-900/70 border border-slate-700 rounded-lg p-3">
                <span className="w-full text-slate-300">Mode <strong>Sans SSO (connexion locale)</strong> actif pour <strong>{authDiscovery.tenantName}</strong> :</span>
                <input
                  type="password"
                  required
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  placeholder="Mot de passe"
                  className="flex-1 min-w-[200px] rounded bg-slate-950 border border-slate-600 px-3 py-1.5 text-white"
                />
                <button type="submit" disabled={authBusy} className="rounded bg-emerald-600 hover:bg-emerald-500 px-3.5 py-1.5 font-medium text-white">
                  {authBusy ? "Connexion..." : "Se connecter"}
                </button>
              </form>
            )}
            {authFeedback && <p className="text-rose-300">{authFeedback}</p>}
          </div>
        </div>
      )}
      <div className="min-h-screen flex flex-col bg-slate-50">
        <header className="bg-slate-900 text-white px-6 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <ShieldCheck className="w-6 h-6 text-indigo-400" />
            <div>
              <h1 className="font-semibold text-base">BOB — Gouvernance &amp; Conformité</h1>
              <p className="text-xs text-slate-400">Atelier Métal &amp; Industrie du Sud SAS • Scalingo osc-fr1</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={fetchAll}
              className="bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium px-3 py-2 rounded-lg flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Synchroniser
            </button>
            <button
              type="button"
              onClick={() => {
                try {
                  handleExportProof();
                  handleExportCsv();
                  setExported(true);
                } catch (e) {
                  setErrorMsg(`Erreur export : ${e.message}`);
                }
              }}
              className="bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium px-3.5 py-2 rounded-lg flex items-center gap-2"
            >
              <Download className="w-4 h-4" />
              Export preuve (Art. R. 1321-1)
            </button>
            <button
              type="button"
              onClick={() => {
                try {
                  handleExportPdf();
                } catch (e) {
                  setErrorMsg(`Erreur PDF : ${e.message}`);
                }
              }}
              className="bg-slate-800 hover:bg-slate-700 text-white text-xs font-medium px-3 py-2 rounded-lg flex items-center gap-1.5 border border-slate-700"
            >
              Export PDF
            </button>
          </div>
        </header>

        <ScopeToolbar gov={gov} />

        {exported && (
          <div className="bg-emerald-600 text-white text-xs py-2 px-6 flex items-center justify-center gap-2">
            <CheckCircle2 className="w-4 h-4" />
            Dossier de preuve téléchargé ({documents.length} documents SHA-256 et {acknowledgments.length} émargements).
          </div>
        )}

        {errorMsg && (
          <div className="bg-amber-50 border-b border-amber-200 text-amber-900 text-xs py-2 px-6 text-center">
            {errorMsg}
          </div>
        )}

        {overview && (
          <section className="bg-white border-b border-slate-200 px-6 py-3">
            <div className="max-w-5xl mx-auto grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div className="bg-slate-50 rounded-lg p-3 border border-slate-100">
                <div className="text-slate-500 flex items-center gap-1">
                  <FileText className="w-3.5 h-3.5 text-indigo-600" /> Documents / Chunks
                </div>
                <div className="text-base font-semibold text-slate-900 mt-1">
                  {overview.total_documents} docs • {overview.total_chunks} chunks
                </div>
              </div>
              <div className="bg-slate-50 rounded-lg p-3 border border-slate-100">
                <div className="text-slate-500 flex items-center gap-1">
                  <BarChart3 className="w-3.5 h-3.5 text-indigo-600" /> Requêtes / Confiance moy.
                </div>
                <div className="text-base font-semibold text-slate-900 mt-1">
                  {overview.total_queries} req. • {overview.avg_confidence ?? '—'}
                </div>
              </div>
              <div className="bg-slate-50 rounded-lg p-3 border border-slate-100">
                <div className="text-slate-500 flex items-center gap-1">
                  <FileCheck2 className="w-3.5 h-3.5 text-emerald-600" /> Émargements SHA-256
                </div>
                <div className="text-base font-semibold text-emerald-700 mt-1">
                  {overview.total_acknowledgments} signatures
                </div>
              </div>
              <div className="bg-slate-50 rounded-lg p-3 border border-slate-100">
                <div className="text-slate-500 flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-500" /> Escalades référents
                </div>
                <div className="text-base font-semibold text-amber-700 mt-1">
                  {overview.escalated_queries} alertes
                </div>
              </div>
            </div>
          </section>
        )}

        <PerimeterKpiGrid gov={gov} />

        <nav className="bg-white border-b border-slate-200 px-6 flex flex-wrap gap-6 text-sm">
          <button
            type="button"
            onClick={() => setTab('referent')}
            className={`py-3 border-b-2 flex items-center gap-2 ${
              tab === 'referent'
                ? 'border-indigo-600 text-indigo-600 font-medium'
                : 'border-transparent text-slate-600'
            }`}
          >
            <Users className="w-4 h-4 text-indigo-600" />
            Espace Référent ({gov.filteredEscalations.filter((e) => !e.referent_answer).length} en attente)
          </button>
          <button
            type="button"
            onClick={() => setTab('documents')}
            className={`py-3 border-b-2 flex items-center gap-2 ${
              tab === 'documents'
                ? 'border-indigo-600 text-indigo-600 font-medium'
                : 'border-transparent text-slate-600'
            }`}
          >
            <FileText className="w-4 h-4" /> Documents ({gov.filteredDocuments.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('acknowledgments')}
            className={`py-3 border-b-2 flex items-center gap-2 ${
              tab === 'acknowledgments'
                ? 'border-indigo-600 text-indigo-600 font-medium'
                : 'border-transparent text-slate-600'
            }`}
          >
            <FileCheck2 className="w-4 h-4 text-emerald-600" /> Émargements ({gov.filteredAcknowledgments.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('friction')}
            className={`py-3 border-b-2 flex items-center gap-2 ${
              tab === 'friction'
                ? 'border-indigo-600 text-indigo-600 font-medium'
                : 'border-transparent text-slate-600'
            }`}
          >
            <AlertTriangle className="w-4 h-4 text-amber-500" /> Zones de friction ({gov.filteredEscalations.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('settings')}
            className={`py-3 border-b-2 flex items-center gap-2 ${
              tab === 'settings'
                ? 'border-indigo-600 text-indigo-600 font-medium'
                : 'border-transparent text-slate-600'
            }`}
          >
            <Settings className="w-4 h-4" /> SSO &amp; Socle commun
          </button>
        </nav>

        <main className="max-w-5xl w-full mx-auto p-6 flex-1 space-y-6">
          {tab === 'referent' && (
            <ReferentTabContent
              gov={gov}
              replyDrafts={replyDrafts}
              setReplyDrafts={setReplyDrafts}
              replySaving={replySaving}
              handleReplyEscalation={handleReplyEscalation}
            />
          )}

          {tab === 'documents' && (
            <>
              {gov.roleMeta.canWrite && (
                <form
                  onSubmit={handlePublish}
                  className="bg-white rounded-xl border border-slate-200 p-5 space-y-4 shadow-sm"
                >
                  <h2 className="font-semibold text-sm flex items-center gap-2">
                    <PlusCircle className="w-4 h-4 text-indigo-600" />
                    Publier et vectoriser un nouveau document (SHA-256 + Mistral)
                  </h2>

                  <div className="grid md:grid-cols-3 gap-3">
                    <input
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="Titre (ex: Charte Sécurité Atelier)"
                      className="border border-slate-200 rounded-lg px-3 py-2 text-sm"
                      required
                    />
                    <select
                      value={moduleCode}
                      onChange={(e) => setModuleCode(e.target.value)}
                      className="border border-slate-200 rounded-lg px-3 py-2 text-sm bg-white"
                    >
                      {domainCatalog.map((d) => (<option key={d.code} value={d.code}>{d.code} — {d.label}{d.isCustom ? " (custom)" : ""}</option>))}
                    </select>
                    <input
                      type="text"
                      value={version}
                      onChange={(e) => setVersion(e.target.value)}
                      placeholder="Version (ex: 1.0)"
                      className="border border-slate-200 rounded-lg px-3 py-2 text-sm"
                    />
                  </div>

                  <textarea
                    rows={4}
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                  />

                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-3">
                  <label className="flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={microQuestionEnabled}
                      onChange={(e) => setMicroQuestionEnabled(e.target.checked)}
                      className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span>Exiger une micro-question (QCM à 3 choix, 1 bonne réponse) avant émargement</span>
                  </label>

                  {microQuestionEnabled && (
                    <div className="space-y-2.5 pt-1">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-700 mb-1">
                          Question (1 question)
                        </label>
                        <input
                          type="text"
                          value={microQuestionPrompt}
                          onChange={(e) => setMicroQuestionPrompt(e.target.value)}
                          placeholder="Ex. : Quel est le délai de signalement d'une anomalie ?"
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        {[0, 1, 2].map((idx) => (
                          <div key={idx}>
                            <label className="block text-[11px] font-medium text-slate-700 mb-1">
                              Choix {idx + 1}
                            </label>
                            <input
                              type="text"
                              value={microQuestionOptions[idx] || ''}
                              onChange={(e) => {
                                const next = [...microQuestionOptions];
                                next[idx] = e.target.value;
                                setMicroQuestionOptions(next);
                              }}
                              placeholder={`Proposition ${idx + 1}`}
                              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                            />
                          </div>
                        ))}
                      </div>

                      <div>
                        <label className="block text-[11px] font-medium text-slate-700 mb-1">
                          Bonne réponse (1 seule)
                        </label>
                        <select
                          value={microQuestionCorrectIndex}
                          onChange={(e) => setMicroQuestionCorrectIndex(Number(e.target.value))}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
                        >
                          <option value={0}>Choix 1</option>
                          <option value={1}>Choix 2</option>
                          <option value={2}>Choix 3</option>
                        </select>
                      </div>
                    </div>
                  )}
                </div>
                    placeholder="Collez ici les articles ou règles applicables à indexer dans BOB..."
                    className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"
                    required
                  />

                  <div className="flex items-center justify-between">
                    <label className="flex items-center gap-2 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={requiresAck}
                        onChange={(e) => setRequiresAck(e.target.checked)}
                      />
                      <span>Émargement salarié obligatoire (opposabilité)</span>
                    </label>

                    <button
                      type="submit"
                      disabled={submitting}
                      className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-medium px-4 py-2 rounded-lg"
                    >
                      {submitting ? 'Vectorisation Mistral en cours...' : 'Publier et indexer'}
                    </button>
                  </div>
                </form>
              )}

              <div className="space-y-3">
                {gov.filteredDocuments.map((doc) => (
                  <div
                    key={doc.id}
                    className="bg-white rounded-xl border border-slate-200 p-5 space-y-2 shadow-sm"
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="text-[11px] uppercase tracking-wide font-semibold text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded mr-2">
                          {doc.module_code}
                        </span>
                        <span className="font-semibold text-sm">{doc.title}</span>
                        <span className="text-xs text-slate-500 ml-2">v{doc.version}</span>
                      </div>
                      <span className="text-xs bg-emerald-50 text-emerald-700 px-2.5 py-0.5 rounded-full font-medium">
                        {doc.status} • {doc.chunk_count} chunk(s)
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">
                      Empreinte SHA-256 :{' '}
                      <code className="bg-slate-100 px-2 py-0.5 rounded break-all">{doc.sha256_hash}</code>
                    </p>
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === 'acknowledgments' && (
            <div className="space-y-3">
              {gov.filteredAcknowledgments.length === 0 ? (
                <div className="bg-white rounded-xl border border-slate-200 p-5 text-sm text-slate-500">
                  Aucun émargement enregistré pour ce périmètre.
                </div>
              ) : (
                gov.filteredAcknowledgments.map((ack) => (
                  <div
                    key={ack.id}
                    className="bg-white rounded-xl border border-slate-200 p-5 space-y-1.5 shadow-sm"
                  >
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-slate-900">
                        {ack.full_name || ack.user_email}{' '}
                        <span className="text-xs font-normal text-slate-500">
                          ({ack.user_email}
                          {ack.department ? ` • ${ack.department}` : ''})
                        </span>
                      </div>
                      <span className="text-xs text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full font-medium">
                        Signé le {new Date(ack.acknowledged_at).toLocaleString('fr-FR')}
                      </span>
                    </div>
                    <p className="text-xs text-slate-700">
                      Document : <strong>{ack.document_title}</strong> (v{ack.document_version} • {ack.module_code})
                    </p>
                    <p className="text-xs text-slate-500">
                      SHA-256 certifié : <code className="bg-slate-100 px-1.5 py-0.5 rounded">{ack.sha256_hash}</code>
                    </p>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === 'friction' && (
            <div className="space-y-3">
              {gov.filteredEscalations.map((esc) => (
                <div
                  key={esc.id}
                  className="bg-white rounded-xl border border-slate-200 p-5 space-y-2.5 shadow-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold uppercase text-amber-800 bg-amber-50 px-2.5 py-0.5 rounded-full">
                        Réf. #{String(esc.id).slice(0, 8).toUpperCase()} •{' '}
                        {esc.was_escalated ? 'Transmise au référent' : 'Hors périmètre'}
                      </span>
                      {esc.referent_acknowledged_at && (
                        <span className="text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full">
                          Émargé le {new Date(esc.referent_acknowledged_at).toLocaleString('fr-FR')}
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-slate-500">
                      Canal : {esc.channel} • Confiance : {esc.confidence_score ?? '0.000'} •{' '}
                      {esc.created_at ? new Date(esc.created_at).toLocaleString('fr-FR') : ''}
                    </span>
                  </div>
                  <p className="text-sm font-medium text-slate-900">« {esc.question_topic} »</p>
                  <p className="text-xs text-slate-500">Module : {esc.module_code || 'non classé'}</p>
                  {esc.referent_answer ? (
                    <div className="mt-2 rounded-lg bg-emerald-50/70 border border-emerald-200 p-3 space-y-1">
                      <div className="flex items-center justify-between text-xs font-medium text-emerald-900">
                        <span>Réponse officielle publiée ({esc.answered_by_role || 'Référent Conformité'})</span>
                        {esc.answered_at && <span>{new Date(esc.answered_at).toLocaleString('fr-FR')}</span>}
                      </div>
                      <p className="text-sm text-slate-800 whitespace-pre-line">{esc.referent_answer}</p>
                      {esc.referent_answer_sha256 && (
                        <p className="text-[11px] text-slate-500">
                          SHA-256 :{' '}
                          <code className="bg-white px-1 py-0.5 rounded border border-slate-200">
                            {esc.referent_answer_sha256}
                          </code>
                        </p>
                      )}
                    </div>
                  ) : gov.roleMeta.canWrite ? (
                    <div className="pt-2 border-t border-slate-100 space-y-2">
                      <textarea
                        rows={2}
                        value={replyDrafts[esc.id] || ''}
                        onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [esc.id]: e.target.value }))}
                        placeholder="Rédiger la réponse officielle du référent conformité..."
                        className="w-full text-sm border border-slate-200 rounded-lg p-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => handleReplyEscalation(esc.id)}
                          disabled={replySaving[esc.id] || !(replyDrafts[esc.id] || '').trim()}
                          className="text-xs font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white px-3.5 py-1.5 rounded-lg transition"
                        >
                          {replySaving[esc.id] ? 'Publication...' : 'Publier la réponse anonyme'}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}

          {tab === 'settings' && (
            <div className="space-y-6">
            <div className="grid md:grid-cols-2 gap-4 items-start">
              <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
                <div className="flex items-center gap-2 font-semibold text-sm">
                  <Lock className="w-4 h-4 text-indigo-600" /> Socle commun
                </div>
                <label className="flex items-center justify-between text-sm">
                  <span>Autoriser le socle mutualisé A.C.R.</span>
                  <input
                    type="checkbox"
                    checked={useSharedBase}
                    onChange={(e) => setUseSharedBase(e.target.checked)}
                  />
                </label>
                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleSaveTenantSsoConfig}
                    disabled={ssoSaving}
                    className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {ssoSaving ? 'Enregistrement...' : 'Enregistrer'}
                  </button>
                  {ssoSaveFeedback && (
                    <span className={`text-xs ${ssoSaveFeedback.startsWith('Erreur') ? 'text-rose-600' : 'text-emerald-600'}`}>
                      {ssoSaveFeedback}
                    </span>
                  )}
                </div>
                <div className="pt-2 border-t border-slate-100 text-xs text-slate-500 space-y-1">
                  <p className="font-medium text-slate-700">URI de redirection OIDC (Callback) :</p>
                  <code className="block bg-slate-100 px-2.5 py-1.5 rounded text-[11px] text-slate-800 break-all">
                    {API_ORIGIN}/auth/sso/callback
                  </code>
                </div>
              </div>
              <form onSubmit={handleSaveTenantSsoConfig} className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
                <div className="font-semibold text-sm">Authentification de l'organisation</div>
                <div className="space-y-2">
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="auth"
                      checked={authMode === 'local_email'}
                      onChange={() => setAuthMode('local_email')}
                    />
                    <span>Sans SSO (Email pro + Mot de passe local)</span>
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="auth"
                      checked={authMode === 'sso'}
                      onChange={() => setAuthMode('sso')}
                    />
                    <span>SSO OIDC (Microsoft Entra ID / Google Workspace)</span>
                  </label>
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">Domaines email autorisés (séparés par virgule)</label>
                  <input
                    type="text"
                    value={allowedDomainsInput}
                    onChange={(e) => setAllowedDomainsInput(e.target.value)}
                    placeholder="entreprise.fr, filiale.fr"
                    className="w-full text-xs border border-slate-200 rounded-lg px-2.5 py-1.5"
                  />
                </div>
                {authMode === 'sso' && (
                  <div className="space-y-2.5 pt-2 border-t border-slate-100">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Fournisseur d'identité</label>
                      <select
                        value={ssoProvider}
                        onChange={(e) => setSsoProvider(e.target.value)}
                        className="w-full text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white"
                      >
                        <option value="microsoft_entra">Microsoft Entra ID (Azure AD)</option>
                        <option value="google">Google Workspace</option>
                        <option value="oidc">Autre fournisseur OIDC standard (Okta, Keycloak...)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">OIDC Issuer URL</label>
                      <input
                        type="url"
                        required
                        value={ssoIssuerUrl}
                        onChange={(e) => setSsoIssuerUrl(e.target.value)}
                        placeholder={ssoProvider === 'google' ? 'https://accounts.google.com' : 'https://login.microsoftonline.com/<TENANT_ID>/v2.0'}
                        className="w-full text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Client ID</label>
                      <input
                        type="text"
                        required
                        value={ssoClientId}
                        onChange={(e) => setSsoClientId(e.target.value)}
                        placeholder="00000000-0000-0000-0000-000000000000"
                        className="w-full text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Client Secret {hasClientSecret ? '(déjà enregistré — laisser vide pour conserver)' : ''}
                      </label>
                      <input
                        type="password"
                        value={ssoClientSecret}
                        onChange={(e) => setSsoClientSecret(e.target.value)}
                        placeholder={hasClientSecret ? '••••••••••••••••' : 'Secret OIDC client'}
                        className="w-full text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono"
                      />
                    </div>
                  </div>
                )}
                <div className="pt-2 flex items-center justify-between gap-2">
                  <button
                    type="submit"
                    disabled={ssoSaving}
                    className="rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-3.5 py-1.5 text-xs font-medium text-white"
                  >
                    {ssoSaving ? 'Enregistrement...' : 'Enregistrer la configuration'}
                  </button>
                  {ssoSaveFeedback && (
                    <span className={`text-xs ${ssoSaveFeedback.startsWith('Erreur') ? 'text-rose-600' : 'text-emerald-600 font-medium'}`}>
                      {ssoSaveFeedback}
                    </span>
                  )}
                </div>
              </form>
            </div>
            <LocalUsersManager apiOrigin={API_ORIGIN} getAuthHeaders={getAuthHeaders} authMode={authMode} />
            <CustomDomainsManager apiOrigin={API_ORIGIN} getAuthHeaders={getAuthHeaders} customDomains={customDomains} onDomainsChange={setCustomDomains} />
            </div>
          )}
        </main>
      
    <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2 mt-6">
      <h2 className="font-semibold text-sm text-slate-900">Remontée des réponses Pushes Référent & Preuves SHA-256 ({pushResponses.length})</h2>
      {pushResponses.length === 0 ? (
        <p className="text-xs text-slate-500">Aucune réponse push enregistrée sur ce tenant.</p>
      ) : pushResponses.map((r) => (
        <div key={r.id} className="border border-slate-100 rounded-lg p-2.5 text-xs space-y-1">
          <div className="flex justify-between">
            <span className="font-semibold text-slate-800">{r.user_identifier} • {r.push_title}</span>
            <span className="text-slate-500">{new Date(r.responded_at).toLocaleString("fr-FR")}</span>
          </div>
          <p className="text-slate-700">Réponse : <strong>{r.selected_option || r.free_text || "ACK"}</strong> — Référent : {r.referent_name}</p>
          <p className="font-mono text-[11px] text-slate-500 break-all">SHA-256 : {r.sha256_proof}</p>
        </div>
      ))}
    </div>
</div>
    </>
  );
}
