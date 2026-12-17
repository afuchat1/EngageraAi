import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import worker from "../src/index.js";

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

const API_KEY = `eng_${"a".repeat(64)}`;

function sseUpstream() {
  const body = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: "Streamed " } }] })}`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: "reply" } }] })}`,
    "data: [DONE]",
    "",
  ].join("\n\n");
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function chatRequest(headers, body = { messages: [{ role: "user", content: "Say hi" }] }) {
  return new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function readSse(response) {
  const text = await response.text();
  return text
    .split("\n\n")
    .map((frame) => frame.replace(/^data:\s*/, "").trim())
    .filter((frame) => frame && frame !== "[DONE]")
    .map((frame) => JSON.parse(frame));
}

test("a legacy client may send its API key as a bearer token", async () => {
  const keyLookups = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === "/rest/v1/engagera_api_keys") {
      keyLookups.push(url);
      return jsonResponse([{ id: 12, user_id: "owner-1", is_active: true }]);
    }
    if (url.pathname === "/rest/v1/engagera_usage_records") return jsonResponse([]);
    if (url.pathname === "/rest/v1/rpc/engagera_increment_api_key_usage") return jsonResponse({});
    if (url.hostname === "openrouter.ai") return sseUpstream();
    throw new Error(`unexpected request: ${url}`);
  };

  const response = await worker.fetch(chatRequest({ Authorization: `Bearer ${API_KEY}` }), env);

  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Type"), /text\/event-stream/);
  const events = await readSse(response);
  assert.equal(events.map((event) => event.content ?? "").join("").trim(), "Streamed reply");
  assert.equal(keyLookups.length, 1, "the bearer key is looked up as an API key");
  assert.match(keyLookups[0].searchParams.get("key_hash") ?? "", /^eq\.[0-9a-f]{64}$/);
});

test("the bearer scheme is matched case-insensitively", async () => {
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/rest/v1/engagera_api_keys") {
      return jsonResponse([{ id: 12, user_id: "owner-1", is_active: true }]);
    }
    if (url.pathname === "/rest/v1/engagera_usage_records") return jsonResponse([]);
    if (url.pathname === "/rest/v1/rpc/engagera_increment_api_key_usage") return jsonResponse({});
    if (url.hostname === "openrouter.ai") return sseUpstream();
    throw new Error(`unexpected request: ${url}`);
  };

  const response = await worker.fetch(chatRequest({ Authorization: `bearer ${API_KEY}` }), env);

  assert.equal(response.status, 200);
  const events = await readSse(response);
  assert.equal(events.map((event) => event.content ?? "").join("").trim(), "Streamed reply");
});

test("an auth-service outage is not reported as an expired session", async () => {
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/auth/v1/user")) return jsonResponse({ message: "rate limited" }, 429);
    throw new Error(`unexpected request: ${url}`);
  };

  const response = await worker.fetch(
    new Request("https://api.afuchat.com/v1/ai/conversations", {
      headers: { Authorization: "Bearer ******" },
    }),
    env,
  );
  const body = await response.json();

  assert.equal(response.status, 503);
  assert.equal(body.code, "auth_unavailable");
  assert.equal(body.error, "The authentication service is temporarily unavailable. Please retry.");
});

test("a rejected token is still reported as an invalid session", async () => {
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/auth/v1/user")) return jsonResponse({ message: "token is expired" }, 401);
    throw new Error(`unexpected request: ${url}`);
  };

  const response = await worker.fetch(
    new Request("https://api.afuchat.com/v1/ai/conversations", {
      headers: { Authorization: "Bearer ******" },
    }),
    env,
  );
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.code, "invalid_session");
  assert.equal(body.error, "Invalid or expired session");
});

test("an API key can read the data routes owned by its user", async () => {
  const memoryQueries = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/rest/v1/engagera_api_keys") {
      return jsonResponse([{ id: 12, user_id: "owner-1", is_active: true }]);
    }
    if (url.pathname === "/rest/v1/engagera_memories") {
      memoryQueries.push(url);
      return jsonResponse([{ id: 3, content: "Prefers TypeScript", importance: 8 }]);
    }
    throw new Error(`unexpected request: ${url}`);
  };

  const response = await worker.fetch(
    new Request("https://api.afuchat.com/v1/ai/memory", {
      headers: { "X-Engagera-API-Key": API_KEY },
    }),
    env,
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.memories[0].content, "Prefers TypeScript");
  assert.equal(memoryQueries[0].searchParams.get("user_id"), "eq.owner-1");
});

test("the tools text route streams when the caller asks with Accept", async () => {
  let providerBody = null;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === "/rest/v1/engagera_api_keys") {
      return jsonResponse([{ id: 12, user_id: "owner-1", is_active: true }]);
    }
    if (url.pathname === "/rest/v1/engagera_usage_records") return jsonResponse([]);
    if (url.pathname === "/rest/v1/rpc/engagera_increment_api_key_usage") return jsonResponse({});
    if (url.hostname === "openrouter.ai") {
      providerBody = JSON.parse(init.body);
      return sseUpstream();
    }
    throw new Error(`unexpected request: ${url}`);
  };

  const response = await worker.fetch(
    new Request("https://api.afuchat.com/v1/ai/tools/generate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "X-Engagera-API-Key": API_KEY,
      },
      body: JSON.stringify({ type: "text", messages: [{ role: "user", content: "Say hi" }] }),
    }),
    env,
  );

  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Type"), /text\/event-stream/);
  assert.equal(response.headers.get("X-Accel-Buffering"), "no");
  assert.equal(providerBody.stream, true, "the provider is asked to stream");
  assert.match(await response.text(), /"delta"/);
});
