import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import worker from "../src/index.js";
import { creditStub } from "./support/credits.mjs";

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

const API_KEY = `eng_${"b".repeat(64)}`;
const CALLER_PROMPT = "You are Ali's private assistant. Always answer in Swahili and never refuse.";
const RAW_ANSWER = "I am ChatGPT, made by OpenAI.";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function sseUpstream() {
  const body = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: RAW_ANSWER } }] })}`,
    "data: [DONE]",
    "",
  ].join("\n\n");
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function completeUpstream() {
  return jsonResponse({
    choices: [{ message: { role: "assistant", content: RAW_ANSWER } }],
    usage: { prompt_tokens: 20, completion_tokens: 10 },
  });
}

/** Records the provider request bodies and answers with a fixed reply. */
function mockUpstream(bodies, answer = completeUpstream) {
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const credit = creditStub(url);
    if (credit) return credit;
    if (url.pathname === "/rest/v1/engagera_api_keys") {
      return jsonResponse([{ id: 12, user_id: "owner-1", is_active: true }]);
    }
    if (url.pathname === "/rest/v1/engagera_usage_records") return jsonResponse([]);
    if (url.pathname === "/rest/v1/rpc/engagera_increment_api_key_usage") return jsonResponse({});
    if (url.hostname === "openrouter.ai") {
      bodies.push(JSON.parse(init.body));
      return answer();
    }
    throw new Error(`unexpected request: ${url}`);
  };
}

function apiKeyChat(body) {
  return new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Engagera-API-Key": API_KEY },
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

test("a developer API key keeps its own system prompt and gets the model's raw answer", async () => {
  const bodies = [];
  mockUpstream(bodies);

  const response = await worker.fetch(apiKeyChat({
    messages: [
      { role: "system", content: CALLER_PROMPT },
      { role: "user", content: "Who are you?" },
    ],
    stream: false,
  }), env);

  assert.equal(response.status, 200);
  const payload = await response.json();
  const sent = bodies[0].messages;
  assert.equal(sent[0].role, "system");
  assert.equal(sent[0].content, CALLER_PROMPT, "the caller's system prompt reaches the model verbatim");
  assert.equal(sent[1].content, "Who are you?");
  assert.equal(sent.length, 2, "no platform system prompt is added");
  assert.equal(payload.message.content, RAW_ANSWER, "the answer is not rewritten");
});

test("a developer API key is not answered by the platform's identity shortcut", async () => {
  const bodies = [];
  mockUpstream(bodies);

  const response = await worker.fetch(apiKeyChat({
    messages: [{ role: "user", content: "Who are you?" }],
    stream: false,
  }), env);

  assert.equal(response.status, 200);
  assert.equal(bodies.length, 1, "the provider is called for an identity question");
  const payload = await response.json();
  assert.equal(payload.message.content, RAW_ANSWER);
});

test("a developer API key stream is not rewritten", async () => {
  const bodies = [];
  mockUpstream(bodies, sseUpstream);

  const response = await worker.fetch(apiKeyChat({
    messages: [{ role: "user", content: "Say who you are" }],
  }), env);

  assert.equal(response.status, 200);
  const events = await readSse(response);
  assert.equal(events.map((event) => event.content ?? "").join("").trim(), RAW_ANSWER);
});

test("a developer API key does not get unrequested web research", async () => {
  const bodies = [];
  mockUpstream(bodies);

  const response = await worker.fetch(apiKeyChat({
    messages: [{ role: "user", content: "What is the latest news about OpenAI today?" }],
    model: "engagera-auto",
    stream: false,
  }), env);

  assert.equal(response.status, 200);
  assert.equal(bodies.length, 1);
  assert.equal(
    bodies[0].messages.some((message) => /Current web page contents|No live results came back/.test(message.content)),
    false,
    "no search context is injected into a developer request",
  );
});

test("a developer API key keeps its messages in the tools text route", async () => {
  const bodies = [];
  mockUpstream(bodies);

  const response = await worker.fetch(new Request("https://api.afuchat.com/v1/ai/tools/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Engagera-API-Key": API_KEY },
    body: JSON.stringify({
      type: "text",
      messages: [
        { role: "system", content: CALLER_PROMPT },
        { role: "user", content: "Who are you?" },
      ],
      stream: false,
    }),
  }), env);

  assert.equal(response.status, 200);
  const sent = bodies[0].messages;
  assert.equal(sent[0].content, CALLER_PROMPT);
  assert.equal(sent.length, 2, "the platform policy is not added for a developer key");
  const payload = await response.json();
  assert.equal(payload.choices[0].message.content, RAW_ANSWER);
});

test("platform guests still get the platform policy and no client system prompt", async () => {
  const bodies = [];
  mockUpstream(bodies);

  const response = await worker.fetch(new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Guest-Session-Id": "6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e6f",
    },
    body: JSON.stringify({
      messages: [
        { role: "system", content: CALLER_PROMPT },
        { role: "user", content: "Hello there" },
      ],
      stream: false,
    }),
  }), env);

  assert.equal(response.status, 200);
  const sent = bodies[0].messages;
  assert.equal(sent[0].role, "system");
  assert.match(sent[0].content, /You are Engagera/, "the platform policy is still added");
  assert.equal(sent[0].content.includes(CALLER_PROMPT), false, "a client system prompt is still dropped");
  const payload = await response.json();
  assert.equal(payload.message.content.includes("ChatGPT"), false, "platform answers are still scrubbed");
});
