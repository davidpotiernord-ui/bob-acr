#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-https://bob-acr-api.osc-fr1.scalingo.io}"
PASS=0
FAIL=0

ok()   { echo "  [OK]   $1"; PASS=$((PASS+1)); }
fail() { echo "  [FAIL] $1"; FAIL=$((FAIL+1)); }

echo "=== OWASP Security Smoke Test : $BASE_URL ==="

# 1. /api/status sans fuite de métriques (OWASP API3)
STATUS_BODY=$(curl -sS "$BASE_URL/api/status")
if echo "$STATUS_BODY" | grep -q '"status":"ok"' && ! echo "$STATUS_BODY" | grep -qE 'tenants|documents|query_logs'; then
  ok "/api/status OK et sans fuite de métriques métier"
else
  fail "/api/status inattendu : $STATUS_BODY"
fi

# 2. Headers de sécurité Helmet
HEADERS=$(curl -sS -I "$BASE_URL/api/status" | tr -d '\r' | tr '[:upper:]' '[:lower:]')
for h in "strict-transport-security:" "x-content-type-options: nosniff" "x-frame-options:" "content-security-policy:"; do
  if echo "$HEADERS" | grep -q "$h"; then
    ok "Header présent : $h"
  else
    fail "Header manquant : $h"
  fi
done

# 3. Rejet CORS sur origine non autorisée
CORS_HDR=$(curl -sS -I -H "Origin: https://evil.example.com" "$BASE_URL/api/status" | tr -d '\r' | grep -i "access-control-allow-origin" || true)
if [ -z "$CORS_HDR" ]; then
  ok "CORS bloque https://evil.example.com"
else
  fail "CORS permissif détecté : $CORS_HDR"
fi

# 4. Accès non authentifiés refusés (401)
for route in "/api/admin/overview" "/api/admin/referents" "/api/admin/domains" "/api/documents" "/api/provider/tenants"; do
  CODE=$(curl -sS -o /dev/null -w "%{http_code}" "$BASE_URL$route")
  if [ "$CODE" = "401" ] || [ "$CODE" = "403" ]; then
    ok "GET $route bloqué sans token (HTTP $CODE)"
  else
    fail "GET $route accessible sans token (HTTP $CODE)"
  fi
done

# 5. Test optionnel OWASP API5 si un token collaborateur non-admin est fourni
if [ -n "${NON_ADMIN_TOKEN:-}" ]; then
  CODE=$(curl -sS -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $NON_ADMIN_TOKEN" "$BASE_URL/api/admin/overview")
  if [ "$CODE" = "403" ]; then
    ok "GET /api/admin/overview bloqué pour non-admin (HTTP 403)"
  else
    fail "GET /api/admin/overview non bloqué pour non-admin (HTTP $CODE)"
  fi
fi

echo "=== Résultat : $PASS OK / $FAIL FAIL ==="
[ "$FAIL" -eq 0 ]
