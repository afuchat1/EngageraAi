import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import worker from "../src/index.js";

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

test("answers preflight requests without calling Supabase", async () => {
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    throw new Error("unexpected network request");
  };
  const request = new Request("https://engagera.afuchat.com/v1/usage", {
    method: "OPTIONS",
    headers: { Origin: "https://app.engagera.afuchat.com" },
  });

  const result = await worker.fetch(request, env);

  assert.equal(result.status, 204);
  assert.equal(result.headers.get("Access-Control-Allow-Origin"), "https://app.engagera.afuchat.com");
  assert.equal(called, false);
});

test("rejects caller-supplied identity and scopes usage to the verified token", async () => {
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    requests.push({ url, init });
    if (url.pathname.endsWith("/auth/v1/user")) return response({ id: "verified-user" });
    if (url.pathname.endsWith("/rest/v1/engagera_usage_records")) return response([]);
    throw new Error(`unexpected URL: ${url.pathname}`);
  };
  const request = new Request("https://engagera.afuchat.com/v1/usage?user_id=attacker", {
    headers: { Authorization: "Bearer user-token", "X-User-Id": "attacker" },
  });

  const result = await worker.fetch(request, env);

  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), []);
  const authCall = requests.find(({ url }) => url.pathname.endsWith("/auth/v1/user"));
  const dataCall = requests.find(({ url }) => url.pathname.endsWith("/rest/v1/engagera_usage_records"));
  assert.equal(authCall.init.headers.get("Authorization"), "Bearer user-token");
  assert.match(dataCall.url.search, /user_id=eq\.verified-user/);
  assert.doesNotMatch(dataCall.url.search, /attacker/);
  assert.equal(dataCall.init.headers.get("Authorization"), "Bearer service-test-key");
});

test("returns 401 for protected data without contacting PostgREST", async () => {
  let dataRequestMade = false;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/auth/v1/user")) return response({ message: "invalid token" }, 401);
    if (url.pathname.includes("/rest/v1/")) dataRequestMade = true;
    throw new Error("unexpected network request");
  };
  const request = new Request("https://engagera.afuchat.com/v1/account/settings", {
    headers: { Authorization: "Bearer expired-token" },
  });

  const result = await worker.fetch(request, env);

  assert.equal(result.status, 401);
  assert.equal(dataRequestMade, false);
});

test("returns dashboard stats in the API contract shape", async () => {
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/auth/v1/user")) return response({ id: "verified-user" });
    if (url.pathname.endsWith("/rest/v1/engagera_usage_records")) {
      if (url.searchParams.has("limit")) {
        return response([
          { model: "engagera-pro", total_tokens: 19, created_at: "2026-12-02T10:00:00Z" },
        ]);
      }
      return response([
        { model: "engagera-pro", total_tokens: 19, created_at: "2026-12-02T10:00:00Z" },
        { model: "engagera-lite", total_tokens: 6, created_at: "2026-12-01T10:00:00Z" },
      ]);
    }
    if (url.pathname.endsWith("/rest/v1/engagera_api_keys")) {
      return response([{ id: 1, is_active: true }, { id: 2, is_active: false }]);
    }
    throw new Error(`unexpected URL: ${url.pathname}`);
  };
  const request = new Request("https://engagera.afuchat.com/v1/dashboard/stats", {
    headers: { Authorization: "Bearer user-token" },
  });

  const result = await worker.fetch(request, env);

  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), {
    activeKeys: 1,
    totalRequests: 2,
    totalTokensThisMonth: 25,
    topModel: "engagera-pro",
    recentActivity: [
      { model: "engagera-pro", tokens: 19, createdAt: "2026-12-02T10:00:00Z" },
    ],
  });
});

test("does not capture non-Engagera API routes on api.afuchat.com", async () => {
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    throw new Error("unexpected network request");
  };
  const request = new Request("https://api.afuchat.com/v1/usage");

  const result = await worker.fetch(request, env);

  assert.equal(result.status, 404);
  assert.equal(called, false);
});

