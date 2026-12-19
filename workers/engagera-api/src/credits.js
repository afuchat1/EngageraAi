// Engagera credits.
//
// Credits bill the developer API: a caller's credits are their AfuChat Acoin
// balance (public.profiles.acoin). Engagera never writes to an AfuChat table:
// it only reads that balance and records its own spend in
// engagera_credit_ledger. What a caller can use is therefore always
// "Acoin balance − everything Engagera has charged".
//
// The signed-in Engagera chat is not billed in credits. It runs on the
// account's AfuChat AI plan allowance instead (see ai-quota.js), exactly as
// AfuChat's own chat does, so an active plan is enough to keep chatting.

// 1 credit == 1 Acoin. The rate card is deliberately simple and public.
export const CREDIT_PRICING = {
  creditsPerThousandTokens: 1,
  minimumPerRequest: 1,
  image: 10,
  transcription: 2,
  search: 1,
  // A preflight estimate assumes an ordinary answer's length; the charge after
  // a finished request uses the real token counts.
  expectedOutputTokens: 800,
};

export function creditRateCard() {
  return {
    unit: "acoin",
    creditsPerThousandTokens: CREDIT_PRICING.creditsPerThousandTokens,
    minimumPerRequest: CREDIT_PRICING.minimumPerRequest,
    imageGeneration: CREDIT_PRICING.image,
    transcription: CREDIT_PRICING.transcription,
    search: CREDIT_PRICING.search,
  };
}

export function creditsForTokens(inputTokens, outputTokens) {
  const tokens = (Number(inputTokens) || 0) + (Number(outputTokens) || 0);
  if (tokens <= 0) return CREDIT_PRICING.minimumPerRequest;
  return Math.max(
    CREDIT_PRICING.minimumPerRequest,
    Math.ceil((tokens / 1_000) * CREDIT_PRICING.creditsPerThousandTokens),
  );
}

/** What a request will cost, estimated before it runs. */
export function estimateCredits({ model, promptText = "", image = false } = {}) {
  if (image || model === "engagera-image") return CREDIT_PRICING.image;
  const inputTokens = Math.ceil(String(promptText).length / 4);
  return creditsForTokens(inputTokens, CREDIT_PRICING.expectedOutputTokens);
}

/** Guests have no AfuChat account and therefore no credits to spend. */
export function meteredPrincipal(principal) {
  return Boolean(principal && (principal.type === "user" || principal.type === "api_key") && principal.userId);
}

function supabaseBase(env) {
  return String(env.SUPABASE_URL || "").replace(/\/+$/, "");
}

