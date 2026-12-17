import assert from "node:assert/strict";
import test from "node:test";
import { getFreeProviders } from "../src/providers.js";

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
    "huggingface",
    "groq",
    "nvidia",
    "cerebras",
    "cloudflare",
    "pollinations",
  ]);
  assert.equal(providers.find(({ id }) => id === "openrouter").model, "nvidia/model:free");
  assert.equal(providers.find(({ id }) => id === "nvidia").url, "https://integrate.api.nvidia.com/v1/chat/completions");
  assert.equal(providers.find(({ id }) => id === "huggingface").url, "https://router.huggingface.co/v1/chat/completions");
});

test("enables Hugging Face only when an HF token is present and honours model overrides", () => {
  const withoutToken = getFreeProviders({});
  assert.equal(withoutToken.some(({ id }) => id === "huggingface"), false);

  const providers = getFreeProviders({
    HF_TOKEN: "test-hf",
    HF_FREE_MODEL: "Qwen/Qwen3-8B",
    HF_FREE_VISION_MODEL: "Qwen/Qwen2.5-VL-7B-Instruct",
  });
  const huggingface = providers.find(({ id }) => id === "huggingface");
  assert.equal(huggingface.model, "Qwen/Qwen3-8B");
  assert.equal(huggingface.apiKey, "test-hf");

  const vision = getFreeProviders({ HF_TOKEN: "test-hf" }, { vision: true }).find(({ id }) => id === "huggingface");
  assert.equal(vision.model, "Qwen/Qwen2.5-VL-7B-Instruct");

  const lite = getFreeProviders({ HF_TOKEN: "test-hf" }, { modelAlias: "engagera-lite" }).find(({ id }) => id === "huggingface");
  assert.equal(lite.model, "meta-llama/Llama-3.2-3B-Instruct");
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
