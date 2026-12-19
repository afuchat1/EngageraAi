import { creditRateCard, getCreditSummary } from "./credits.js";
import { getAfuChatQuota } from "./ai-quota.js";

const PRODUCT_ORIGIN = "https://engagera.afuchat.com";
const DEFAULT_SETTINGS = {
  custom_system_prompt: "",
  preferred_model: "engagera-pro",
  preferred_voice: "nova",
  agent_mode_enabled: false,
};

export function corsHeaders(request) {
  const headers = new Headers({
    "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Authorization, Content-Type, X-Engagera-API-Key, X-Guest-Session-Id",
    "Access-Control-Expose-Headers":
      "Content-Type, Cache-Control, X-Request-Id, Retry-After",
    "Access-Control-Max-Age": "86400",
    "Cache-Control": "no-store",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff",
  });
  const origin = request.headers.get("Origin");
  if (origin) {
    try {
      const url = new URL(origin);
      const host = url.hostname.toLowerCase();
      if (
        host === "afuchat.com" ||
        host.endsWith(".afuchat.com") ||
        host.endsWith(".engagera.ai") ||
        host.endsWith(".vercel.app") ||
        host.endsWith(".replit.dev") ||
        host.endsWith(".base44-preview.app")
      ) {
        headers.set("Access-Control-Allow-Origin", origin);
      }
    } catch {
      // Ignore malformed Origin values; the request still receives no ACAO.
    }
  }
  return headers;
}

