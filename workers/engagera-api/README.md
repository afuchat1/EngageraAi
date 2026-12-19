# Engagera API Worker

The Worker publishes the whole Engagera API on `https://api.afuchat.com/v1/ai/*`: AI routes keep that path, and auth, data, search, admin, reviewer and dataset-export are served under the same prefix. Every route is implemented here — no request is proxied to a Supabase Edge Function. Supabase is used only server-side as the database, storage and auth store; it is never a client-facing base URL. It must not capture `api.afuchat.com` routes outside `/v1/ai/*`.

## Legacy base URLs

Clients that still call the old Supabase Edge Function URLs keep getting real
answers. The `chat`, `models`, `stt` and `pollinations` functions under
`supabase/functions` are thin compatibility proxies to this Worker and mark
their responses with `X-Engagera-Compat: worker`; see
`supabase/functions/README.md`. Authentication stays enforced here, so an old
base URL gets exactly the same principal handling as the new one.

The pre-migration chat function also read a developer key from the
`Authorization` header, so older SDK builds and hand-written `curl` examples
send `Authorization: Bearer eng_…`. That form is accepted as an API key
alongside `X-Engagera-API-Key`; without it those callers were answered with
`401 Invalid or expired session`, which no token refresh could fix. The bearer
scheme itself is matched case-insensitively.

## Deploy

`wrangler.toml` in this directory is the deployment definition. Deploy with
`npx wrangler@4 deploy` from here (needs `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID`). Non-secret vars live in `wrangler.toml`; secrets
(`SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, provider keys) are set with
`wrangler secret put` and survive deploys. The zone route
`api.afuchat.com/v1/ai/*` points at the deployed script.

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

## Credits

Every metered AI request is paid for from the caller's credits. A user's credits
are their AfuChat Acoin balance (`public.profiles.acoin`): the Worker only reads
that column and records its own spend in `engagera_credit_ledger`, so no AfuChat
table or balance is ever written. What a caller can use is
`acoin − SUM(engagera_credit_ledger.charged)`.

- Rate card: 1 credit = 1 Acoin, 1 credit per 1,000 tokens (rounded up, minimum 1
  per request), 10 per image, 2 per transcription, 1 per web/image/video/news/
  finance search. It lives in `src/credits.js`.
- Preflight: `checkCredits` reads `engagera_credit_summary` before any provider is
  called and answers `402 insufficient_credits` with the balance, the required
  amount and the same `code`, so an unaffordable request spends no capacity and
  the caller knows to top up Acoin and retry. The refused attempt is written to
  `engagera_credit_ledger` with `charged = 0` and `reason = 'denied'`, so every
  call is recorded even when it is stopped.
- Charge: `chargeForCompletion` is the single place every metered endpoint
  (chat, tools, image, transcription, search) ends up. It writes the usage record
  to `engagera_usage_records` and then calls `engagera_charge_credits`, which
  takes a per-account advisory lock and clamps the charge to the credits actually
  left, so concurrent requests cannot overspend.
- Guests and `GET /models` are not metered; typing suggestions and domain
  resolve/probe are local work and stay free. Data routes (conversations, memory,
  documents, usage) are storage, not AI usage, so they are not charged.
- `GET /v1/ai/credits` returns the balance, the rate card and the last ten charges
  to both platform sessions and API keys.
- Guests have no AfuChat account, so they stay on the existing free rate limit
  instead of being charged.

## Plans

Plans are AfuChat's own subscriptions, bought with Acoin. The Worker never
writes `user_subscriptions`, `profiles` or `acoin_transactions`; it calls
AfuChat's `purchase_subscription` function with the caller's session, so the
function runs as `auth.uid()` and does exactly what buying the plan inside
AfuChat does — deduct the Acoin, activate the subscription, record the Acoin
transaction and grant verification when the plan includes it.

- `GET /v1/ai/plans` returns the active catalogue from
  `public.subscription_plans` (name, Acoin price, duration, tier, features),
  the account's current subscription and its Acoin balance.
- `POST /v1/ai/plans/subscribe` takes `{ planId, replaceActive }` and buys or
  switches a plan. A failed purchase is answered with `402 insufficient_acoin`
  (with `required` and `current`), `409 subscription_active` or
  `400 invalid_plan`, matching AfuChat's own messages.
- Because the tier comes from `ai_current_tier` over `user_subscriptions`, the
  same upgrade immediately raises the daily AI allowance the Engagera chat gets
  from `get_ai_quota` — one plan, one expiry, both apps.
- Plans need a signed-in platform session; the `anon` role cannot execute the
  purchase function, and API keys cannot reach the route.

## Speed and web grounding

- OpenRouter requests turn reasoning off (`reasoning: { enabled: false }`) except in `engagera-reason`, so the first token is not hidden behind seconds of hidden thinking. `OPENROUTER_FREE_LITE_MODEL` serves `engagera-lite` on the fastest free endpoint; `OPENROUTER_FREE_MODEL` serves the other modes.
- Web search, private context and document lookup run in parallel, web search has a 3 s budget and page reads a 2.5 s budget, so one slow source cannot hold the answer.
- Developer calls stream too: `/v1/ai/chat`, `/v1/ai/reply` and `/v1/ai/lens` answer with `text/event-stream` by default, so a caller reads tokens as they are produced instead of waiting for the whole answer. Send `stream: false` for a single JSON body. `/v1/ai/tools/generate` streams for `stream: true` or an `Accept: text/event-stream` header, and every streamed response carries `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no` so no proxy buffers it.
- Web search reads Bing RSS. DuckDuckGo's HTML endpoint answers datacenter IPs with a bot-block page, so it is only the fallback. The top result pages are then fetched and reduced to readable article text, so answers are grounded in page contents rather than snippets, and a Wikipedia extract (requested with an identifying User-Agent) anchors factual questions.

## Local checks

Run `node --test` from this directory. The tests mock provider and Supabase requests; they do not make live inference requests or deploy the Worker.
