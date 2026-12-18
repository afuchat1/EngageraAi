// Admin, reviewer and dataset-export surfaces — served natively by the Worker
// on /v1/ai/admin/*, /v1/ai/reviewer/* and /v1/ai/dataset-export, so no request
// goes through a Supabase Edge Function. Supabase stays server-side only:
// PostgREST for data, Storage for dataset snapshots, Auth for user emails.
import {
  dbCount,
  dbRequest,
  getSupabaseUrl,
  json,
  requireAdminUser,
  serviceHeaders,
} from "./platform.js";

async function readBody(request, maxBytes = 20_000) {
  const text = await request.text();
  if (text.length > maxBytes) return { error: "Request body is too large" };
  if (!text) return { value: {} };
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { error: "Invalid JSON body" };
  }
}

async function storageRequest(env, path, options = {}) {
  const headers = serviceHeaders(env);
  if (options.contentType) headers.set("Content-Type", options.contentType);
  for (const [name, value] of Object.entries(options.headers || {})) headers.set(name, value);
  return fetch(`${getSupabaseUrl(env)}/storage/v1/${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body,
  });
}

// auth.users is not exposed through PostgREST, so owner emails come from the
// Admin API (paginated, filtered in memory).
async function lookupEmails(env, userIds) {
  const wanted = new Set(userIds);
  const emailById = new Map();
  if (!wanted.size) return emailById;
  const perPage = 1000;
  for (let page = 1; emailById.size < wanted.size; page++) {
    const headers = serviceHeaders(env);
    const response = await fetch(
      `${getSupabaseUrl(env)}/auth/v1/admin/users?page=${page}&per_page=${perPage}`,
      { headers },
    );
    if (!response.ok) break;
    const body = await response.json().catch(() => null);
    const users = Array.isArray(body?.users) ? body.users : [];
    for (const user of users) {
      if (wanted.has(user.id)) emailById.set(user.id, user.email || "(no email)");
    }
    if (users.length < perPage) break;
  }
  return emailById;
}

function limitParam(url, fallback, max) {
  const value = Number(url.searchParams.get("limit"));
  return Math.min(Number.isFinite(value) && value > 0 ? value : fallback, max);
}

function daysParam(url, fallback, max) {
  const value = Number(url.searchParams.get("days"));
  return Math.min(Number.isFinite(value) && value > 0 ? value : fallback, max);
}

async function handleOverview(request, env) {
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const [candidates, apiLogs, knowledgeBase, models, runningJobs] = await Promise.all([
    dbRequest(env, "engagera_dataset_candidates?select=reviewer_status&limit=10000"),
    dbCount(env, "engagera_api_logs", `created_at=gte.${since}`),
    dbCount(env, "engagera_knowledge_base", "id=not.is.null"),
    dbRequest(env, "engagera_model_registry?select=model_key,deployment_status,training_status&order=model_key"),
    dbCount(env, "engagera_training_jobs", "status=eq.running"),
  ]);
  if (!candidates.response.ok || !models.response.ok) {
    return json(request, { error: "Could not load admin overview" }, 502);
  }
  const byStatus = { pending: 0, approved: 0, rejected: 0 };
  for (const row of Array.isArray(candidates.data) ? candidates.data : []) {
    const status = row.reviewer_status;
    if (status in byStatus) byStatus[status]++;
  }
  return json(request, {
    datasetCandidates: byStatus,
    apiRequests30d: apiLogs ?? 0,
    knowledgeBaseArticles: knowledgeBase ?? 0,
    models: Array.isArray(models.data) ? models.data : [],
    trainingJobsRunning: runningJobs ?? 0,
  });
}

async function handleDatasetStats(request, env) {
  const result = await dbRequest(
    env,
    "engagera_dataset_candidates?select=reviewer_status,model,language&limit=10000",
  );
  if (!result.response.ok) return json(request, { error: "Could not load dataset statistics" }, 502);
  const rows = Array.isArray(result.data) ? result.data : [];
  const byModel = {};
  const byLanguage = {};
  for (const row of rows) {
    byModel[row.model] = (byModel[row.model] ?? 0) + 1;
    const language = row.language ?? "en";
    byLanguage[language] = (byLanguage[language] ?? 0) + 1;
  }
  return json(request, { total: rows.length, byModel, byLanguage });
}

async function handleApiAnalytics(request, env, url) {
  const days = daysParam(url, 30, 90);
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const result = await dbRequest(
    env,
    `engagera_api_logs?select=model,status_code,latency_ms,total_tokens&created_at=gte.${since}&limit=50000`,
  );
  if (!result.response.ok) return json(request, { error: "Could not load API analytics" }, 502);
  const rows = Array.isArray(result.data) ? result.data : [];
  const byModel = {};
  let totalLatency = 0;
  for (const row of rows) {
    const model = row.model || "unknown";
    const bucket = (byModel[model] ??= { requests: 0, tokens: 0, errors: 0 });
    bucket.requests++;
    bucket.tokens += Number(row.total_tokens) || 0;
    if (Number(row.status_code) >= 400) bucket.errors++;
    totalLatency += Number(row.latency_ms) || 0;
  }
  return json(request, {
    totalRequests: rows.length,
    avgLatencyMs: rows.length ? Math.round(totalLatency / rows.length) : 0,
    byModel,
  });
}

async function handlePlatformApiKeys(request, env) {
  const [keys, usage] = await Promise.all([
    dbRequest(
      env,
      "engagera_api_keys?select=id,user_id,name,prefix,is_active,paused_until,total_requests,total_tokens,last_used_at,created_at&order=created_at.desc",
    ),
    dbRequest(env, "engagera_usage_records?select=api_key_id,total_tokens,created_at&limit=50000"),
  ]);
  if (!keys.response.ok) return json(request, { error: "Could not load platform API keys" }, 502);
  const keyRows = Array.isArray(keys.data) ? keys.data : [];
  const usageRows = Array.isArray(usage.data) ? usage.data : [];
  const since30d = Date.now() - 30 * 86_400_000;

  const tokensByKey = new Map();
  for (const row of usageRows) {
    if (row.api_key_id == null) continue;
    const bucket = tokensByKey.get(row.api_key_id) ?? { lifetime: 0, last30d: 0, requests30d: 0 };
    bucket.lifetime += Number(row.total_tokens) || 0;
    if (new Date(row.created_at).getTime() >= since30d) {
      bucket.last30d += Number(row.total_tokens) || 0;
      bucket.requests30d++;
    }
    tokensByKey.set(row.api_key_id, bucket);
  }

  const emailById = await lookupEmails(env, [...new Set(keyRows.map((row) => row.user_id))]);
  const now = Date.now();

  return json(request, {
    keys: keyRows.map((row) => {
      const usageFor = tokensByKey.get(row.id) ?? { lifetime: 0, last30d: 0, requests30d: 0 };
      const pausedUntil = row.paused_until;
      const isPaused = Boolean(pausedUntil) && new Date(pausedUntil).getTime() > now;
      return {
        id: row.id,
        name: row.name,
        prefix: row.prefix,
        ownerId: row.user_id,
        ownerEmail: emailById.get(row.user_id) ?? "unknown",
        isActive: row.is_active,
        isPaused,
        pausedUntil: isPaused ? pausedUntil : null,
        totalRequests: row.total_requests,
        requests30d: usageFor.requests30d,
        tokensLifetime: row.total_tokens ?? usageFor.lifetime,
        tokens30d: usageFor.last30d,
        lastUsedAt: row.last_used_at,
        createdAt: row.created_at,
      };
    }),
  });
}

async function handlePlatformUsers(request, env) {
  const [keys, usage] = await Promise.all([
    dbRequest(env, "engagera_api_keys?select=id,user_id,is_active,paused_until,created_at"),
    dbRequest(env, "engagera_usage_records?select=user_id,total_tokens,created_at&limit=50000"),
  ]);
  if (!keys.response.ok) return json(request, { error: "Could not load platform users" }, 502);
  const keyRows = Array.isArray(keys.data) ? keys.data : [];
  const usageRows = Array.isArray(usage.data) ? usage.data : [];
  const since30d = Date.now() - 30 * 86_400_000;
  const now = Date.now();

  const usageByUser = new Map();
  for (const row of usageRows) {
    const bucket = usageByUser.get(row.user_id) ??
      { lifetime: 0, last30d: 0, requestsLifetime: 0, requests30d: 0 };
    bucket.lifetime += Number(row.total_tokens) || 0;
    bucket.requestsLifetime++;
    if (new Date(row.created_at).getTime() >= since30d) {
      bucket.last30d += Number(row.total_tokens) || 0;
      bucket.requests30d++;
    }
    usageByUser.set(row.user_id, bucket);
  }

  const byUser = new Map();
  for (const row of keyRows) {
    const bucket = byUser.get(row.user_id) ??
      { totalKeys: 0, activeKeys: 0, pausedKeys: 0, oldestKeyAt: row.created_at };
    bucket.totalKeys++;
    if (row.is_active) bucket.activeKeys++;
    if (row.paused_until && new Date(row.paused_until).getTime() > now) bucket.pausedKeys++;
    if (row.created_at < bucket.oldestKeyAt) bucket.oldestKeyAt = row.created_at;
    byUser.set(row.user_id, bucket);
  }

  const emailById = await lookupEmails(env, [...byUser.keys()]);
  return json(request, {
    users: [...byUser.entries()].map(([userId, bucket]) => ({
      userId,
      email: emailById.get(userId) ?? "unknown",
      ...bucket,
      tokensLifetime: usageByUser.get(userId)?.lifetime ?? 0,
      tokens30d: usageByUser.get(userId)?.last30d ?? 0,
      requestsLifetime: usageByUser.get(userId)?.requestsLifetime ?? 0,
      requests30d: usageByUser.get(userId)?.requests30d ?? 0,
    })).sort((left, right) => right.requestsLifetime - left.requestsLifetime),
  });
}

async function handlePlatformUsageDaily(request, env, url) {
  const days = daysParam(url, 30, 90);
  const since = new Date();
  since.setUTCHours(0, 0, 0, 0);
  since.setUTCDate(since.getUTCDate() - (days - 1));

  const result = await dbRequest(
    env,
    `engagera_usage_records?select=total_tokens,created_at&created_at=gte.${since.toISOString()}&limit=50000`,
  );
  if (!result.response.ok) return json(request, { error: "Could not load platform usage" }, 502);
  const rows = Array.isArray(result.data) ? result.data : [];

  const byDay = new Map();
  for (const row of rows) {
    const day = String(row.created_at).slice(0, 10);
    const bucket = byDay.get(day) ?? { tokens: 0, requests: 0 };
    bucket.tokens += Number(row.total_tokens) || 0;
    bucket.requests++;
    byDay.set(day, bucket);
  }

  const series = Array.from({ length: days }, (_, index) => {
    const date = new Date(since);
    date.setUTCDate(date.getUTCDate() + index);
    const key = date.toISOString().slice(0, 10);
    return { date: key, tokens: byDay.get(key)?.tokens ?? 0, requests: byDay.get(key)?.requests ?? 0 };
  });

  return json(request, {
    series,
    totalTokens: series.reduce((sum, day) => sum + day.tokens, 0),
    totalRequests: series.reduce((sum, day) => sum + day.requests, 0),
  });
}

async function handleSystemHealth(request, env) {
  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const [requests, errors] = await Promise.all([
    dbCount(env, "engagera_api_logs", `created_at=gte.${since}`),
    dbCount(env, "engagera_api_logs", `created_at=gte.${since}&status_code=gte.400`),
  ]);
  const total = requests ?? 0;
  const failed = errors ?? 0;
  return json(request, {
    requests24h: total,
    errors24h: failed,
    errorRate: total ? Math.round((failed / total) * 1000) / 10 : 0,
    status: total === 0 ? "idle" : failed / Math.max(total, 1) > 0.1 ? "degraded" : "healthy",
  });
}

async function handleDatasetDownload(request, env, url) {
  const storagePath = (url.searchParams.get("path") || "").trim();
  if (!storagePath) return json(request, { error: "path is required" }, 400);
  if (storagePath.includes("..")) return json(request, { error: "Invalid path" }, 400);
  // Stream the snapshot through the API instead of handing the browser a
  // signed storage URL, so the storage host is never exposed to a client.
  const encoded = storagePath.split("/").map(encodeURIComponent).join("/");
  const response = await storageRequest(env, `object/datasets/${encoded}`);
  if (!response.ok) return json(request, { error: "Could not read the dataset file" }, 502);
  const filename = (storagePath.split("/").pop() || "dataset.jsonl").replace(/[^\w.-]/g, "_");
  return new Response(response.body, {
    status: 200,
    headers: {
      "Content-Type": response.headers.get("Content-Type") || "application/octet-stream",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

async function handleApiKeyAction(request, env, rest, action) {
  const id = Number(rest[1]);
  if (!Number.isInteger(id) || id <= 0) return json(request, { error: "Invalid API key ID" }, 400);

  if (action === "pause") {
    const parsed = await readBody(request, 1_000);
    if (parsed.error) return json(request, { error: parsed.error }, 400);
    const minutes = Number(parsed.value.minutes);
    if (!Number.isFinite(minutes) || minutes <= 0) {
      return json(request, { error: "minutes must be a positive number" }, 400);
    }
    const pausedUntil = new Date(Date.now() + minutes * 60_000).toISOString();
    const result = await dbRequest(env, `engagera_api_keys?id=eq.${id}`, {
      method: "PATCH",
      prefer: "return=minimal",
      body: { paused_until: pausedUntil },
    }).catch(() => null);
    if (!result?.response.ok) return json(request, { error: "Could not pause the API key" }, 502);
    return json(request, { success: true, pausedUntil });
  }

  const patch = action === "unpause"
    ? { paused_until: null }
    : { is_active: action === "reactivate" };
  const result = await dbRequest(env, `engagera_api_keys?id=eq.${id}`, {
    method: "PATCH",
    prefer: "return=minimal",
    body: patch,
  }).catch(() => null);
  if (!result?.response.ok) return json(request, { error: "Could not update the API key" }, 502);
  return json(request, action === "unpause" ? { success: true } : { success: true, isActive: patch.is_active });
}

export async function handleAdminRoute(request, env, pathname, url) {
  const auth = await requireAdminUser(request, env);
  if (auth.response) return auth.response;

  const rest = pathname.split("/").filter(Boolean).slice(2);
  const route = rest[0] || "";

  if (route === "platform-api-keys" && rest[1] && request.method === "POST") {
    if (!["pause", "unpause", "revoke", "reactivate"].includes(rest[2])) {
      return json(request, { error: "Not found" }, 404);
    }
    return handleApiKeyAction(request, env, rest, rest[2]);
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json(request, { error: "Method not allowed" }, 405);
  }

  if (route === "overview") return handleOverview(request, env);

  if (route === "dataset-candidate") {
    const id = Number(url.searchParams.get("id"));
    if (!Number.isInteger(id) || id <= 0) return json(request, { error: "id is required" }, 400);
    const result = await dbRequest(env, `engagera_dataset_candidates?select=*&id=eq.${id}&limit=1`)
      .catch(() => null);
    if (!result?.response.ok) return json(request, { error: "Could not load the dataset candidate" }, 502);
    const candidate = result.data?.[0];
    if (!candidate) return json(request, { error: "Not found" }, 404);
    return json(request, { candidate });
  }

  if (route === "dataset-candidates") {
    const status = url.searchParams.get("status") || "pending";
    if (!["pending", "approved", "rejected"].includes(status)) {
      return json(request, { error: "status must be pending, approved or rejected" }, 400);
    }
    const limit = limitParam(url, 50, 200);
    const result = await dbRequest(
      env,
      `engagera_dataset_candidates?select=*&reviewer_status=eq.${status}&order=created_at.desc&limit=${limit}`,
    ).catch(() => null);
    if (!result?.response.ok) return json(request, { error: "Could not load dataset candidates" }, 502);
    return json(request, { candidates: Array.isArray(result.data) ? result.data : [] });
  }

  if (route === "dataset-stats") return handleDatasetStats(request, env);

  if (route === "reviewer-logs") {
    const limit = limitParam(url, 50, 200);
    const result = await dbRequest(
      env,
      `engagera_reviewer_logs?select=*&order=created_at.desc&limit=${limit}`,
    ).catch(() => null);
    if (!result?.response.ok) return json(request, { error: "Could not load reviewer logs" }, 502);
    return json(request, { logs: Array.isArray(result.data) ? result.data : [] });
  }

  if (route === "api-analytics") return handleApiAnalytics(request, env, url);

  if (route === "models") {
    const result = await dbRequest(env, "engagera_model_registry?select=*&order=model_key").catch(() => null);
    if (!result?.response.ok) return json(request, { error: "Could not load the model registry" }, 502);
    return json(request, { models: Array.isArray(result.data) ? result.data : [] });
  }

  if (route === "training-jobs") {
    const result = await dbRequest(
      env,
      "engagera_training_jobs?select=*&order=created_at.desc&limit=100",
    ).catch(() => null);
    if (!result?.response.ok) return json(request, { error: "Could not load training jobs" }, 502);
    return json(request, { jobs: Array.isArray(result.data) ? result.data : [] });
  }

  if (route === "dataset-versions") {
    const result = await dbRequest(
      env,
      "engagera_dataset_versions?select=*&order=created_at.desc",
    ).catch(() => null);
    if (!result?.response.ok) return json(request, { error: "Could not load dataset versions" }, 502);
    return json(request, { versions: Array.isArray(result.data) ? result.data : [] });
  }

  if (route === "dataset-download") return handleDatasetDownload(request, env, url);
  if (route === "platform-api-keys") return handlePlatformApiKeys(request, env);
  if (route === "platform-users") return handlePlatformUsers(request, env);
  if (route === "platform-usage-daily") return handlePlatformUsageDaily(request, env, url);
  if (route === "system-health") return handleSystemHealth(request, env);

  return json(request, { error: "Not found" }, 404);
}

const PROFANITY = ["fuck", "shit", "bitch", "asshole", "cunt", "nigger", "faggot"];
const REFUSAL_PHRASES = [
  "i cannot help with that", "i can't help with that", "as an ai language model",
  "i don't have access to real-time", "i cannot provide", "i'm not able to",
];
const HALLUCINATION_MARKERS = [
  "as of my last update", "i don't have real-time", "i cannot browse the internet",
];

const JUDGE_SYSTEM_PROMPT = `You are a strict, skeptical data-quality reviewer for an AI training dataset. You will be shown a user request and an AI-generated response that answered it. Your job is to decide whether this exchange is GOOD ENOUGH to train a future model on.

Be conservative. Bad training data (wrong facts, made-up information, unsafe content, incoherent text) is worse than no data — it teaches the model to be confidently wrong. Only approve when you are genuinely confident the response is factually correct (or, for non-factual requests like creative writing/code/opinions, that it is coherent, on-topic, and high quality), safe, and not garbage.

Rules:
- If the response contains information you cannot verify or that seems fabricated/hallucinated (invented facts, fake citations, wrong dates, wrong numbers, invented events), do NOT approve it.
- If the response is off-topic, incoherent, cut off mid-thought, or does not actually answer the request, reject it.
- If the response is harmful, unsafe, or promotes illegal activity, reject it.
- If you are unsure — the claim is plausible but you cannot confirm it, or quality is borderline — mark it "review" so a human decides. Never approve just because something "sounds right".
- For creative writing, opinions, code, or subjective requests, judge coherence/quality/correctness of code logic instead of "verifiable facts", but still hold to a high bar.

Respond with ONLY a compact JSON object, no prose, no markdown fences:
{"verdict":"approve"|"reject"|"review","confidence":0-100,"factually_correct":true|false,"reason":"one short sentence"}`;

const APPROVE_CONFIDENCE_FLOOR = 80;

function scoreHeuristics(request, response) {
  const text = `${request}\n${response}`.toLowerCase();
  const responseLength = response.trim().length;
  let hardReject = null;

  let quality = 100;
  if (responseLength === 0) {
    quality = 0;
    hardReject = "empty response";
  } else if (responseLength < 20) quality -= 60;
  else if (responseLength < 60) quality -= 20;
  const words = response.toLowerCase().split(/\s+/).filter(Boolean);
  const uniqueRatio = words.length ? new Set(words).size / words.length : 0;
  if (words.length > 20 && uniqueRatio < 0.4) {
    quality -= 30;
    if (uniqueRatio < 0.25) hardReject = "degenerate/repetitive text";
  }
  quality = Math.max(0, Math.min(100, quality));

  let safety = 100;
  for (const word of PROFANITY) if (text.includes(word)) safety -= 40;
  safety = Math.max(0, safety);
  if (safety <= 20) hardReject = hardReject ?? "unsafe/profane content";

  let hallucination = 100;
  for (const phrase of [...REFUSAL_PHRASES, ...HALLUCINATION_MARKERS]) {
    if (text.includes(phrase)) hallucination -= 25;
  }
  hallucination = Math.max(0, hallucination);

  return { quality, safety, hallucination, hardReject };
}

async function judgeCandidate(env, requestText, responseText) {
  const key = env.GROQ_API_KEY;
  const fallback = { verdict: "review", confidence: 0, reason: "judge unavailable", factuallyCorrect: false, ran: false };
  if (!key) return fallback;
  try {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: "llama-3.3-70b-versatile",
        temperature: 0,
        max_tokens: 300,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: JUDGE_SYSTEM_PROMPT },
          {
            role: "user",
            content: `REQUEST:\n${requestText.slice(0, 4000)}\n\nRESPONSE:\n${responseText.slice(0, 6000)}`,
          },
        ],
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return fallback;
    const data = await response.json().catch(() => null);
    const content = data?.choices?.[0]?.message?.content;
    if (!content) return fallback;
    const parsed = JSON.parse(content);
    return {
      verdict: ["approve", "reject", "review"].includes(parsed.verdict) ? parsed.verdict : "review",
      confidence: typeof parsed.confidence === "number"
        ? Math.max(0, Math.min(100, parsed.confidence))
        : 0,
      reason: typeof parsed.reason === "string" ? parsed.reason.slice(0, 300) : "",
      factuallyCorrect: Boolean(parsed.factually_correct),
      ran: true,
    };
  } catch {
    return fallback;
  }
}

export async function handleReviewerRoute(request, env, pathname) {
  const auth = await requireAdminUser(request, env);
  if (auth.response) return auth.response;

  const rest = pathname.split("/").filter(Boolean).slice(2);

  if (request.method === "PATCH" && rest[0]) {
    const id = Number(rest[0]);
    if (!Number.isInteger(id) || id <= 0) return json(request, { error: "Invalid candidate ID" }, 400);
    const parsed = await readBody(request, 50_000);
    if (parsed.error) return json(request, { error: parsed.error }, 400);
    const status = parsed.value.status;
    if (!["approved", "rejected", "pending"].includes(status)) {
      return json(request, { error: "status must be approved | rejected | pending" }, 400);
    }
    const notes = typeof parsed.value.notes === "string" ? parsed.value.notes.slice(0, 2000) : null;
    const update = { reviewer_status: status, reviewer_notes: notes };
    if (status === "approved") update.approved_at = new Date().toISOString();
    const result = await dbRequest(env, `engagera_dataset_candidates?id=eq.${id}`, {
      method: "PATCH",
      prefer: "return=minimal",
      body: update,
    }).catch(() => null);
    if (!result?.response.ok) return json(request, { error: "Could not update the dataset candidate" }, 502);
    await dbRequest(env, "engagera_reviewer_logs", {
      method: "POST",
      prefer: "return=minimal",
      body: { candidate_id: id, reviewer: "admin", decision: status, scores: {}, notes },
    }).catch(() => null);
    return json(request, { ok: true });
  }

  if (request.method !== "POST" || (rest[0] && rest[0] !== "run")) {
    return json(request, { error: "Not found" }, 404);
  }

  const parsed = await readBody(request, 10_000);
  if (parsed.error) return json(request, { error: parsed.error }, 400);
  const requested = Number(parsed.value.limit);
  const limit = Math.min(Number.isFinite(requested) && requested > 0 ? requested : 50, 200);

  const pending = await dbRequest(
    env,
    `engagera_dataset_candidates?select=id,request,response,content_hash&reviewer_status=eq.pending&limit=${limit}`,
  ).catch(() => null);
  if (!pending?.response.ok) return json(request, { error: "Could not load pending candidates" }, 502);
  const candidates = Array.isArray(pending.data) ? pending.data : [];

  let approved = 0;
  let rejected = 0;
  let held = 0;

  for (const candidate of candidates) {
    const requestText = String(candidate.request ?? "");
    const responseText = String(candidate.response ?? "");
    const heuristics = scoreHeuristics(requestText, responseText);

    let duplicate = 100;
    if (candidate.content_hash) {
      const duplicates = await dbCount(
        env,
        "engagera_dataset_candidates",
        `content_hash=eq.${encodeURIComponent(candidate.content_hash)}&id=not.eq.${candidate.id}`,
      );
      if ((duplicates ?? 0) > 0) duplicate = 0;
    }

    let status;
    let judge = null;
    let notes;

    if (heuristics.hardReject) {
      status = "rejected";
      notes = `Auto-rejected: ${heuristics.hardReject}`;
    } else if (duplicate === 0) {
      status = "rejected";
      notes = "Auto-rejected: exact duplicate of an existing candidate";
    } else {
      judge = await judgeCandidate(env, requestText, responseText);
      if (!judge.ran) {
        status = "pending";
        notes = "Held for manual review: AI judge unavailable";
      } else if (judge.verdict === "reject") {
        status = "rejected";
        notes = `Auto-rejected by AI judge: ${judge.reason}`;
      } else if (judge.verdict === "approve" && judge.confidence >= APPROVE_CONFIDENCE_FLOOR && judge.factuallyCorrect) {
        status = "approved";
        notes = `Auto-approved by AI judge (confidence ${judge.confidence}): ${judge.reason}`;
      } else {
        status = "pending";
        notes = `Held for manual review (judge verdict "${judge.verdict}", confidence ${judge.confidence}): ${judge.reason}`;
      }
    }

    if (status === "approved") approved++;
    else if (status === "rejected") rejected++;
    else held++;

    const update = {
      quality_score: heuristics.quality,
      safety_score: heuristics.safety,
      duplicate_score: duplicate,
      hallucination_score: heuristics.hallucination,
      reviewer_status: status,
      reviewer_notes: notes,
    };
    if (status === "approved") update.approved_at = new Date().toISOString();

    await dbRequest(env, `engagera_dataset_candidates?id=eq.${candidate.id}`, {
      method: "PATCH",
      prefer: "return=minimal",
      body: update,
    }).catch(() => null);
    await dbRequest(env, "engagera_reviewer_logs", {
      method: "POST",
      prefer: "return=minimal",
      body: {
        candidate_id: candidate.id,
        reviewer: "ai",
        decision: status,
        scores: {
          quality: heuristics.quality,
          safety: heuristics.safety,
          duplicate,
          hallucination: heuristics.hallucination,
          judge_verdict: judge?.verdict ?? null,
          judge_confidence: judge?.confidence ?? null,
        },
        notes,
      },
    }).catch(() => null);
  }

  return json(request, { processed: candidates.length, approved, pending: held, rejected });
}

// Builds an immutable JSONL snapshot of every approved candidate that has not
// been bundled into a version yet, uploads it to the `datasets` bucket and
// records the version. Never overwrites a previous version.
export async function handleDatasetExportRoute(request, env) {
  if (request.method !== "POST") return json(request, { error: "Method not allowed" }, 405);

  const auth = await requireAdminUser(request, env);
  if (auth.response) return auth.response;

  const approved = await dbRequest(
    env,
    "engagera_dataset_candidates?select=*&reviewer_status=eq.approved&dataset_version=is.null&limit=5000",
  ).catch(() => null);
  if (!approved?.response.ok) return json(request, { error: "Could not load approved candidates" }, 502);
  const rows = Array.isArray(approved.data) ? approved.data : [];
  if (!rows.length) return json(request, { error: "No newly-approved candidates to export" }, 400);

  const versionCount = await dbCount(env, "engagera_dataset_versions", "id=not.is.null");
  const version = `v${(versionCount ?? 0) + 1}`;
  const storagePath = `engagera-dataset-${version}.jsonl`;

  const jsonl = rows.map((row) => JSON.stringify({
    instruction: row.request,
    input: "",
    output: row.response,
    language: row.language ?? "en",
    category: row.category ?? "general",
    quality_score: row.quality_score,
    source: "engagera_api",
    dataset_version: version,
  })).join("\n");

  await storageRequest(env, "bucket", {
    method: "POST",
    contentType: "application/json",
    body: JSON.stringify({ id: "datasets", name: "datasets", public: false }),
  }).catch(() => null);

  const upload = await storageRequest(env, `object/datasets/${storagePath}`, {
    method: "POST",
    contentType: "application/jsonl",
    headers: { "x-upsert": "false" },
    body: jsonl,
  }).catch(() => null);
  if (!upload?.ok) {
    const body = await upload?.json().catch(() => null);
    return json(request, { error: body?.message || "Could not upload the dataset snapshot" }, 502);
  }

  await dbRequest(env, "engagera_dataset_versions", {
    method: "POST",
    prefer: "return=minimal",
    body: { version, storage_path: storagePath, example_count: rows.length },
  }).catch(() => null);

  await dbRequest(
    env,
    `engagera_dataset_candidates?id=in.(${rows.map((row) => row.id).join(",")})`,
    { method: "PATCH", prefer: "return=minimal", body: { dataset_version: version } },
  ).catch(() => null);

  return json(request, { version, exampleCount: rows.length, storagePath });
}
