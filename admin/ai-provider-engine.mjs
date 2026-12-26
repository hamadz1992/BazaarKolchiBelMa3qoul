const PROVIDER_IDS = Object.freeze(["anthropic", "openai", "gemini", "ollama"]);

const ERROR_CLASSES = Object.freeze([
  "quota_exhausted",
  "rate_limited",
  "auth_error",
  "permission_error",
  "network_error",
  "provider_unavailable",
  "invalid_request",
  "unknown_error"
]);

const QUOTA_CODES = new Set([
  "insufficient_quota",
  "credit_balance_exhausted",
  "billing_hard_limit_reached",
  "quota_exceeded",
  "resource_exhausted_quota"
]);

const AUTH_CODES = new Set([
  "invalid_api_key",
  "authentication_error",
  "unauthorized",
  "api_key_invalid",
  "invalid_credentials"
]);

const NETWORK_CODES = new Set([
  "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH",
  "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT", "FETCH_FAILED"
]);

const text = value => String(value ?? "").toLowerCase();
const compactCode = value => text(value).trim().replace(/[\s-]+/g, "_");

export function classifyProviderError(providerId, error = {}) {
  if (!PROVIDER_IDS.includes(providerId)) throw new TypeError("unknown_provider");
  const status = Number(error.status ?? error.statusCode ?? error.response?.status ?? 0);
  const code = compactCode(error.code ?? error.error?.code ?? error.response?.data?.error?.code);
  const type = compactCode(error.type ?? error.error?.type ?? error.response?.data?.error?.type);
  const message = text(error.message ?? error.error?.message ?? error.response?.data?.error?.message);
  const quotaSignal = QUOTA_CODES.has(code) || QUOTA_CODES.has(type)
    || /credit_balance_exhausted|insufficient_quota|billing hard limit|quota (has been )?exhausted|free tier quota.*exceeded/.test(message);
  if (quotaSignal) return { classification: "quota_exhausted", retryable: false, status: status || null, code: code || type || null };
  if (status === 401 || AUTH_CODES.has(code) || AUTH_CODES.has(type)) {
    return { classification: "auth_error", retryable: false, status: status || null, code: code || type || null };
  }
  if (status === 403 || /permission|access denied|not authorized/.test(message)) {
    return { classification: "permission_error", retryable: false, status: status || null, code: code || type || null };
  }
  if (NETWORK_CODES.has(String(error.code || "").toUpperCase()) || /fetch failed|network error|connection reset|connection refused|timed out|socket hang up/.test(message)) {
    return { classification: "network_error", retryable: true, status: status || null, code: code || null };
  }
  if (status === 429 || /rate_limit|rate limit|too many requests/.test(code + " " + type + " " + message)) {
    return { classification: "rate_limited", retryable: true, status: status || null, code: code || type || null };
  }
  if ([502, 503, 504, 529].includes(status) || /overloaded|temporarily unavailable|server_error/.test(code + " " + type + " " + message)) {
    return { classification: "provider_unavailable", retryable: true, status: status || null, code: code || type || null };
  }
  if (status >= 400 && status < 500) {
    return { classification: "invalid_request", retryable: false, status, code: code || type || null };
  }
  return { classification: "unknown_error", retryable: false, status: status || null, code: code || type || null };
}

/**
 * Cloud providers are blocked unless the caller can prove that this exact
 * request is covered by free quota and paid billing is disabled. Local Ollama
 * is free only when it points to a trusted local gateway, never an arbitrary URL.
 */
export function isFreeInvocationAllowed(providerId, evidence = {}) {
  if (!PROVIDER_IDS.includes(providerId)) return false;
  if (providerId === "ollama") {
    return evidence.transport === "paired_local_gateway"
      && evidence.gatewayVerified === true
      && evidence.tlsVerified === true;
  }
  return evidence.freeTierVerified === true
    && evidence.freeQuotaRemaining > 0
    && evidence.billingDisabled === true
    && evidence.providerTermsAccepted === true;
}

export function chooseProviderRoute({ primaryProvider, fallbackProvider, autoSwitch = false, failure, fallbackEvidence } = {}) {
  if (!PROVIDER_IDS.includes(primaryProvider)) throw new TypeError("invalid_primary_provider");
  if (fallbackProvider != null && !PROVIDER_IDS.includes(fallbackProvider)) throw new TypeError("invalid_fallback_provider");
  const classification = failure?.classification || "unknown_error";
  if (classification === "auth_error" || classification === "permission_error" || classification === "invalid_request") {
    return { action: "halt", provider: primaryProvider, reason: classification };
  }
  if (classification === "rate_limited" || classification === "network_error") {
    return { action: "retry_later", provider: primaryProvider, reason: classification };
  }
  if (["quota_exhausted", "provider_unavailable"].includes(classification) && autoSwitch && fallbackProvider && fallbackProvider !== primaryProvider) {
    if (isFreeInvocationAllowed(fallbackProvider, fallbackEvidence)) {
      return { action: "fallback", provider: fallbackProvider, reason: classification };
    }
    return { action: "queue", provider: null, reason: "no_verified_free_fallback" };
  }
  if (classification === "quota_exhausted" || classification === "provider_unavailable") {
    return { action: "queue", provider: null, reason: classification };
  }
  return { action: "halt", provider: primaryProvider, reason: classification };
}

export function createTaskCheckpoint({ taskId, agentId, conversationId = null, context = {}, results = [], nextStep = null } = {}) {
  if (!taskId || !agentId) throw new TypeError("task_and_agent_required");
  return Object.freeze({
    taskId: String(taskId),
    agentId: String(agentId),
    conversationId: conversationId == null ? null : String(conversationId),
    context: structuredClone(context),
    results: structuredClone(results),
    nextStep: nextStep == null ? null : String(nextStep),
    checkpointedAt: new Date().toISOString(),
    schemaVersion: 1
  });
}

export const AI_PROVIDER_IDS = PROVIDER_IDS;
export const AI_PROVIDER_ERROR_CLASSES = ERROR_CLASSES;
