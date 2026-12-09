import React, { useCallback, useEffect, useState } from "react";
import { FolderPlus, Layers, CheckCircle2, XCircle, Pencil, Save, X, RefreshCw } from "lucide-react";

export const NATIVE_DOMAINS = [
  { code: "socle_ri", label: "Socle Reglement Interieur", short: "Socle RI" },
  { code: "rgpd", label: "RGPD & Protection des donnees", short: "RGPD" },
  { code: "cyber", label: "Cybersecurite & SI conforme", short: "Cyber" },
  { code: "sapin_ii", label: "Sapin II & Ethique", short: "Sapin II" },
  { code: "lcb_ft", label: "LCB-FT", short: "LCB-FT" },
];

const CUSTOM_CODE_REGEX = /^custom_[a-z0-9_]{2,33}$/;

export function normalizeCustomCodeCandidate(raw) {
  const cleaned = String(raw || "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9_]+/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
  if (!cleaned) return "";
  return (cleaned.startsWith("custom_") ? cleaned : "custom_" + cleaned).slice(0, 40);
}

export function buildDomainCatalog(customDomains = []) {
  const active = (Array.isArray(customDomains) ? customDomains : [])
    .filter((d) => d && d.active !== false && CUSTOM_CODE_REGEX.test(d.code))
    .map((d) => ({ code: d.code, label: d.label || d.code, short: d.label || d.code.replace(/^custom_/, ""), isCustom: true, description: d.description || "" }));
  return [...NATIVE_DOMAINS.map((n) => ({ ...n, isCustom: false })), ...active];
}

export default function CustomDomainsManager({ apiOrigin, getAuthHeaders, customDomains: externalDomains, onDomainsChange }) {
  const [domains, setDomains] = useState(Array.isArray(externalDomains) ? externalDomains : []);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [codeInput, setCodeInput] = useState("");
  const [codeTouched, setCodeTouched] = useState(false);
  const [labelInput, setLabelInput] = useState("");
  const [descriptionInput, setDescriptionInput] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [editLabel, setEditLabel] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [savingId, setSavingId] = useState(null);

  const syncDomains = useCallback((nextList) => {
    setDomains(nextList);
    if (typeof onDomainsChange === "function") onDomainsChange(nextList);
  }, [onDomainsChange]);

  const loadDomains = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const headers = typeof getAuthHeaders === "function" ? getAuthHeaders() : {};
      const res = await fetch(`${apiOrigin}/api/admin/domains`, { headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || `Erreur ${res.status}`);
      const list = Array.isArray(data.customDomains) ? data.customDomains : (Array.isArray(data.domains) ? data.domains.filter((d) => d.isCustom || String(d.code || "").startsWith("custom_")) : []);
      syncDomains(list);
    } catch (err) {
      setError(err.message || "Chargement impossible.");
    } finally { setLoading(false); }
  }, [apiOrigin, getAuthHeaders, syncDomains]);

  useEffect(() => { if (Array.isArray(externalDomains)) setDomains(externalDomains); }, [externalDomains]);
  useEffect(() => { loadDomains(); }, [loadDomains]);

  const effectiveCode = codeTouched ? normalizeCustomCodeCandidate(codeInput) : normalizeCustomCodeCandidate(labelInput);
  const isCodeValid = CUSTOM_CODE_REGEX.test(effectiveCode);

  const handleCreate = async (e) => {
    e.preventDefault(); setError(""); setNotice("");
    const cleanLabel = labelInput.trim();
    if (cleanLabel.length < 2) { setError("Libelle trop court (2 caracteres min)."); return; }
    if (!isCodeValid) { setError("Code invalide (custom_[a-z0-9_]{2,33})."); return; }
    setSubmitting(true);
    try {
      const headers = { "Content-Type": "application/json", ...(typeof getAuthHeaders === "function" ? getAuthHeaders() : {}) };
      const res = await fetch(`${apiOrigin}/api/admin/domains`, { method: "POST", headers, body: JSON.stringify({ code: effectiveCode, label: cleanLabel, description: descriptionInput.trim() || null }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || `Erreur ${res.status}`);
      const created = data.domain || data;
      syncDomains([created, ...domains.filter((d) => d.code !== created.code)]);
      setCodeInput(""); setCodeTouched(false); setLabelInput(""); setDescriptionInput("");
      setNotice(`Domaine ${created.code} cree.`);
    } catch (err) { setError(err.message || "Creation impossible."); } finally { setSubmitting(false); }
  };

  const patchDomain = async (dom, payload) => {
    const targetId = dom.id || dom.code;
    setSavingId(targetId); setError(""); setNotice("");
    try {
      const headers = { "Content-Type": "application/json", ...(typeof getAuthHeaders === "function" ? getAuthHeaders() : {}) };
      const res = await fetch(`${apiOrigin}/api/admin/domains/${encodeURIComponent(targetId)}`, { method: "PATCH", headers, body: JSON.stringify(payload) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || `Erreur ${res.status}`);
      const updated = data.domain || { ...dom, ...payload };
      syncDomains(domains.map((item) => ((item.id || item.code) === targetId ? { ...item, ...updated } : item)));
      setEditingId(null);
      setNotice(`Domaine ${updated.code || dom.code} mis a jour.`);
    } catch (err) { setError(err.message || "Mise a jour impossible."); } finally { setSavingId(null); }
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2"><Layers className="w-4 h-4 text-indigo-600" /><h3 className="text-sm font-semibold text-slate-900">Domaines personnalises (custom_...)</h3></div>
        <button type="button" onClick={loadDomains} disabled={loading} className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-slate-200 rounded-lg"><RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />Actualiser</button>
      </div>
      {error && <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{error}</div>}
      {notice && <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-700">{notice}</div>}
      <form onSubmit={handleCreate} className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-2.5">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          <input type="text" value={labelInput} onChange={(e) => setLabelInput(e.target.value)} placeholder="Libelle (ex: Conformite ICPE)" className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg" required />
          <input type="text" value={codeTouched ? codeInput : effectiveCode} onChange={(e) => { setCodeTouched(true); setCodeInput(e.target.value); }} placeholder="custom_icpe" className="px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-lg" />
        </div>
        <input type="text" value={descriptionInput} onChange={(e) => setDescriptionInput(e.target.value)} placeholder="Description optionnelle" className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg" />
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-mono text-slate-500">{effectiveCode || "custom_..."}</span>
          <button type="submit" disabled={submitting || !isCodeValid || labelInput.trim().length < 2} className="px-3.5 py-1.5 text-xs font-medium text-white bg-indigo-600 disabled:opacity-50 rounded-lg">{submitting ? "Creation..." : "Creer"}</button>
        </div>
      </form>
      <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg">
        {domains.map((dom) => {
          const rowId = dom.id || dom.code;
          const isEditing = editingId === rowId;
          const isActive = dom.active !== false;
          return (
            <div key={rowId} className="p-3 flex flex-col md:flex-row md:items-center justify-between gap-2">
              {isEditing ? (
                <div className="flex-1 grid grid-cols-1 md:grid-cols-2 gap-2">
                  <input type="text" value={editLabel} onChange={(e) => setEditLabel(e.target.value)} className="px-2.5 py-1 text-xs border border-slate-300 rounded-lg" />
                  <input type="text" value={editDescription} onChange={(e) => setEditDescription(e.target.value)} className="px-2.5 py-1 text-xs border border-slate-300 rounded-lg" />
                </div>
              ) : (
                <div className="space-y-0.5">
                  <div className="flex items-center flex-wrap gap-2">
                    <span className="text-xs font-semibold text-slate-900">{dom.label || dom.code}</span>
                    <code className="text-[11px] px-1.5 py-0.5 rounded bg-slate-100 font-mono">{dom.code}</code>
                    <span className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border ${isActive ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-slate-100 text-slate-500 border-slate-200"}`}>{isActive ? <CheckCircle2 className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}{isActive ? "Actif" : "Inactif"}</span>
                    {typeof dom.documentCount === "number" && <span className="text-[11px] text-slate-500">{dom.documentCount} doc(s)</span>}
                  </div>
                  {dom.description && <p className="text-xs text-slate-500">{dom.description}</p>}
                </div>
              )}
              <div className="flex items-center gap-1.5">
                {isEditing ? (
                  <>
                    <button type="button" disabled={savingId === rowId} onClick={() => patchDomain(dom, { label: editLabel.trim(), description: editDescription.trim() || null })} className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-white bg-indigo-600 rounded-lg"><Save className="w-3.5 h-3.5" />Sauver</button>
                    <button type="button" onClick={() => setEditingId(null)} className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-slate-100 rounded-lg"><X className="w-3.5 h-3.5" />Annuler</button>
                  </>
                ) : (
                  <>
                    <button type="button" onClick={() => { setEditingId(rowId); setEditLabel(dom.label || ""); setEditDescription(dom.description || ""); }} className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-slate-200 rounded-lg"><Pencil className="w-3.5 h-3.5" />Editer</button>
                    <button type="button" disabled={savingId === rowId} onClick={() => patchDomain(dom, { active: !isActive })} className="px-2.5 py-1 text-xs border border-slate-200 rounded-lg">{isActive ? "Desactiver" : "Activer"}</button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}