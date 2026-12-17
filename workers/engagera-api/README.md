# Engagera API Worker

The Worker publishes the whole Engagera API on `https://api.afuchat.com/v1/ai/*`: AI routes keep that path, and auth, data, search and legacy functions are served under the same prefix. Supabase is used only server-side as the database and auth store — it is never a client-facing base URL. It must not capture `api.afuchat.com` routes outside `/v1/ai/*`.

## Free inference policy

Provider endpoints and models are fixed in `src/providers.js`. The Worker tries eligible providers in this order and only moves to another provider after an upstream failure:

1. Groq, only when `GROQ_FREE_TIER_ONLY=true`
2. NVIDIA hosted inference at the fixed Integrate endpoint
3. OpenRouter, only when the configured model ID ends in `:free`
4. Cerebras, only when `CEREBRAS_FREE_TRIAL_ONLY=true`
5. Cloudflare Workers AI, only with the `AI` binding and `CLOUDFLARE_WORKERS_FREE_PLAN=true`
6. Pollinations, the keyless text fallback

Set API keys only as server-side Worker secrets. The free-tier flags are explicit operator assertions: enable them only for accounts and endpoints that remain free. In particular, do not set the Cloudflare flag on a paid Workers plan or the Cerebras flag after switching to paid credits. OpenRouter model IDs must include the `:free` suffix. No user-controlled endpoint or model URL is accepted, and all provider failures stay on this allowlist; there is no paid fallback.

Vision and transcription are exposed only when a compatible free provider is configured. Image generation uses the keyless free image endpoint. Audio synthesis and video generation are not available.

## Local checks

Run `node --test` from this directory. The tests mock provider and Supabase requests; they do not make live inference requests or deploy the Worker.
