// Only providers that can actually answer belong here. Hugging Face is left
// out: its router exposes no free provider for any model, so a request to it
// always fails with "not supported by any provider you have enabled".
const PROVIDER_ORDER = ["openrouter", "groq", "nvidia", "cerebras", "cloudflare", "pollinations"];

const TEXT_MODELS = {
  groq: {
    lite: "openai/gpt-oss-20b",
    default: "openai/gpt-oss-120b",
  },
  nvidia: {
    lite: "nvidia/nemotron-3.5-lightning-30b-a3b",
    default: "nvidia/nemotron-3.5-lightning-30b-a3b",
    vision: "nvidia/nemotron-3.5-super-vl-120b-a12b",
  },
  cerebras: {
    lite: "qwen-3.8-27b",
    default: "gpt-oss-120b",
  },
  cloudflare: {
    // Workers AI retired the 3B Llama text models; these are the free-plan
    // equivalents that actually answer today.
    lite: "@cf/ibm-granite/granite-4.0-h-micro",
    default: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    // The 11B Llama vision model needs a per-account Meta licence agreement
    // before it will answer, so the vision slot uses a model that runs on the
    // free plan as-is.
    vision: "@cf/qwen/qwen3.8-27b",
  },
  pollinations: {
    lite: "openai-fast",
    default: "openai-fast",
  },
};

const OPENAI_COMPATIBLE = {
  groq: {
    url: "https://api.groq.com/openai/v1/chat/completions",
    key: "GROQ_API_KEY",
    enabled: (env) => env.GROQ_FREE_TIER_ONLY === "true",
  },
  nvidia: {
    url: "https://integrate.api.nvidia.com/v1/chat/completions",
    key: "NVIDIA_API_KEY",
    enabled: () => true,
  },
  openrouter: {
    url: "https://openrouter.ai/api/v1/chat/completions",
    key: "OPENROUTER_API_KEY",
    // The free-model requirement is enforced in modelFor(), which resolves the
    // per-mode model (vision, lite, default) and rejects anything not `:free`.
    enabled: () => true,
  },
  cerebras: {
    url: "https://api.cerebras.ai/v1/chat/completions",
    key: "CEREBRAS_API_KEY",
    enabled: (env) => env.CEREBRAS_FREE_TRIAL_ONLY === "true",
  },
};

function modelFor(providerId, env, modelAlias, vision) {
  if (providerId === "openrouter") {
    // Lite answers on the fastest free model; every other mode uses the
    // stronger default one. Both must stay on the free tier.
    const liteOverride = typeof env.OPENROUTER_FREE_LITE_MODEL === "string"
      ? env.OPENROUTER_FREE_LITE_MODEL.trim()
      : "";
    const configured = vision
      ? env.OPENROUTER_FREE_VISION_MODEL
      : modelAlias === "engagera-lite" && liteOverride
        ? liteOverride
        : env.OPENROUTER_FREE_MODEL;
    return typeof configured === "string" && configured.trim().endsWith(":free")
      ? configured.trim()
      : null;
  }
  if (vision) return TEXT_MODELS[providerId]?.vision ?? null;
  return TEXT_MODELS[providerId]?.[modelAlias === "engagera-lite" ? "lite" : "default"] ?? null;
}

export function getFreeProviders(env, { vision = false, modelAlias = "engagera-pro" } = {}) {
  const providers = [];
  for (const id of PROVIDER_ORDER) {
    if (id === "cloudflare") {
      if (!env.AI || env.CLOUDFLARE_WORKERS_FREE_PLAN !== "true") continue;
      const model = modelFor(id, env, modelAlias, vision);
      // Workers AI models that reason answer with an empty message unless
      // thinking is turned off, exactly like the hosted providers.
      if (model) providers.push({ id, model, kind: "workers-ai", reasoningOff: modelAlias !== "engagera-reason" });
      continue;
    }
    if (id === "pollinations") {
      const model = modelFor(id, env, modelAlias, vision);
      if (model) providers.push({ id, model, kind: "openai-compatible", url: "https://text.pollinations.ai/openai" });
      continue;
    }

    const config = OPENAI_COMPATIBLE[id];
    if (!env[config.key] || !config.enabled(env, vision)) continue;
    const model = modelFor(id, env, modelAlias, vision);
    if (!model) continue;
    providers.push({
      id,
      model,
      kind: "openai-compatible",
      url: config.url,
      apiKey: env[config.key],
      // OpenRouter free endpoints and NVIDIA's hosted models think before
      // answering unless reasoning is turned off, which delays the first
      // visible token by seconds. Reasoning mode keeps it on; every other mode
      // answers directly.
      ...(id === "openrouter" || id === "nvidia" ? { reasoningOff: modelAlias !== "engagera-reason" } : {}),
    });
  }
  return providers;
}

