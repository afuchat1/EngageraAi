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
const listeners = new Set<AuthListener>();
let sessionCache: EngageraSession | null | undefined;
let refreshInFlight: Promise<EngageraSession | null> | null = null;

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

function storeSession(session: EngageraSession | null, event: AuthEvent): void {
  sessionCache = session;
  if (typeof window !== "undefined") {
    if (session) window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else window.localStorage.removeItem(SESSION_KEY);
  }
  notify(event, session);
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
  } catch {
    storeSession(null, "SIGNED_OUT");
  } finally {
    const cleanUrl = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState({}, document.title, cleanUrl);
  }
}

export async function getSession(): Promise<EngageraSession | null> {
  await recoverSessionFromUrl();
  return readStoredSession();
}

export async function getAccessToken(): Promise<string | null> {
  const session = await getSession();
  if (!session) return null;
  if (session.expires_at > Math.floor(Date.now() / 1000) + 60) return session.access_token;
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
    } catch {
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

  async signInWithPassword(credentials: { email: string; password: string }) {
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

  async signUp(credentials: { email: string; password: string }) {
    try {
      const raw = await request<Record<string, unknown>>("/auth/signup", {
        method: "POST",
        body: JSON.stringify(credentials),
      });
      const session = normalizeSession(raw);
      if (session) storeSession(session, "SIGNED_IN");
      return { data: { user: (raw.user as EngageraUser) ?? session?.user ?? null, session }, error: null };
    } catch (error) {
      return { data: { user: null, session: null }, error: error as Error };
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
