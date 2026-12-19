export const API_BASE = "https://api.afuchat.com/v1/ai";
export const AI_API_BASE = "https://api.afuchat.com/v1/ai";

export interface EngageraUser {
  id: string;
  email?: string;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface EngageraSession {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  expires_at: number;
  user: EngageraUser;
}

type AuthEvent = "INITIAL_SESSION" | "SIGNED_IN" | "SIGNED_OUT" | "TOKEN_REFRESHED" | "USER_UPDATED";
type AuthListener = (event: AuthEvent, session: EngageraSession | null) => void;

const SESSION_KEY = "engagera.session.v1";
const GUEST_KEY = "engagera.guest.v1";
// Refresh this many seconds before the access token expires, so a request in
// flight never leaves with a token that dies mid-flight.
const REFRESH_SKEW_SECONDS = 120;
const listeners = new Set<AuthListener>();
let sessionCache: EngageraSession | null | undefined;
let refreshInFlight: Promise<EngageraSession | null> | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

export function apiUrl(path: string): string {
  return `${API_BASE}${path.startsWith("/") ? path : `/${path}`}`;
}

export function aiApiUrl(path: string): string {
  return `${AI_API_BASE}${path.startsWith("/") ? path : `/${path}`}`;
}

function readStoredSession(): EngageraSession | null {
  if (sessionCache !== undefined) return sessionCache;
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    sessionCache = raw ? (JSON.parse(raw) as EngageraSession) : null;
  } catch {
    sessionCache = null;
  }
  return sessionCache;
}

function notify(event: AuthEvent, session: EngageraSession | null): void {
  for (const listener of listeners) listener(event, session);
}

// Reads the persisted session directly, bypassing the in-memory cache, so a
// token another tab just rotated can be adopted instead of forcing a sign-out.
function readPersistedSession(): EngageraSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as EngageraSession) : null;
  } catch {
    return null;
  }
}

// Only a rejected refresh token means the session is really gone. A network
// blip or a 5xx must never sign the user out.
function isRejectedSession(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  return status === 400 || status === 401 || status === 403;
}

function scheduleRefresh(session: EngageraSession | null): void {
  if (typeof window === "undefined") return;
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
  if (!session?.refresh_token) return;
  const secondsLeft = session.expires_at - Math.floor(Date.now() / 1000) - REFRESH_SKEW_SECONDS;
  const delay = Math.min(Math.max(secondsLeft, 5) * 1000, 2_000_000_000);
  refreshTimer = setTimeout(() => {
    void refreshSession();
  }, delay);
}

function storeSession(session: EngageraSession | null, event: AuthEvent): void {
  sessionCache = session;
  if (typeof window !== "undefined") {
    if (session) window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else window.localStorage.removeItem(SESSION_KEY);
  }
  scheduleRefresh(session);
  notify(event, session);
}

if (typeof window !== "undefined") {
  // Keep every open tab on the same rotated session; without this a second tab
  // refreshes with a spent token and logs the user out everywhere.
  window.addEventListener("storage", (event) => {
    if (event.key !== SESSION_KEY) return;
    let next: EngageraSession | null = null;
    try {
      next = event.newValue ? (JSON.parse(event.newValue) as EngageraSession) : null;
    } catch {
      next = null;
    }
    if ((next?.access_token ?? null) === (sessionCache?.access_token ?? null)) return;
    sessionCache = next;
    scheduleRefresh(next);
    notify(next ? "TOKEN_REFRESHED" : "SIGNED_OUT", next);
  });
  // A tab that was asleep or offline refreshes as soon as it is visible again.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    const session = readStoredSession();
    if (!session) return;
    if (session.expires_at - Math.floor(Date.now() / 1000) < REFRESH_SKEW_SECONDS) {
      void refreshSession();
    }
  });
}

function normalizeSession(raw: Record<string, unknown>): EngageraSession | null {
  if (
    typeof raw.access_token !== "string" ||
    typeof raw.refresh_token !== "string" ||
    !raw.user ||
    typeof raw.user !== "object"
  ) {
    return null;
  }
  const expiresIn = Number(raw.expires_in) || 3600;
  return {
    access_token: raw.access_token,
    refresh_token: raw.refresh_token,
    token_type: typeof raw.token_type === "string" ? raw.token_type : "bearer",
    expires_in: expiresIn,
    expires_at: Number(raw.expires_at) || Math.floor(Date.now() / 1000) + expiresIn,
    user: raw.user as EngageraUser,
  };
}

async function responseJson<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const payload = data as Record<string, unknown>;
    throw Object.assign(
      new Error(String(payload.message ?? payload.msg ?? payload.error_description ?? payload.error ?? `Request failed (${response.status})`)),
      { status: response.status, data },
    );
  }
  return data as T;
}

async function request<T>(path: string, init: RequestInit = {}, accessToken?: string): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  return responseJson<T>(await fetch(apiUrl(path), { ...init, headers }));
}

async function recoverSessionFromUrl(): Promise<void> {
  if (typeof window === "undefined" || !window.location.hash) return;
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const raw: Record<string, unknown> = {
    access_token: fragment.get("access_token"),
    refresh_token: fragment.get("refresh_token"),
    token_type: fragment.get("token_type"),
    expires_in: Number(fragment.get("expires_in")),
  };
  if (!raw.access_token || !raw.refresh_token) return;
  try {
    const sessionToken = String(raw.access_token);
    const result = await request<{ user: EngageraUser }>("/auth/session", {}, sessionToken);
    const session = normalizeSession({ ...raw, user: result.user });
    if (session) storeSession(session, "SIGNED_IN");
  } catch (error) {
    if (isRejectedSession(error)) storeSession(null, "SIGNED_OUT");
  } finally {
    const cleanUrl = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState({}, document.title, cleanUrl);
  }
}