export function freeProviderAvailability(env) {
  const textProviders = getFreeProviders(env);
  const visionProviders = getFreeProviders(env, { vision: true });
  return {
    text: textProviders.map(({ id }) => id),
    vision: visionProviders.map(({ id }) => id),
    transcription: Boolean(
      (env.GROQ_API_KEY && env.GROQ_FREE_TIER_ONLY === "true") ||
      (env.AI && env.CLOUDFLARE_WORKERS_FREE_PLAN === "true"),
    ),
    image: true,
  };
}

function cloudflareStreamToOpenAi(source) {
  const reader = source.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  let closed = false;

  const asChunk = (content) =>
    `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;

  const stream = new ReadableStream({
    async pull(controller) {
      if (closed) return;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            buffer += decoder.decode();
            if (buffer.trim()) {
              const content = parseCloudflareChunk(buffer);
              if (content) controller.enqueue(encoder.encode(asChunk(content)));
            }
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
            closed = true;
            return;
          }
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            const content = parseCloudflareChunk(line);
            if (content) controller.enqueue(encoder.encode(asChunk(content)));
          }
          if (lines.length) return;
        }
      } catch {
        controller.error(new Error("Cloudflare free inference stream failed"));
        closed = true;
      }
    },
    async cancel(reason) {
      closed = true;
      await reader.cancel(reason).catch(() => {});
    },
  });
  return stream;
}

function parseCloudflareChunk(line) {
  const raw = line.trim().replace(/^data:\s*/, "");
  if (!raw || raw === "[DONE]") return "";
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed.response === "string") return parsed.response;
    if (typeof parsed.choices?.[0]?.delta?.content === "string") return parsed.choices[0].delta.content;
    return "";
  } catch {
    return "";
  }
}

async function fetchCloudflare(env, provider, body) {
  const result = await env.AI.run(provider.model, {
    messages: body.messages,
    stream: body.stream,
    max_tokens: body.max_tokens,
    // Without this a reasoning model spends the whole answer budget thinking
    // and returns no visible text.
    ...(provider.reasoningOff ? { chat_template_kwargs: { enable_thinking: false } } : {}),
  });

  if (body.stream) {
    if (result instanceof Response) {
      if (!result.ok) return result;
      const headers = new Headers(result.headers);
      headers.set("Content-Type", "text/event-stream");
      return new Response(cloudflareStreamToOpenAi(result.body), { status: result.status, headers });
    }
    if (result instanceof ReadableStream) {
      return new Response(cloudflareStreamToOpenAi(result), {
        headers: { "Content-Type": "text/event-stream" },
      });
    }
  }

  if (result instanceof Response) return result;
  const content = typeof result === "string" ? result : result?.response;
  if (typeof content !== "string") {
    return Response.json({ error: "The free provider returned an unsupported response" }, { status: 502 });
  }
  return Response.json({
    choices: [{ message: { role: "assistant", content } }],
    usage: result?.usage ?? {},
  });
}

/**
 * Pollinations rejects any request that carries a system message with a
 * misleading 400 "Invalid model or alias", so its instructions are folded into
 * the first user turn.
 */
function foldSystemIntoUser(messages) {
  const system = messages
    .filter((message) => message.role === "system" && typeof message.content === "string")
    .map((message) => message.content.trim())
    .filter(Boolean)
    .join("\n\n");
  if (!system) return messages;
  const rest = messages.filter((message) => message.role !== "system");
  const [first, ...others] = rest;
  if (!first) return [{ role: "user", content: system }];
  if (typeof first.content !== "string") return [{ role: "user", content: system }, ...rest];
  return [{ role: "user", content: `${system}\n\n${first.content}` }, ...others];
}

export async function fetchFreeCompletion(env, provider, messages, { stream, signal, maxTokens = 4096 } = {}) {
  // Pollinations answers a streaming request with 400 "Invalid model or
  // alias", so it is always asked for one complete answer; the chat route
  // turns that answer into the same SSE protocol for the caller.
  const upstreamStream = stream && provider.id !== "pollinations";
  const body = {
    model: provider.model,
    messages: provider.id === "pollinations" ? foldSystemIntoUser(messages) : messages,
    stream: upstreamStream,
    max_tokens: maxTokens,
    // Only OpenRouter accepts stream_options. The Hugging Face router and
    // Pollinations reject the field outright (Pollinations answers 400
    // "Invalid model or alias"), which used to take the keyless fallback down.
    ...(upstreamStream && provider.id === "openrouter" ? { stream_options: { include_usage: true } } : {}),
  };
  if (provider.kind === "workers-ai") return fetchCloudflare(env, provider, body);

  const send = (extra = {}) => fetch(provider.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: upstreamStream ? "text/event-stream" : "application/json",
      ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
    },
    body: JSON.stringify({ ...body, ...extra }),
    signal,
  });

  const response = await send(provider.reasoningOff ? { reasoning: { enabled: false } } : {});
  if (!provider.reasoningOff || response.status !== 400) return response;
  // Some free endpoints require reasoning and reject the opt-out. Retry once
  // without it so a model change cannot take chat down.
  const detail = await response.clone().text().catch(() => "");
  if (!/reasoning is mandatory/i.test(detail)) return response;
  return send();
}
