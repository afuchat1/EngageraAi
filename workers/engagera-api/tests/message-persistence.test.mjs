import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import worker from "../src/index.js";
import { creditStub } from "./support/credits.mjs";

// PostgREST rejects a bulk insert whose rows carry different keys
// (PGRST102 "All object keys must match"), which is what silently stopped
// conversation messages from being saved. These tests pin the row shape.

const env = {
  SUPABASE_URL: "https://project.invalid",
  SUPABASE_ANON_KEY: "anon-test-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-test-key",
};
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function response(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function keysOf(row) {
  return Object.keys(row).sort().join(",");
}

test("chat completion saves both messages with identical keys", async () => {
  let messageRows = null;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    const credit = creditStub(url);
    if (credit) return credit;
    if (url.pathname.endsWith("/auth/v1/user")) return response({ id: "verified-user" });
    if (url.hostname === "api.groq.com") {
      return response({
        choices: [{ message: { role: "assistant", content: "A stored answer." } }],
        usage: { prompt_tokens: 8, completion_tokens: 5 },
      });
    }
    if (url.pathname.endsWith("/rest/v1/engagera_conversations")) return response([{ id: 91 }], 201);
    if (url.pathname.endsWith("/rest/v1/engagera_messages")) {
      messageRows = JSON.parse(init.body);
      return new Response(null, { status: 201 });
    }
    if (url.pathname.endsWith("/rest/v1/engagera_usage_records")) return new Response(null, { status: 201 });
    throw new Error(`unexpected request: ${url.href}`);
  };

  const request = new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: { Authorization: "Bearer ******", "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "engagera-pro",
      stream: false,
      messages: [{ role: "user", content: "Remember this." }],
    }),
  });
  const result = await worker.fetch(request, {
    ...env,
    GROQ_API_KEY: "test-groq-key",
    GROQ_FREE_TIER_ONLY: "true",
  });

  assert.equal(result.status, 200);
  assert.ok(Array.isArray(messageRows), "messages were not persisted");
  assert.equal(messageRows.length, 2);
  assert.equal(keysOf(messageRows[0]), keysOf(messageRows[1]));
  assert.deepEqual(Object.keys(messageRows[0]).sort(), ["content", "conversation_id", "metadata", "role", "token_count"]);
  assert.equal(messageRows[0].role, "user");
  assert.equal(messageRows[1].role, "assistant");
});

test("conversation creation saves messages with identical keys", async () => {
  let messageRows = null;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    const credit = creditStub(url);
    if (credit) return credit;
    if (url.pathname.endsWith("/auth/v1/user")) return response({ id: "verified-user" });
    if (url.pathname.endsWith("/rest/v1/engagera_conversations")) {
      return response([{ id: 12, title: "New conversation", model: "engagera-pro", message_count: 2 }], 201);
    }
    if (url.pathname.endsWith("/rest/v1/engagera_messages")) {
      messageRows = JSON.parse(init.body);
      return new Response(null, { status: 201 });
    }
    throw new Error(`unexpected request: ${url.href}`);
  };

  const request = new Request("https://api.afuchat.com/v1/ai/conversations", {
    method: "POST",
    headers: { Authorization: "Bearer ******", "Content-Type": "application/json" },
    body: JSON.stringify({
      title: "Mixed shapes",
      messages: [
        { role: "user", content: "One message." },
        { role: "assistant", content: "Another.", metadata: { search: true } },
      ],
    }),
  });
  const result = await worker.fetch(request, env);

  assert.equal(result.status, 201);
  assert.ok(Array.isArray(messageRows), "messages were not persisted");
  assert.equal(messageRows.length, 2);
  assert.equal(keysOf(messageRows[0]), keysOf(messageRows[1]));
  assert.deepEqual(messageRows[1].metadata, { search: true });
  assert.equal(messageRows[0].metadata, null);
});
