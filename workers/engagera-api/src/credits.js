// Engagera credits.
//
// A user's credits are their AfuChat Acoin balance (public.profiles.acoin).
// Engagera never writes to an AfuChat table: it only reads that balance and
// records its own spend in engagera_credit_ledger. What a caller can use is
// therefore always "Acoin balance − everything Engagera has charged".

// 1 credit == 1 Acoin. The rate card is deliberately simple and public.
export const CREDIT_PRICING = {
  creditsPerThousandTokens: 1,
  minimumPerRequest: 1,
  image: 10,
  transcription: 2,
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

/**
 * Preflight: may this caller start the request? Returns { ok: true } or the
 * reason it must not run. Guests are not metered here — they have no account
 * balance and stay on the existing free rate limit.
 */
export async function checkCredits(env, principal, required) {
  if (!meteredPrincipal(principal)) return { ok: true };
  let summary;
  try {
    summary = await getCreditSummary(env, principal.userId);
  } catch (error) {
    console.error("Engagera credit balance check failed", String(error));
    return { ok: false, reason: "unavailable" };
  }
  if (!summary) return { ok: false, reason: "unavailable" };
  if (summary.available < required) {
    return { ok: false, reason: "insufficient", balance: summary, required };
  }
  return { ok: true, balance: summary };
}

/** Charges a finished request. A failure is logged, never shown to the caller. */
export async function chargeForCompletion(env, principal, {
  model,
  inputTokens = 0,
  outputTokens = 0,
  credits,
  reason = "chat",
}) {
  if (!meteredPrincipal(principal)) return null;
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