export function json(request, body, status = 200, extraHeaders = {}) {
  const headers = corsHeaders(request);
  headers.set("Content-Type", "application/json; charset=utf-8");
  for (const [name, value] of Object.entries(extraHeaders)) {
    headers.set(name, String(value));
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export function getSupabaseUrl(env) {
  return String(env.SUPABASE_URL || "").replace(/\/+$/, "");
}

function bearerToken(request) {
  const header = (request.headers.get("Authorization") || "").trim();
  // The scheme name is case-insensitive (RFC 7235); some clients send "bearer".
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match ? match[1] : "";
}

async function readJson(request) {
  try {
    return { value: await request.json(), error: null };
  } catch {
    return { value: null, error: "Invalid JSON body" };
  }
}

async function callAuth(env, path, options = {}) {
  const base = getSupabaseUrl(env);
  if (!base || !env.SUPABASE_ANON_KEY) {
    return new Response(JSON.stringify({ error: "Authentication is temporarily unavailable." }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }
  const headers = new Headers({
    apikey: env.SUPABASE_ANON_KEY,
    Accept: "application/json",
  });
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  if (options.token) headers.set("Authorization", `Bearer ${options.token}`);
  return fetch(`${base}/auth/v1/${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    redirect: "manual",
  });
}

// auth.users is not exposed through PostgREST, so the sign-in screen's
// "is this email registered?" check reads the Admin API, paging until the
// exact address appears.
const ACCOUNT_LOOKUP_PAGE_SIZE = 1000;
const ACCOUNT_LOOKUP_MAX_PAGES = 10;

async function accountExists(env, email) {
  for (let page = 1; page <= ACCOUNT_LOOKUP_MAX_PAGES; page++) {
    const response = await fetch(
      `${getSupabaseUrl(env)}/auth/v1/admin/users?page=${page}&per_page=${ACCOUNT_LOOKUP_PAGE_SIZE}`,
      { headers: serviceHeaders(env) },
    );
    if (!response.ok) throw new Error(`account lookup failed with ${response.status}`);
    const payload = await response.json().catch(() => null);
    const users = Array.isArray(payload?.users) ? payload.users : [];
    if (users.some((user) => String(user.email || "").trim().toLowerCase() === email)) return true;
    if (users.length < ACCOUNT_LOOKUP_PAGE_SIZE) return false;
  }
  throw new Error("account lookup exceeded its page limit");
}

// AfuChat usernames live in public.profiles.handle, unique per lower(handle).
// A sign-in identifier is either an email address or one of those handles.
const HANDLE_PATTERN = /^[a-z0-9._-]{2,32}$/i;

function signInIdentifier(body) {
  const value = typeof body.identifier === "string"
    ? body.identifier
    : typeof body.email === "string"
      ? body.email
      : "";
  return value.trim();
}

// A username may be written with a leading @, so only a value that has an "@"
// somewhere other than the start is treated as an email address.
function isEmailIdentifier(value) {
  return !value.startsWith("@") && value.includes("@");
}

function isValidHandle(value) {
  return HANDLE_PATTERN.test(value.replace(/^@+/, ""));
}

/** The account email behind an AfuChat handle, or null when no profile has it. */
async function emailForHandle(env, handle) {
  const result = await dbRequest(
    env,
    `profiles?select=id&handle=ilike.${encodeURIComponent(handle)}&limit=1`,
  );
  if (!result.response.ok) throw new Error(`username lookup failed with ${result.response.status}`);
  const profile = Array.isArray(result.data) ? result.data[0] : null;
  if (!profile?.id) return null;
  const response = await fetch(
    `${getSupabaseUrl(env)}/auth/v1/admin/users/${encodeURIComponent(profile.id)}`,
    { headers: serviceHeaders(env) },
  );
  if (!response.ok) throw new Error(`account lookup failed with ${response.status}`);
  const user = await response.json().catch(() => null);
  const email = typeof user?.email === "string" ? user.email.trim().toLowerCase() : "";
  return email || null;
}

/**
 * Resolves what a person typed into the sign-in field to an account email:
 * an address is used as-is, a username is looked up on AfuChat. null means no
 * account matches.
 */
async function resolveSignInEmail(env, identifier) {
  if (isEmailIdentifier(identifier)) return identifier.toLowerCase();
  const handle = identifier.replace(/^@+/, "");
  if (!HANDLE_PATTERN.test(handle)) return null;
  return emailForHandle(env, handle);
}

async function verifiedUser(request, env) {
  const token = bearerToken(request);
  if (!token) return { response: json(request, { error: "Authentication required" }, 401) };
  const response = await callAuth(env, "user", { token });
  // Only a rejection of the token itself is a bad session. A rate limit or an
  // auth-service outage must not be reported as an expired session: callers
  // react to that by signing the user out over a transient failure.
  if (response.status !== 401 && response.status !== 403 && !response.ok) {
    console.error("Engagera session check failed", response.status);
    return {
      response: json(request, {
        error: "The authentication service is temporarily unavailable. Please retry.",
        code: "auth_unavailable",
      }, 503, { "Retry-After": response.headers.get("Retry-After") || "5" }),
    };
  }
  if (!response.ok) {
    return { response: json(request, { error: "Invalid or expired session", code: "invalid_session" }, 401) };
  }
  const user = await response.json().catch(() => null);
  if (!user?.id) {
    return { response: json(request, { error: "Invalid or expired session", code: "invalid_session" }, 401) };
  }
  return { user, token };
}

/**
 * Requires a verified session belonging to a member of engagera_admins.
 * Returns { user, token } on success or { response } to short-circuit.
 */
export async function requireAdminUser(request, env) {
  const auth = await requireAuthenticatedUser(request, env);
  if (auth.response) return auth;
  try {
    const headers = serviceHeaders(env);
    headers.set("Content-Type", "application/json");
    const result = await fetch(`${getSupabaseUrl(env)}/rest/v1/rpc/engagera_is_admin`, {
      method: "POST",
      headers,
      body: JSON.stringify({ p_user_id: auth.user.id }),
    });
    if (!result.ok) {
      console.error("Engagera admin check failed", { status: result.status });
      return { response: json(request, { error: "Admin access check failed" }, 502) };
    }
    const isAdmin = await result.json().catch(() => false);
    if (isAdmin !== true) return { response: json(request, { error: "Admin access required" }, 403) };
    return auth;
  } catch (error) {
    console.error("Engagera admin check error", String(error));
    return { response: json(request, { error: "Admin service is unavailable" }, 503) };
  }
}

export async function requireAuthenticatedUser(request, env) {
  try {
    return await verifiedUser(request, env);
  } catch (error) {
    console.error("Engagera authentication check failed", String(error));
    return { response: json(request, { error: "Authentication service is unavailable" }, 503) };
  }
}

async function forwardAuthResult(request, response) {
  const headers = corsHeaders(request);
  const contentType = response.headers.get("Content-Type");
  if (contentType) headers.set("Content-Type", contentType);
  const location = response.headers.get("Location");
  if (location) headers.set("Location", location);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function handleAuthRoute(request, env, pathname) {
  const bodyResult = request.method === "GET" ? null : await readJson(request);
  if (bodyResult?.error) return json(request, { error: bodyResult.error }, 400);
  const body = bodyResult?.value ?? {};
  const token = bearerToken(request);

  // Accounts are created on the AfuChat platform only. This route lets the
  // sign-in screen tell an unregistered visitor to register there first; it
  // never creates a user.
  if (pathname === "/v1/auth/account-exists" && request.method === "POST") {
    const identifier = signInIdentifier(body);
    if (!identifier) return json(request, { error: "An email address or username is required" }, 400);
    if (isEmailIdentifier(identifier) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier)) {
      return json(request, { error: "A valid email address is required" }, 400);
    }
    if (!isEmailIdentifier(identifier) && !isValidHandle(identifier)) {
      return json(request, { error: "A valid email address or username is required" }, 400);
    }
    try {
      const exists = isEmailIdentifier(identifier)
        ? await accountExists(env, identifier.toLowerCase())
        : Boolean(await resolveSignInEmail(env, identifier));
      return json(request, { exists });
    } catch (error) {
      console.error("Engagera account lookup failed", String(error));
      return json(request, { error: "Could not check that account right now. Please try again." }, 503);
    }
  }

  if (pathname === "/v1/auth/login" && request.method === "POST") {
    const identifier = signInIdentifier(body);
    const password = typeof body.password === "string" ? body.password : "";
    if (!identifier || !password) {
      return json(request, { error: "Email or username and password are required" }, 400);
    }
    let email;
    try {
      email = await resolveSignInEmail(env, identifier);
    } catch (error) {
      console.error("Engagera sign-in lookup failed", String(error));
      return json(request, { error: "The authentication service is temporarily unavailable. Please retry." }, 503);
    }
    // Unknown username: answer exactly like a wrong password, so this route
    // cannot be used to tell which usernames exist.
    if (!email) {
      return json(request, {
        code: 400,
        error_code: "invalid_credentials",
        msg: "Invalid login credentials",
      }, 400);
    }
    const result = await callAuth(env, "token?grant_type=password", {
      method: "POST",
      body: { email, password },
    });
    return forwardAuthResult(request, result);
  }

  if (pathname === "/v1/auth/logout" && request.method === "POST") {
    if (!token) return json(request, { error: "Authentication required" }, 401);
    return forwardAuthResult(request, await callAuth(env, "logout", { method: "POST", token }));
  }

  if (pathname === "/v1/auth/refresh" && request.method === "POST") {
    const refreshToken = typeof body.refresh_token === "string" ? body.refresh_token : "";
    if (!refreshToken) return json(request, { error: "refresh_token is required" }, 400);
    const result = await callAuth(env, "token?grant_type=refresh_token", {
      method: "POST",
      body: { refresh_token: refreshToken },
    });
    return forwardAuthResult(request, result);
  }

  if (pathname === "/v1/auth/recovery" && request.method === "POST") {
    const email = typeof body.email === "string" ? body.email.trim() : "";
    if (!email) return json(request, { error: "Email is required" }, 400);
    const redirectTo = `${PRODUCT_ORIGIN}/reset-password`;
    const result = await callAuth(env, `recover?redirect_to=${encodeURIComponent(redirectTo)}`, {
      method: "POST",
      body: { email },
    });
    return forwardAuthResult(request, result);
  }

  if (pathname === "/v1/auth/verify" && request.method === "POST") {
    const tokenHash = typeof body.token_hash === "string" ? body.token_hash : "";
    const type = typeof body.type === "string" ? body.type : "";
    if (!tokenHash || !type) return json(request, { error: "token_hash and type are required" }, 400);
    const result = await callAuth(env, `verify?redirect_to=${encodeURIComponent(PRODUCT_ORIGIN)}`, {
      method: "POST",
      body: { token_hash: tokenHash, type },
    });
    return forwardAuthResult(request, result);
  }

  if (pathname === "/v1/auth/reset-password" && request.method === "POST") {
    if (!token) return json(request, { error: "A valid recovery session is required" }, 401);
    const password = typeof body.password === "string" ? body.password : "";
    if (password.length < 8) return json(request, { error: "Password must be at least 8 characters" }, 400);
    return forwardAuthResult(request, await callAuth(env, "user", {
      method: "PUT",
      token,
      body: { password },
    }));
  }

  if (pathname === "/v1/auth/session" && request.method === "GET") {
    const auth = await verifiedUser(request, env);
    if (auth.response) return auth.response;
    return json(request, { user: auth.user });
  }

  if (pathname === "/v1/auth/user" && request.method === "GET") {
    const auth = await verifiedUser(request, env);
    if (auth.response) return auth.response;
    return json(request, { user: auth.user });
  }

  if (pathname === "/v1/auth/user" && request.method === "PATCH") {
    if (!token) return json(request, { error: "Authentication required" }, 401);
    const update = {};
    if (typeof body.password === "string") {
      if (body.password.length < 8) return json(request, { error: "Password must be at least 8 characters" }, 400);
      update.password = body.password;
    }
    if (body.data && typeof body.data === "object" && !Array.isArray(body.data)) {
      update.data = body.data;
    }
    if (!Object.keys(update).length) return json(request, { error: "No supported user fields provided" }, 400);
    return forwardAuthResult(request, await callAuth(env, "user", {
      method: "PUT",
      token,
      body: update,
    }));
  }

  return json(request, { error: "Not found" }, 404);
}

export function serviceHeaders(env, prefer) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured");
  const headers = new Headers({
    apikey: key,
    Authorization: `Bearer ${key}`,
    Accept: "application/json",
  });
  if (prefer) headers.set("Prefer", prefer);
  return headers;
}

export async function dbRequest(env, path, options = {}) {
  const base = getSupabaseUrl(env);
  if (!base) throw new Error("SUPABASE_URL is not configured");
  const headers = serviceHeaders(env, options.prefer);
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  const response = await fetch(`${base}/rest/v1/${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }
  return { response, data };
}

/** Exact row count for a filter, read from PostgREST's Content-Range header. */
export async function dbCount(env, table, query) {
  const result = await dbRequest(env, `${table}?${query}&select=id&limit=1`, { prefer: "count=exact" });
  const range = result.response.headers.get("Content-Range") || "";
  const total = Number(range.split("/")[1]);
  if (!result.response.ok) return null;
  return Number.isFinite(total) ? total : (Array.isArray(result.data) ? result.data.length : 0);
}

async function scopedQuery(request, env, userId, table, query, options = {}) {
  try {
    const result = await dbRequest(env, `${table}?${query}`, options);
    if (!result.response.ok) {
      console.error("Engagera database request failed", {
        table,
        status: result.response.status,
        code: result.data?.code,
      });
      return json(request, { error: "The requested data operation failed" }, 502);
    }
    return result;
  } catch (error) {
    console.error("Engagera database configuration or network error", {
      table,
      error: String(error),
    });
    return json(request, { error: "Engagera data service is temporarily unavailable." }, 503);
  }
}

function ownedFilter(userId) {
  return `user_id=eq.${encodeURIComponent(userId)}`;
}

function validGuestId(value) {
  return typeof value === "string" && value.length >= 10 && value.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(value);
}

// Data an API key may reach: its own usage accounting and the keys it manages.
// Every other data route is platform frontend data (chat history, memories,
// documents, settings, dashboard) and stays session-only.
const API_KEY_DATA_ROUTES = new Set(["usage", "developer", "credits"]);

async function authForData(request, env, { allowGuest = false, allowApiKey = false } = {}) {
  // An API key is a developer credential for the API, not a platform session:
  // it never sees or writes the platform frontend's own data.
  if (request.headers.get("X-Engagera-API-Key")?.trim()) {
    const auth = await authenticateChatRequest(request, env);
    if (auth.response) return { response: auth.response };
    if (auth.principal?.type === "api_key") {
      if (!allowApiKey) {
        return {
          response: json(request, {
            error: "This endpoint is available to signed-in platform accounts only.",
            code: "platform_session_required",
          }, 403),
        };
      }
      return { user: { id: auth.principal.userId }, apiKeyId: auth.principal.apiKeyId };
    }
  }
  const token = bearerToken(request);
  if (token) {
    const auth = await verifiedUser(request, env);
    return auth.response ? { response: auth.response } : { user: auth.user, token };
  }
  const guestId = request.headers.get("X-Guest-Session-Id");
  if (allowGuest && validGuestId(guestId)) return { guestId };
  return { response: json(request, { error: "Authentication required" }, 401) };
}

export async function authenticateChatRequest(request, env) {
  const token = bearerToken(request);
  // The pre-migration chat function also read the key from the Authorization
  // header, so older SDK builds and hand-written curl examples send
  // `Authorization: Bearer eng_…`. Without this they were told their session
  // had expired, which no refresh could fix.
  const apiKey = request.headers.get("X-Engagera-API-Key")?.trim() || (token.startsWith("eng_") ? token : "");
  if (apiKey) {
    if (!apiKey.startsWith("eng_") || apiKey.length > 160) {
      return { response: json(request, { error: "Invalid API key", code: "invalid_api_key" }, 401) };
    }
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(apiKey));
    const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const result = await dbRequest(
      env,
      `engagera_api_keys?select=id,user_id,is_active&id=not.is.null&key_hash=eq.${hash}&limit=1`,
    );
    const key = result.data?.[0];
    if (!result.response.ok || !key?.is_active) {
      return { response: json(request, { error: "Invalid or revoked API key", code: "invalid_api_key" }, 401) };
    }
    return { principal: { type: "api_key", userId: key.user_id, apiKeyId: key.id } };
  }

  if (token) {
    const auth = await verifiedUser(request, env);
    if (auth.response) return { response: auth.response };
    return { principal: { type: "user", userId: auth.user.id, token } };
  }

  const guestId = request.headers.get("X-Guest-Session-Id");
  if (validGuestId(guestId)) return { principal: { type: "guest", guestId } };
  return { response: json(request, { error: "Authentication required" }, 401) };
}

async function readRequestBody(request, maxBytes = 1_000_000) {
  const text = await request.text();
  if (text.length > maxBytes) return { error: "Request body is too large" };
  try {
    return { value: text ? JSON.parse(text) : {} };
  } catch {
    return { error: "Invalid JSON body" };
  }
}

function postgrestQuery(values) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) params.set(key, String(value));
  return params.toString();
}

async function loadOwnedRows(request, env, userId, table, columns, extra = {}) {
  const query = postgrestQuery({
    select: columns,
    ...extra,
    user_id: `eq.${userId}`,
  });
  return scopedQuery(request, env, userId, table, query);
}

async function handleConversation(request, env, user, guestId, pathParts, url) {
  if (!pathParts.length) {
    if (request.method === "GET") {
      const query = postgrestQuery({
        select: "id,title,model,message_count,created_at,updated_at",
        order: "updated_at.desc",
        limit: Math.min(Math.max(Number(url.searchParams.get("limit")) || 50, 1), 100),
        ...(url.searchParams.get("model") ? { model: `eq.${url.searchParams.get("model")}` } : {}),
        ...(user ? { user_id: `eq.${user.id}` } : { guest_session_id: `eq.${guestId}` }),
      });
      const result = await scopedQuery(request, env, user?.id, "engagera_conversations", query);
      if (result instanceof Response) return result;
      const rows = Array.isArray(result.data) ? result.data : [];
      return json(request, rows.map((row) => ({
        id: row.id,
        title: row.title,
        model: row.model,
        messageCount: row.message_count,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })));
    }

    if (request.method === "POST") {
      const parsed = await readRequestBody(request);
      if (parsed.error) return json(request, { error: parsed.error }, 400);
      const title = typeof parsed.value.title === "string" ? parsed.value.title.trim().slice(0, 180) : "";
      const model = typeof parsed.value.model === "string" ? parsed.value.model.slice(0, 80) : "engagera-pro";
      const messages = Array.isArray(parsed.value.messages) ? parsed.value.messages : [];
      if (messages.length > 200) return json(request, { error: "Too many messages" }, 400);
      const validMessages = messages.filter((message) =>
        message && ["user", "assistant", "system"].includes(message.role) &&
        typeof message.content === "string" && message.content.length <= 200_000
      );
      const conversation = {
        ...(user ? { user_id: user.id } : { guest_session_id: guestId }),
        title: title || "New conversation",
        model,
        message_count: validMessages.length,
      };
      const created = await dbRequest(
        env,
        "engagera_conversations?select=id,title,model,message_count,created_at,updated_at",
        { method: "POST", prefer: "return=representation", body: conversation },
      ).catch(() => null);
      if (!created?.response.ok || !Array.isArray(created.data) || !created.data[0]) {
        return json(request, { error: "Could not create conversation" }, 502);
      }
      const row = created.data[0];
      if (validMessages.length) {
        // PostgREST bulk inserts (PGRST102) require every row to carry the same
        // keys, so token_count and metadata are always present.
        const persisted = validMessages.map((message) => ({
          conversation_id: row.id,
          role: message.role,
          content: message.content,
          token_count: Number.isFinite(message.token_count) ? message.token_count : 0,
          metadata: message.metadata && typeof message.metadata === "object" ? message.metadata : null,
        }));
        const saved = await dbRequest(env, "engagera_messages", {
          method: "POST",
          prefer: "return=minimal",
          body: persisted,
        }).catch(() => null);
        if (!saved?.response.ok) return json(request, { error: "Conversation created but messages could not be saved" }, 502);
      }
      return json(request, {
        id: row.id,
        title: row.title,
        model: row.model,
        messageCount: row.message_count,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }, 201);
    }
    return json(request, { error: "Method not allowed" }, 405);
  }

  const id = pathParts[0];
  if (!/^\d+$/.test(id)) return json(request, { error: "Invalid conversation ID" }, 400);
  const ownerFilter = user ? `user_id=eq.${encodeURIComponent(user.id)}` : `guest_session_id=eq.${encodeURIComponent(guestId)}`;

  if (pathParts[1] === "messages" && request.method === "GET") {
    const conversation = await dbRequest(env, `engagera_conversations?select=id&id=eq.${id}&${ownerFilter}&limit=1`)
      .catch(() => null);
    if (!conversation?.response.ok || !Array.isArray(conversation.data) || !conversation.data.length) {
      return json(request, { error: "Conversation not found" }, 404);
    }
    const result = await dbRequest(
      env,
      `engagera_messages?select=id,role,content,created_at,metadata&conversation_id=eq.${id}&order=created_at.asc`,
    ).catch(() => null);
    if (!result?.response.ok) return json(request, { error: "Could not load conversation messages" }, 502);
    return json(request, (result.data || []).map((message) => ({
      id: message.id,
      role: message.role,
      content: message.content,
      createdAt: message.created_at,
      ...(Array.isArray(message.metadata?.sources) ? { sources: message.metadata.sources } : {}),
      ...(message.metadata?.timeInfo ? { timeInfo: message.metadata.timeInfo } : {}),
      ...(message.metadata?.weatherInfo ? { weatherInfo: message.metadata.weatherInfo } : {}),
    })));
  }

  if (!pathParts[1] && request.method === "DELETE") {
    const result = await dbRequest(
      env,
      `engagera_conversations?id=eq.${id}&${ownerFilter}`,
      { method: "DELETE", prefer: "return=minimal" },
    ).catch(() => null);
    if (!result?.response.ok) return json(request, { error: "Could not delete conversation" }, 502);
    return json(request, { success: true });
  }
  return json(request, { error: "Not found" }, 404);
}

async function handleMemories(request, env, userId, pathParts) {
  const id = pathParts[0];
  if (request.method === "GET" && !id) {
    const result = await loadOwnedRows(request, env, userId, "engagera_memories",
      "id,content,importance,source,tags,created_at,updated_at", {
        order: "importance.desc,created_at.desc",
        limit: 100,
      });
    if (result instanceof Response) return result;
    return json(request, { memories: result.data || [] });
  }
  if (request.method === "POST" && !id) {
    const parsed = await readRequestBody(request, 50_000);
    if (parsed.error) return json(request, { error: parsed.error }, 400);
    const content = typeof parsed.value.content === "string" ? parsed.value.content.trim() : "";
    if (content.length < 2 || content.length > 10_000) return json(request, { error: "Memory content must be 2–10,000 characters" }, 400);
    const importance = Math.min(Math.max(Number(parsed.value.importance) || 5, 1), 10);
    const tags = Array.isArray(parsed.value.tags) ? parsed.value.tags.filter((tag) => typeof tag === "string").slice(0, 20) : [];
    const result = await dbRequest(env, "engagera_memories?select=id,content,importance,source,tags,created_at,updated_at", {
      method: "POST",
      prefer: "return=representation",
      body: { user_id: userId, content, importance, source: "manual", tags },
    }).catch(() => null);
    if (!result?.response.ok) return json(request, { error: "Could not save memory" }, 502);
    return json(request, { memory: result.data?.[0] }, 201);
  }
  if (request.method === "DELETE") {
    const filter = id ? `id=eq.${encodeURIComponent(id)}&` : "";
    if (id && !/^\d+$/.test(id)) return json(request, { error: "Invalid memory ID" }, 400);
    const result = await dbRequest(env, `engagera_memories?${filter}${ownedFilter(userId)}`, {
      method: "DELETE",
      prefer: "return=minimal",
    }).catch(() => null);
    if (!result?.response.ok) return json(request, { error: "Could not delete memory" }, 502);
    return json(request, { deleted: true });
  }
  return json(request, { error: "Not found" }, 404);
}

async function handleDocuments(request, env, userId, pathParts) {
  if (pathParts[0] === "search" && request.method === "POST") {
    const parsed = await readRequestBody(request, 50_000);
    if (parsed.error) return json(request, { error: parsed.error }, 400);
    const query = typeof parsed.value.query === "string" ? parsed.value.query.trim().slice(0, 200) : "";
    if (!query) return json(request, { error: "query is required" }, 400);
    try {
      const headers = serviceHeaders(env);
      headers.set("Content-Type", "application/json");
      const result = await fetch(`${getSupabaseUrl(env)}/rest/v1/rpc/engagera_search_chunks`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          p_user_id: userId,
          p_query: query,
          p_limit: Math.min(Math.max(Number(parsed.value.limit) || 4, 1), 10),
        }),
      });
      if (!result.ok) return json(request, { error: "Document search failed" }, 502);
      return json(request, { results: await result.json() });
    } catch {
      return json(request, { error: "Document search is temporarily unavailable." }, 503);
    }
  }

  if (!pathParts.length && request.method === "GET") {
    const result = await loadOwnedRows(request, env, userId, "engagera_documents",
      "id,title,file_type,size_chars,created_at", { order: "created_at.desc" });
    if (result instanceof Response) return result;
    return json(request, { documents: result.data || [] });
  }

  if ((pathParts[0] === "upload" || !pathParts.length) && request.method === "POST") {
    const parsed = await readRequestBody(request, 1_000_000);
    if (parsed.error) return json(request, { error: parsed.error }, 400);
    const title = typeof parsed.value.title === "string" ? parsed.value.title.trim().slice(0, 180) : "Untitled Document";
    const content = typeof parsed.value.content === "string" ? parsed.value.content.trim() : "";
    const fileType = typeof parsed.value.file_type === "string" ? parsed.value.file_type.slice(0, 40) : "text";
    if (content.length < 10 || content.length > 500_000) return json(request, { error: "Document content must be 10–500,000 characters" }, 400);

    const count = await dbRequest(env, `engagera_documents?select=id&${ownedFilter(userId)}`)
      .catch(() => null);
    if (!count?.response.ok) return json(request, { error: "Could not check document quota" }, 502);
    if ((count.data || []).length >= 50) return json(request, { error: "Document limit reached (50 max)" }, 429);

    const document = await dbRequest(env, "engagera_documents?select=id,title,file_type,size_chars,created_at", {
      method: "POST",
      prefer: "return=representation",
      body: { user_id: userId, title: title || "Untitled Document", file_type: fileType, size_chars: content.length },
    }).catch(() => null);
    const doc = document?.data?.[0];
    if (!document?.response.ok || !doc) return json(request, { error: "Could not save document" }, 502);

    const chunks = [];
    for (let start = 0, index = 0; start < content.length; index++) {
      const end = Math.min(start + 500, content.length);
      const chunk = content.slice(start, end).trim();
      if (chunk.length > 20) chunks.push({ document_id: doc.id, user_id: userId, chunk_index: index, chunk_text: chunk });
      if (end >= content.length) break;
      start = end - 50;
    }
    if (chunks.length) {
      const saved = await dbRequest(env, "engagera_document_chunks", {
        method: "POST",
        prefer: "return=minimal",
        body: chunks,
      }).catch(() => null);
      if (!saved?.response.ok) return json(request, { error: "Document saved, but its search index could not be created" }, 502);
    }
    return json(request, { document: { ...doc, chunk_count: chunks.length } }, 201);
  }

  if (pathParts[0] && request.method === "DELETE") {
    if (!/^\d+$/.test(pathParts[0])) return json(request, { error: "Invalid document ID" }, 400);
    const result = await dbRequest(env, `engagera_documents?id=eq.${pathParts[0]}&${ownedFilter(userId)}`, {
      method: "DELETE",
      prefer: "return=minimal",
    }).catch(() => null);
    if (!result?.response.ok) return json(request, { error: "Could not delete document" }, 502);
    return json(request, { deleted: true });
  }
  return json(request, { error: "Not found" }, 404);
}

