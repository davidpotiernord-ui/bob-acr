import React, { useEffect, useState } from 'react';
import {
  Send,
  ShieldAlert,
  BookOpen,
  MessageSquare,
  Globe,
  FileCheck2,
  CheckCircle2,
  Inbox,
  RefreshCw,
} from 'lucide-react';
import WidgetAuthBar from "./components/WidgetAuthBar";
import {
  askBob,
  submitQcmAttempt,
  acknowledgeDocument,
  escalateQuery,
  loadTrackedEscalations,
  saveTrackedEscalation,
  fetchEscalationsStatus,
  acknowledgeEscalationAnswer,
  fetchPendingPushes,
  respondToPush,
} from './services/askClient';

const QUICK_QUESTIONS = [
  'Quels EPI sont obligatoires en zone de soudure ?',
  'Combien de jours de télétravail sont autorisés ?',
  'Quel est le plafond des paniers repas ?',
];

const hasChromeStorage = () =>
  typeof chrome !== "undefined" && Boolean(chrome?.runtime?.id) && Boolean(chrome?.storage?.local);

function renderFormattedText(rawText) {
  if (!rawText) return null;
  return String(rawText)
    .split('\n')
    .map((line, lineIdx) => {
      if (!line.trim()) return <div key={lineIdx} className="h-2" />;
      const parts = line.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g).filter(Boolean);
      return (
        <p key={lineIdx} className="leading-relaxed">
          {parts.map((part, pIdx) => {
            if (part.startsWith('**') && part.endsWith('**')) {
              return (
                <strong key={pIdx} className="font-semibold text-slate-900">
                  {part.slice(2, -2)}
                </strong>
              );
            }
            if (part.startsWith('*') && part.endsWith('*')) {
              return (
                <em key={pIdx} className="italic text-slate-600">
                  {part.slice(1, -1)}
                </em>
              );
            }
            return <span key={pIdx}>{part}</span>;
          })}
        </p>
      );
    });
}

