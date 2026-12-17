import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { fetchFreeCompletion, getFreeProviders } from "../src/providers.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("uses only explicitly free-tier or free-model provider routes", () => {
  const providers = getFreeProviders({
    HF_TOKEN: "test-hf",
    NVIDIA_API_KEY: "test-nvidia",
    GROQ_API_KEY: "test-groq",
    GROQ_FREE_TIER_ONLY: "true",
    OPENROUTER_API_KEY: "test-openrouter",
    OPENROUTER_FREE_MODEL: "nvidia/model:free",
    CEREBRAS_API_KEY: "test-cerebras",
    CEREBRAS_FREE_TRIAL_ONLY: "true",
    AI: { run() {} },
    CLOUDFLARE_WORKERS_FREE_PLAN: "true",
  });

  assert.deepEqual(providers.map(({ id }) => id), [
    "openrouter",
    "groq",
    "nvidia",
    "cerebras",
    "cloudflare",
    "pollinations",
  ]);
  assert.equal(providers.find(({ id }) => id === "openrouter").model, "nvidia/model:free");
  assert.equal(providers.find(({ id }) => id === "nvidia").url, "https://integrate.api.nvidia.com/v1/chat/completions");
});

test("enables Hugging Face only when a free model is explicitly configured", () => {
  // The router serves paid providers for the built-in ids, so a token alone
  // must not put a paid endpoint in the free fallback chain.
  assert.equal(getFreeProviders({}).some(({ id }) => id === "huggingface"), false);
  assert.equal(getFreeProviders({ HF_TOKEN: "test-hf" }).some(({ id }) => id === "huggingface"), false);

  const providers = getFreeProviders({
    HF_TOKEN: "test-hf",
    HF_FREE_MODEL: "Qwen/Qwen3-8B",
    HF_FREE_VISION_MODEL: "Qwen/Qwen2.5-VL-7B-Instruct",
  });
  const huggingface = providers.find(({ id }) => id === "huggingface");
  assert.equal(huggingface.model, "Qwen/Qwen3-8B");
  assert.equal(huggingface.apiKey, "test-hf");
  assert.equal(huggingface.url, "https://router.huggingface.co/v1/chat/completions");

  const vision = getFreeProviders({
    HF_TOKEN: "test-hf",
    HF_FREE_VISION_MODEL: "Qwen/Qwen2.5-VL-7B-Instruct",
  }, { vision: true }).find(({ id }) => id === "huggingface");
  assert.equal(vision.model, "Qwen/Qwen2.5-VL-7B-Instruct");

  const lite = getFreeProviders({
    HF_TOKEN: "test-hf",
    HF_FREE_LITE_MODEL: "Qwen/Qwen3-4B",
  }, { modelAlias: "engagera-lite" }).find(({ id }) => id === "huggingface");
  assert.equal(lite.model, "Qwen/Qwen3-4B");
});

test("sends stream_options only to OpenRouter, which is the only endpoint that accepts it", async () => {
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    bodies.push({ url, body: JSON.parse(init.body) });
    return new Response("data: [DONE]\n\n", { status: 200 });
  };

  const base = { kind: "openai-compatible", model: "free-model", apiKey: "test" };
  await fetchFreeCompletion({}, { ...base, id: "openrouter", url: "https://openrouter.example/chat/completions" }, [{ role: "user", content: "hi" }], { stream: true });
  await fetchFreeCompletion({}, { ...base, id: "pollinations", url: "https://text.pollinations.ai/openai" }, [{ role: "user", content: "hi" }], { stream: true });

  assert.deepEqual(bodies[0].body.stream_options, { include_usage: true });
  assert.equal(bodies[1].body.stream_options, undefined);
});

test("does not enable paid Groq, Cerebras, Cloudflare, or OpenRouter routes by default", () => {
  const providers = getFreeProviders({
    NVIDIA_API_KEY: "test-nvidia",
    GROQ_API_KEY: "test-groq",
    CEREBRAS_API_KEY: "test-cerebras",
    OPENROUTER_API_KEY: "test-openrouter",
    OPENROUTER_FREE_MODEL: "nvidia/model",
    AI: { run() {} },
    CLOUDFLARE_WORKERS_FREE_PLAN: "false",
  });

  assert.deepEqual(providers.map(({ id }) => id), ["nvidia", "pollinations"]);
});

test("maps Lite requests to smaller configured free models", () => {
  const providers = getFreeProviders({
    NVIDIA_API_KEY: "test-nvidia",
    GROQ_API_KEY: "test-groq",
    GROQ_FREE_TIER_ONLY: "true",
  }, { modelAlias: "engagera-lite" });

  assert.equal(providers.find(({ id }) => id === "groq").model, "openai/gpt-oss-20b");
  assert.equal(providers.find(({ id }) => id === "nvidia").model, "nvidia/nemotron-3.5-lightning-30b-a3b");
});

test("OpenRouter answers with reasoning off except in reasoning mode", () => {
  const env = { OPENROUTER_API_KEY: "test-openrouter", OPENROUTER_FREE_MODEL: "vendor/model:free" };

  assert.equal(getFreeProviders(env).find(({ id }) => id === "openrouter").reasoningOff, true);
  assert.equal(
    getFreeProviders(env, { modelAlias: "engagera-reason" }).find(({ id }) => id === "openrouter").reasoningOff,
    false,
  );
});

test("Lite mode uses the faster free model when one is configured", () => {
  const env = {
    OPENROUTER_API_KEY: "test-openrouter",
    OPENROUTER_FREE_MODEL: "vendor/model:free",
    OPENROUTER_FREE_LITE_MODEL: "fast/model:free",
  };

  assert.equal(
    getFreeProviders(env, { modelAlias: "engagera-lite" }).find(({ id }) => id === "openrouter").model,
    "fast/model:free",
  );
  assert.equal(getFreeProviders(env).find(({ id }) => id === "openrouter").model, "vendor/model:free");
});

test("retries without the reasoning opt-out when an endpoint requires reasoning", async () => {
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) {
      return new Response(JSON.stringify({
        error: { message: "Reasoning is mandatory for this endpoint and cannot be disabled." },
      }), { status: 400, headers: { "Content-Type": "application/json" } });
    }
    return new Response("data: [DONE]\n\n", { status: 200 });
  };

  const provider = {
    id: "openrouter",
    model: "vendor/model:free",
    kind: "openai-compatible",
    url: "https://openrouter.example/chat/completions",
    apiKey: "test-openrouter",
    reasoningOff: true,
  };
  const response = await fetchFreeCompletion({}, provider, [{ role: "user", content: "hi" }], {
    stream: true,
    maxTokens: 20,
  });

  assert.equal(response.status, 200);
  assert.deepEqual(bodies[0].reasoning, { enabled: false });
  assert.equal(bodies[1].reasoning, undefined);
});
