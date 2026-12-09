const db = require("./db");

async function logProviderError(payload = {}) {
  const safePayload = {
    tenantId: payload.tenantId || null,
    category: payload.category || "api_gateway",
    severity: payload.severity || "error",
    errorCode: String(payload.errorCode || "PROVIDER_ERROR").slice(0, 80),
    httpStatus: Number.isInteger(payload.httpStatus) ? payload.httpStatus : null,
    summary: String(payload.summary || "Erreur fournisseur").slice(0, 1000),
    endpoint: String(payload.endpoint || "").slice(0, 200),
    recommendedAction: payload.recommendedAction ? String(payload.recommendedAction).slice(0, 500) : null,
  };

  console.error("[ProviderError]", JSON.stringify(safePayload));

  try {
    await db.query(
      `INSERT INTO provider_errors (
         tenant_id,
         category,
         severity,
         error_code,
         http_status,
         summary,
         endpoint,
         recommended_action
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        safePayload.tenantId,
        safePayload.category,
        safePayload.severity,
        safePayload.errorCode,
        safePayload.httpStatus,
        safePayload.summary,
        safePayload.endpoint,
        safePayload.recommendedAction,
      ]
    );
  } catch (err) {
    console.error("[ProviderError:DBFallbackFailed]", err?.message || err);
  }
}

module.exports = { logProviderError };
