// AfuChat's own AI plan limits, applied to the Engagera chat.
//
// The plan and the daily allowance belong to AfuChat, not to Engagera: the
// tier comes from public.user_subscriptions (through ai_current_tier) and the
// counter lives in public.ai_usage. Engagera never writes those tables and
// never changes their schema — it calls AfuChat's existing get_ai_quota and
// consume_ai_quota functions with the caller's own session, so the limit, the
// counter and the UTC-midnight reset are exactly AfuChat's own.
//
// Limits as defined in the AfuChat database: free 10 requests/day,
// Pro (gold) 200/day, Standard (silver) and Platinum 1,000,000/day.

const PLAN_NAMES = {
  free: "Free",
  silver: "Standard",
  gold: "Pro",
  platinum: "Platinum",
};

export function planName(tier) {
  return PLAN_NAMES[String(tier || "free").toLowerCase()] || "Free";
}

/** AfuChat counts usage by UTC day, so the allowance resets at 00:00 UTC. */
export function quotaResetsAt(now = new Date()) {
  const next = new Date(now);
  next.setUTCHours(24, 0, 0, 0);
  return next.toISOString();
}

/** Only a signed-in AfuChat account has a plan and a daily allowance. */
export function quotaAppliesTo(principal) {
  return Boolean(principal && principal.type === "user" && principal.token);
}

function normalizeQuota(data) {
  return {
    allowed: data?.allowed !== false,
    tier: typeof data?.tier === "string" ? data.tier : "free",
    plan: planName(data?.tier),
    used: Math.max(0, Number(data?.used) || 0),
    limit: Math.max(0, Number(data?.limit) || 0),
    remaining: Math.max(0, Number(data?.remaining) || 0),
    resetsAt: quotaResetsAt(),
  };
}

async function callQuotaRpc(env, token, name, body) {
  const base = String(env.SUPABASE_URL || "").replace(/\/+$/, "");
  // The caller's JWT is what lets AfuChat's function read auth.uid(); the
  // apikey only identifies the project.
  const key = env.SUPABASE_ANON_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) throw new Error("Supabase is not configured");
  const response = await fetch(`${base}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw Object.assign(new Error(`AfuChat ${name} failed`), { status: response.status });
  }
  return response.json().catch(() => null);
}

/** Reads the caller's AfuChat allowance without changing it. */
export async function getAfuChatQuota(env, principal) {
  if (!quotaAppliesTo(principal)) return null;
  const data = await callQuotaRpc(env, principal.token, "get_ai_quota", {});
  return normalizeQuota(data);
}

/**
 * Spends one unit of the caller's AfuChat allowance, exactly as AfuChat's own
 * app does. The function refuses atomically once the day's limit is reached,
 * so a request can never run past the plan the account is on.
 */
export async function consumeAfuChatQuota(env, principal, { feature = "chat", cost = 1 } = {}) {
  if (!quotaAppliesTo(principal)) return { ok: true, metered: false };
  let data;
  try {
    data = await callQuotaRpc(env, principal.token, "consume_ai_quota", {
      p_feature: String(feature || "chat").slice(0, 40),
      p_cost: Math.max(1, Math.min(Math.round(Number(cost) || 1), 10)),
    });
  } catch (error) {
    console.error("Engagera AI quota check failed", String(error));
    return { ok: false, reason: "unavailable" };
  }
  // AfuChat answers auth_required only when it cannot see the account behind
  // the session; that is a check failure, not a spent allowance.
  if (data?.reason === "auth_required") return { ok: false, reason: "unavailable" };
  const quota = normalizeQuota(data);
  if (!quota.allowed) return { ok: false, reason: "limit_reached", quota };
  return { ok: true, metered: true, quota };
}
