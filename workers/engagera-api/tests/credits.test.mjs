import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import worker from "../src/index.js";
import { CREDIT_PRICING, creditsForTokens, estimateCredits } from "../src/credits.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const env = {
  SUPABASE_URL: "https://project.invalid",
  SUPABASE_ANON_KEY: "anon-test-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-test-key",
  OPENROUTER_API_KEY: "test-openrouter",
  OPENROUTER_FREE_MODEL: "vendor/model:free",
};

const API_KEY = `eng_${"d".repeat(64)}`;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Mocks Supabase and the provider. `available` is what the AfuChat-backed
 * credit balance reports; every charge and every provider call is recorded.
 */
function mockBackend({ available = 500, acoin = 500, spent = 0, calls = {} } = {}) {
  calls.charges = calls.charges ?? [];
  calls.providers = calls.providers ?? [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === "/rest/v1/engagera_api_keys") {
      return jsonResponse([{ id: 7, user_id: "owner-1", is_active: true }]);
    }
    if (url.pathname === "/rest/v1/rpc/engagera_credit_summary") {
      return jsonResponse({ acoin, spent, available });
    }
    if (url.pathname === "/rest/v1/rpc/engagera_charge_credits") {
      const body = JSON.parse(init.body);
      calls.charges.push(body);
      return jsonResponse({ ok: true, cost: body.p_cost, charged: body.p_cost });
    }
    if (url.pathname === "/rest/v1/engagera_credit_ledger") {
      return jsonResponse([
        { cost: 2, charged: 2, reason: "chat", model: "engagera-pro", input_tokens: 20, output_tokens: 10, created_at: "2026-12-19T00:00:00Z" },
      ]);
    }
    if (url.pathname === "/rest/v1/engagera_usage_records") {
      return init.method === "POST" ? new Response(null, { status: 201 }) : jsonResponse([]);
    }
    if (url.pathname === "/rest/v1/rpc/engagera_increment_api_key_usage") return jsonResponse({});
    if (url.hostname === "openrouter.ai") {
      calls.providers.push(true);
      return jsonResponse({
        choices: [{ message: { role: "assistant", content: "Hello from Engagera." } }],
        usage: { prompt_tokens: 20, completion_tokens: 10 },
      });
    }
    throw new Error(`unexpected request: ${url}`);
  };
  return calls;
}

function apiKeyRequest(path, body) {
  return new Request(`https://api.afuchat.com${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Engagera-API-Key": API_KEY },
    body: JSON.stringify(body),
  });
}

test("token pricing rounds up and never drops below the per-request minimum", () => {
  assert.equal(creditsForTokens(0, 0), CREDIT_PRICING.minimumPerRequest);
  assert.equal(creditsForTokens(500, 300), 1);
  assert.equal(creditsForTokens(1_200, 300), 2);
  assert.equal(creditsForTokens(20_000, 4_000), 24);
  assert.equal(estimateCredits({ model: "engagera-image", promptText: "" }), CREDIT_PRICING.image);
  assert.equal(estimateCredits({ model: "engagera-pro", promptText: "hi" }), 1);
});

test("a metered request without credits is refused before any provider runs", async () => {
  const calls = mockBackend({ available: 0, acoin: 0 });

  const response = await worker.fetch(apiKeyRequest("/v1/ai/chat", {
    messages: [{ role: "user", content: "Hello there" }],
    stream: false,
  }), env);

  assert.equal(response.status, 402);
  const payload = await response.json();
  assert.equal(payload.code, "insufficient_credits");
  assert.equal(payload.balance.available, 0);
  assert.equal(calls.providers.length, 0, "no provider capacity is spent");
  assert.equal(calls.charges.length, 0, "nothing is charged");
});

test("a metered request with credits is charged for the tokens it used", async () => {
  const calls = mockBackend({ available: 500 });

  const response = await worker.fetch(apiKeyRequest("/v1/ai/chat", {
    messages: [{ role: "user", content: "Hello there" }],
    stream: false,
  }), env);

  assert.equal(response.status, 200);
  assert.equal(calls.providers.length, 1);
  assert.equal(calls.charges.length, 1);
  assert.equal(calls.charges[0].p_cost, creditsForTokens(20, 10));
  assert.equal(calls.charges[0].p_user_id, "owner-1");
  assert.equal(calls.charges[0].p_api_key_id, 7);
  assert.equal(calls.charges[0].p_reason, "chat");
});

test("the credits endpoint reports the AfuChat balance, spend and rate card", async () => {
  mockBackend({ available: 480, acoin: 500, spent: 20 });

  const response = await worker.fetch(new Request("https://api.afuchat.com/v1/ai/credits", {
    method: "GET",
    headers: { "X-Engagera-API-Key": API_KEY },
  }), env);

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(payload.balance, { acoin: 500, spent: 20, available: 480 });
  assert.equal(payload.rateCard.unit, "acoin");
  assert.equal(payload.rateCard.creditsPerThousandTokens, CREDIT_PRICING.creditsPerThousandTokens);
  assert.equal(payload.recent.length, 1);
  assert.equal(payload.recent[0].charged, 2);
});

test("guests stay on the free tier and are never charged", async () => {
  const calls = mockBackend({ available: 0 });

  const response = await worker.fetch(new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Guest-Session-Id": "6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e6f",
    },
    body: JSON.stringify({
      messages: [{ role: "user", content: "Hello there" }],
      stream: false,
    }),
  }), env);

  assert.equal(response.status, 200);
  assert.equal(calls.charges.length, 0);
});

test("a balance that cannot be read fails closed with a retryable error", async () => {
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/rest/v1/engagera_api_keys") {
      return jsonResponse([{ id: 7, user_id: "owner-1", is_active: true }]);
    }
    if (url.pathname === "/rest/v1/engagera_usage_records") return jsonResponse([]);
    if (url.pathname === "/rest/v1/rpc/engagera_credit_summary") {
      return jsonResponse({ message: "down" }, 503);
    }
    throw new Error(`unexpected request: ${url}`);
  };

  const response = await worker.fetch(apiKeyRequest("/v1/ai/chat", {
    messages: [{ role: "user", content: "Hello there" }],
    stream: false,
  }), env);

  assert.equal(response.status, 503);
  const payload = await response.json();
  assert.equal(payload.code, "credits_unavailable");
});