async function handleDeveloperKeys(request, env, userId, pathParts, url) {
  const id = pathParts[0];
  if (request.method === "GET" && !id) {
    const result = await loadOwnedRows(request, env, userId, "engagera_api_keys",
      "id,name,prefix,is_active,total_requests,last_used_at,created_at", {
        order: "created_at.desc",
      });
    if (result instanceof Response) return result;
    return json(request, (result.data || []).map((row) => ({
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      isActive: row.is_active,
      totalRequests: row.total_requests,
      lastUsedAt: row.last_used_at,
      createdAt: row.created_at,
    })));
  }
  if (request.method === "POST" && !id) {
    const parsed = await readRequestBody(request, 10_000);
    if (parsed.error) return json(request, { error: parsed.error }, 400);
    const name = typeof parsed.value.name === "string" ? parsed.value.name.trim().slice(0, 100) : "";
    if (!name) return json(request, { error: "name is required" }, 400);
    const random = new Uint8Array(32);
    crypto.getRandomValues(random);
    const key = `eng_${Array.from(random, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
    const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const result = await dbRequest(env, "engagera_api_keys?select=id,name,prefix,is_active,created_at", {
      method: "POST",
      prefer: "return=representation",
      body: { user_id: userId, name, key_hash: hash, prefix: key.slice(0, 12), is_active: true },
    }).catch(() => null);
    const row = result?.data?.[0];
    if (!result?.response.ok || !row) return json(request, { error: "Could not create API key" }, 502);
    return json(request, {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      key,
      isActive: row.is_active,
      createdAt: row.created_at,
    }, 201);
  }
  if (id && request.method === "DELETE") {
    if (!/^\d+$/.test(id)) return json(request, { error: "Invalid API key ID" }, 400);
    const permanent = url.searchParams.get("permanent") === "true";
    const result = await dbRequest(
      env,
      `engagera_api_keys?id=eq.${id}&${ownedFilter(userId)}`,
      permanent
        ? { method: "DELETE", prefer: "return=minimal" }
        : { method: "PATCH", prefer: "return=minimal", body: { is_active: false } },
    ).catch(() => null);
    if (!result?.response.ok) return json(request, { error: "Could not update API key" }, 502);
    return json(request, {
      success: true,
      message: permanent ? "API key deleted permanently" : "API key revoked",
    });
  }
  return json(request, { error: "Not found" }, 404);
}

async function handleUsage(request, env, userId, pathParts, url) {
  const isSummary = pathParts[0] === "summary";
  const isStreak = pathParts[0] === "streak";
  const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 30, 1), 365);
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const query = postgrestQuery({
    select: isSummary ? "model,input_tokens,output_tokens,total_tokens,created_at" :
      isStreak ? "created_at" : "id,model,input_tokens,output_tokens,total_tokens,created_at,api_key_id",
    user_id: `eq.${userId}`,
    created_at: `gte.${since}`,
    order: "created_at.desc",
    limit: isSummary || isStreak ? 5000 : 500,
  });
  const result = await scopedQuery(request, env, userId, "engagera_usage_records", query);
  if (result instanceof Response) return result;
  const rows = Array.isArray(result.data) ? result.data : [];

  if (isStreak) {
    const dates = [...new Set(rows.map((row) => String(row.created_at).slice(0, 10)))];
    return json(request, { dates });
  }
  if (isSummary) {
    const byModel = new Map();
    const daily = new Map();
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    for (const row of rows) {
      const input = Number(row.input_tokens) || 0;
      const output = Number(row.output_tokens) || 0;
      const total = Number(row.total_tokens) || input + output;
      totalInputTokens += input;
      totalOutputTokens += output;
      const model = row.model || "unknown";
      const m = byModel.get(model) || { model, requests: 0, tokens: 0 };
      m.requests++;
      m.tokens += total;
      byModel.set(model, m);
      const day = String(row.created_at).slice(0, 10);
      const d = daily.get(day) || { date: day, requests: 0, tokens: 0 };
      d.requests++;
      d.tokens += total;
      daily.set(day, d);
    }
    return json(request, {
      totalRequests: rows.length,
      totalTokens: totalInputTokens + totalOutputTokens,
      totalInputTokens,
      totalOutputTokens,
      byModel: [...byModel.values()],
      dailyUsage: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
    });
  }

  const rowsWithNames = await Promise.all(rows.map(async (row) => {
    if (row.api_key_id == null) return { ...row, api_key_name: null };
    const keys = await dbRequest(
      env,
      `engagera_api_keys?select=id,name,prefix&id=eq.${row.api_key_id}&${ownedFilter(userId)}&limit=1`,
    ).catch(() => null);
    const key = keys?.data?.[0];
    return {
      ...row,
      api_key_name: key ? `${key.name} (${key.prefix}…)` : null,
    };
  }));
  return json(request, rowsWithNames.map((row) => ({
    id: row.id,
    model: row.model,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    totalTokens: row.total_tokens,
    createdAt: row.created_at,
    apiKeyId: row.api_key_id,
    apiKeyName: row.api_key_name,
  })));
}

/**
 * The caller's credits: the AfuChat Acoin balance, what Engagera has charged
 * so far, what is left, the published rate card and the latest charges.
 */
async function handleCredits(request, env, userId) {
  if (request.method !== "GET") return json(request, { error: "Method not allowed" }, 405);
  let balance;
  try {
    balance = await getCreditSummary(env, userId);
  } catch (error) {
    console.error("Engagera credit summary failed", String(error));
    return json(request, { error: "Credit balance is temporarily unavailable." }, 503, { "Retry-After": "5" });
  }
  if (!balance) return json(request, { error: "Credit balance is temporarily unavailable." }, 503);
  // The chat's daily allowance is AfuChat's, so it is read with the caller's
  // own session (auth.uid()) and never from a cached copy.
  const token = bearerToken(request);
  const aiQuota = token
    ? await getAfuChatQuota(env, { type: "user", token }).catch(() => null)
    : null;
  const recent = await dbRequest(
    env,
    `engagera_credit_ledger?select=cost,charged,reason,model,input_tokens,output_tokens,created_at&${ownedFilter(userId)}&order=created_at.desc&limit=10`,
  ).catch(() => null);
  return json(request, {
    balance,
    aiQuota,
    rateCard: creditRateCard(),
    recent: (Array.isArray(recent?.data) ? recent.data : []).map((row) => ({
      cost: Number(row.cost) || 0,
      charged: Number(row.charged) || 0,
      reason: row.reason,
      model: row.model,
      inputTokens: Number(row.input_tokens) || 0,
      outputTokens: Number(row.output_tokens) || 0,
      createdAt: row.created_at,
    })),
  });
}

async function handleSettings(request, env, userId) {
  if (request.method === "GET") {
    const result = await dbRequest(
      env,
      `engagera_user_settings?select=custom_system_prompt,preferred_model,preferred_voice,agent_mode_enabled&${ownedFilter(userId)}&limit=1`,
    ).catch(() => null);
    if (!result?.response.ok) return json(request, { error: "Could not load settings" }, 502);
    return json(request, { settings: result.data?.[0] || DEFAULT_SETTINGS });
  }
  if (request.method === "POST" || request.method === "PUT" || request.method === "PATCH") {
    const parsed = await readRequestBody(request, 20_000);
    if (parsed.error) return json(request, { error: parsed.error }, 400);
    const body = parsed.value;
    const update = { user_id: userId };
    if (typeof body.custom_system_prompt === "string") update.custom_system_prompt = body.custom_system_prompt.slice(0, 10_000);
    if (typeof body.preferred_model === "string") update.preferred_model = body.preferred_model.slice(0, 80);
    if (typeof body.preferred_voice === "string") update.preferred_voice = body.preferred_voice.slice(0, 80);
    if (typeof body.agent_mode_enabled === "boolean") update.agent_mode_enabled = body.agent_mode_enabled;
    if (Object.keys(update).length === 1) return json(request, { error: "No supported settings provided" }, 400);
    const result = await dbRequest(env, "engagera_user_settings?on_conflict=user_id", {
      method: "POST",
      prefer: "resolution=merge-duplicates,return=minimal",
      body: update,
    }).catch(() => null);
    if (!result?.response.ok) return json(request, { error: "Could not save settings" }, 502);
    return json(request, { saved: true });
  }
  return json(request, { error: "Method not allowed" }, 405);
}

export async function handleDataRoute(request, env, pathname, url) {
  const parts = pathname.split("/").filter(Boolean);
  const route = parts[1] || "";
  let auth;
  try {
    auth = await authForData(request, env, {
      allowGuest: route === "conversations",
      allowApiKey: API_KEY_DATA_ROUTES.has(route),
    });
  } catch (error) {
    console.error("Engagera authentication check failed", String(error));
    return json(request, { error: "Authentication service is unavailable" }, 503);
  }
  if (auth.response) return auth.response;
  const user = auth.user;
  const userId = user?.id;
  const rest = parts.slice(2);

  if (route === "users" && rest[0] === "me" && request.method === "GET") {
    return json(request, { user });
  }
  if (route === "account" && rest[0] === "settings") return handleSettings(request, env, userId);
  if (route === "account" && rest[0] === "profile" && request.method === "GET") {
    return json(request, { profile: user.user_metadata || {}, user });
  }
  if (route === "account" && rest[0] === "profile" && ["PATCH", "PUT"].includes(request.method)) {
    if (!auth.token) return json(request, { error: "A signed-in session is required to update the profile" }, 403);
    const parsed = await readRequestBody(request, 20_000);
    if (parsed.error) return json(request, { error: parsed.error }, 400);
    return forwardAuthResult(request, await callAuth(env, "user", {
      method: "PUT",
      token: auth.token,
      body: { data: parsed.value },
    }));
  }
  if (route === "conversations") return handleConversation(request, env, user, auth.guestId, rest, url);
  if (route === "memory") return handleMemories(request, env, userId, rest);
  if (route === "documents") return handleDocuments(request, env, userId, rest);
  if (route === "developer" && rest[0] === "api-keys") return handleDeveloperKeys(request, env, userId, rest.slice(1), url);
  if (route === "usage") return handleUsage(request, env, userId, rest, url);
  if (route === "credits") return handleCredits(request, env, userId);
  if (route === "dashboard" && rest[0] === "stats" && request.method === "GET") {
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const [usage, recent, keys] = await Promise.all([
      dbRequest(env, `engagera_usage_records?select=model,total_tokens,created_at&${ownedFilter(userId)}&created_at=gte.${since}`).catch(() => null),
      dbRequest(env, `engagera_usage_records?select=model,total_tokens,created_at&${ownedFilter(userId)}&order=created_at.desc&limit=10`).catch(() => null),
      dbRequest(env, `engagera_api_keys?select=id,is_active&${ownedFilter(userId)}`).catch(() => null),
    ]);
    if (!usage?.response.ok || !recent?.response.ok || !keys?.response.ok) {
      return json(request, { error: "Could not load dashboard statistics" }, 502);
    }
    const usageRows = Array.isArray(usage.data) ? usage.data : [];
    const modelCounts = new Map();
    for (const row of usageRows) {
      const model = row.model || "unknown";
      modelCounts.set(model, (modelCounts.get(model) || 0) + 1);
    }
    const topModel = [...modelCounts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0] ?? null;
    return json(request, {
      activeKeys: (keys.data || []).filter((row) => row.is_active).length,
      totalRequests: usageRows.length,
      totalTokensThisMonth: usageRows.reduce((sum, row) => sum + (Number(row.total_tokens) || 0), 0),
      topModel,
      recentActivity: (Array.isArray(recent.data) ? recent.data : []).map((row) => ({
        model: row.model || "unknown",
        tokens: Number(row.total_tokens) || 0,
        createdAt: row.created_at,
      })),
    });
  }
  return json(request, { error: "Not found" }, 404);
}