export default function App() {
  const [view, setView] = useState('chat');
  const [channel, setChannel] = useState('chrome_extension');
  const [question, setQuestion] = useState('');
  const [selectedExcerpt, setSelectedExcerpt] = useState(null);
  const [loading, setLoading] = useState(false);
  const [ackState, setAckState] = useState({});
  const [qcmState, setQcmState] = useState({});
  const [escalateState, setEscalateState] = useState({});
  const [trackedItems, setTrackedItems] = useState([]);
  const [syncingInbox, setSyncingInbox] = useState(false);
  const [refAckLoading, setRefAckLoading] = useState({});
  const [pendingPushes, setPendingPushes] = useState([]);
  const [pushFeedback, setPushFeedback] = useState("");
  const [pushBusy, setPushBusy] = useState(false);
  const [messages, setMessages] = useState([
    {
      role: 'assistant',
      status: 'ANSWERED',
      text: 'Bonjour, je suis BOB. Posez-moi une question sur le règlement intérieur ou les règles de conformité de votre entreprise.',
      sources: [],
    },
  ]);

  const syncTrackedStatuses = async (baseList) => {
const list = baseList ?? (await loadTrackedEscalations());
setSyncingInbox(true);
try {
  const res = await fetchEscalationsStatus(list.map((i) => i.query_id));
  const remoteItems = Array.isArray(res.items) ? res.items : [];
  const localById = new Map(list.map((item) => [item.query_id, item]));
  const merged = new Map();
  for (const localItem of list) {
    merged.set(localItem.query_id, localItem);
  }
  for (const remote of remoteItems) {
    const prev = localById.get(remote.query_id) || {};
    merged.set(remote.query_id, { ...prev, ...remote });
  }
  setTrackedItems(Array.from(merged.values()));
} catch {
  setTrackedItems(list);
} finally {
  setSyncingInbox(false);
}
};

  const syncPendingPushes = async () => {
    try {
      const res = await fetchPendingPushes();
      const list = Array.isArray(res.pushes) ? res.pushes : [];
      setPendingPushes(list);
      
    } catch {}
  };

  const [selectedPushOption, setSelectedPushOption] = useState("");

  const handlePushAction = async (push, selectedOption, shouldAck = true) => {
    setPushBusy(true);
    setPushFeedback("");
    try {
      const out = await respondToPush(push.id, { selectedOption, acknowledgeDocument: shouldAck });
      if (push.push_type === "quiz" && out.response?.is_correct === false) {
        setPushFeedback("Réponse enregistrée. Attendu : " + (out.correctOption || "voir référent"));
      } else {
        setPushFeedback(push.push_type === "quiz" ? "Réponse enregistrée et horodatée." : "Émargement enregistré avec preuve.");
      }
      setSelectedPushOption("");
      await syncPendingPushes();
    } catch (e) {
      setPushFeedback(e.message || "Erreur envoi");
    } finally {
      setPushBusy(false);
    }
  };

  useEffect(() => {
    syncTrackedStatuses();
    syncPendingPushes();

    const formatSourceDomain = (rawUrl) => {
      if (!rawUrl) return "";
      try {
        return new URL(rawUrl).hostname.replace(/^www\./, "");
      } catch {
        return "";
      }
    };

    const loadExcerpt = (pending) => {
      if (!pending?.text) return;
      setView("chat");
      setSelectedExcerpt({
        text: pending.text.trim(),
        domain: formatSourceDomain(pending.pageUrl),
      });
    };

    const applyPendingSelection = async () => {
      try {
        if (!window.chrome?.storage?.local) return;
        const data = await chrome.storage.local.get("bobPendingSelection");
        const pending = data?.bobPendingSelection;
        if (pending && pending.text) {
          const isRecent = Date.now() - (pending.capturedAt || 0) < 5 * 60 * 1000;
          if (isRecent) {
            loadExcerpt(pending);
          }
          if (hasChromeStorage()) await chrome.storage.local.remove("bobPendingSelection");
        }
      } catch {
        // Ignore hors contexte extension
      }
    };

    applyPendingSelection();

    const onStorageChanged = (changes, areaName) => {
      if (areaName === "local" && changes.bobPendingSelection?.newValue?.text) {
        loadExcerpt(changes.bobPendingSelection.newValue);
        window.chrome?.storage?.local?.remove("bobPendingSelection")?.catch?.(() => {});
      }
    };

    const onWindowMessage = (event) => {
      if (event.data?.type === "BOB_PANEL_OPENED") {
        syncPendingPushes();
        syncTrackedStatuses();
      }
      if (event.data?.type === "BOB_SELECTION_PAYLOAD" && event.data?.payload?.text) {
        loadExcerpt(event.data.payload);
        window.chrome?.storage?.local?.remove("bobPendingSelection")?.catch?.(() => {});
      }
    };
    window.addEventListener("message", onWindowMessage);

    if (window.chrome?.storage?.onChanged) {
      chrome.storage.onChanged.addListener(onStorageChanged);
    }

    return () => {
      window.removeEventListener("message", onWindowMessage);
      if (window.chrome?.storage?.onChanged) {
        try {
          chrome.storage.onChanged.removeListener(onStorageChanged);
        } catch {
          // Ignore si le contexte extension est déjà invalidé
        }
      }
    };
  }, []);

  const unreadAnswersCount = trackedItems.filter(
(item) => item.referent_answer && !item.referent_acknowledged_at
).length;
const totalBadgeCount = pendingPushes.length + unreadAnswersCount;

useEffect(() => {
  if (hasChromeStorage() && chrome.storage.local.set) {
    try { chrome.storage.local.set({ bobBadgeCount: totalBadgeCount }).catch(() => {}); } catch {}
  }
  if (typeof chrome !== "undefined" && chrome?.runtime?.id && chrome.action?.setBadgeText) {
    try {
      chrome.action.setBadgeText({ text: totalBadgeCount > 0 ? String(totalBadgeCount) : "" })?.catch?.(() => {});
      if (totalBadgeCount > 0 && chrome.action?.setBadgeBackgroundColor) {
        chrome.action.setBadgeBackgroundColor({
          color: unreadAnswersCount > 0 ? "#059669" : "#e11d48",
        })?.catch?.(() => {});
      }
    } catch {}
  }
}, [totalBadgeCount, unreadAnswersCount]);

  const handleSend = async (textToSend) => {
    const basePrompt = (textToSend ?? question).trim();
    const excerpt = selectedExcerpt?.text?.trim() || "";
    if (!basePrompt && !excerpt) return;
    if (loading) return;

    const promptInstruction = basePrompt || "Vérifie la conformité de cet extrait au regard des règles applicables.";
    const cleanText = excerpt
      ? `${promptInstruction}\n\nExtrait analysé : « ${excerpt} »`
      : promptInstruction;

    setView('chat');
    setMessages((prev) => [...prev, { role: 'user', text: cleanText }]);
    setQuestion('');
    setSelectedExcerpt(null);
    setLoading(true);
    try {
      const response = await askBob({ question: cleanText, channel });
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          queryId: response.query_id || null,
          userQuestion: cleanText,
          status: response.response_status || response.status,
          text: response.answer,
          canEscalate: Boolean(response.can_escalate),
          escalation: response.escalation || null,
          sources: response.sources || [],
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          status: 'ERROR',
          text: `Connexion temporairement indisponible (${err.message}).`,
          sources: [],
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleEscalate = async (msgIdx, queryId, userQuestion) => {
    if (!queryId || escalateState[msgIdx] === 'loading') return;
    setEscalateState((prev) => ({ ...prev, [msgIdx]: 'loading' }));
    try {
      const res = await escalateQuery({ queryId });
      const reference = res.escalation?.reference || queryId.slice(0, 8).toUpperCase();
      setEscalateState((prev) => ({
        ...prev,
        [msgIdx]: {
          status: 'sent',
          role: res.escalation?.role || 'Référent Conformité',
          reference,
        },
      }));
      const updated = await saveTrackedEscalation({
        query_id: queryId,
        reference,
        question_topic: userQuestion || 'Question transmise au référent',
        created_at: new Date().toISOString(),
      });
      await syncTrackedStatuses(updated);
    } catch {
      setEscalateState((prev) => ({ ...prev, [msgIdx]: 'error' }));
    }
  };

  const handleAckReferentAnswer = async (queryId) => {
    if (!queryId || refAckLoading[queryId]) return;
    setRefAckLoading((prev) => ({ ...prev, [queryId]: true }));
    try {
      const res = await acknowledgeEscalationAnswer({ queryId });
      setTrackedItems((prev) =>
        prev.map((item) =>
          item.query_id === queryId
            ? {
                ...item,
                referent_acknowledged_at: res.proof?.acknowledged_at || new Date().toISOString(),
                referent_answer_sha256: res.proof?.sha256_hash || item.referent_answer_sha256,
              }
            : item
        )
      );
    } finally {
      setRefAckLoading((prev) => ({ ...prev, [queryId]: false }));
    }
  };

  const finalizeAck = async (ackKey, documentId) => {
    setAckState((prev) => ({ ...prev, [ackKey]: 'loading' }));
    try {
      const res = await acknowledgeDocument({ documentId });
      setAckState((prev) => ({
        ...prev,
        [ackKey]: {
          status: 'signed',
          at: new Date(res.proof?.acknowledged_at || Date.now()).toLocaleTimeString('fr-FR'),
          docTitle: res.proof?.document_title || 'Document',
          sha256: res.proof?.sha256_hash || '',
        },
      }));
    } catch {
      setAckState((prev) => ({ ...prev, [ackKey]: 'error' }));
    }
  };

  const handleAck = async (ackKey, documentId, microQuestion = null) => {
    if (!ackKey || !documentId || ackState[ackKey] === 'loading') return;
    const mq = microQuestion && microQuestion.enabled && Array.isArray(microQuestion.options) && microQuestion.options.length === 3
      ? microQuestion
      : null;
    const currentQcm = qcmState[ackKey];
    if (mq && currentQcm?.passed !== true) {
      setQcmState((prev) => ({
        ...prev,
        [ackKey]: {
          open: true,
          passed: prev[ackKey]?.passed === true,
          submitting: false,
          selectedIndex: prev[ackKey]?.selectedIndex ?? null,
          feedback: prev[ackKey]?.feedback || '',
          error: false,
        },
      }));
      return;
    }
    await finalizeAck(ackKey, documentId);
  };

  const handleSelectQcmOption = async (ackKey, documentId, selectedIndex) => {
    if (!ackKey || !documentId || qcmState[ackKey]?.submitting) return;
    setQcmState((prev) => ({
      ...prev,
      [ackKey]: {
        ...(prev[ackKey] || {}),
        open: true,
        submitting: true,
        selectedIndex,
        error: false,
      },
    }));
    try {
      const res = await submitQcmAttempt({ documentId, selectedIndex });
      if (res.passed) {
        setQcmState((prev) => ({
          ...prev,
          [ackKey]: {
            open: false,
            passed: true,
            submitting: false,
            selectedIndex,
            feedback: res.message || "Réponse exacte, vous pouvez valider l'émargement.",
            error: false,
          },
        }));
        await finalizeAck(ackKey, documentId);
      } else {
        setQcmState((prev) => ({
          ...prev,
          [ackKey]: {
            open: true,
            passed: false,
            submitting: false,
            selectedIndex,
            feedback: 'Réponse inexacte, relisez le passage concerné et réessayez',
            error: true,
          },
        }));
      }
    } catch {
      setQcmState((prev) => ({
        ...prev,
        [ackKey]: {
          ...(prev[ackKey] || {}),
          open: true,
          passed: false,
          submitting: false,
          feedback: 'Réponse inexacte, relisez le passage concerné et réessayez',
          error: true,
        },
      }));
    }
  };

  return (
    <div className="h-screen w-full bg-white overflow-hidden flex flex-col">
      <header className="bg-slate-900 text-white pl-3.5 pr-10 py-2.5 flex items-center justify-between gap-2 shrink-0">
        <div className="min-w-0">
          <h1 className="font-semibold text-sm truncate">BOB — Conformité & Règlement</h1>
          <p className="text-[11px] text-slate-400 truncate">Réponses sourcées • Confidentialité préservée</p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              const next = view === 'inbox' ? 'chat' : 'inbox';
              setView(next);
              if (next === 'inbox') syncTrackedStatuses();
            }}
            className={`px-2 py-1 rounded-lg text-xs flex items-center gap-1 border transition ${
              view === 'inbox'
                ? 'bg-emerald-600 border-emerald-500 text-white'
                : 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700'
            }`}
            title="Suivi anonyme des questions transmises au référent"
          >
            <Inbox className="w-3.5 h-3.5" />
            <span>Suivi</span>
            {trackedItems.length > 0 && (
              <span
                className={`px-1.5 py-0.2 rounded-full text-[10px] font-semibold ${
                  unreadAnswersCount > 0
                    ? 'bg-emerald-400 text-slate-950'
                    : 'bg-slate-700 text-slate-200'
                }`}
              >
                {unreadAnswersCount > 0 ? `${unreadAnswersCount} rép.` : trackedItems.length}
              </span>
            )}
          </button>

          <div className="flex items-center gap-0.5 bg-slate-800 p-0.5 rounded-lg text-xs">
            <button
              onClick={() => setChannel('teams')}
              className={`px-1.5 py-1 rounded flex items-center gap-1 ${
                channel === 'teams' ? 'bg-indigo-600 text-white' : 'text-slate-300'
              }`}
              title="Mode Microsoft Teams"
            >
              <MessageSquare className="w-3 h-3" />
              Teams
            </button>
            <button
              onClick={() => setChannel('chrome_extension')}
              className={`px-1.5 py-1 rounded flex items-center gap-1 ${
                channel === 'chrome_extension' ? 'bg-indigo-600 text-white' : 'text-slate-300'
              }`}
              title="Mode Extension Chrome / Edge"
            >
              <Globe className="w-3 h-3" />
              Ext.
            </button>
          </div>
        </div>
      </header>
      <WidgetAuthBar onAuthChange={() => { syncTrackedStatuses(); syncPendingPushes(); }} />

      {pendingPushes.length > 0 && (
  <div className="mx-3.5 mt-3 p-3 rounded-xl bg-indigo-50 border border-indigo-200 space-y-2">
    <div className="flex items-center justify-between text-[11px] font-semibold text-indigo-700">
      <span>{pendingPushes[0].push_type === "quiz" ? "MICRO-SONDAGE RÉFÉRENT" : "MISE À JOUR À ÉMARGER"}</span>
      <span>{pendingPushes.length} en attente</span>
    </div>
    <p className="text-xs font-bold text-slate-900">{pendingPushes[0].title}</p>
    <p className="text-xs text-slate-700">{pendingPushes[0].body}</p>
    {pendingPushes[0].question_prompt && (
      <p className="text-xs font-semibold text-indigo-950 pt-0.5">{pendingPushes[0].question_prompt}</p>
    )}
    {(pendingPushes[0].file_url || pendingPushes[0].document_url) && (
      <a
        href={pendingPushes[0].file_url || pendingPushes[0].document_url}
        target="_blank"
        rel="noopener noreferrer"
        download
        className="inline-flex items-center text-xs font-medium text-indigo-700 underline hover:text-indigo-900"
      >
        Télécharger le document joint
      </a>
    )}
    {Array.isArray(pendingPushes[0].options_json) && pendingPushes[0].options_json.length > 0 ? (
      <div className="flex flex-col gap-2 pt-1">
        <div className="flex flex-col gap-1.5">
          {pendingPushes[0].options_json.map((opt, idx) => {
            const active = selectedPushOption === opt;
            return (
              <button
                key={idx}
                type="button"
                disabled={pushBusy}
                onClick={() => setSelectedPushOption(opt)}
                className={`text-left text-xs px-2.5 py-1.5 rounded-lg border text-slate-800 ${active ? "bg-indigo-100 border-indigo-500 font-semibold" : "bg-white border-indigo-200 hover:bg-indigo-50"}`}
              >
                {opt}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          disabled={pushBusy || !selectedPushOption}
          onClick={() => handlePushAction(pendingPushes[0], selectedPushOption, true)}
          className="w-full text-xs font-semibold py-1.5 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white"
        >
          J'ai répondu et j'émarge
        </button>
      </div>
    ) : (
      <button type="button" disabled={pushBusy} onClick={() => handlePushAction(pendingPushes[0], "ACK", true)} className="w-full text-xs font-semibold py-1.5 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white">J'ai lu et j'émarge</button>
    )}
    {pushFeedback && <p className="text-[11px] font-medium text-emerald-700">{pushFeedback}</p>}
  </div>
)}
      {view === 'inbox' ? (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-3 bg-slate-50">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                Suivi anonyme Référent Conformité
              </h2>
              <p className="text-[11px] text-slate-500">
                Tickets anonymes enregistrés localement sur ce navigateur.
              </p>
            </div>
            <button
              type="button"
              onClick={() => syncTrackedStatuses()}
              disabled={syncingInbox}
              className="text-xs bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 px-2.5 py-1 rounded-lg flex items-center gap-1"
            >
              <RefreshCw className={`w-3 h-3 ${syncingInbox ? 'animate-spin' : ''}`} />
              Actualiser
            </button>
          </div>

          {trackedItems.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-4 text-xs text-slate-500 text-center space-y-1">
              <p className="font-medium text-slate-700">Aucune demande transmise pour le moment</p>
              <p>
                Lorsqu’une question est hors base documentaire, cliquez sur « Oui, transmettre anonymement au référent » pour suivre sa réponse ici.
              </p>
            </div>
          ) : (
            trackedItems.map((item) => (
              <div
                key={item.query_id}
                className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-sm space-y-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-700">
                    Ticket anonyme #{item.reference}
                  </span>
                  {item.referent_answer ? (
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                      Réponse reçue
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-50 text-amber-800 border border-amber-200">
                      En attente du référent
                    </span>
                  )}
                </div>

                <p className="text-slate-800 font-medium">« {item.question_topic} »</p>

                {item.referent_answer && (
                  <div className="pt-2 border-t border-slate-100 space-y-2">
                    <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 space-y-1">
                      <p className="text-[11px] font-semibold text-indigo-700">
                        Réponse officielle — {item.answered_by_role || 'Référent Conformité'}
                      </p>
                      <div className="text-xs text-slate-800 space-y-1">
                        {renderFormattedText(item.referent_answer)}
                      </div>
                    </div>

                    {item.referent_acknowledged_at ? (
                      <div className="text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5 flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          Émargé le{' '}
                          {new Date(item.referent_acknowledged_at).toLocaleString('fr-FR')}
                          {item.referent_answer_sha256
                            ? ` • SHA-256 ${item.referent_answer_sha256.slice(0, 12)}…`
                            : ''}
                        </span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleAckReferentAnswer(item.query_id)}
                        disabled={refAckLoading[item.query_id]}
                        className="w-full text-[11px] font-medium text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg px-2.5 py-1.5 flex items-center justify-center gap-1.5 transition"
                      >
                        <FileCheck2 className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {refAckLoading[item.query_id]
                            ? 'Enregistrement de la preuve...'
                            : 'Émarger la réponse du référent (SHA-256)'}
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      ) : (
        <>
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 bg-slate-50">
            {messages.map((msg, idx) => {
              const primaryDocId =
                msg.sources?.[0]?.documentId || msg.sources?.[0]?.document_id || msg.sources?.[0]?.id;
              const ackKey = primaryDocId ? `${idx}:${primaryDocId}` : null;
              const currentAck = ackKey ? ackState[ackKey] : null;
              const currentEsc = escalateState[idx];
              const canAcknowledge = Boolean(primaryDocId) && !msg.canEscalate && !msg.escalation;

              return (
                <div
                  key={idx}
                  className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-sm ${
                      msg.role === 'user'
                        ? 'bg-indigo-600 text-white'
                        : msg.canEscalate
                          ? 'bg-amber-50 border border-amber-200 text-amber-950'
                          : 'bg-white border border-slate-200 text-slate-800 shadow-sm'
                    }`}
                  >
                    {msg.role === 'user' ? (
                      <p>{msg.text}</p>
                    ) : (
                      <div className="space-y-1">{renderFormattedText(msg.text)}</div>
                    )}

                    {msg.canEscalate && msg.queryId && (
                      <div className="mt-2.5 pt-2 border-t border-amber-200">
                        {typeof currentEsc === 'object' && currentEsc.status === 'sent' ? (
                          <div className="text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5 space-y-1">
                            <div className="flex items-center gap-1.5 font-medium">
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
                              <span>Transmise anonymement au {currentEsc.role}</span>
                            </div>
                            <p className="pl-5 text-emerald-700">
                              Réf. anonyme #{currentEsc.reference} • Suivez la réponse dans l’onglet « Suivi ».
                            </p>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleEscalate(idx, msg.queryId, msg.userQuestion)}
                            disabled={currentEsc === 'loading'}
                            className="w-full text-[11px] font-medium text-amber-950 bg-amber-100 hover:bg-amber-200 border border-amber-300 rounded-lg px-2.5 py-1.5 flex items-center justify-center gap-1.5 transition"
                          >
                            <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-amber-800" />
                            <span>
                              {currentEsc === 'loading'
                                ? 'Transmission anonyme en cours...'
                                : currentEsc === 'error'
                                  ? 'Échec — Réessayer la transmission anonyme'
                                  : 'Oui, transmettre anonymement au référent'}
                            </span>
                          </button>
                        )}
                      </div>
                    )}

                    {msg.sources && msg.sources.length > 0 && (
                      <div className="mt-2.5 pt-2 border-t border-slate-100 space-y-1.5">
                        {msg.sources.map((src, sIdx) => (
                          <div key={sIdx} className="text-[11px] text-slate-500 flex items-start gap-1">
                            <BookOpen className="w-3 h-3 mt-0.5 text-indigo-600 shrink-0" />
                            <span>
                              <strong>{src.title || src.module_code || 'Source'}</strong>
                              {src.version || src.page_number || src.page
                                ? ` (${[src.version, src.page_number || src.page ? `p.${src.page_number || src.page}` : ''].filter(Boolean).join(', ')})`
                                : ''}{' '}
                              — {src.origin || (src.document_id ? `doc ${src.document_id.slice(0, 8)}` : 'extrait')}
                            </span>
                          </div>
                        ))}

                        {canAcknowledge && (() => {
                          const primarySrc = msg.sources[0] || {};
                          const mq = primarySrc.micro_question && primarySrc.micro_question.enabled && Array.isArray(primarySrc.micro_question.options) && primarySrc.micro_question.options.length === 3
                            ? primarySrc.micro_question
                            : null;
                          const currentQcm = ackKey ? qcmState[ackKey] : null;
                          const needsQcmBeforeAck = Boolean(mq) && currentQcm?.passed !== true && !(typeof currentAck === 'object' && currentAck.status === 'signed');

                          return (
                            <div className="pt-1.5 space-y-2">
                              {typeof currentAck === 'object' && currentAck.status === 'signed' ? (
                                <div className="text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5 flex items-center gap-1.5">
                                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                  <span>
                                    Émargé à {currentAck.at} ({currentAck.docTitle})
                                    {currentAck.sha256 ? ` • SHA-256 ${currentAck.sha256.slice(0, 12)}…` : ''}
                                  </span>
                                </div>
                              ) : (
                                <>
                                  {needsQcmBeforeAck && currentQcm?.open && (
                                    <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 p-2.5 space-y-2 text-[11px] text-slate-800">
                                      <p className="font-semibold text-indigo-950">{mq.question}</p>
                                      <div className="space-y-1.5">
                                        {mq.options.map((opt, oIdx) => (
                                          <button
                                            key={oIdx}
                                            type="button"
                                            disabled={Boolean(currentQcm?.submitting)}
                                            onClick={() => handleSelectQcmOption(ackKey, primaryDocId, oIdx)}
                                            className="w-full text-left px-2.5 py-1.5 rounded-md border border-slate-200 bg-white hover:border-indigo-400 hover:bg-indigo-50/50 text-slate-800 transition disabled:opacity-50"
                                          >
                                            {opt}
                                          </button>
                                        ))}
                                      </div>
                                      {currentQcm?.feedback && (
                                        <p className={currentQcm.error ? "text-rose-700 font-medium" : "text-emerald-700 font-medium"}>
                                          {currentQcm.feedback}
                                        </p>
                                      )}
                                    </div>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => handleAck(ackKey, primaryDocId, mq)}
                                    disabled={currentAck === 'loading' || Boolean(currentQcm?.submitting)}
                                    className="w-full text-[11px] font-medium text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg px-2.5 py-1.5 flex items-center justify-center gap-1.5 transition"
                                  >
                                    <FileCheck2 className="w-3.5 h-3.5 shrink-0" />
                                    <span>
                                      {currentAck === 'loading'
                                        ? 'Enregistrement de la preuve...'
                                        : needsQcmBeforeAck
                                          ? 'Répondre à la micro-question pour émarger'
                                          : 'Émarger la prise de connaissance (SHA-256)'}
                                    </span>
                                  </button>
                                </>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {loading && (
              <div className="text-xs text-slate-500 italic px-2">BOB vérifie les textes applicables…</div>
            )}
          </div>

          {selectedExcerpt && (
            <div className="px-3 py-2.5 bg-indigo-50 border-t border-indigo-200 space-y-2 shrink-0">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold text-indigo-900">
                    Extrait sélectionné {selectedExcerpt.domain ? `(${selectedExcerpt.domain})` : ""}
                  </p>
                  <p className="text-xs text-slate-700 italic line-clamp-2 mt-0.5">
                    « {selectedExcerpt.text} »
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedExcerpt(null)}
                  className="text-xs text-slate-500 hover:text-slate-800 px-1.5 py-0.5 rounded"
                  title="Retirer l extrait"
                >
                  ×
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {[
                  "Est-ce conforme au règlement intérieur ?",
                  "Y a-t-il un risque RGPD ou confidentialité ?",
                  "Quelle règle s applique ici ?",
                ].map((preset, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => handleSend(preset)}
                    className="text-[11px] font-medium bg-white hover:bg-indigo-100 text-indigo-800 border border-indigo-200 px-2 py-1 rounded-lg transition"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="px-3 py-2 bg-white border-t border-slate-100 flex gap-1.5 overflow-x-auto shrink-0">
            {QUICK_QUESTIONS.map((q, i) => (
              <button
                key={i}
                onClick={() => handleSend(q)}
                className="text-[11px] bg-slate-100 hover:bg-slate-200 text-slate-700 px-2.5 py-1 rounded-full whitespace-nowrap transition"
              >
                {q}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSend();
            }}
            className="p-3 bg-white border-t border-slate-200 flex items-center gap-2 shrink-0"
          >
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={selectedExcerpt ? "Précisez votre question ou cliquez sur Envoyer..." : "Posez votre question réglementaire..."}
              className="flex-1 text-sm bg-slate-100 border border-slate-200 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <button
              type="submit"
              disabled={loading || (!question.trim() && !selectedExcerpt)}
              className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white p-2.5 rounded-xl transition"
              aria-label="Envoyer la question"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </>
      )}
    </div>
  );
}
