# AfuChat plans bought from Engagera

**Date:** 2026-12-19

**What:** Engagera's `/upgrade` page lists AfuChat's `public.subscription_plans`
(Standard 299, Pro 599, Platinum 2,500 Acoin) and buys one with Acoin.

**How:** `POST /v1/ai/plans/subscribe` calls AfuChat's own
`purchase_subscription(p_plan_id, p_replace_active)` with the caller's JWT, so
the function runs as `auth.uid()` and performs the whole purchase: Acoin
deduction from `profiles`, `user_subscriptions` upsert, `acoin_transactions`
row, and verification when `grants_verification` is set. The Worker only reads
the catalogue and the current subscription; it never writes AfuChat tables.

**Why it matters:** `ai_current_tier` reads `user_subscriptions`, so the tier
(and therefore the daily `get_ai_quota` allowance used by the Engagera chat)
changes immediately — one subscription serves both apps, with no second plan
store in Engagera.

**Gotchas:** `purchase_subscription` is executable by `authenticated` only
(not `anon`); it returns `success: false` for an insufficient balance, an
active subscription without `replaceActive`, or an invalid plan, which the
route maps to 402 / 409 / 400.
