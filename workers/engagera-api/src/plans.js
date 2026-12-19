// AfuChat subscription plans, bought with Acoin.
//
// The catalogue, the Acoin price and the purchase itself all belong to AfuChat:
// plans live in public.subscription_plans and a purchase goes through AfuChat's
// own purchase_subscription function, called with the caller's session so it
// runs as auth.uid(). That function deducts the Acoin from the profile,
// activates public.user_subscriptions, records the acoin_transactions row and
// grants verification when the plan includes it. Engagera never writes those
// tables itself, so an upgrade bought here is the very same subscription the
// account would get inside AfuChat — including the AI allowance that
// get_ai_quota reports for the chat.

import { dbRequest, getSupabaseUrl, json, requireAuthenticatedUser } from "./platform.js";
import { getCreditSummary } from "./credits.js";

const PLAN_COLUMNS = "id,name,description,acoin_price,duration_days,features,grants_verification,tier";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizePlan(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description || "",
    price: Math.max(0, Number(row.acoin_price) || 0),
    durationDays: Math.max(1, Number(row.duration_days) || 30),
    tier: row.tier || "silver",
    verification: Boolean(row.grants_verification),
    features: Array.isArray(row.features)
      ? row.features.filter((feature) => typeof feature === "string")
      : [],
  };
}

async function listPlans(env) {
  const result = await dbRequest(
    env,
    `subscription_plans?select=${PLAN_COLUMNS}&is_active=eq.true&order=acoin_price.asc`,
  );
  if (!result.response.ok) throw new Error("Could not load subscription plans");
  return (Array.isArray(result.data) ? result.data : []).map(normalizePlan);
}

/** The account's current AfuChat subscription, read without changing it. */
async function activeSubscription(env, userId) {
  const now = encodeURIComponent(new Date().toISOString());
  const result = await dbRequest(
    env,
    `user_subscriptions?select=plan_id,started_at,expires_at,acoin_paid&user_id=eq.${encodeURIComponent(userId)}&is_active=eq.true&expires_at=gt.${now}&order=expires_at.desc&limit=1`,
  ).catch(() => null);
  const row = result?.response.ok && Array.isArray(result.data) ? result.data[0] : null;
  if (!row) return null;
  return {
    planId: row.plan_id,
    startedAt: row.started_at,
    expiresAt: row.expires_at,
    acoinPaid: Number(row.acoin_paid) || 0,
  };
}

/**
 * AfuChat's own purchase function, run with the caller's JWT so the plan is
 * charged to and activated on that account.
 */
async function purchase(env, token, planId, replaceActive) {
  const base = getSupabaseUrl(env);
  // The caller's JWT is what lets AfuChat's function read auth.uid(); the
  // apikey only identifies the project.
  const key = env.SUPABASE_ANON_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) throw new Error("Supabase is not configured");
  const response = await fetch(`${base}/rest/v1/rpc/purchase_subscription`, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ p_plan_id: planId, p_replace_active: Boolean(replaceActive) }),
  });
  if (!response.ok) {
    throw Object.assign(new Error("AfuChat purchase_subscription failed"), { status: response.status });
  }
  return response.json().catch(() => null);
}

function failureStatus(data) {
  const message = String(data?.message || "");
  if (/authentication required/i.test(message)) return { status: 401, code: "authentication_required" };
  if (/insufficient acoin/i.test(message)) return { status: 402, code: "insufficient_acoin" };
  if (/already have an active subscription/i.test(message)) return { status: 409, code: "subscription_active" };
  if (/invalid subscription plan/i.test(message)) return { status: 400, code: "invalid_plan" };
  if (/profile not found/i.test(message)) return { status: 404, code: "profile_not_found" };
  return { status: 400, code: "purchase_failed" };
}

async function handleCatalog(request, env, userId) {
  let plans;
  try {
    plans = await listPlans(env);
  } catch (error) {
    console.error("Engagera plan catalogue failed", String(error));
    return json(request, { error: "Subscription plans are temporarily unavailable." }, 503, { "Retry-After": "5" });
  }
  const [subscription, balance] = await Promise.all([
    activeSubscription(env, userId),
    getCreditSummary(env, userId).catch(() => null),
  ]);
  return json(request, { plans, subscription, balance });
}

async function handleSubscribe(request, env, auth) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json(request, { error: "A JSON body is required" }, 400);
  }
  const planId = typeof body?.planId === "string" ? body.planId.trim() : "";
  if (!UUID_PATTERN.test(planId)) return json(request, { error: "A valid plan id is required" }, 400);

  let result;
  try {
    result = await purchase(env, auth.token, planId, body?.replaceActive === true);
  } catch (error) {
    console.error("Engagera plan purchase failed", String(error));
    return json(request, { error: "The plan purchase could not be completed. Please retry." }, 502, { "Retry-After": "5" });
  }
  if (!result || result.success !== true) {
    const { status, code } = failureStatus(result);
    return json(request, {
      success: false,
      code,
      message: result?.message || "The plan purchase could not be completed.",
      ...(result?.required !== undefined ? { required: Number(result.required) || 0 } : {}),
      ...(result?.current !== undefined ? { current: Number(result.current) || 0 } : {}),
      ...(result?.expires_at ? { expiresAt: result.expires_at } : {}),
    }, status);
  }
  return json(request, {
    success: true,
    message: result.message || "Subscription purchased successfully!",
    expiresAt: result.expires_at ?? null,
    acoin: Number(result.new_acoin_balance) || 0,
    verified: Boolean(result.verified),
  });
}

/**
 * GET  /v1/plans            the AfuChat plan catalogue, the account's current
 *                           subscription and its Acoin balance
 * POST /v1/plans/subscribe  buys or switches a plan through AfuChat's own
 *                           purchase_subscription function
 */
export async function handlePlansRoute(request, env, pathname) {
  const auth = await requireAuthenticatedUser(request, env);
  if (auth.response) return auth.response;
  const userId = auth.user.id;

  if (pathname === "/v1/plans" && request.method === "GET") {
    return handleCatalog(request, env, userId);
  }
  if (pathname === "/v1/plans/subscribe" && request.method === "POST") {
    return handleSubscribe(request, env, auth);
  }
  return json(request, { error: "Method not allowed" }, 405);
}