async function rpc(env, name, body) {
  const base = supabaseBase(env);
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) throw new Error("Supabase is not configured");
  const response = await fetch(`${base}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw Object.assign(new Error(`credits rpc ${name} failed`), { status: response.status });
  }
  return response.json().catch(() => null);
}

/** Inserts one Engagera-owned row. AfuChat tables are never written. */
async function insertRow(env, table, row) {
  const base = supabaseBase(env);
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) throw new Error("Supabase is not configured");
  const response = await fetch(`${base}/rest/v1/${table}`, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify(row),
  });
  if (!response.ok) {
    throw Object.assign(new Error(`${table} insert failed`), { status: response.status });
  }
  return true;
}

/** The account's AfuChat balance, Engagera spend and the credits left to use. */
export async function getCreditSummary(env, userId) {
  if (!userId) return null;
  const data = await rpc(env, "engagera_credit_summary", { p_user_id: userId });
  if (!data || typeof data !== "object") return null;
  return {
    acoin: Number(data.acoin) || 0,
    spent: Number(data.spent) || 0,
    available: Number(data.available) || 0,
  };
}

/** Records one charge; the database clamps it to the credits actually left. */
export async function chargeCredits(env, {
  userId,
  apiKeyId = null,
  cost,
  reason = "chat",
  model = null,
  inputTokens = 0,
  outputTokens = 0,
}) {
  if (!userId) return null;
  const amount = Math.max(0, Math.round(Number(cost) || 0));
  if (!amount) return null;
  return rpc(env, "engagera_charge_credits", {
    p_user_id: userId,
    p_cost: amount,
    p_reason: reason,
    p_model: model,
    p_input_tokens: Math.round(Number(inputTokens) || 0),
    p_output_tokens: Math.round(Number(outputTokens) || 0),
    p_api_key_id: apiKeyId ?? null,
  });
}

/** Every metered call leaves a usage record, whether or not it is billed. */
export async function recordUsageRecord(env, principal, {
  model = null,
  inputTokens = 0,
  outputTokens = 0,
}) {
  if (!meteredPrincipal(principal)) return null;
  const input = Math.max(0, Math.round(Number(inputTokens) || 0));
  const output = Math.max(0, Math.round(Number(outputTokens) || 0));
  try {
    await insertRow(env, "engagera_usage_records", {
      user_id: principal.userId,
      ...(principal.type === "api_key" ? { api_key_id: principal.apiKeyId } : {}),
      // `model` is NOT NULL in the table; every caller names its model.
      model: model || "engagera",
      input_tokens: input,
      output_tokens: output,
      total_tokens: input + output,
    });
    return true;
  } catch (error) {
    console.error("Engagera usage record failed", String(error));
    return null;
  }
}

/**
 * A refused request is still recorded in the ledger (cost charged: 0), so the
 * account can see every attempt that was stopped for lack of credits.
 */
export async function recordDeniedRequest(env, principal, { model = null, required = 0 } = {}) {
  if (!meteredPrincipal(principal)) return null;
  try {
    await insertRow(env, "engagera_credit_ledger", {
      user_id: principal.userId,
      api_key_id: principal.type === "api_key" ? principal.apiKeyId : null,
      cost: Math.max(0, Math.round(Number(required) || 0)),
      charged: 0,
      reason: "denied",
      model,
      input_tokens: 0,
      output_tokens: 0,
    });
    return true;
  } catch (error) {
    console.error("Engagera denied request record failed", String(error));
    return null;
  }
}

/**
 * Preflight: may this caller start the request? Returns { ok: true } or the
 * reason it must not run. Guests are not metered here — they have no account
 * balance and stay on the existing free rate limit.
 */
export async function checkCredits(env, principal, required, {
  model = null,
  // The signed-in chat is metered by the AfuChat plan, not by credits.
  planMetered = principal?.type === "user",
} = {}) {
  if (!meteredPrincipal(principal) || planMetered) return { ok: true };
  let summary;
  try {
    summary = await getCreditSummary(env, principal.userId);
  } catch (error) {
    console.error("Engagera credit balance check failed", String(error));
    return { ok: false, reason: "unavailable" };
  }
  if (!summary) return { ok: false, reason: "unavailable" };
  if (summary.available < required) {
    await recordDeniedRequest(env, principal, { model, required });
    return { ok: false, reason: "insufficient", balance: summary, required };
  }
  return { ok: true, balance: summary };
}

/**
 * Records and charges a finished request. Every metered endpoint goes through
 * here, so a completed call always leaves a usage record and a ledger charge.
 * A failure is logged, never shown to the caller.
 */
export async function chargeForCompletion(env, principal, {
  model,
  inputTokens = 0,
  outputTokens = 0,
  credits,
  reason = "chat",
  // Usage is always recorded, but a signed-in chat is paid for by the AfuChat
  // plan allowance and never charged to the Acoin balance.
  planMetered = principal?.type === "user",
}) {
  if (!meteredPrincipal(principal)) return null;
  await recordUsageRecord(env, principal, { model, inputTokens, outputTokens });
  if (planMetered) return null;
  const cost = Number(credits) > 0 ? Number(credits) : creditsForTokens(inputTokens, outputTokens);
  try {
    return await chargeCredits(env, {
      userId: principal.userId,
      apiKeyId: principal.type === "api_key" ? principal.apiKeyId : null,
      cost,
      reason,
      model,
      inputTokens,
      outputTokens,
    });
  } catch (error) {
    console.error("Engagera credit charge failed", String(error));
    return null;
  }
}
