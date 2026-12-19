import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import worker from "../src/index.js";

// The Engagera chat runs on the account's AfuChat AI plan. These tests pin the
// two things that matter: a signed-in chat spends exactly one unit of that
// allowance through AfuChat's own function, and a spent allowance stops the
// request before any model is called. A developer API key pays in credits and
// is not counted against the plan.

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

const SESSION_TOKEN = "user-session-token";
const API_KEY = `eng_${"e".repeat(64)}`;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockBackend({ quota = {}, consume = {}, consumeStatus = 200, calls = {} } = {}) {
  calls.providers = calls.providers ?? [];
  calls.quotaCalls = calls.quotaCalls ?? [];
  calls.charges = calls.charges ?? [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = String(init.method || "GET").toUpperCase();
    if (url.pathname === "/auth/v1/user") return jsonResponse({ id: "owner-1", email: "dev@example.test" });
    if (url.pathname === "/rest/v1/engagera_api_keys") {
      return jsonResponse([{ id: 7, user_id: "owner-1", is_active: true }]);
    }
    if (url.pathname === "/rest/v1/rpc/engagera_credit_summary") {
      return jsonResponse({ acoin: 5_000, spent: 0, available: 5_000 });
    }
    if (url.pathname === "/rest/v1/rpc/engagera_charge_credits") {
      calls.charges.push(JSON.parse(init.body));
      return jsonResponse({ ok: true, charged: 1 });
    }
    if (url.pathname === "/rest/v1/rpc/get_ai_quota") {
      calls.quotaCalls.push({ name: "get_ai_quota", authorization: init.headers?.Authorization });
      return jsonResponse({ allowed: true, used: 1, limit: 200, remaining: 199, tier: "gold", ...quota });
    }
    if (url.pathname === "/rest/v1/rpc/consume_ai_quota") {
      calls.quotaCalls.push({
        name: "consume_ai_quota",
        authorization: init.headers?.Authorization,
        body: JSON.parse(init.body),
      });
      if (consumeStatus !== 200) return jsonResponse({ message: "down" }, consumeStatus);
      return jsonResponse({ allowed: true, used: 2, limit: 200, remaining: 198, tier: "gold", ...consume });
    }
    if (url.pathname === "/rest/v1/engagera_usage_records") {
      if (method === "POST") return new Response(null, { status: 201 });
      return jsonResponse([]);
    }
    if (url.pathname === "/rest/v1/engagera_credit_ledger") return jsonResponse([]);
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

function sessionChat(body = {}) {
  return new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${SESSION_TOKEN}` },
    body: JSON.stringify({
      messages: [{ role: "user", content: "Hello there" }],
      stream: false,
      ...body,
    }),
  });
}

test("a signed-in chat spends one unit of the AfuChat plan allowance", async () => {
  const calls = mockBackend();

  const response = await worker.fetch(sessionChat(), env);

  assert.equal(response.status, 200);
  assert.equal(calls.providers.length, 1);
  assert.equal(calls.quotaCalls.length, 1);
  const [quota] = calls.quotaCalls;
  assert.equal(quota.name, "consume_ai_quota");
  assert.equal(quota.body.p_feature, "chat");
  assert.equal(quota.body.p_cost, 1);
  assert.equal(quota.authorization, `Bearer ${SESSION_TOKEN}`, "AfuChat's function runs as the caller");
});

test("a free account past its daily limit is refused before any model runs", async () => {
  const calls = mockBackend({
    consume: { allowed: false, used: 10, limit: 10, remaining: 0, tier: "free" },
  });

  const response = await worker.fetch(sessionChat(), env);

  assert.equal(response.status, 429);
  const payload = await response.json();
  assert.equal(payload.code, "ai_limit_reached");
  assert.equal(payload.tier, "free");
  assert.equal(payload.plan, "Free");
  assert.equal(payload.used, 10);
  assert.equal(payload.limit, 10);
  assert.match(payload.error, /resets at 00:00 UTC/);
  assert.equal(calls.providers.length, 0, "no model capacity is spent");
  assert.equal(calls.charges.length, 0, "a refused request is not charged");
});

test("a signed-in chat runs on the plan allowance and never spends Acoin credits", async () => {
  const calls = mockBackend();

  const response = await worker.fetch(sessionChat(), env);

  assert.equal(response.status, 200);
  assert.equal(calls.providers.length, 1);
  assert.equal(calls.charges.length, 0, "the chat is not billed in credits");
});

test("an active Pro plan keeps its own 200-request allowance", async () => {
  const calls = mockBackend({
    consume: { allowed: true, used: 199, limit: 200, remaining: 1, tier: "gold" },
  });

  const response = await worker.fetch(sessionChat(), env);

  assert.equal(response.status, 200);
  assert.equal(calls.providers.length, 1);
});

test("a developer API key is billed in credits and not counted against the plan", async () => {
  const calls = mockBackend();

  const response = await worker.fetch(new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Engagera-API-Key": API_KEY },
    body: JSON.stringify({
      messages: [{ role: "user", content: "Hello there" }],
      stream: false,
    }),
  }), env);

  assert.equal(response.status, 200);
  assert.equal(calls.quotaCalls.length, 0, "the developer API never touches the chat allowance");
  assert.equal(calls.charges.length, 1, "the developer API is charged in Acoin credits");
});

test("the credits endpoint reports the account's AfuChat plan allowance", async () => {
  mockBackend({ quota: { allowed: true, used: 4, limit: 200, remaining: 196, tier: "gold" } });

  const response = await worker.fetch(new Request("https://api.afuchat.com/v1/ai/credits", {
    method: "GET",
    headers: { Authorization: `Bearer ${SESSION_TOKEN}` },
  }), env);

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.aiQuota.tier, "gold");
  assert.equal(payload.aiQuota.plan, "Pro");
  assert.equal(payload.aiQuota.used, 4);
  assert.equal(payload.aiQuota.limit, 200);
  assert.equal(payload.aiQuota.remaining, 196);
});

test("an unreadable allowance fails closed instead of letting the chat run", async () => {
  const calls = mockBackend({ consumeStatus: 503 });

  const response = await worker.fetch(sessionChat(), env);

  assert.equal(response.status, 503);
  const payload = await response.json();
  assert.equal(payload.code, "ai_quota_unavailable");
  assert.equal(calls.providers.length, 0);
});
