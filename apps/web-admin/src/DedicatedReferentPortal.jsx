import React, { useEffect, useMemo, useState } from "react";
import { ShieldCheck, AlertTriangle, FileText, FileCheck2, Send, CheckCircle2, Lock, RefreshCw, BarChart3, BellRing } from "lucide-react";

const MODULE_LABELS = {
  socle_ri: "Socle Règlement Intérieur",
  rgpd: "RGPD & Données",
  cyber: "Cybersécurité & Charte IT",
  sapin_ii: "Loi Sapin II & Anticorruption",
  lcb_ft: "LCB-FT & Vigilance",
};

const ACCESS_BADGES = {
  read_only: { label: "Lecture seule", cls: "bg-slate-100 text-slate-700 border-slate-200" },
  read_write: { label: "Lecture et écriture", cls: "bg-indigo-50 text-indigo-700 border-indigo-200" },
  read_write_push: { label: "Lecture, écriture + Push autorisé", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
};

export default function DedicatedReferentPortal({ token, apiBase }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [data, setData] = useState(null);
  const [activeTab, setActiveTab] = useState("escalations");
  const [scopeFilter, setScopeFilter] = useState("all");
  const [escStatusFilter, setEscStatusFilter] = useState("open");
  const [drafts, setDrafts] = useState({});
  const [savingId, setSavingId] = useState("");
  const [escalationFilter, setEscalationFilter] = useState("all");
  const [hideTestItems, setHideTestItems] = useState(true);
  const [feedback, setFeedback] = useState("");
  const [pushType, setPushType] = useState("acknowledgment");
  const [pushScope, setPushScope] = useState("");
  const [pushTitle, setPushTitle] = useState("");
  const [pushBody, setPushBody] = useState("");
  const [pushDocId, setPushDocId] = useState("");
  const [pushFile, setPushFile] = useState(null);
  const [fileKey, setFileKey] = useState(0);
  const [quizOptions, setQuizOptions] = useState(["", "", ""]);
  const [correctOption, setCorrectOption] = useState("");
  const [attachQuizToAck, setAttachQuizToAck] = useState(false);
  const [questionPrompt, setQuestionPrompt] = useState("");
  const [pushSending, setPushSending] = useState(false);
  const loadFollowUp = async () => {
    setFollowUpLoading(true);
    try {
      const res = await fetch(`${apiBase}/acknowledgments/follow-up`, {
        headers: token ? { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } : { "Content-Type": "application/json" },
      });
      if (!res.ok) return;
      const json = await res.json();
      if (Array.isArray(json.items)) {
        setFollowUpItems(json.items);
      }
    } catch {
      // Silencieux si indisponible
    } finally {
      setFollowUpLoading(false);
    }
  };

  const handleRemindUser = async (item) => {
    const key = `${item.document_id}:${item.user_id || item.user_email}`;
    if (!item.document_id || remindingKey === key) return;
    setRemindingKey(key);
    setFeedback("");
    try {
      const res = await fetch(`${apiBase}/acknowledgments/remind`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } : { "Content-Type": "application/json" },
        body: JSON.stringify({
          document_id: item.document_id,
          user_id: item.user_id || null,
          user_email: item.user_email || null,
          message: "Un document attend toujours votre validation.",
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.message || "Erreur relance");
      const remindedAt = json.reminder?.reminded_at || new Date().toISOString();
      setFollowUpItems((prev) =>
        prev.map((row) => {
          const rKey = `${row.document_id}:${row.user_id || row.user_email}`;
          return rKey === key
            ? { ...row, reminded_at: remindedAt, reminder_message: "Un document attend toujours votre validation." }
            : row;
        })
      );
      setFeedback(`Relance enregistrée pour ${item.user_email || item.full_name || "collaborateur"} à ${new Date(remindedAt).toLocaleTimeString("fr-FR")}.`);
    } catch (err) {
      setFeedback(err.message || "Impossible d'envoyer la relance.");
    } finally {
      setRemindingKey("");
    }
  };

  useEffect(() => {
    if (apiBase) {
      loadFollowUp();
    }
  }, [apiBase, token]);

  const [followUpItems, setFollowUpItems] = useState([]);
  const [followUpFilter, setFollowUpFilter] = useState("all"); // "all" | "unanswered" | "unacknowledged"
  const [followUpLoading, setFollowUpLoading] = useState(false);
  const [remindingKey, setRemindingKey] = useState("");

  const headers = useMemo(() => ({ "Content-Type": "application/json", "x-referent-token": token }), [token]);

  const isTestEscalation = (item) => {
    const txt = String(item?.question || item?.prompt || item?.title || "");
    return /e2e test/i.test(txt) || txt.includes("» et vérifier l'affichage de la réponse");
  };
  const isAnsweredEscalation = (item) => Boolean(item?.referent_answer || item?.answer || item?.answered_at);
  const rawEscalations = Array.isArray(data?.escalations) ? data.escalations : [];

  const loadPortal = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`${apiBase}/referent/me`, { headers });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Erreur chargement");
      setData(json);
      if (json.referent?.scopes?.length && !pushScope) setPushScope(json.referent.scopes[0]);
    } catch (e) {
      console.error("Erreur portail référent:", e); setError(e.message || "Erreur réseau lors de la diffusion.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPortal();
  }, [token]);

  const handleReply = async (queryId) => {
    const answer = (drafts[queryId] || "").trim();
    if (!answer) return;
    setSavingId(queryId);
    setFeedback("");
    try {
      const res = await fetch(`${apiBase}/referent/escalations/${queryId}/reply`, {
        method: "POST",
        headers,
        body: JSON.stringify({ answer }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Erreur publication");
      setDrafts((p) => ({ ...p, [queryId]: "" }));
      setFeedback("Réponse officielle publiée et horodatée (SHA-256).");
      await loadPortal();
    } catch (e) {
      setError(e.message);
    } finally {
      setSavingId("");
    }
  };

  const handleSendPush = async (e) => {
    e.preventDefault();
    if (!pushTitle.trim() || !pushBody.trim()) { setError("Renseigne un titre et un message avant de diffuser."); return; }
    setPushSending(true);
    setError("");
    setFeedback("");
    try {
      let fileId=null;
      if(pushFile){
        const u=await fetch(`${apiBase}/referent/files`,{method:"POST",headers:{"x-referent-token":token,"Content-Type":pushFile.type||"application/octet-stream","x-file-name":encodeURIComponent(pushFile.name)},body:pushFile});
        const uj=await u.json().catch(()=>({}));
        if(!u.ok||!uj?.file?.id) throw new Error(uj.message||"Erreur import fichier");
        fileId=uj.file.id;
      }
      const res = await fetch(`${apiBase}/referent/pushes`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          moduleCode: pushScope || data?.referent?.scopes?.[0],
          pushType,
          title: pushTitle.trim(),
          body: pushBody.trim(),
          documentId: pushType === "acknowledgment" && pushDocId ? pushDocId : null,
          fileId,
          questionPrompt: (pushType === "quiz" || (pushType === "acknowledgment" && attachQuizToAck)) ? (questionPrompt.trim() || (pushType === "quiz" ? pushTitle.trim() : null)) : null,
          options: (pushType === "quiz" || (pushType === "acknowledgment" && attachQuizToAck)) ? quizOptions.map((o) => o.trim()).filter(Boolean) : [],
          correctOption: (pushType === "quiz" || (pushType === "acknowledgment" && attachQuizToAck)) ? correctOption.trim() : null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Erreur push");
      setPushTitle("");
      setPushBody("");
      setPushDocId("");
      setPushFile(null);
      setFileKey(k=>k+1);
      setQuizOptions(["", "", ""]);
      setCorrectOption("");
      setAttachQuizToAck(false);
      setQuestionPrompt("");
      setFeedback("Notification poussée vers l'extension et le widget BOB.");
      await loadPortal();
    } catch (e) {
      setError(e.message);
    } finally {
      setPushSending(false);
    }
  };

  if (loading && !data) return <div className="min-h-screen bg-slate-50 flex items-center justify-center text-slate-600">Chargement espace référent...</div>;
  if (error && !data) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-red-200 rounded-xl p-5 space-y-3 text-center">
          <p className="font-semibold text-red-700">Accès espace référent impossible</p>
          <p className="text-sm text-slate-600">{error}</p>
          <button type="button" onClick={loadPortal} className="px-4 py-2 bg-slate-900 text-white rounded-lg text-sm">
            Réessayer
          </button>
        </div>
      </div>
    );
  }
  if (!data) return null;
  const ref = data.referent || { name: "Référent", scopes: [], canWrite: false, canPush: false };
  const badge = ACCESS_BADGES[ref.accessLevel] || ACCESS_BADGES.read_only;
  const escs = data.escalations || [];
  const docs = data.documents || [];
  const acks = Array.isArray(data.acknowledgments) ? data.acknowledgments : [];
  const pushes = data.pushes || [];
  const pushResponses = data.push_responses || [];

  const triggerDownload = (filename, mimeType, content) => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleExportJson = () => {
    if (!data) return;
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    const payload = {
      exported_at: new Date().toISOString(),
      tenant: data.tenant,
      referent: {
        name: ref.name,
        email: ref.email,
        role: ref.role,
        scopes: ref.scopes,
      },
      summary: {
        pushes_count: pushes.length,
        responses_count: pushResponses.length,
        escalations_count: escs.length,
        acknowledgments_count: acks.length,
      },
      pushes,
      push_responses: pushResponses,
      escalations: escs,
      acknowledgments: acks,
    };
    triggerDownload(`audit-bob-${stamp}.json`, "application/json;charset=utf-8", JSON.stringify(payload, null, 2));
  };

  const formatParisDate = (val) => {
    if (!val) return "";
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return String(val);
    return d.toLocaleString("fr-FR", { timeZone: "Europe/Paris" });
  };

  const handleExportCsv = () => {
    const parisNow = new Date().toLocaleString("sv-SE", { timeZone: "Europe/Paris" });
    const stamp = parisNow.slice(0, 19).replace(/[: ]/g, "-");
    const escCsv = (val) => `"${String(val ?? "").replaceAll("\"", "\"\"")}"`;
    const headers = [
      "responded_at",
      "module_code",
      "push_type",
      "push_title",
      "user_identifier",
      "selected_option",
      "is_correct",
      "sha256_proof",
    ];
    const lines = [
      headers.join(";"),
      ...pushResponses.map((r) =>
        [
          formatParisDate(r.responded_at),
          r.module_code,
          r.push_type,
          r.push_title,
          r.user_identifier,
          r.selected_option || r.free_text || "ACK",
          r.is_correct,
          r.sha256_proof,
        ]
          .map(escCsv)
          .join(";")
      ),
    ];
    triggerDownload(`audit-quiz-responses-${stamp}.csv`, "text/csv;charset=utf-8", "\uFEFF" + lines.join("\n"));
  };

  return (
  <div className="min-h-screen bg-slate-50 p-6">
    <div className="max-w-5xl mx-auto space-y-4">
      <div className="bg-white border rounded-xl p-4 flex justify-between items-center">
        <div>
          <h1 className="font-bold text-lg">Espace Referent - {ref.name}</h1>
          <p className="text-xs text-slate-500">{badge.label} - {ref.scopes.join(", ")}</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button type="button" onClick={handleExportCsv} className="px-3 py-1.5 border rounded-lg text-sm bg-white hover:bg-slate-50">
            Export CSV
          </button>
          <button type="button" onClick={handleExportJson} className="px-3 py-1.5 border rounded-lg text-sm bg-white hover:bg-slate-50">
            Export JSON
          </button>
          <button type="button" onClick={loadPortal} className="px-3 py-1.5 border rounded-lg text-sm">
          Actualiser
        </button>
        </div>
      </div>
      <div className="flex gap-2 flex-wrap">
        {[
          { id: "escalations", label: `Questions terrain (${rawEscalations.filter((i) => (!hideTestItems || !isTestEscalation(i)) && !isAnsweredEscalation(i)).length})` },
          { id: "documents", label: `Documents (${Array.isArray(data?.documents) ? data.documents.length : 0})` },
          { id: "acknowledgments", label: `Émargements (${Array.isArray(data?.acknowledgments) ? data.acknowledgments.length : 0})` },
          ...(ref?.canPush ? [{ id: "push", label: "Diffusion / Micro-question" }] : []),
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`px-3 py-1.5 rounded-lg border text-sm ${activeTab === tab.id ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-800"}`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {activeTab === "escalations" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 mb-3">
            {[
              { id: "all", label: `Toutes (${rawEscalations.filter((i) => !hideTestItems || !isTestEscalation(i)).length})` },
              { id: "open", label: `À traiter (${rawEscalations.filter((i) => (!hideTestItems || !isTestEscalation(i)) && !isAnsweredEscalation(i)).length})` },
              { id: "answered", label: `Traitées (${rawEscalations.filter((i) => (!hideTestItems || !isTestEscalation(i)) && isAnsweredEscalation(i)).length})` },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setEscalationFilter(f.id)}
                className={`px-3 py-1 rounded-lg border text-xs font-medium ${escalationFilter === f.id ? "bg-indigo-600 text-white border-indigo-600" : "bg-white text-slate-700"}`}
              >
                {f.label}
              </button>
            ))}
            <label className="ml-auto flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
              <input type="checkbox" checked={hideTestItems} onChange={(e) => setHideTestItems(e.target.checked)} />
              Masquer cartes de test / tronquées
            </label>
          </div>
          {escs
            .filter((e) => (!hideTestItems || !isTestEscalation(e)) && (escalationFilter === "all" || (escalationFilter === "open" && !isAnsweredEscalation(e)) || (escalationFilter === "answered" && isAnsweredEscalation(e))))
            .map((e) => (
        <div key={e.id} className="bg-white border rounded-xl p-4 space-y-2">
          <div className="flex justify-between items-start gap-2"><p className="font-medium">{e.question_topic || "Escalade"}</p><span className="text-xs text-slate-500 shrink-0">Reçue le {e.created_at ? new Date(e.created_at).toLocaleString("fr-FR") : "—"}</span></div>
          {e.referent_answer ? (
            <div className="space-y-1"><p className="text-sm text-emerald-700">{e.referent_answer}</p><p className="text-[11px] text-slate-500">Répondu le {e.answered_at ? new Date(e.answered_at).toLocaleString("fr-FR") : "—"}{e.referent_answer_sha256 ? ` • SHA-256 : ${e.referent_answer_sha256}` : ""}</p></div>
          ) : ref.canWrite ? (
            <div className="space-y-2">
              <textarea
                rows={2}
                value={drafts[e.id] || ""}
                onChange={(ev) => setDrafts((prev) => ({ ...prev, [e.id]: ev.target.value }))}
                className="w-full border rounded p-2 text-sm"
              />
              <button type="button" onClick={() => handleReply(e.id)} className="px-3 py-1.5 bg-indigo-600 text-white rounded text-sm">
                Publier
              </button>
            </div>
          ) : (
            <p className="text-xs text-slate-400">Lecture seule</p>
          )}
        </div>
          ))}
        </div>
      )}
      {activeTab === "documents" && (
        <div className="bg-white border rounded-xl p-4 space-y-2">
          {docs.map((d) => (
            <div key={d.id} className="text-sm">
              {d.title} (v{d.version})
            </div>
          ))}
        </div>
      )}
      
      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-2.5 rounded-xl text-sm font-medium">
          {error}
        </div>
      )}
      {feedback && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-2.5 rounded-xl text-sm font-medium">
          {feedback}
        </div>
      )}

      {activeTab === "acknowledgments" && (
        <div className="bg-white border rounded-xl p-4 space-y-2">
          {acks.map((a) => (
            <div key={a.id} className="text-sm">
              {a.user_identifier} - {a.document_title}
            </div>
          ))}
        </div>
      )}
      {activeTab === "push" && ref.canPush && (
        <form onSubmit={handleSendPush} className="bg-white border rounded-xl p-4 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Type de diffusion</label>
              <select value={pushType} onChange={(e) => setPushType(e.target.value)} className="w-full border rounded p-2 text-sm">
                <option value="acknowledgment">Vérification de lecture / Mise à jour (Émargement)</option>
                <option value="quiz">Micro-question / Sondage de connaissances</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Domaine cible</label>
              <select value={pushScope} onChange={(e) => setPushScope(e.target.value)} className="w-full border rounded p-2 text-sm">
                {(ref.scopes || []).map((sc) => (
                  <option key={sc} value={sc}>{sc}</option>
                ))}
              </select>
            </div>
          </div>
          {pushType === "acknowledgment" && (
            <div className="space-y-2">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Document / Mise à jour à faire valider</label>
              <select value={pushDocId} onChange={(e) => setPushDocId(e.target.value)} className="w-full border rounded p-2 text-sm">
                <option value="">— Aucun document lié (simple prise de connaissance) —</option>
                {(data.documents || []).map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.title} {doc.version ? `(v${doc.version})` : ""} — {doc.module_code || "socle_ri"}
                  </option>
                ))}
              </select>
            </div>
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input type="checkbox" checked={attachQuizToAck} onChange={(e) => setAttachQuizToAck(e.target.checked)} />
              Joindre une micro-question rattachée à ce document
            </label>
            </div>
          )}
          <div><label className="block text-xs font-medium text-slate-600 mb-1">Joindre un document (PDF, Word, Excel, PPT, image — max 10 Mo)</label><input key={fileKey} type="file" accept=".pdf,.doc,.docx,.odt,.txt,.xls,.xlsx,.ods,.ppt,.pptx,.png,.jpg,.jpeg,.webp" onChange={(e)=>setPushFile(e.target.files?.[0]||null)} className="w-full border rounded p-1.5 text-xs bg-white" /></div>
          <input
            value={pushTitle}
            onChange={(e) => setPushTitle(e.target.value)}
            placeholder={pushType === "quiz" ? "Question courte (ex : Quel délai pour notifier une violation RGPD ?)" : "Objet (ex : Mise à jour Charte Informatique v2.1)"}
            className="w-full border rounded p-2 text-sm"
            required
          />
          <textarea
            rows={2}
            value={pushBody}
            onChange={(e) => setPushBody(e.target.value)}
            placeholder={pushType === "quiz" ? "Contexte ou précision complémentaire..." : "Résumé des changements à lire et valider..."}
            className="w-full border rounded p-2 text-sm"
            required
          />
          {(pushType === "quiz" || (pushType === "acknowledgment" && attachQuizToAck)) && (
            <div className="space-y-2 pt-1">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Question posée aux collaborateurs</label>
                <input
                  value={questionPrompt}
                  onChange={(e) => setQuestionPrompt(e.target.value)}
                  placeholder="Ex : Quel est le délai maximal pour signaler un incident de sécurité ?"
                  className="w-full border rounded p-2 text-sm"
                />
              </div>
              <p className="text-xs font-medium text-slate-600">Réponses proposées</p>
              {quizOptions.map((o, idx) => (
                <input
                  key={idx}
                  value={o}
                  onChange={(e) => setQuizOptions((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))}
                  placeholder={"Option " + (idx + 1)}
                  className="w-full border rounded p-2 text-sm"
                />
              ))}
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Bonne réponse attendue (pour mesurer le niveau de connaissance)</label>
                <select
                  value={correctOption}
                  onChange={(e) => setCorrectOption(e.target.value)}
                  className="w-full border rounded p-2 text-sm"
                >
                  <option value="">Aucune (sondage d'opinion sans notation)</option>
                  {quizOptions.map((o) => o.trim()).filter(Boolean).map((opt, idx) => (
                    <option key={idx} value={opt}>{opt}</option>
                  ))}
                </select>
              </div>
            </div>
          )}
          <button type="submit" disabled={pushSending} className="px-4 py-2 bg-emerald-600 disabled:opacity-50 text-white rounded text-sm font-medium">
            {pushSending ? "Diffusion en cours..." : "Diffuser aux collaborateurs"}
          </button>
        </form>
      )}
      {activeTab === "push" && (
        <div className="space-y-4">
      <div className="bg-white border rounded-xl p-4 space-y-3">
        <h3 className="font-semibold text-sm">Pushes diffusés ({pushes.length})</h3>
        {pushes.map((p) => {
          const opts = Array.isArray(p.options_json) ? p.options_json : [];
          const relatedResponses = pushResponses.filter((r) => r.push_id === p.id);
          return (
            <div key={p.id} className="border rounded-lg p-3.5 text-sm space-y-2.5 bg-slate-50/40">
              <div className="flex justify-between items-start gap-3">
                <div className="space-y-0.5">
                  <p className="font-semibold text-slate-900">
                    {p.title}{" "}
                    <span className="text-xs font-normal text-slate-500">
                      ({p.push_type} • {p.module_code}{p.referent_name ? ` • ${p.referent_name}` : ""})
                    </span>
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Publié le {p.created_at ? new Date(p.created_at).toLocaleString("fr-FR") : "—"}
                  </p>
                </div>
                <div className="text-right text-xs shrink-0">
                  <p className="font-semibold text-slate-800">{p.total_responses || 0} réponse(s)</p>
                  {p.push_type === "quiz" && (
                    <p className="text-slate-500">✓ {p.correct_responses || 0} / ✗ {p.wrong_responses || 0}</p>
                  )}
                </div>
              </div>

              <div className="bg-white border rounded-md p-2.5 space-y-2">
                <p className="text-xs font-medium text-slate-800 whitespace-pre-line">{p.body}</p>
                {p.push_type === "quiz" && (
                  <div className="space-y-1 pt-1 border-t border-slate-100">
                    <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                      Réponses suggérées & bonne réponse
                    </p>
                    {opts.length > 0 ? (
                      <ul className="space-y-1">
                        {opts.map((opt, idx) => {
                          const isExpected =
                            p.correct_option &&
                            String(opt).trim().toLowerCase() === String(p.correct_option).trim().toLowerCase();
                          return (
                            <li
                              key={idx}
                              className={`text-xs px-2.5 py-1 rounded border flex items-center justify-between gap-2 ${
                                isExpected
                                  ? "bg-emerald-50 border-emerald-300 text-emerald-900 font-semibold"
                                  : "bg-slate-50 border-slate-200 text-slate-700"
                              }`}
                            >
                              <span>{opt}</span>
                              {isExpected && (
                                <span className="text-[11px] font-semibold text-emerald-700 shrink-0">
                                  ✓ Bonne réponse
                                </span>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                    {p.correct_option && (
                      <p className="text-xs text-emerald-800 font-medium pt-0.5">
                        Bonne réponse attendue : {p.correct_option}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {relatedResponses.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                    Trace des réponses ({relatedResponses.length})
                  </p>
                  <div className="space-y-1">
                    {relatedResponses.map((r) => (
                      <div key={r.id} className="bg-white border rounded p-2 text-xs space-y-0.5">
                        <div className="flex justify-between gap-2">
                          <span className="font-semibold text-slate-800">{r.user_identifier}</span>
                          <span className="text-slate-500">
                            {r.responded_at ? new Date(r.responded_at).toLocaleString("fr-FR") : ""}
                          </span>
                        </div>
                        <p className="text-slate-700">
                          Choix : <strong>{r.selected_option || r.free_text || "ACK"}</strong>
                          {r.is_correct === true ? " (✓ Correct)" : r.is_correct === false ? " (✗ Incorrect)" : ""}
                        </p>
                        {r.sha256_proof && (
                          <p className="font-mono text-[11px] text-slate-500 break-all">
                            SHA-256 : {r.sha256_proof}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="bg-white border rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-semibold text-sm">Suivi micro-questions & émargements ({followUpItems.length})</h3>
            <p className="text-[11px] text-slate-500">
              Dernier essai horodaté (réussi / échec), état d'émargement et relance manuelle.
            </p>
          </div>
          <div className="flex items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setFollowUpFilter("all")}
              className={`px-2.5 py-1 rounded-lg border ${followUpFilter === "all" ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-700 border-slate-200"}`}
            >
              Tous
            </button>
            <button
              type="button"
              onClick={() => setFollowUpFilter("unanswered")}
              className={`px-2.5 py-1 rounded-lg border ${followUpFilter === "unanswered" ? "bg-amber-600 text-white border-amber-600" : "bg-white text-slate-700 border-slate-200"}`}
            >
              Non répondu
            </button>
            <button
              type="button"
              onClick={() => setFollowUpFilter("unacknowledged")}
              className={`px-2.5 py-1 rounded-lg border ${followUpFilter === "unacknowledged" ? "bg-rose-600 text-white border-rose-600" : "bg-white text-slate-700 border-slate-200"}`}
            >
              Non émargé
            </button>
            <button
              type="button"
              onClick={loadFollowUp}
              disabled={followUpLoading}
              className="px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700"
            >
              {followUpLoading ? "..." : "Actualiser"}
            </button>
          </div>
        </div>

        {(() => {
          const filtered = followUpItems.filter((item) => {
            if (followUpFilter === "unanswered") {
              return item.qcm_passed === null || item.qcm_passed === undefined || !item.qcm_answered_at;
            }
            if (followUpFilter === "unacknowledged") {
              return !item.acknowledged_at;
            }
            return true;
          });

          if (filtered.length === 0) {
            return <p className="text-xs text-slate-500">Aucun dossier correspondant au filtre sélectionné.</p>;
          }

          return (
            <div className="space-y-2">
              {filtered.map((item) => {
                const rowKey = `${item.document_id}:${item.user_id || item.user_email}`;
                const isUnanswered = item.qcm_passed === null || item.qcm_passed === undefined || !item.qcm_answered_at;
                const isAcknowledged = Boolean(item.acknowledged_at);
                return (
                  <div key={rowKey} className="border rounded-lg p-3 text-xs flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="font-semibold text-slate-900">
                        {item.user_email} {item.full_name ? `(${item.full_name})` : ""} — <span className="text-indigo-700">{item.document_title}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span className={`px-2 py-0.5 rounded border font-medium ${isUnanswered ? "bg-amber-50 text-amber-800 border-amber-200" : item.qcm_passed ? "bg-emerald-50 text-emerald-800 border-emerald-200" : "bg-rose-50 text-rose-800 border-rose-200"}`}>
                          {isUnanswered
                            ? "Non répondu"
                            : item.qcm_passed
                              ? `Dernier essai : Réussi (${new Date(item.qcm_answered_at).toLocaleString("fr-FR")})`
                              : `Dernier essai : Échec (${new Date(item.qcm_answered_at).toLocaleString("fr-FR")})`}
                        </span>
                        <span className={`px-2 py-0.5 rounded border font-medium ${isAcknowledged ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-slate-100 text-slate-700 border-slate-200"}`}>
                          {isAcknowledged
                            ? `Émargé (${new Date(item.acknowledged_at).toLocaleString("fr-FR")})`
                            : "Non émargé"}
                        </span>
                        {item.reminded_at && (
                          <span className="text-slate-500">
                            Relancé le {new Date(item.reminded_at).toLocaleString("fr-FR")}
                          </span>
                        )}
                      </div>
                    </div>

                    {!isAcknowledged && (
                      <button
                        type="button"
                        onClick={() => handleRemindUser(item)}
                        disabled={remindingKey === rowKey}
                        className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-medium shrink-0 disabled:opacity-50"
                      >
                        {remindingKey === rowKey ? "Relance..." : "Relance"}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })()}
      </div>

      <div className="bg-white border rounded-xl p-4 space-y-2">
        <h3 className="font-semibold text-sm">Réponses & preuves SHA-256 ({pushResponses.length})</h3>
        {pushResponses.length === 0 ? (
          <p className="text-xs text-slate-500">Aucune réponse enregistrée pour le moment.</p>
        ) : pushResponses.map((r) => (
          <div key={r.id} className="border rounded-lg p-2.5 text-xs space-y-1">
            <div className="flex justify-between">
              <span className="font-semibold">{r.user_identifier}</span>
              <span className="text-slate-500">{new Date(r.responded_at).toLocaleString("fr-FR")}</span>
            </div>
            <p className="text-slate-700">Push : <strong>{r.push_title}</strong> — Réponse : <strong>{r.selected_option || r.free_text || "ACK"}</strong>{r.is_correct === true ? " (✓ Correct)" : r.is_correct === false ? " (✗ Incorrect)" : ""}</p>
            <p className="font-mono text-[11px] text-slate-500 break-all">SHA-256 : {r.sha256_proof}</p>
          </div>
        ))}
      </div>
        </div>
      )}
    </div>
  </div>
  );
}
