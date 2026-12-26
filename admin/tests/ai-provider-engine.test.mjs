import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyProviderError,
  isFreeInvocationAllowed,
  chooseProviderRoute,
  createTaskCheckpoint
} from "../ai-provider-engine.mjs";

test("does not misclassify generic 429 as exhausted quota", () => {
  assert.equal(classifyProviderError("openai", { status: 429, code: "rate_limit_exceeded" }).classification, "rate_limited");
});

test("classifies explicit exhausted credits separately", () => {
  assert.equal(classifyProviderError("openai", { status: 429, code: "credit_balance_exhausted" }).classification, "quota_exhausted");
});

test("distinguishes authentication and network errors", () => {
  assert.equal(classifyProviderError("gemini", { status: 401 }).classification, "auth_error");
  assert.equal(classifyProviderError("anthropic", { code: "ECONNRESET" }).classification, "network_error");
});

test("cloud providers fail closed without verified free quota and disabled billing", () => {
  assert.equal(isFreeInvocationAllowed("gemini", { freeTierVerified: true, freeQuotaRemaining: 10 }), false);
  assert.equal(isFreeInvocationAllowed("openai", { freeTierVerified: true, freeQuotaRemaining: 10, billingDisabled: true, providerTermsAccepted: true }), true);
});

test("Ollama requires a verified paired local gateway", () => {
  assert.equal(isFreeInvocationAllowed("ollama", { transport: "public_url", gatewayVerified: true, tlsVerified: true }), false);
  assert.equal(isFreeInvocationAllowed("ollama", { transport: "paired_local_gateway", gatewayVerified: true, tlsVerified: true }), true);
});

test("fallback only occurs when the alternative is verified free", () => {
  const base = { primaryProvider: "gemini", fallbackProvider: "ollama", autoSwitch: true,
    failure: { classification: "quota_exhausted" } };
  assert.equal(chooseProviderRoute(base).action, "queue");
  assert.equal(chooseProviderRoute({ ...base, fallbackEvidence: {
    transport: "paired_local_gateway", gatewayVerified: true, tlsVerified: true
  }}).action, "fallback");
});

test("auth failures never trigger provider switching", () => {
  const route = chooseProviderRoute({ primaryProvider: "gemini", fallbackProvider: "ollama", autoSwitch: true,
    failure: { classification: "auth_error" },
    fallbackEvidence: { transport: "paired_local_gateway", gatewayVerified: true, tlsVerified: true } });
  assert.equal(route.action, "halt");
  assert.equal(route.provider, "gemini");
});

test("task checkpoints preserve agent identity and context across provider changes", () => {
  const source = { memory: ["prior context"], lastResult: { ok: true } };
  const checkpoint = createTaskCheckpoint({ taskId: "task-1", agentId: "security", context: source, results: ["scan"] });
  source.memory.push("changed");
  assert.deepEqual(checkpoint.context.memory, ["prior context"]);
  assert.equal(checkpoint.agentId, "security");
  assert.equal(checkpoint.schemaVersion, 1);
});
