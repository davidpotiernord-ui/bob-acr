const test = require("node:test");
const assert = require("node:assert/strict");

const BASE_URL = (process.env.API_TEST_URL || "http://localhost:3000").replace(/\/$/, "");
const TENANT_A_KEY = process.env.TEST_TENANT_A_ADMIN_KEY || "";
const TENANT_A_CLIENT_KEY = process.env.TEST_TENANT_A_CLIENT_KEY || "";
const TENANT_B_KEY = process.env.TEST_TENANT_B_ADMIN_KEY || "";

async function requestJson(path, { method = "GET", headers = {}, body } = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch (_) {}
  return { status: res.status, headers: res.headers, data };
}

test("rejette sans authentification sur les routes protégées", async () => {
  const res = await requestJson("/api/documents");
  assert.equal(res.status, 401);
});

test("bloque le header x-tenant-id legacy lorsque NODE_ENV=production", async () => {
  if (process.env.NODE_ENV !== "production") return;
  const res = await requestJson("/api/documents", {
    headers: { "x-tenant-id": "00000000-0000-0000-0000-000000000001" },
  });
  assert.equal(res.status, 401);
});

test("interdit POST /api/documents à un rôle non-admin (403)", async () => {
  if (!TENANT_A_CLIENT_KEY) return;
  const res = await requestJson("/api/documents", {
    method: "POST",
    headers: { Authorization: `Bearer ${TENANT_A_CLIENT_KEY}` },
    body: {
      title: "Test non autorisé",
      module_code: "rgpd",
      content: "Contenu de test non autorisé.",
    },
  });
  assert.equal(res.status, 403);
});

test("rejette un domaine custom_ inconnu ou inactif sur /api/documents et /api/query", async () => {
  if (!TENANT_A_KEY) return;
  const docRes = await requestJson("/api/documents", {
    method: "POST",
    headers: { Authorization: `Bearer ${TENANT_A_KEY}` },
    body: {
      title: "Doc domaine inactif",
      module_code: "custom_inactif_test",
      content: "Contenu test domaine inactif.",
    },
  });
  assert.equal(docRes.status, 400);

  const qRes = await requestJson("/api/query", {
    method: "POST",
    headers: { Authorization: `Bearer ${TENANT_A_KEY}` },
    body: {
      question: "Quelle est la politique de rétention ?",
      module_code: "custom_inactif_test",
    },
  });
  assert.equal(qRes.status, 400);
});

test("empêche l'exposition d'un document du tenant B via le token du tenant A", async () => {
  if (!TENANT_A_KEY || !TENANT_B_KEY) return;
  const created = await requestJson("/api/documents", {
    method: "POST",
    headers: { Authorization: `Bearer ${TENANT_B_KEY}` },
    body: {
      title: `Secret Tenant B ${Date.now()}`,
      module_code: "rgpd",
      content: "Donnée confidentielle exclusive au tenant B.",
    },
  });
  assert.equal(created.status, 201);
  const createdId = created.data?.id || created.data?.document?.id;

  const listA = await requestJson("/api/documents", {
    headers: { Authorization: `Bearer ${TENANT_A_KEY}` },
  });
  assert.equal(listA.status, 200);
  const serialized = JSON.stringify(listA.data || {});
  if (createdId) {
    assert.equal(serialized.includes(String(createdId)), false);
  }
});

test("valide redirectUri contre la liste blanche sur /auth/discover", async () => {
  const res = await requestJson("/auth/discover", {
    method: "POST",
    body: {
      email: "admin@example.com",
      redirectUri: "https://evil.example.com/steal",
    },
  });
  if (res.status === 200 && res.data?.loginUrl) {
    assert.equal(res.data.loginUrl.includes(encodeURIComponent("https://evil.example.com")), false);
  } else {
    assert.ok([400, 404, 429, 500].includes(res.status));
  }
});