test("serves data routes through the public /v1/ai prefix", async () => {
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    throw new Error("unexpected network request");
  };
  const request = new Request("https://api.afuchat.com/v1/ai/conversations");

  const result = await worker.fetch(request, env);

  assert.equal(result.status, 401);
  assert.equal(called, false);
});

test("serves auth routes through the public /v1/ai prefix", async () => {
  let authUrl = null;
  globalThis.fetch = async (input) => {
    authUrl = new URL(input);
    return response({ code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" }, 400);
  };
  const request = new Request("https://api.afuchat.com/v1/ai/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "person@example.com", password: "wrong-password" }),
  });

  const result = await worker.fetch(request, env);

  assert.equal(result.status, 400);
  assert.equal(authUrl.pathname, "/auth/v1/token");
});

test("turns a non-streaming provider answer into SSE for a streaming caller", async () => {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    calls.push({ url, init });
    if (url.hostname === "text.pollinations.ai") {
      // Pollinations rejects streaming requests, so it is asked for one
      // complete answer and the worker emits the SSE protocol itself.
      return response({
        choices: [{ message: { role: "assistant", content: "Hello world" } }],
        usage: { prompt_tokens: 20, completion_tokens: 2 },
      }, 200);
    }
    if (url.pathname.endsWith("/rest/v1/engagera_conversations")) {
      return response([{ id: 55 }], 201);
    }
    if (url.pathname.endsWith("/rest/v1/engagera_messages")) {
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected URL: ${url.href}`);
  };
  const request = new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Guest-Session-Id": "guest_stream_test_123",
      Origin: "https://engagera.afuchat.com",
    },
    body: JSON.stringify({
      model: "engagera-lite",
      stream: true,
      messages: [{ role: "user", content: "Say hello" }],
    }),
  });

  const result = await worker.fetch(request, env);
  const body = await result.text();

  assert.equal(result.status, 200);
  assert.match(result.headers.get("Content-Type"), /text\/event-stream/);
  assert.equal(result.headers.get("Access-Control-Allow-Origin"), "https://engagera.afuchat.com");
  assert.match(body, /"type":"token","content":"Hello world"/);
  assert.match(body, /"type":"done","model":"engagera-lite","conversationId":55/);
  const providerCall = calls.find(({ url }) => url.hostname === "text.pollinations.ai");
  const providerBody = JSON.parse(providerCall.init.body);
  assert.equal(providerBody.model, "openai-fast");
  assert.equal(providerBody.stream, false);
  assert.equal(providerCall.init.headers.Accept, "application/json");
  assert.equal(providerCall.init.headers.Authorization, undefined);
  assert.equal(calls.some(({ url }) => /openai\.com|groq\.com/.test(url.hostname)), false);
});

test("does not fall back to a paid provider when the free provider is rate limited", async () => {
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    calls.push(url.hostname);
    if (url.hostname === "text.pollinations.ai") {
      return response({ error: "free quota reached" }, 402);
    }
    throw new Error(`unexpected fallback: ${url.hostname}`);
  };
  const request = new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Guest-Session-Id": "guest_rate_test_123",
    },
    body: JSON.stringify({
      model: "engagera-pro",
      messages: [{ role: "user", content: "Explain a simple topic." }],
    }),
  });

  const result = await worker.fetch(request, env);
  const body = await result.json();

  assert.equal(result.status, 429);
  assert.equal(body.code, "free_provider_limit");
  assert.match(body.error, /No paid fallback/);
  assert.deepEqual(calls, ["text.pollinations.ai"]);
});

test("retries Pollinations once when its free limit resets within a few seconds", async () => {
  let providerCalls = 0;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.hostname === "text.pollinations.ai") {
      providerCalls += 1;
      if (providerCalls === 1) {
        return response({
          status: 402,
          success: false,
          error: { code: "FREE_LIMIT", message: "Free limit reached: 1 reply every 45 seconds per network. Retry after 1s." },
        }, 402);
      }
      return response({
        choices: [{ message: { role: "assistant", content: "Retried answer" } }],
        usage: { prompt_tokens: 8, completion_tokens: 2 },
      }, 200);
    }
    if (url.pathname.endsWith("/rest/v1/engagera_conversations")) return response([{ id: 56 }], 201);
    if (url.pathname.endsWith("/rest/v1/engagera_messages")) return new Response(null, { status: 204 });
    throw new Error(`unexpected URL: ${url.href}`);
  };
  const request = new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Guest-Session-Id": "guest_retry_test_123",
    },
    body: JSON.stringify({
      model: "engagera-lite",
      stream: false,
      messages: [{ role: "user", content: "Say hello" }],
    }),
  });

  const result = await worker.fetch(request, env);
  const body = await result.json();

  assert.equal(result.status, 200);
  assert.equal(body.message.content, "Retried answer");
  assert.equal(providerCalls, 2);
});

test("rejects image input explicitly instead of using a paid vision provider", async () => {
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    throw new Error("unexpected provider request");
  };
  const request = new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Guest-Session-Id": "guest_vision_test_123",
    },
    body: JSON.stringify({
      model: "engagera-vision",
      messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://example.com/image.png" } }] }],
    }),
  });

  const result = await worker.fetch(request, env);
  const body = await result.json();

  assert.equal(result.status, 501);
  assert.equal(body.code, "free_model_unavailable");
  assert.equal(called, false);
});

test("returns only the currently available Engagera model modes", async () => {
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    throw new Error("model discovery must not call a provider");
  };
  const request = new Request("https://api.afuchat.com/v1/ai/models");
  const result = await worker.fetch(request, env);
  const models = await result.json();

  assert.equal(result.status, 200);
  assert.equal(models.find((model) => model.id === "engagera-lite").available, true);
  assert.equal(models.find((model) => model.id === "engagera-image").available, true);
  assert.equal(models.find((model) => model.id === "engagera-vision").available, false);
  assert.equal(called, false);
});

test("routes free image generation through the Worker and returns inline image data", async () => {
  let providerUrl;
  let providerHeaders;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.hostname === "image.pollinations.ai") {
      providerUrl = url;
      providerHeaders = init.headers;
      return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
        headers: { "Content-Type": "image/png" },
      });
    }
    throw new Error(`unexpected URL: ${url.href}`);
  };
  const request = new Request("https://engagera.afuchat.com/v1/tools/generate", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Guest-Session-Id": "guest_image_test_123",
    },
    body: JSON.stringify({ type: "image", prompt: "A small red kite" }),
  });
  const result = await worker.fetch(request, env);
  const body = await result.json();

  assert.equal(result.status, 200);
  assert.equal(body.url, "data:image/png;base64,iVBORw==");
  assert.equal(body.model, "flux");
  assert.equal(providerUrl.hostname, "image.pollinations.ai");
  assert.equal(providerUrl.searchParams.has("token"), false);
  assert.equal(providerHeaders.Authorization, undefined);
});

test("does not proxy transcription to a paid provider", async () => {
  let called = false;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/auth/v1/user")) return response({ id: "verified-user" });
    called = true;
    throw new Error("transcription must not call a paid provider");
  };
  const request = new Request("https://api.afuchat.com/v1/ai/stt", {
    method: "POST",
    headers: { Authorization: "Bearer valid-test-token" },
    body: new Uint8Array([1, 2, 3]),
  });
  const result = await worker.fetch(request, env);
  const body = await result.json();

  assert.equal(result.status, 200);
  assert.deepEqual(body, { text: "" });
  assert.equal(called, false);
});

test("returns a clear error when no free transcription provider is configured", async () => {
  let providerCalled = false;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/auth/v1/user")) return response({ id: "verified-user" });
    providerCalled = true;
    throw new Error(`unexpected provider request: ${url.hostname}`);
  };
  const request = new Request("https://api.afuchat.com/v1/ai/stt", {
    method: "POST",
    headers: { Authorization: "Bearer valid-test-token" },
    body: new Uint8Array(256),
  });
  const result = await worker.fetch(request, env);
  const body = await result.json();

  assert.equal(result.status, 503);
  assert.equal(body.code, "free_provider_unavailable");
  assert.equal(providerCalled, false);
});

test("uses transcription only when a free-tier provider is explicitly enabled", async () => {
  let transcriptionRequest;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/auth/v1/user")) return response({ id: "verified-user" });
    if (url.hostname === "api.groq.com" && url.pathname.endsWith("/audio/transcriptions")) {
      transcriptionRequest = { url, init };
      return response({ text: "  A short transcript.  " });
    }
    throw new Error(`unexpected provider request: ${url.hostname}`);
  };
  const request = new Request("https://api.afuchat.com/v1/ai/transcribe", {
    method: "POST",
    headers: {
      Authorization: "Bearer valid-test-token",
      "Content-Type": "audio/webm",
    },
    body: new Uint8Array(256),
  });
  const result = await worker.fetch(request, {
    ...env,
    GROQ_API_KEY: "test-groq-key",
    GROQ_FREE_TIER_ONLY: "true",
  });
  const body = await result.json();

  assert.equal(result.status, 200);
  assert.deepEqual(body, { text: "A short transcript." });
  assert.equal(transcriptionRequest.url.hostname, "api.groq.com");
  assert.equal(transcriptionRequest.init.headers.Authorization, "Bearer test-groq-key");
  assert.equal(transcriptionRequest.init.body.get("model"), "whisper-large-v3-turbo");
});

test("falls through only configured free providers before returning chat output", async () => {
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    calls.push(url.hostname);
    if (url.pathname.endsWith("/auth/v1/user")) return response({ id: "verified-user" });
    if (url.hostname === "api.groq.com") {
      return new Response(JSON.stringify({ error: "free tier limited" }), {
        status: 429,
        headers: { "Content-Type": "application/json", "Retry-After": "15" },
      });
    }
    if (url.hostname === "integrate.api.nvidia.com") {
      return response({
        choices: [{ message: { role: "assistant", content: "A free-provider answer." } }],
        usage: { prompt_tokens: 8, completion_tokens: 5 },
      });
    }
    if (url.pathname.endsWith("/rest/v1/engagera_conversations")) {
      return response([{ id: 91 }], 201);
    }
    if (url.pathname.endsWith("/rest/v1/engagera_messages")) return new Response(null, { status: 204 });
    if (url.pathname.endsWith("/rest/v1/engagera_usage_records")) return new Response(null, { status: 201 });
    throw new Error(`unexpected provider or data request: ${url.href}`);
  };

  const request = new Request("https://api.afuchat.com/v1/ai/chat", {
    method: "POST",
    headers: {
      Authorization: "Bearer valid-test-token",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "engagera-pro",
      stream: false,
      messages: [{ role: "user", content: "Explain a simple idea." }],
    }),
  });
  const result = await worker.fetch(request, {
    ...env,
    GROQ_API_KEY: "test-groq-key",
    GROQ_FREE_TIER_ONLY: "true",
    NVIDIA_API_KEY: "test-nvidia-key",
  });
  const body = await result.json();

  assert.equal(result.status, 200);
  assert.equal(body.message.content, "A free-provider answer.");
  assert.ok(calls.includes("api.groq.com"));
  assert.ok(calls.includes("integrate.api.nvidia.com"));
  assert.ok(calls.indexOf("api.groq.com") < calls.indexOf("integrate.api.nvidia.com"));
  assert.equal(calls.some((hostname) => /openai\.com|anthropic\.com/.test(hostname)), false);
});
