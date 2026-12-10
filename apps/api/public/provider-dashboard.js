const API_URL = "/api/provider/stats";
const MOCK_DATA = {
  generatedAt: new Date().toISOString(),
  global: {
    active_clients_count: 1, total_active_accounts: 12, active_users_30d: 2,
    total_queries: 63, queries_30d: 63, unanswered_rate_pct: 23.81,
    escalation_rate_pct: 15.87, avg_confidence_score: 0.767, total_acknowledgments: 7,
    avg_acknowledgments_per_client: 7.0, total_vector_storage_mb: 0.06,
    avg_storage_per_client_mb: 0.06, total_tokens: 0, total_llm_cost_eur: 0, unresolved_errors: 0
  },
  domains: [], channels: [], tenants: []
};
let currentData = MOCK_DATA;
const tokenInput = document.getElementById("token-input");
tokenInput.value = localStorage.getItem("bob_provider_token") || "";
tokenInput.addEventListener("change", () => localStorage.setItem("bob_provider_token", tokenInput.value.trim()));
function esc(s) { return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
function relTime(iso) {
  if (!iso) return "Aucune activité";
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 60) return "Il y a " + mins + " min";
  const h = Math.floor(mins / 60);
  return h < 24 ? "Il y a " + h + " h" : "Il y a " + Math.floor(h / 24) + " j";
}
function isSilent(iso) { return !iso || (Date.now() - new Date(iso).getTime()) / 86400000 >= 14; }
function renderAll(data, isMock) {
  currentData = data;
  document.getElementById("mock-badge").style.display = isMock ? "inline-block" : "none";
  document.getElementById("last-sync").textContent = "Dernière synchronisation : " + new Date(data.generatedAt).toLocaleString("fr-FR");
  const g = data.global;
  const actPct = g.total_active_accounts ? Math.round((g.active_users_30d / g.total_active_accounts) * 100) : 0;
  const cards = [
    { title: "Clients Actifs", value: g.active_clients_count, detail: "Tenants isolés en production", color: "#2563eb" },
    { title: "Utilisateurs Actifs (30j)", value: g.active_users_30d + " / " + g.total_active_accounts, detail: "Taux d'activation : " + actPct + " %", color: "#0d9488" },
    { title: "Requêtes Utilisateurs", value: Number(g.total_queries).toLocaleString("fr-FR"), detail: Number(g.queries_30d).toLocaleString("fr-FR") + " sur 30j · Sans rép. : " + g.unanswered_rate_pct + " %", color: "#4f46e5" },
    { title: "Émargements Totaux", value: Number(g.total_acknowledgments).toLocaleString("fr-FR"), detail: "Moyenne : " + g.avg_acknowledgments_per_client + " / client", color: "#16a34a" },
    { title: "Stockage Vectoriel", value: g.total_vector_storage_mb + " Mo", detail: "Moyenne : " + g.avg_storage_per_client_mb + " Mo / client", color: "#7c3aed" },
    { title: "Coût Tokens LLM", value: Number(g.total_llm_cost_eur || 0).toFixed(2) + " €", detail: Number(g.total_tokens || 0).toLocaleString("fr-FR") + " tokens Mistral", color: "#d97706" },
    { title: "Alertes & Erreurs", value: g.unresolved_errors, detail: "Confiance RAG moy. : " + (Number(g.avg_confidence_score) * 100).toFixed(1) + " %", color: Number(g.unresolved_errors) > 0 ? "#dc2626" : "#16a34a" }
  ];
  document.getElementById("kpi-grid").innerHTML = cards.map(c =>
    `<div class="kpi-card" style="border-top-color:${c.color}"><div class="kpi-title">${esc(c.title)}</div><div class="kpi-value">${esc(c.value)}</div><div class="kpi-detail">${esc(c.detail)}</div></div>`
  ).join("");
  const domains = data.domains || [];
  const maxQ = Math.max(...domains.map(d => Number(d.total_queries)), 1);
  document.getElementById("domain-list").innerHTML = domains.map(d => {
    const pct = Math.max(4, Math.round((Number(d.total_queries) / maxQ) * 100));
    return `<div><div class="domain-meta"><div class="domain-left"><span class="domain-label">${esc(d.domain_label)}</span><span class="tag ${d.is_custom ? "tag-custom" : "tag-std"}">${d.is_custom ? "Custom" : "Standard"}</span><span class="muted">${d.clients_using_domain} client(s)</span></div><div><strong>${Number(d.total_queries).toLocaleString("fr-FR")} req.</strong> <span class="muted">(${d.queries_30d} / 30j · ${d.unanswered_rate_pct} % sans rép.)</span></div></div><div class="progress-track"><div class="progress-fill" style="width:${pct}%;background:${d.is_custom ? "#8b5cf6" : "#2563eb"}"></div></div></div>`;
  }).join("");
  const chNames = { chrome_extension: "Extension Chrome / Edge", teams: "Microsoft Teams", teams_widget: "Widget Microsoft Teams", browser_extension: "Extension Chrome / Edge", web: "Portail Web" };
  document.getElementById("channel-list").innerHTML = (data.channels || []).map(ch =>
    `<div class="channel-box"><div class="channel-top"><span>${esc(chNames[ch.channel] || ch.channel)}</span><span style="color:#2563eb">${ch.share_pct} %</span></div><div class="channel-sub"><span>${Number(ch.total_queries).toLocaleString("fr-FR")} requêtes (${ch.queries_30d} sur 30j)</span><span>Confiance : ${(Number(ch.avg_confidence) * 100).toFixed(1)} %</span></div></div>`
  ).join("");
  const silentCount = (data.tenants || []).filter(t => isSilent(t.last_activity_at)).length;
  const customTotal = (data.tenants || []).reduce((s, t) => s + Number(t.custom_domains || 0), 0);
  document.getElementById("vigilance-list").innerHTML =
    `<li><strong>Escalades référents :</strong> ${g.escalation_rate_pct} % des requêtes transmises aux référents conformité.</li>` +
    `<li><strong>Clients silencieux (+14j) :</strong> ${silentCount} client(s) à relancer.</li>` +
    `<li><strong>Domaines custom actifs :</strong> ${customTotal} domaine(s) sur mesure déployé(s).</li>`;
  renderTenants();
}
function getFilteredTenants() {
  const q = document.getElementById("search-input").value.toLowerCase();
  const plan = document.getElementById("plan-filter").value;
  const sort = document.getElementById("sort-select").value;
  return (currentData.tenants || [])
    .filter(t => (t.client_name.toLowerCase().includes(q) || t.slug.toLowerCase().includes(q)) && (plan === "all" || t.plan_tier === plan))
    .sort((a, b) => Number(b[sort] || 0) - Number(a[sort] || 0));
}
function csvCell(v) {
  let s = String(v ?? "");
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}
function exportTenantsCsv() {
  const rows = getFilteredTenants();
  const headers = ["Client","Slug","Offre","Domaines actifs","Domaines standard","Domaines custom","Quota illimite","Users actifs 30j","Users total","Requetes 30j","Requetes totales","Emargements","Stockage Mo","Docs indexes","Cout LLM EUR","Tokens total","Derniere activite"];
  const lines = [headers.map(csvCell).join(";")].concat(rows.map(t => [t.client_name,t.slug,t.plan_tier,t.total_active_domains,t.standard_domains,t.custom_domains,t.unlimited_custom_domains?"oui":"non",t.active_users_30d,t.total_users,t.queries_30d,t.total_queries,t.total_acknowledgments,t.storage_mb,t.indexed_docs,Number(t.llm_cost_eur||0).toFixed(2),Number(t.total_tokens||0),t.last_activity_at||""].map(csvCell).join(";")));
  const blob = new Blob(["﻿" + lines.join("\\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "bob-acr-clients-" + new Date().toISOString().slice(0,10) + ".csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function renderTenants() {
  const list = getFilteredTenants();
  document.getElementById("table-title").textContent = "Détail par Client (" + list.length + ")";
  document.getElementById("tenants-tbody").innerHTML = list.map(t => {
    const silent = isSilent(t.last_activity_at);
    return `<tr><td><div><strong>${esc(t.client_name)}</strong>${Number(t.unresolved_errors) > 0 ? `<span class="pill pill-err">${t.unresolved_errors} err.</span>` : ""}${silent ? `<span class="pill pill-silent">Silencieux</span>` : ""}</div><div class="slug">${esc(t.slug)}</div></td><td><span class="pill">${esc(t.plan_tier)}</span></td><td class="right">
      <strong>${t.total_active_domains}</strong> <span class="muted">(${t.standard_domains} / ${t.custom_domains})</span>
      <div style="margin-top:4px;">
        <button class="btn-unlimited" data-tenant-id="${esc(t.tenant_id)}" data-next="${t.unlimited_custom_domains ? "false" : "true"}" style="font-size:11px;padding:2px 8px;border-radius:4px;cursor:pointer;border:1px solid ${t.unlimited_custom_domains ? "#7c3aed" : "#cbd5e1"};background:${t.unlimited_custom_domains ? "#f3e8ff" : "#f8fafc"};color:${t.unlimited_custom_domains ? "#6d28d9" : "#475569"};font-weight:600;">
          ${t.unlimited_custom_domains ? "∞ Illimité (Désactiver)" : "Quota : 1 (Passer en ∞)"}
        </button>
      </div>
    </td><td class="right"><strong>${t.active_users_30d}</strong> <span class="muted">/ ${t.total_users}</span></td><td class="right"><strong>${Number(t.queries_30d).toLocaleString("fr-FR")}</strong> <span class="muted">/ ${Number(t.total_queries).toLocaleString("fr-FR")}</span></td><td class="right"><strong>${Number(t.total_acknowledgments).toLocaleString("fr-FR")}</strong></td><td class="right"><strong>${t.storage_mb} Mo</strong> <span class="muted">(${t.indexed_docs} docs)</span></td><td class="right"><strong>${Number(t.llm_cost_eur || 0).toFixed(2)} €</strong> <span class="muted">(${Math.round(Number(t.total_tokens || 0) / 1000)}k tok.)</span></td><td class="right" style="color:${silent ? "#b45309" : "#475569"};font-weight:${silent ? "600" : "400"}">${relTime(t.last_activity_at)}</td></tr>`;
  }).join("");
}
async function loadStats(refresh = false) {
  const btn = document.getElementById("btn-refresh");
  btn.disabled = true;
  try {
    const token = tokenInput.value.trim();
    const res = await fetch(refresh ? API_URL + "?refresh=true" : API_URL, { headers: token ? { Authorization: "Bearer " + token } : {} });
    if (!res.ok) throw new Error("HTTP " + res.status);
    renderAll(await res.json(), false);
  } catch (e) { renderAll(MOCK_DATA, true); } finally { btn.disabled = false; }
}
document.getElementById("btn-refresh").addEventListener("click", () => loadStats(true));
document.getElementById("search-input").addEventListener("input", renderTenants);
document.getElementById("plan-filter").addEventListener("change", renderTenants);
document.getElementById("sort-select").addEventListener("change", renderTenants);
loadStats(false);
document.getElementById("btn-export-csv")?.addEventListener("click", exportTenantsCsv);

document.getElementById("tenants-tbody").addEventListener("click", async (e) => {
  const btn = e.target.closest(".btn-unlimited");
  if (!btn) return;
  const tenantId = btn.dataset.tenantId;
  const nextVal = btn.dataset.next === "true";
  const token = tokenInput.value.trim();
  if (!token) { alert("Renseignez d'abord le Token Provider en haut à droite."); return; }
  btn.disabled = true;
  btn.textContent = "Mise à jour...";
  try {
    const res = await fetch("/api/provider/tenants/" + encodeURIComponent(tenantId) + "/custom-domains", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ unlimitedCustomDomains: nextVal })
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    await loadStats(true);
  } catch (err) {
    alert("Erreur lors de la mise à jour du quota : " + err.message);
  } finally {
    setTimeout(() => { btn.disabled = false; }, 800);
  }
});


function escHtml(s) {
return String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
function getProviderToken() {
const el = document.getElementById("provider-token-input") || document.querySelector('input[type="password"], input[id*="token"]');
return el ? el.value.trim() : "";
}
function renderSharedDocumentsRows(docs) {
  const tbody = document.getElementById("shared-docs-tbody");
  if (!tbody) return;
  const list = docs || [];
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:#64748b;">Aucun document dans le socle mutualisé pour ce filtre.</td></tr>';
    return;
  }
  tbody.innerHTML = list.map(d => {
    const nextStatus = d.status === "published" ? "archived" : "published";
    const nextLabel = d.status === "published" ? "Archiver" : "Publier";
    return '<tr>' +
      '<td><strong>' + escHtml(d.title) + '</strong><br><span style="font-size:11px;color:#64748b;">' + escHtml(String(d.sha256_hash || "").slice(0, 12)) + '</span></td>' +
      '<td>' + escHtml(d.module_code) + '</td>' +
      '<td>' + escHtml(d.version) + '</td>' +
      '<td>' + escHtml(d.audience_scope || "all") + '</td>' +
      '<td>' + escHtml(d.status) + '</td>' +
      '<td class="right">' + Number(d.chunks_count || 0) + '</td>' +
      '<td class="right"><button type="button" class="btn-toggle-shared-status" data-doc-id="' + escHtml(d.id) + '" data-next-status="' + nextStatus + '" style="padding:4px 8px;border-radius:5px;border:1px solid #cbd5e1;background:#ffffff;color:#0f172a;font-size:11px;font-weight:600;cursor:pointer;margin-right:6px;">' + nextLabel + '</button><button type="button" class="btn-delete-shared-doc" data-doc-id="' + escHtml(d.id) + '" data-doc-title="' + escHtml(d.title) + '" style="padding:4px 8px;border-radius:5px;border:1px solid #fecaca;background:#fef2f2;color:#b91c1c;font-size:11px;font-weight:600;cursor:pointer;">Supprimer</button></td>' +
      '</tr>';
  }).join("");
}

async function loadSharedDocuments() {
  const tbody = document.getElementById("shared-docs-tbody");
  const fb = document.getElementById("shared-doc-feedback");
  if (!tbody) return;
  const token = getProviderToken();
  if (!token) {
    allSharedDocsCache = [];
    syncModuleFilterOptions([]);
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:#64748b;">Renseignez le Token Provider pour charger le socle mutualisé.</td></tr>';
    return;
  }
  try {
    const res = await fetch("/api/provider/shared-documents", {
      headers: { Authorization: "Bearer " + token }
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    const docs = data.documents || [];
    allSharedDocsCache = docs;
    syncModuleFilterOptions(docs);
    if (!docs.length) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:#64748b;">Aucun document dans le socle mutualisé.</td></tr>';
      return;
    }
    renderSharedDocumentsRows(getFilteredSharedDocs(allSharedDocsCache));
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:#b91c1c;">Erreur chargement socle : ' + escHtml(err.message) + '</td></tr>';
    if (fb) fb.textContent = err.message;
  }
}

document.getElementById("shared-module-filter")?.addEventListener("change", () => {
  renderSharedDocumentsRows(getFilteredSharedDocs(allSharedDocsCache));
});
document.getElementById("btn-reload-shared-docs")?.addEventListener("click", loadSharedDocuments);

document.getElementById("shared-doc-form")?.addEventListener("submit", async (e) => {
e.preventDefault();
const fb = document.getElementById("shared-doc-feedback");
const btn = document.getElementById("btn-publish-shared-doc");
const token = getProviderToken();
if (!token) { alert("Renseignez d'abord le Token Provider en haut à droite."); return; }
const payload = {
module_code: resolveSelectedModuleCode(),
title: document.getElementById("shared-doc-title").value.trim(),
version: document.getElementById("shared-doc-version").value.trim() || "1.0",
audience_scope: document.getElementById("shared-doc-audience").value.trim() || "all",
status: document.getElementById("shared-doc-status").value,
content: document.getElementById("shared-doc-content").value.trim()
};
if (btn) btn.disabled = true;
if (fb) { fb.style.color = "#475569"; fb.textContent = "Publication et indexation en cours..."; }
try {
const res = await fetch("/api/provider/shared-documents", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
  body: JSON.stringify(payload)
});
const body = await res.json().catch(() => ({}));
if (!res.ok) throw new Error(body.error || ("HTTP " + res.status));
document.getElementById("shared-doc-title").value = "";
document.getElementById("shared-doc-content").value = "";
if (fb) { fb.style.color = "#15803d"; fb.textContent = "Document publié et indexé (" + (body.chunks_count ?? "OK") + " chunks)."; }
  await loadSharedDocuments();
} catch (err) {
  if (fb) { fb.style.color = "#b91c1c"; fb.textContent = "Erreur publication : " + err.message; }
} finally {
  if (btn) btn.disabled = false;
}
});

moduleFilterEl?.addEventListener("change", () => {
  if (typeof renderSharedDocuments === "function") {
    renderSharedDocuments(getFilteredSharedDocs(allSharedDocsCache));
  }
});
document.getElementById("shared-docs-tbody")?.addEventListener("click", async (e) => {
const delBtn = e.target.closest(".btn-delete-shared-doc");
if (!delBtn) return;
const token = getProviderToken();
if (!token) { alert("Renseignez d'abord le Token Provider en haut à droite."); return; }
const title = delBtn.dataset.docTitle || "ce document";
if (!confirm("Supprimer définitivement le document mutualisé « " + title + " » et ses chunks ?")) return;
delBtn.disabled = true;
try {
const res = await fetch("/api/provider/shared-documents/" + encodeURIComponent(delBtn.dataset.docId), {
  method: "DELETE",
  headers: { Authorization: "Bearer " + token }
});
if (!res.ok) throw new Error("HTTP " + res.status);
await loadSharedDocuments();
  } catch (err) {
    alert("Erreur suppression : " + err.message);
    delBtn.disabled = false;
  }
});

const moduleSelect = document.getElementById("shared-doc-module");
const moduleCustomInput = document.getElementById("shared-doc-module-custom");
moduleSelect?.addEventListener("change", () => {
if (!moduleCustomInput) return;
const isCustom = moduleSelect.value === "__custom__";
moduleCustomInput.style.display = isCustom ? "block" : "none";
if (isCustom) moduleCustomInput.focus();
});

function resolveSelectedModuleCode() {
if (!moduleSelect) return "socle_ri";
if (moduleSelect.value === "__custom__") {
return (moduleCustomInput?.value || "").trim() || "socle_ri";
}
return moduleSelect.value;
}

async function extractPdfText(file) {
const pdfjsLib = window.pdfjsLib;
if (!pdfjsLib) throw new Error("pdf.js non chargé (vérifiez l'accès réseau ou utilisez un fichier .txt/.md).");
if (pdfjsLib.GlobalWorkerOptions && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
pdfjsLib.GlobalWorkerOptions.workerSrc = "/provider-assets/vendor/pdfjs/pdf.worker.min.js";
}
const buf = await file.arrayBuffer();
const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
const pages = [];
for (let p = 1; p <= pdf.numPages; p += 1) {
const page = await pdf.getPage(p);
const tc = await page.getTextContent();
const text = tc.items.map(it => ("str" in it ? it.str : "")).join(" ").replace(/\s+/g, " ").trim();
if (text) pages.push("[Page " + p + "] " + text);
}
return pages.join("\n\n");
}

document.getElementById("shared-doc-file")?.addEventListener("change", async (e) => {
const file = e.target.files?.[0];
const fileStatus = document.getElementById("shared-doc-file-status");
const titleInput = document.getElementById("shared-doc-title");
const contentArea = document.getElementById("shared-doc-content");
if (!file) return;
if (fileStatus) { fileStatus.style.color = "#475569"; fileStatus.textContent = "Extraction du texte de " + file.name + "..."; }
try {
const isPdf = file.name.toLowerCase().endsWith(".pdf") || file.type === "application/pdf";
const extracted = isPdf ? await extractPdfText(file) : await file.text();
if (!extracted || !extracted.trim()) {
  throw new Error("Aucun texte extractible (PDF scanné en image ?).");
}
if (titleInput && !titleInput.value.trim()) {
  titleInput.value = file.name.replace(/\.[^.]+$/, "");
}
if (contentArea) {
  contentArea.value = extracted.trim();
}
if (fileStatus) {
  fileStatus.style.color = "#15803d";
  fileStatus.textContent = file.name + " (" + extracted.trim().length + " caractères extraits)";
}
} catch (err) {
if (fileStatus) {
  fileStatus.style.color = "#b91c1c";
  fileStatus.textContent = "Erreur import : " + err.message;
}
}
});

loadSharedDocuments();

document.getElementById("shared-docs-tbody")?.addEventListener("click", async (e) => {
const btn = e.target.closest(".btn-toggle-shared-status");
if (!btn) return;
const token = getProviderToken();
if (!token) { alert("Renseignez d'abord le Token Provider en haut à droite."); return; }
btn.disabled = true;
try {
const res = await fetch("/api/provider/shared-documents/" + encodeURIComponent(btn.dataset.docId) + "/status", {
  method: "PATCH",
  headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
  body: JSON.stringify({ status: btn.dataset.nextStatus })
});
if (!res.ok) throw new Error("HTTP " + res.status);
await loadSharedDocuments();
} catch (err) {
alert("Erreur changement statut : " + err.message);
} finally {
btn.disabled = false;
}
});

loadSharedDocuments();

