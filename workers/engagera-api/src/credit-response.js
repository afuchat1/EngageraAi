import { json } from "./platform.js";
import { planName, quotaResetsAt } from "./ai-quota.js";

/**
 * A metered request only runs when the caller can pay for it. The balance
 * itself is the AfuChat Acoin balance minus Engagera spend, so the caller is
 * told exactly what they have and what the request needs — and which code to
 * act on to top up and call again.
 */
export function creditGateResponse(request, check) {
  if (check.reason === "unavailable") {
    return json(request, {
      error: "Your credit balance is temporarily unavailable. Please retry shortly.",
      code: "credits_unavailable",
    }, 503, { "Retry-After": "5" });
  }
  return json(request, {
    error: `Not enough credits for this request. You have ${check.balance.available} credits and it needs about ${check.required}. Add Acoin in AfuChat to top up, then try again.`,
    code: "insufficient_credits",
    balance: check.balance,
    required: check.required,
  }, 402);
}

/**
 * The Engagera chat runs on the account's AfuChat AI plan, so a request that
 * is past the day's allowance is refused before any model runs. It starts
 * working again when AfuChat's counter resets at 00:00 UTC, or as soon as the
 * account is on a plan with a higher allowance.
 */
export function quotaGateResponse(request, check) {
  if (check.reason === "unavailable") {
    return json(request, {
      error: "Your AfuChat AI limit could not be checked. Please retry shortly.",
      code: "ai_quota_unavailable",
    }, 503, { "Retry-After": "5" });
  }
  const quota = check.quota || {};
  const plan = planName(quota.tier);
  return json(request, {
    error: `Your AfuChat AI limit is reached: ${quota.used ?? 0} of ${quota.limit ?? 0} requests today on the ${plan} plan. It resets at 00:00 UTC, or upgrade your AfuChat plan for a higher limit.`,
    code: "ai_limit_reached",
    tier: quota.tier || "free",
    plan,
    used: quota.used ?? 0,
    limit: quota.limit ?? 0,
    remaining: 0,
    resetsAt: quota.resetsAt || quotaResetsAt(),
  }, 429);
}
