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
  calls.requests = calls.requests ?? [];
  calls.usageInserts = calls.usageInserts ?? [];
  calls.ledgerInserts = calls.ledgerInserts ?? [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = String(init.method || "GET").toUpperCase();
    calls.requests.push({ method, host: url.hostname, path: url.pathname });
    if (url.pathname === "/auth/v1/user") {
      return jsonResponse({ id: "owner-1", email: "dev@example.test" });
    }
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
      if (method === "POST") {
        calls.ledgerInserts.push(JSON.parse(init.body));
        return new Response(null, { status: 201 });
      }
      return jsonResponse([
        { cost: 2, charged: 2, reason: "chat", model: "engagera-pro", input_tokens: 20, output_tokens: 10, created_at: "2026-12-19T00:00:00Z" },
      ]);
    }
    if (url.pathname === "/rest/v1/engagera_usage_records") {
      if (method === "POST") {
        calls.usageInserts.push(JSON.parse(init.body));
        return new Response(null, { status: 201 });
      }
      return jsonResponse([]);
    }
    if (url.pathname === "/rest/v1/rpc/engagera_increment_api_key_usage") return jsonResponse({});
    if (url.hostname === "openrouter.ai") {
      calls.providers.push(true);
      return jsonResponse({
        choices: [{ message: { role: "assistant", content: "Hello from Engagera." } }],
        usage: { prompt_tokens: 20, completion_tokens: 10 },
      });
    }
    // Search engines: no items, so a completed search still costs its credit.
    if (url.hostname.endsWith("bing.com") || url.hostname.endsWith("news.google.com")) {
      calls.engines = (calls.engines ?? 0) + 1;
      return new Response('<?xml version="1.0"?><rss><channel></channel></rss>', {
        status: 200,
        headers: { "Content-Type": "application/rss+xml" },
      });
    }
    if (url.hostname === "duckduckgo.com") {
      calls.engines = (calls.engines ?? 0) + 1;
      return jsonResponse(["eng", ["engagera"]]);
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

function sessionRequest(path) {
  return new Request(`https://api.afuchat.com${path}`, {
    method: "GET",
    headers: { Authorization: "Bearer session-token" },
  });
}

test("a metered search without credits is refused before any engine runs", async () => {
  const calls = mockBackend({ available: 0, acoin: 0 });

  const response = await worker.fetch(sessionRequest("/v1/ai/search?q=engagera"), env);

  assert.equal(response.status, 402);
  const payload = await response.json();
  assert.equal(payload.code, "insufficient_credits");
  assert.equal(payload.balance.available, 0);
  assert.equal(payload.required, CREDIT_PRICING.search);
  assert.equal(calls.engines ?? 0, 0, "no engine is queried");
  assert.equal(calls.charges.length, 0, "nothing is charged");
});

test("a completed search is charged one credit and recorded", async () => {
  const calls = mockBackend({ available: 500 });

  const response = await worker.fetch(sessionRequest("/v1/ai/search?type=news&q=engagera"), env);

  assert.equal(response.status, 200);
  assert.equal(calls.charges.length, 1);
  assert.equal(calls.charges[0].p_cost, CREDIT_PRICING.search);
  assert.equal(calls.charges[0].p_reason, "search");
  assert.equal(calls.usageInserts.length, 1);
  assert.equal(calls.usageInserts[0].model, "engagera-search");
  assert.equal(calls.usageInserts[0].user_id, "owner-1");
});

test("typing suggestions stay free", async () => {
  const calls = mockBackend({ available: 0 });

  const response = await worker.fetch(sessionRequest("/v1/ai/search?type=suggest&q=eng"), env);

  assert.equal(response.status, 200);
  assert.equal(calls.charges.length, 0);
  assert.equal(calls.usageInserts.length, 0);
});

test("image generation without credits is refused before the image provider runs", async () => {
  const calls = mockBackend({ available: 0, acoin: 0 });

  const response = await worker.fetch(apiKeyRequest("/v1/ai/tools/generate", {
    type: "image",
    prompt: "a calm lake at dawn",
  }), env);

  assert.equal(response.status, 402);
  const payload = await response.json();
  assert.equal(payload.code, "insufficient_credits");
  assert.equal(payload.required, CREDIT_PRICING.image);
  assert.equal(calls.charges.length, 0);
});

test("transcription without credits is refused before the audio is read", async () => {
  const calls = mockBackend({ available: 0, acoin: 0 });

  const response = await worker.fetch(new Request("https://api.afuchat.com/v1/ai/transcribe", {
    method: "POST",
    headers: { "Content-Type": "audio/mp4", "X-Engagera-API-Key": API_KEY },
    body: "audio-bytes",
  }), env);

  assert.equal(response.status, 402);
  assert.equal((await response.json()).code, "insufficient_credits");
  assert.equal(calls.charges.length, 0);
});

test("a completed request writes both a usage record and a ledger charge", async () => {
  const calls = mockBackend({ available: 500 });

  const response = await worker.fetch(apiKeyRequest("/v1/ai/chat", {
    messages: [{ role: "user", content: "Hello there" }],
    stream: false,
  }), env);

  assert.equal(response.status, 200);
  assert.equal(calls.usageInserts.length, 1);
  assert.equal(calls.usageInserts[0].api_key_id, 7);
  assert.equal(calls.usageInserts[0].input_tokens, 20);
  assert.equal(calls.usageInserts[0].output_tokens, 10);
  assert.equal(calls.usageInserts[0].total_tokens, 30);
  assert.equal(calls.charges.length, 1);
});

test("a refused request is recorded in the ledger without being charged", async () => {
  const calls = mockBackend({ available: 0, acoin: 0 });

  const response = await worker.fetch(apiKeyRequest("/v1/ai/chat", {
    messages: [{ role: "user", content: "Hello there" }],
    stream: false,
  }), env);

  assert.equal(response.status, 402);
  assert.equal(calls.ledgerInserts.length, 1);
  assert.equal(calls.ledgerInserts[0].charged, 0);
  assert.equal(calls.ledgerInserts[0].reason, "denied");
  assert.equal(calls.ledgerInserts[0].cost, 1);
  assert.equal(calls.ledgerInserts[0].user_id, "owner-1");
});

test("no request ever writes to an AfuChat table", async () => {
  const calls = mockBackend({ available: 500 });

  await worker.fetch(apiKeyRequest("/v1/ai/chat", {
    messages: [{ role: "user", content: "Hello there" }],
    stream: false,
  }), env);
  await worker.fetch(sessionRequest("/v1/ai/search?type=news&q=engagera"), env);
  await worker.fetch(new Request("https://api.afuchat.com/v1/ai/credits", {
    headers: { "X-Engagera-API-Key": API_KEY },
  }), env);

  const writes = calls.requests.filter((entry) => ["POST", "PATCH", "PUT", "DELETE"].includes(entry.method));
  assert.ok(writes.length > 0, "the flows did write their own records");
  for (const write of writes) {
    const allowed = write.path.startsWith("/rest/v1/engagera_")
      || write.path.startsWith("/rest/v1/rpc/engagera_")
      || write.path.startsWith("/auth/v1/")
      || write.host === "openrouter.ai";
    assert.ok(allowed, `unexpected write: ${write.method} ${write.host}${write.path}`);
  }
});