export async function getSession(): Promise<EngageraSession | null> {
  await recoverSessionFromUrl();
  const session = readStoredSession();
  scheduleRefresh(session);
  return session;
}

export async function getAccessToken(): Promise<string | null> {
  const session = await getSession();
  if (!session) return null;
  if (session.expires_at > Math.floor(Date.now() / 1000) + REFRESH_SKEW_SECONDS) return session.access_token;
  const refreshed = await refreshSession();
  if (refreshed) return refreshed.access_token;
  // The refresh failed transiently: keep using the current token while it is
  // still valid instead of dropping the session.
  return session.expires_at > Math.floor(Date.now() / 1000) ? session.access_token : null;
}

/** Renews the session and returns the new access token, or null when it could not be renewed. */
export async function refreshAccessToken(): Promise<string | null> {
  return (await refreshSession())?.access_token ?? null;
}

async function refreshSession(): Promise<EngageraSession | null> {
  if (refreshInFlight) return refreshInFlight;
  const current = readStoredSession();
  if (!current?.refresh_token) return null;
  refreshInFlight = (async () => {
    try {
      const raw = await request<Record<string, unknown>>("/auth/refresh", {
        method: "POST",
        body: JSON.stringify({ refresh_token: current.refresh_token }),
      });
      const refreshed = normalizeSession(raw);
      if (!refreshed) throw new Error("The server returned an invalid session");
      storeSession(refreshed, "TOKEN_REFRESHED");
      return refreshed;
    } catch (error) {
      // Another tab may have rotated the token already — adopt its session
      // instead of signing this tab out.
      const persisted = readPersistedSession();
      if (persisted?.refresh_token && persisted.access_token !== current.access_token) {
        sessionCache = persisted;
        scheduleRefresh(persisted);
        notify("TOKEN_REFRESHED", persisted);
        return persisted;
      }
      if (!isRejectedSession(error)) {
        console.warn("Engagera session refresh failed; keeping the current session", error);
        return null;
      }
      storeSession(null, "SIGNED_OUT");
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

export async function getGuestSessionId(): Promise<string> {
  if (typeof window === "undefined") return "web-guest-unavailable";
  let id = window.localStorage.getItem(GUEST_KEY);
  if (!id) {
    id = `web_${crypto.randomUUID().replace(/-/g, "")}`;
    window.localStorage.setItem(GUEST_KEY, id);
  }
  return id;
}

export const engageraAuth = {
  async getSession() {
    return { data: { session: await getSession() }, error: null };
  },

  onAuthStateChange(callback: AuthListener) {
    listeners.add(callback);
    let active = true;
    void getSession().then((session) => {
      if (active) callback("INITIAL_SESSION", session);
    });
    const subscription = {
      unsubscribe() {
        active = false;
        listeners.delete(callback);
      },
    };
    return { data: { subscription } };
  },

  async signInWithPassword(credentials: { identifier: string; password: string }) {
    try {
      const raw = await request<Record<string, unknown>>("/auth/login", {
        method: "POST",
        body: JSON.stringify(credentials),
      });
      const session = normalizeSession(raw);
      if (!session) throw new Error("Sign in succeeded without a valid session");
      storeSession(session, "SIGNED_IN");
      return { data: { user: session.user, session }, error: null };
    } catch (error) {
      return { data: { user: null, session: null }, error: error as Error };
    }
  },

  /** Whether the email or AfuChat username already belongs to an account. null means it could not be checked. */
  async isAccountRegistered(identifier: string): Promise<{ exists: boolean | null; error: Error | null }> {
    try {
      const result = await request<{ exists?: boolean }>("/auth/account-exists", {
        method: "POST",
        body: JSON.stringify({ identifier }),
      });
      return { exists: result?.exists === true, error: null };
    } catch (error) {
      return { exists: null, error: error as Error };
    }
  },

  async signOut() {
    const token = await getAccessToken();
    try {
      if (token) await request("/auth/logout", { method: "POST", body: "{}" }, token);
      storeSession(null, "SIGNED_OUT");
      return { error: null };
    } catch (error) {
      storeSession(null, "SIGNED_OUT");
      return { error: error as Error };
    }
  },

  async resetPasswordForEmail(email: string) {
    try {
      await request("/auth/recovery", { method: "POST", body: JSON.stringify({ email }) });
      return { data: {}, error: null };
    } catch (error) {
      return { data: null, error: error as Error };
    }
  },

  async updateUser(attributes: { password?: string; data?: Record<string, unknown> }) {
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Your session has expired. Sign in again.");
      const path = attributes.password ? "/auth/reset-password" : "/auth/user";
      const body = attributes.password ? { password: attributes.password } : { data: attributes.data ?? {} };
      const result = await request<EngageraUser>(path, {
        method: attributes.password ? "POST" : "PATCH",
        body: JSON.stringify(body),
      }, token);
      const user = result as EngageraUser;
      if (user && sessionCache) {
        storeSession({ ...sessionCache, user }, "USER_UPDATED");
      }
      return { data: { user }, error: null };
    } catch (error) {
      return { data: { user: null }, error: error as Error };
    }
  },
};
